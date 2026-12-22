using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Shopping;
using Munni.Api.Sync;
using Xunit;

namespace Munni.Api.Tests;

// revoke-mine-only: my consent always goes; raw feed and per-space overlays
// are erased only when no other user covers the account
public class FeedDeletionTests : IClassFixture<FeedsApiFactory>
{
    private readonly FeedsApiFactory _factory;

    public FeedDeletionTests(FeedsApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private static SyncOpDto Op(string spaceId, string entity, string entityId, string field = "name") =>
        new(Guid.NewGuid().ToString(), spaceId, entity, entityId,
            new() { [field] = JsonSerializer.SerializeToElement("x") }, "000000100-0000-dev");

    private async Task<Guid> UserIdAsync(string sub)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return (await db.Users.FirstAsync(u => u.Sub == sub)).Id;
    }

    [Fact]
    public async Task Sole_coverer_deletion_erases_feed_and_tombstones_overlays()
    {
        var iban = $"NL{Random.Shared.Next(10, 99)}TEST{Random.Shared.Next(1000000, 9999999)}0";
        var feed = ImportIds.FeedSpaceId(iban);
        var accountId = ImportIds.AccountId(iban);
        var txId = ImportIds.TransactionId(iban, "REF-1");
        var spaceId = $"space_{Guid.NewGuid():N}";
        var sub = $"alice_{Guid.NewGuid():N}";
        var alice = ClientFor(sub);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1",
            [Op(feed, "account", accountId), Op(feed, "transaction", txId)]));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
            [Op(spaceId, "space", spaceId), Op(spaceId, "txMeta", ImportIds.TxMetaId(spaceId, txId), "catId")]));
        await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feed, accountId, "2026-01-01"));
        using (var arrange = _factory.Services.CreateScope())
        {
            var db = arrange.ServiceProvider.GetRequiredService<AppDbContext>();
            db.ReceiptProvenances.Add(new ReceiptProvenance { SpaceId = feed, ReceiptId = "receipt-1", ItemsStamp = "000000100-0000-server", RanOn = "environment" });
            await db.SaveChangesAsync();
        }

        var response = await alice.DeleteAsync($"/me/feeds/{feed}");
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        var result = await response.Content.ReadFromJsonAsync<FeedDeletionResult>();
        Assert.True(result!.Erased);

        Assert.Equal(HttpStatusCode.Forbidden, (await alice.GetAsync($"/sync/{feed}/pull?since=0")).StatusCode);
        var pull = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        Assert.Contains(pull!.Ops, o => o.Entity == "txMeta" && o.EntityId == ImportIds.TxMetaId(spaceId, txId) && o.Deleted);
        Assert.Contains(pull.Ops, o => o.Entity == "accountLink" && o.EntityId == ImportIds.AccountLinkId(spaceId, feed) && o.Deleted);

        using var verify = _factory.Services.CreateScope();
        var verifyDb = verify.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await verifyDb.FeedSpaces.AnyAsync(f => f.Id == feed));
        Assert.False(await verifyDb.EntityRows.AnyAsync(r => r.SpaceId == feed));
        Assert.False(await verifyDb.SyncOps.AnyAsync(o => o.SpaceId == feed));
        Assert.False(await verifyDb.SpaceAccountLinks.AnyAsync(l => l.FeedSpaceId == feed));
        Assert.False(await verifyDb.ReceiptProvenances.AnyAsync(p => p.SpaceId == feed));
        Assert.False(await verifyDb.SpaceMembers.AnyAsync(m => m.SpaceId == feed));
        Assert.False(await verifyDb.Spaces.AnyAsync(s => s.Id == feed));
    }

    [Fact]
    public async Task Family_covered_deletion_keeps_the_feed_and_hands_over_ownership()
    {
        var iban = $"NL{Random.Shared.Next(10, 99)}FAM{Random.Shared.Next(1000000, 9999999)}00";
        var feed = ImportIds.FeedSpaceId(iban);
        var accountId = ImportIds.AccountId(iban);
        var spaceId = $"space_{Guid.NewGuid():N}";
        var aliceSub = $"alice_{Guid.NewGuid():N}";
        var bobSub = $"bob_{Guid.NewGuid():N}";
        var alice = ClientFor(aliceSub);
        var bob = ClientFor(bobSub);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed, "account", accountId)]));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "space", spaceId)]));
        await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feed, accountId, "2026-01-01"));
        // bob's own consent covered the same IBAN (family shared account): the
        // relay's ingest made him a co-owner of the feed (#240)
        await bob.GetAsync("/me/spaces");
        var aliceId = await UserIdAsync(aliceSub);
        var bobId = await UserIdAsync(bobSub);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feed, UserId = bobId });
            await db.SaveChangesAsync();
        }

        var response = await alice.DeleteAsync($"/me/feeds/{feed}");
        var result = await response.Content.ReadFromJsonAsync<FeedDeletionResult>();
        Assert.False(result!.Erased);

        using var verify = _factory.Services.CreateScope();
        var verifyDb = verify.ServiceProvider.GetRequiredService<AppDbContext>();
        // the feed survives for bob, who also inherits ownership — his co-owner row collapses into the primary slot
        var feedRow = await verifyDb.FeedSpaces.FirstAsync(f => f.Id == feed);
        Assert.Equal(bobId, feedRow.OwnerUserId);
        Assert.False(await verifyDb.FeedOwners.AnyAsync(o => o.FeedSpaceId == feed));
        Assert.True(await verifyDb.EntityRows.AnyAsync(r => r.SpaceId == feed));
        Assert.False(await verifyDb.SpaceAccountLinks.AnyAsync(l => l.FeedSpaceId == feed && l.AttachedBy == aliceId));
    }

    // q8: one of two holders disconnects for themselves only; the sheet asked /me/feeds which of the two would happen
    [Fact]
    public async Task A_co_owner_who_deletes_the_joint_account_removes_only_their_own_part_and_a_space_the_other_holder_is_in_keeps_showing_it()
    {
        var iban = $"NL{Random.Shared.Next(10, 99)}JNT{Random.Shared.Next(1000000, 9999999)}00";
        var feed = ImportIds.FeedSpaceId(iban);
        var accountId = ImportIds.AccountId(iban);
        var spaceId = $"space_{Guid.NewGuid():N}";
        var ownSpaceId = $"space_{Guid.NewGuid():N}";
        var aliceSub = $"alice_{Guid.NewGuid():N}";
        var bobSub = $"bob_{Guid.NewGuid():N}";
        var alice = ClientFor(aliceSub);
        var bob = ClientFor(bobSub);
        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed, "account", accountId), Op(feed, "transaction", ImportIds.TransactionId(iban, "REF-J"))]));
        foreach (var each in new[] { spaceId, ownSpaceId })
        {
            await alice.PostAsJsonAsync($"/sync/{each}/push", new PushRequest("dev1", [Op(each, "space", each)]));
            await alice.PostAsJsonAsync($"/spaces/{each}/accounts", new AttachAccountRequest(feed, accountId, "2026-01-01"));
        }
        Assert.False(Assert.Single((await alice.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds"))!, f => f.FeedSpaceId == feed).OthersHold);

        await bob.GetAsync("/me/spaces");
        var aliceId = await UserIdAsync(aliceSub);
        var bobId = await UserIdAsync(bobSub);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feed, UserId = bobId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = bobId, Role = Munni.Api.Social.SpaceRoles.Contributor });
            db.AccountSources.Add(AccountSourceBook.New(feed, accountId, aliceId, "ing-nl", "conn-alice", (SourceKinds.MunniAgent, SourceProofs.Verified)));
            db.AccountSources.Add(AccountSourceBook.New(feed, accountId, bobId, "ing-nl", "conn-bob", (SourceKinds.MunniAgent, SourceProofs.Verified)));
            await db.SaveChangesAsync();
        }
        Assert.True(Assert.Single((await alice.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds"))!, f => f.FeedSpaceId == feed).OthersHold);
        Assert.True(Assert.Single((await bob.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds"))!, f => f.FeedSpaceId == feed).OthersHold);

        var result = await (await alice.DeleteAsync($"/me/feeds/{feed}")).Content.ReadFromJsonAsync<FeedDeletionResult>();
        Assert.False(result!.Erased);

        using var verify = _factory.Services.CreateScope();
        var verifyDb = verify.ServiceProvider.GetRequiredService<AppDbContext>();
        // the space the other holder is in keeps the account, now under that holder; its mirror is not taken out
        Assert.Equal(bobId, (await verifyDb.SpaceAccountLinks.SingleAsync(l => l.FeedSpaceId == feed && l.SpaceId == spaceId)).AttachedBy);
        Assert.False(await verifyDb.SyncOps.AnyAsync(o => o.SpaceId == spaceId && o.Entity == "accountLink" && o.Deleted));
        // a space no remaining holder is in stops showing it, and its devices are told
        Assert.False(await verifyDb.SpaceAccountLinks.AnyAsync(l => l.FeedSpaceId == feed && l.SpaceId == ownSpaceId));
        Assert.True(await verifyDb.SyncOps.AnyAsync(o => o.SpaceId == ownSpaceId && o.Entity == "accountLink" && o.Deleted));
        Assert.True(await verifyDb.EntityRows.AnyAsync(r => r.SpaceId == feed && r.Entity == "transaction"));
        var sources = await verifyDb.AccountSources.Where(s => s.FeedSpaceId == feed && s.Provider == "ing-nl").ToListAsync();
        Assert.Equal(SourceRoles.Retired, sources.Single(s => s.UserId == aliceId).Role);
        Assert.NotEqual(SourceRoles.Retired, sources.Single(s => s.UserId == bobId).Role);
        // the one left holds it alone: deleting it now would erase it
        Assert.False(Assert.Single((await bob.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds"))!, f => f.FeedSpaceId == feed).OthersHold);
        Assert.DoesNotContain((await alice.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds"))!, f => f.FeedSpaceId == feed);
    }

    [Fact]
    public async Task A_stranger_cannot_delete_someone_elses_account()
    {
        var iban = $"NL{Random.Shared.Next(10, 99)}STRG{Random.Shared.Next(1000000, 9999999)}0";
        var feed = ImportIds.FeedSpaceId(iban);
        var aliceSub = $"alice_{Guid.NewGuid():N}";
        var alice = ClientFor(aliceSub);
        var mallory = ClientFor($"mallory_{Guid.NewGuid():N}");
        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        // a dead attachment only its owner's delete may sweep
        var spaceId = $"space_{Guid.NewGuid():N}";
        var linkId = Guid.NewGuid();
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.SpaceAccountLinks.Add(new SpaceAccountLink { Id = linkId, SpaceId = spaceId, FeedSpaceId = feed, AccountId = ImportIds.AccountId(iban), AttachedBy = await UserIdAsync(aliceSub), HistoryFrom = "2026-01-01", Type = "checking" });
            db.EntityRows.Add(new EntityRow { SpaceId = spaceId, Entity = "accountLink", EntityId = ImportIds.AccountLinkId(spaceId, feed), Deleted = true, DataJson = "{}", FieldVersionsJson = "{}" });
            await db.SaveChangesAsync();
        }

        var known = await mallory.DeleteAsync($"/me/feeds/{feed}");
        var unknown = await mallory.DeleteAsync($"/me/feeds/{ImportIds.FeedSpaceId("NL00NOPE0000000000")}");

        // someone else's account answers exactly like one nobody has: the IBAN behind a feed id stays unconfirmed
        Assert.Equal(HttpStatusCode.NotFound, known.StatusCode);
        Assert.Equal(unknown.StatusCode, known.StatusCode);
        Assert.Equal(await unknown.Content.ReadAsStringAsync(), await known.Content.ReadAsStringAsync());
        using var verify = _factory.Services.CreateScope();
        Assert.True(await verify.ServiceProvider.GetRequiredService<AppDbContext>().SpaceAccountLinks.AnyAsync(l => l.Id == linkId));
    }

    [Fact]
    public async Task An_account_deleted_again_after_it_was_reconnected_is_removed_again_from_the_space()
    {
        var iban = $"NL{Random.Shared.Next(10, 99)}AGIN{Random.Shared.Next(1000000, 9999999)}0";
        var feed = ImportIds.FeedSpaceId(iban);
        var accountId = ImportIds.AccountId(iban);
        var txId = ImportIds.TransactionId(iban, "REF-1");
        var spaceId = $"space_{Guid.NewGuid():N}";
        var linkId = ImportIds.AccountLinkId(spaceId, feed);
        var metaId = ImportIds.TxMetaId(spaceId, txId);
        var alice = ClientFor($"alice_{Guid.NewGuid():N}");
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "space", spaceId)]));

        for (var round = 0; round < 2; round++)
        {
            await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
            await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1",
                [Op(feed, "account", accountId), Op(feed, "transaction", txId)]));
            await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feed, accountId, "2026-01-01"));
            // the device shows the account again, as it does after a reconnect
            var now = ServerHlc.Encode(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), 0).Replace("-server", "-dev", StringComparison.Ordinal);
            await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
            [
                Op(spaceId, "accountLink", linkId) with { Hlc = now },
                Op(spaceId, "txMeta", metaId, "catId") with { Hlc = now },
            ]));
            await Task.Delay(5);

            var response = await alice.DeleteAsync($"/me/feeds/{feed}");
            Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
            await Task.Delay(5);
        }

        using var verify = _factory.Services.CreateScope();
        var db = verify.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.True((await db.EntityRows.SingleAsync(r => r.SpaceId == spaceId && r.EntityId == linkId)).Deleted);
        Assert.True((await db.EntityRows.SingleAsync(r => r.SpaceId == spaceId && r.EntityId == metaId)).Deleted);
    }
}
