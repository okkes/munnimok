using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;
using Xunit;

namespace Munni.Api.Tests;

public class FeedEndpointsTests : IClassFixture<FeedsApiFactory>
{
    private readonly FeedsApiFactory _factory;

    public FeedEndpointsTests(FeedsApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    /// <summary>valid uuid with version nibble 5 — feed-shaped, unique per call</summary>
    private static string FeedId()
    {
        var g = Guid.NewGuid().ToString();
        return g[..14] + '5' + g[15..];
    }

    /// <summary>A made-up IBAN per call and its feed id.</summary>
    private static (string Iban, string Feed) NewAccount()
    {
        var iban = $"NL00TEST{Random.Shared.NextInt64(10_000_000_000):D10}";
        return (iban, ImportIds.FeedSpaceId(iban));
    }

    private static async Task<RegisterFeedResponse> RegisterAsync(HttpClient client, string iban)
    {
        using var registered = await client.PostAsJsonAsync("/feeds", new RegisterFeedRequest(null, iban));
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        return (await registered.Content.ReadFromJsonAsync<RegisterFeedResponse>())!;
    }

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);

    private static SyncOpDto Op(string spaceId, string entityId = "acct1") =>
        new(Guid.NewGuid().ToString(), spaceId, "account", entityId,
            new() { ["name"] = Json("ING") }, "000000100-0000-dev");

    [Fact]
    public void Feed_shape_detection_is_version_based()
    {
        Assert.True(FeedAccess.IsFeedShaped(FeedId()));
        Assert.False(FeedAccess.IsFeedShaped(Guid.NewGuid().ToString()));
        Assert.False(FeedAccess.IsFeedShaped("space_abc123"));
        Assert.False(FeedAccess.IsFeedShaped(""));
    }

    [Fact]
    public async Task Pushing_into_an_unregistered_feed_shaped_space_is_forbidden()
    {
        var alice = ClientFor($"alice_{Guid.NewGuid():N}");
        var push = await alice.PostAsJsonAsync($"/sync/{FeedId()}/push", new PushRequest("dev1", [Op(FeedId())]));
        Assert.Equal(HttpStatusCode.Forbidden, push.StatusCode);
    }

    // nobody learns from the answer that someone else holds the IBAN, and nobody else is steered into that feed
    [Fact]
    public async Task Registration_makes_the_caller_owner_and_is_idempotent_and_steers_anyone_else_to_their_own_copy()
    {
        var (iban, feed) = NewAccount();
        var mallorySub = $"mallory_{Guid.NewGuid():N}";
        var alice = ClientFor($"alice_{Guid.NewGuid():N}");
        var mallory = ClientFor(mallorySub);

        Assert.Equal(new RegisterFeedResponse(feed, true), await RegisterAsync(alice, iban));

        var push = await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed)]));
        Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());

        Assert.Equal(new RegisterFeedResponse(feed, true), await RegisterAsync(alice, iban));

        var own = ImportIds.PersonalFeedSpaceId(iban, mallorySub);
        Assert.Equal(new RegisterFeedResponse(own, true), await RegisterAsync(mallory, iban));
        using (var named = await mallory.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban)))
        {
            Assert.Equal(new RegisterFeedResponse(own, true), await named.Content.ReadFromJsonAsync<RegisterFeedResponse>());
        }
        Assert.Equal(HttpStatusCode.Forbidden, (await mallory.GetAsync($"/sync/{feed}/pull?since=0")).StatusCode);
        Assert.True((await mallory.PostAsJsonAsync($"/sync/{own}/push", new PushRequest("dev1", [Op(own)]))).IsSuccessStatusCode);

        var feeds = await alice.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds");
        Assert.Contains(feeds!, f => f.FeedSpaceId == feed);
    }

    [Fact]
    public async Task A_feed_id_the_account_reference_does_not_name_for_the_caller_is_refused()
    {
        var (iban, _) = NewAccount();
        var sub = $"alice_{Guid.NewGuid():N}";
        var alice = ClientFor(sub);

        using var someoneElses = await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(ImportIds.PersonalFeedSpaceId(iban, "someone-else"), iban));
        using var unrelated = await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(FeedId(), iban));
        using var receiptsUnnamed = await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(null, ImportIds.ScansFeedRef));
        using var receipts = await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(ImportIds.PersonalFeedSpaceId(ImportIds.ScansFeedRef, sub), ImportIds.ScansFeedRef));

        Assert.Equal(HttpStatusCode.BadRequest, someoneElses.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, unrelated.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, receiptsUnnamed.StatusCode);
        Assert.Equal(HttpStatusCode.OK, receipts.StatusCode);
    }

    // its spaces keep reading it; the next verified connection of the account takes it over (FeedOwnershipTests)
    [Fact]
    public async Task A_feed_nobody_holds_any_more_is_not_claimed_by_naming_its_iban()
    {
        var (iban, feed) = NewAccount();
        var aliceSub = $"alice_{Guid.NewGuid():N}";
        var bobSub = $"bob_{Guid.NewGuid():N}";
        var alice = ClientFor(aliceSub);
        var bob = ClientFor(bobSub);
        await RegisterAsync(alice, iban);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var owner = await db.Users.FirstAsync(u => u.Sub == aliceSub);
            db.Users.Remove(owner);
            await db.SaveChangesAsync();
        }

        Assert.Equal(new RegisterFeedResponse(ImportIds.PersonalFeedSpaceId(iban, bobSub), true), await RegisterAsync(bob, iban));
        var feeds = await bob.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds");
        Assert.DoesNotContain(feeds!, f => f.FeedSpaceId == feed);
        Assert.Equal(HttpStatusCode.Forbidden, (await bob.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed)]))).StatusCode);
    }

    [Fact]
    public async Task A_co_owner_registering_the_feed_is_answered_as_its_owner_while_a_stranger_gets_their_own()
    {
        var (iban, feed) = NewAccount();
        var aliceSub = $"alice_{Guid.NewGuid():N}";
        var bobSub = $"bob_{Guid.NewGuid():N}";
        var mallorySub = $"mallory_{Guid.NewGuid():N}";
        var alice = ClientFor(aliceSub);
        var bob = ClientFor(bobSub);
        var mallory = ClientFor(mallorySub);
        var request = new RegisterFeedRequest(feed, iban);

        Assert.Equal(HttpStatusCode.OK, (await alice.PostAsJsonAsync("/feeds", request)).StatusCode);
        // bob's own consent reached the same account: the bank ingest made him a co-owner and an owner member (#240)
        await bob.GetAsync("/me/spaces");
        var bobId = await UserIdAsync(bobSub);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feed, UserId = bobId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = feed, UserId = bobId, Role = SpaceRoles.Owner });
            await db.SaveChangesAsync();
        }

        var registered = await bob.PostAsJsonAsync("/feeds", request);
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        Assert.Equal(new RegisterFeedResponse(feed, true), await registered.Content.ReadFromJsonAsync<RegisterFeedResponse>());
        var push = await bob.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed)]));
        Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());

        var strangers = await mallory.PostAsJsonAsync("/feeds", request);
        Assert.Equal(new RegisterFeedResponse(ImportIds.PersonalFeedSpaceId(iban, mallorySub), true), await strangers.Content.ReadFromJsonAsync<RegisterFeedResponse>());
        var aliceId = await UserIdAsync(aliceSub);
        using var verify = _factory.Services.CreateScope();
        Assert.Equal(aliceId, (await verify.ServiceProvider.GetRequiredService<AppDbContext>().FeedSpaces.SingleAsync(f => f.Id == feed)).OwnerUserId);
    }

    // a merged account's old data goes only at the ask of whoever brought its source; the deletion is an ordinary tombstone
    [Fact]
    public async Task My_feeds_name_the_accounts_whose_source_the_caller_brought_and_the_holders_tombstone_of_a_replaced_row_is_taken()
    {
        var (iban, feed) = NewAccount();
        var aliceSub = $"alice_{Guid.NewGuid():N}";
        var bobSub = $"bob_{Guid.NewGuid():N}";
        var alice = ClientFor(aliceSub);
        var bob = ClientFor(bobSub);
        await RegisterAsync(alice, iban);
        await bob.GetAsync("/me/spaces");
        var bobId = await UserIdAsync(bobSub);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feed, UserId = bobId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = feed, UserId = bobId, Role = SpaceRoles.Owner });
            await db.SaveChangesAsync();
        }

        var alices = (await alice.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds"))!.Single(f => f.FeedSpaceId == feed);
        var bobs = (await bob.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds"))!.Single(f => f.FeedSpaceId == feed);
        Assert.Equal([ImportIds.AccountId(iban)], alices.Brought);
        Assert.Empty(bobs.Brought!);

        var replaced = new SyncOpDto(Guid.NewGuid().ToString(), feed, "transaction", "old-row",
            new() { ["accountId"] = Json(ImportIds.AccountId(iban)), ["replacedBy"] = Json("bank-row") }, "000000100-0000-dev");
        var gone = new SyncOpDto(Guid.NewGuid().ToString(), feed, "transaction", "old-row", [], "000000200-0000-dev", Deleted: true);
        using var push = await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [replaced, gone]));
        Assert.Equal(2, (await push.Content.ReadFromJsonAsync<PushResponse>())!.Accepted);
        using var verify = _factory.Services.CreateScope();
        var row = await verify.ServiceProvider.GetRequiredService<AppDbContext>().EntityRows.SingleAsync(r => r.SpaceId == feed && r.EntityId == "old-row");
        Assert.True(row.Deleted);
    }

    [Fact]
    public async Task Attachment_derives_member_read_access_and_discovery()
    {
        var (iban, feed) = NewAccount();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var owner = $"owner_{Guid.NewGuid():N}";
        var member = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(owner);
        var bob = ClientFor(member);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed)]));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "spacerow")]));
        await AddMemberAsync(spaceId, member);

        Assert.Equal(HttpStatusCode.Forbidden, (await bob.GetAsync($"/sync/{feed}/pull?since=0")).StatusCode);

        Assert.Equal(HttpStatusCode.Forbidden,
            (await bob.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feed, "acct1", "2026-01-01"))).StatusCode);

        var attach = await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts",
            new AttachAccountRequest(feed, "acct1", "2026-01-01"));
        Assert.True(attach.IsSuccessStatusCode, await attach.Content.ReadAsStringAsync());

        var pull = await bob.GetFromJsonAsync<PullResponse>($"/sync/{feed}/pull?since=0");
        Assert.Single(pull!.Ops);
        var spaces = await bob.GetFromJsonAsync<List<string>>("/me/spaces");
        Assert.Contains(feed, spaces!);

        Assert.True((await bob.GetAsync($"/sync/{feed}/bootstrap")).IsSuccessStatusCode);

        Assert.Equal(HttpStatusCode.Forbidden,
            (await bob.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev2", [Op(feed, "x")]))).StatusCode);

        var links = await alice.GetFromJsonAsync<List<AccountLinkDto>>($"/spaces/{spaceId}/accounts");
        await alice.DeleteAsync($"/spaces/{spaceId}/accounts/{links![0].Id}");
        Assert.Equal(HttpStatusCode.Forbidden, (await bob.GetAsync($"/sync/{feed}/pull?since=0")).StatusCode);
    }

    [Fact]
    public async Task Attach_carries_the_gate_and_freezes_the_accounts_type_onto_the_link()
    {
        var (iban, feed) = NewAccount();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor($"owner_{Guid.NewGuid():N}");
        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1",
            [new SyncOpDto(Guid.NewGuid().ToString(), feed, "account", "acct1",
                new() { ["name"] = Json("ING"), ["type"] = Json("savings") }, "000000100-0000-dev")]));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "spacerow")]));

        Assert.Equal(HttpStatusCode.BadRequest,
            (await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new { feedSpaceId = feed, accountId = "acct1" })).StatusCode);

        var link = await (await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts",
            new AttachAccountRequest(feed, "acct1", "2026-01-01"))).Content.ReadFromJsonAsync<AccountLinkDto>();
        Assert.Equal("2026-01-01", link!.HistoryFrom);
        Assert.Equal("savings", link.Type);

        var picked = await (await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts",
            new AttachAccountRequest(feed, "acct1", "2026-03-01", "credit"))).Content.ReadFromJsonAsync<AccountLinkDto>();
        Assert.Equal(link.Id, picked!.Id);
        Assert.Equal("2026-03-01", picked.HistoryFrom);
        Assert.Equal("credit", picked.Type);
        var listed = await alice.GetFromJsonAsync<List<AccountLinkDto>>($"/spaces/{spaceId}/accounts");
        Assert.Equal("credit", Assert.Single(listed!).Type);
    }

    [Fact]
    public async Task An_account_whose_party_states_its_type_is_attached_as_that_type_whatever_is_asked()
    {
        var (iban, feed) = NewAccount();
        var first = $"space_{Guid.NewGuid():N}";
        var second = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor($"owner_{Guid.NewGuid():N}");
        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        // attached before the party's word was known: the space had made it a card
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1",
            [new SyncOpDto(Guid.NewGuid().ToString(), feed, "account", "loan1", new() { ["name"] = Json("Loan"), ["type"] = Json("loan") }, "000000100-0000-dev")]));
        await alice.PostAsJsonAsync($"/sync/{first}/push", new PushRequest("dev1", [Op(first, "spacerow")]));
        await alice.PostAsJsonAsync($"/sync/{second}/push", new PushRequest("dev1", [Op(second, "spacerow")]));
        var before = await (await alice.PostAsJsonAsync($"/spaces/{first}/accounts",
            new AttachAccountRequest(feed, "loan1", "2026-01-01", "credit"))).Content.ReadFromJsonAsync<AccountLinkDto>();
        Assert.Equal("credit", before!.Type);

        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1",
            [new SyncOpDto(Guid.NewGuid().ToString(), feed, "account", "loan1", new() { ["partyType"] = Json("loan") }, "000000200-0000-dev")]));

        // a new attachment: the pick loses to the party, and no pick gets the party's type too
        var asked = await (await alice.PostAsJsonAsync($"/spaces/{second}/accounts",
            new AttachAccountRequest(feed, "loan1", "2026-01-01", "checking"))).Content.ReadFromJsonAsync<AccountLinkDto>();
        Assert.Equal("loan", asked!.Type);
        // the old attachment moves over the next time it is attached, pick or no pick
        var again = await (await alice.PostAsJsonAsync($"/spaces/{first}/accounts",
            new AttachAccountRequest(feed, "loan1", "2026-01-01"))).Content.ReadFromJsonAsync<AccountLinkDto>();
        Assert.Equal(before.Id, again!.Id);
        Assert.Equal("loan", again.Type);
    }

    [Fact]
    public async Task Leaving_archives_the_link_history_stays_new_data_stops_rejoin_revives()
    {
        var (iban, feed) = NewAccount();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var memberSub = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var bob = ClientFor(memberSub);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed, "tx-before")]));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "spacerow")]));
        await AddMemberAsync(spaceId, memberSub);
        await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feed, "acct1", "2026-01-01"));

        var aliceId = await UserIdAsync(ownerSub);
        var leave = await alice.DeleteAsync($"/spaces/{spaceId}/members/{aliceId}");
        Assert.True(leave.IsSuccessStatusCode);

        var links = await bob.GetFromJsonAsync<List<AccountLinkDto>>($"/spaces/{spaceId}/accounts");
        Assert.True(links![0].Archived);

        // the SYNCED mirror row carries archived so bob's devices render the badge; no device wrote it,
        // so the server's op carries the whole link, gate and type
        var mirror = await bob.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        var archiveOp = mirror!.Ops.Single(o => o.Entity == "accountLink" && o.Fields.TryGetValue("archived", out var v) && v.GetInt32() == 1);
        Assert.Equal("2026-01-01", archiveOp.Fields["historyFrom"].GetString());
        Assert.Equal("checking", archiveOp.Fields["type"].GetString());
        var history = await bob.GetFromJsonAsync<PullResponse>($"/sync/{feed}/pull?since=0");
        Assert.Single(history!.Ops);

        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed, "tx-after")]));
        var capped = await bob.GetFromJsonAsync<PullResponse>($"/sync/{feed}/pull?since=0");
        Assert.Single(capped!.Ops);
        Assert.Equal("tx-before", capped.Ops[0].EntityId);
        // an archived reader is told there is no snapshot for them (rows as they stand cannot stop at the archive point): the capped pull above is their way in
        Assert.Equal(HttpStatusCode.NoContent, (await bob.GetAsync($"/sync/{feed}/bootstrap")).StatusCode);

        await bob.PostAsJsonAsync("/friends/requests", new SendFriendRequest(aliceId));
        var requests = await alice.GetFromJsonAsync<FriendsResponse>("/friends");
        await alice.PostAsync($"/friends/requests/{requests!.ReceivedPending[0].Id}/accept", null);
        await bob.PostAsJsonAsync($"/spaces/{spaceId}/invites", new SendSpaceInvite(aliceId, "contributor", "Shared"));
        var invites = await alice.GetFromJsonAsync<List<JsonElement>>("/me/invites");
        var inviteId = invites![0].GetProperty("id").GetString();
        await alice.PostAsync($"/spaces/invites/{inviteId}/accept", null);

        var revived = await bob.GetFromJsonAsync<List<AccountLinkDto>>($"/spaces/{spaceId}/accounts");
        Assert.False(revived![0].Archived);
        var full = await bob.GetFromJsonAsync<PullResponse>($"/sync/{feed}/pull?since=0");
        Assert.Equal(2, full!.Ops.Count);
    }

    // #569: /sync/heads names every reachable space with the head its pull reports.
    // an archived reader's feed is capped where its pull is
    [Fact]
    public async Task Heads_name_every_reachable_space_with_the_head_its_pull_reports()
    {
        var (iban, feed) = NewAccount();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var memberSub = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var bob = ClientFor(memberSub);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed, "tx-before")]));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "spacerow")]));
        await AddMemberAsync(spaceId, memberSub);
        await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feed, "acct1", "2026-01-01"));
        await alice.DeleteAsync($"/spaces/{spaceId}/members/{await UserIdAsync(ownerSub)}");
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed, "tx-after")]));

        async Task AssertHeadsMatchPullsAsync(HttpClient who, params string[] expected)
        {
            var heads = (await who.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!.ToDictionary(h => h.SpaceId, h => h.LatestSeq);
            Assert.Equal(expected.Order(), heads.Keys.Order());
            foreach (var id in expected)
            {
                var pulled = await who.GetFromJsonAsync<PullResponse>($"/sync/{id}/pull?since=0");
                Assert.Equal(pulled!.LatestSeq, heads[id]);
            }
        }

        await AssertHeadsMatchPullsAsync(alice, feed);
        await AssertHeadsMatchPullsAsync(bob, feed, spaceId);
        var bobs = (await bob.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!.Single(h => h.SpaceId == feed);
        var alices = (await alice.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!.Single(h => h.SpaceId == feed);
        Assert.True(bobs.LatestSeq < alices.LatestSeq);
    }

    [Fact]
    public async Task Server_mirror_ops_complete_a_missing_fact_but_never_override_a_present_one()
    {
        var (iban, feed) = NewAccount();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var memberSub = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var bob = ClientFor(memberSub);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, iban));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "spacerow")]));
        await AddMemberAsync(spaceId, memberSub);
        await alice.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feed, "acct1", "2026-01-01"));
        // alice's device mirrors the attachment with ITS gate (the space
        // moved its history start since) and no type
        var mirrorId = ImportIds.AccountLinkId(spaceId, feed);
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
            [new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "accountLink", mirrorId,
                new() { ["feedSpaceId"] = Json(feed), ["accountId"] = Json("acct1"), ["historyFrom"] = Json("2025-06-01"), ["archived"] = Json(0) },
                "000000200-0000-dev")]));

        var aliceId = await UserIdAsync(ownerSub);
        Assert.True((await alice.DeleteAsync($"/spaces/{spaceId}/members/{aliceId}")).IsSuccessStatusCode);

        var ops = (await bob.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0"))!.Ops;
        var archiveOp = ops.Single(o => o.Entity == "accountLink" && o.Fields.TryGetValue("archived", out var v) && v.GetInt32() == 1);
        // the device's gate stands (#305: never re-asserted), the missing type is completed
        Assert.False(archiveOp.Fields.ContainsKey("historyFrom"));
        Assert.Equal("checking", archiveOp.Fields["type"].GetString());
        var row = (await bob.GetFromJsonAsync<BootstrapResponse>($"/sync/{spaceId}/bootstrap"))!.Rows
            .Single(r => r.Entity == "accountLink" && r.EntityId == mirrorId);
        Assert.Equal("2025-06-01", row.Data.GetProperty("historyFrom").GetString());
        Assert.Equal("checking", row.Data.GetProperty("type").GetString());
        Assert.Equal(1, row.Data.GetProperty("archived").GetInt32());
    }

    [Fact]
    public async Task A_reader_obtains_a_feed_from_the_earliest_date_of_their_spaces_and_whoever_may_write_one_of_them_obtains_it_whole()
    {
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var feed = (await RegisterAsync(alice, NewAccount().Iban)).FeedSpaceId;
        var november = await SpaceWithFeedAsync(alice, feed, "2026-11-01");
        var september = await SpaceWithFeedAsync(alice, feed, "2026-09-01");
        var october = await SpaceWithFeedAsync(alice, feed, "2026-10-01");

        var twoSpaces = $"reader_{Guid.NewGuid():N}";
        await AddMemberAsync(november, twoSpaces, SpaceRoles.Reader);
        await AddMemberAsync(september, twoSpaces, SpaceRoles.Reader);
        Assert.Equal("2026-09-01", await ReadableFromAsync(ClientFor(twoSpaces), feed));

        var writesOne = $"writer_{Guid.NewGuid():N}";
        await AddMemberAsync(november, writesOne, SpaceRoles.Reader);
        await AddMemberAsync(october, writesOne, SpaceRoles.Contributor);
        Assert.Null(await ReadableFromAsync(ClientFor(writesOne), feed));
        Assert.Null(await ReadableFromAsync(alice, feed));

        // the space's own link row is the date as its writers last set it, over the date the attach was asked with
        var oneSpace = $"reader_{Guid.NewGuid():N}";
        await AddMemberAsync(november, oneSpace, SpaceRoles.Reader);
        Assert.Equal("2026-11-01", await ReadableFromAsync(ClientFor(oneSpace), feed));
        await MoveDateAsync(alice, november, feed, "2026-10-15", "000000200-0000-dev");
        Assert.Equal("2026-10-15", await ReadableFromAsync(ClientFor(oneSpace), feed));
        Assert.Equal("2026-09-01", await ReadableFromAsync(ClientFor(twoSpaces), feed));

        // a space without a date gives everything, whatever the reader's other spaces say
        await MoveDateAsync(alice, november, feed, "", "000000300-0000-dev");
        Assert.Null(await ReadableFromAsync(ClientFor(oneSpace), feed));
        Assert.Null(await ReadableFromAsync(ClientFor(twoSpaces), feed));
    }

    [Fact]
    public async Task A_reader_pulls_and_bootstraps_no_transaction_dated_before_their_date_nor_any_change_of_one_and_follows_the_date_as_it_moves()
    {
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var feed = (await RegisterAsync(alice, NewAccount().Iban)).FeedSpaceId;
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1",
        [
            Op(feed),
            TxOp(feed, "tx-old", new() { ["date"] = Json("2025-03-01"), ["amountCents"] = Json(-1200) }),
            TxOp(feed, "tx-new", new() { ["date"] = Json("2026-11-20"), ["amountCents"] = Json(-3400) }),
            TxOp(feed, "tx-undated", new() { ["amountCents"] = Json(-500) }),
            // a later change of one field carries no date: it goes with its row
            TxOp(feed, "tx-old", new() { ["merchant"] = Json("Corner shop") }, "000000150-0000-dev"),
        ]));
        var spaceId = await SpaceWithFeedAsync(alice, feed, "2026-11-01");
        var readerSub = $"reader_{Guid.NewGuid():N}";
        var writerSub = $"writer_{Guid.NewGuid():N}";
        await AddMemberAsync(spaceId, readerSub, SpaceRoles.Reader);
        await AddMemberAsync(spaceId, writerSub, SpaceRoles.Contributor);
        var bob = ClientFor(readerSub);

        Assert.Equal(["acct1", "tx-new", "tx-undated"], await PulledIdsAsync(bob, feed));
        Assert.Equal(["acct1", "tx-new", "tx-undated"], await BootstrappedIdsAsync(bob, feed));
        var answer = await bob.GetFromJsonAsync<System.Text.Json.Nodes.JsonObject>($"/sync/{feed}/pull?since=0");
        Assert.Equal("2026-11-01", answer!["readableFrom"]?.GetValue<string>());
        Assert.Equal(["acct1", "tx-new", "tx-old", "tx-undated"], await PulledIdsAsync(ClientFor(writerSub), feed));

        // moved earlier: the older row and both its changes come, from the start as from a snapshot
        await MoveDateAsync(alice, spaceId, feed, "2025-01-01", "000000200-0000-dev");
        Assert.Equal("2025-01-01", await ReadableFromAsync(bob, feed));
        var all = (await bob.GetFromJsonAsync<PullResponse>($"/sync/{feed}/pull?since=0"))!.Ops;
        Assert.Equal(2, all.Count(o => o.EntityId == "tx-old"));
        Assert.Equal(["acct1", "tx-new", "tx-old", "tx-undated"], await BootstrappedIdsAsync(bob, feed));

        // moved later: what is newer than the old date and older than the new one goes too
        await MoveDateAsync(alice, spaceId, feed, "2026-12-01", "000000300-0000-dev");
        Assert.Equal("2026-12-01", await ReadableFromAsync(bob, feed));
        Assert.Equal(["acct1", "tx-undated"], await PulledIdsAsync(bob, feed));
        Assert.Equal(["acct1", "tx-undated"], await BootstrappedIdsAsync(bob, feed));

        // made a contributor: the whole feed
        await SetRoleAsync(spaceId, readerSub, SpaceRoles.Contributor);
        Assert.Null(await ReadableFromAsync(bob, feed));
        Assert.Equal(["acct1", "tx-new", "tx-old", "tx-undated"], await PulledIdsAsync(bob, feed));
    }

    [Fact]
    public async Task A_page_holding_only_rows_before_a_readers_date_is_read_past_so_the_pull_never_stops_short()
    {
        var alice = ClientFor($"owner_{Guid.NewGuid():N}");
        var feed = (await RegisterAsync(alice, NewAccount().Iban)).FeedSpaceId;
        // each older row is larger than half a page, so each fills a page of its own
        var note = new string('x', SyncEndpoints.PullPageChars * 6 / 10);
        var ops = Enumerable.Range(1, 3)
            .Select(i => TxOp(feed, $"tx-old-{i}", new() { ["date"] = Json("2025-03-0" + i), ["note"] = Json(note) }))
            .Append(TxOp(feed, "tx-new", new() { ["date"] = Json("2026-11-20") }))
            .ToList();
        await WriteAsync(feed, ops);
        var spaceId = await SpaceWithFeedAsync(alice, feed, "2026-11-01");
        var readerSub = $"reader_{Guid.NewGuid():N}";
        await AddMemberAsync(spaceId, readerSub, SpaceRoles.Reader);

        var page = await ClientFor(readerSub).GetFromJsonAsync<PullResponse>($"/sync/{feed}/pull?since=0");

        Assert.Equal("tx-new", Assert.Single(page!.Ops).EntityId);
        Assert.Equal(page.LatestSeq, page.NextSince);
    }

    // each way to a feed is judged by itself: a space kept up to the point its attacher left gives nothing later, a
    // space only read gives nothing before its date, and the two never add up to the whole feed
    [Fact]
    public async Task What_an_archived_attachment_kept_and_what_a_read_spaces_date_gives_never_add_up_to_the_whole_feed()
    {
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var memberSub = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var bob = ClientFor(memberSub);
        var feed = (await RegisterAsync(alice, NewAccount().Iban)).FeedSpaceId;
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed), TxOp(feed, "tx-kept", new() { ["date"] = Json("2025-03-01") })]));
        var left = await SpaceWithFeedAsync(alice, feed, "2020-01-01");
        await AddMemberAsync(left, memberSub);
        Assert.True((await alice.DeleteAsync($"/spaces/{left}/members/{await UserIdAsync(ownerSub)}")).IsSuccessStatusCode);
        await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1",
        [
            TxOp(feed, "tx-old-later", new() { ["date"] = Json("2025-04-01") }, "000000200-0000-dev"),
            TxOp(feed, "tx-new", new() { ["date"] = Json("2026-11-20") }, "000000200-0000-dev"),
        ]));
        var read = await SpaceWithFeedAsync(alice, feed, "2026-11-01");
        await AddMemberAsync(read, memberSub, SpaceRoles.Reader);

        Assert.Equal(["acct1", "tx-kept", "tx-new"], await PulledIdsAsync(bob, feed));
        Assert.Equal(HttpStatusCode.NoContent, (await bob.GetAsync($"/sync/{feed}/bootstrap")).StatusCode);
    }

    private static SyncOpDto TxOp(string feed, string entityId, Dictionary<string, JsonElement> fields, string hlc = "000000100-0000-dev") =>
        new(Guid.NewGuid().ToString(), feed, "transaction", entityId, fields, hlc);

    /// <summary>A space of the owner's with the feed attached from the date.</summary>
    private static async Task<string> SpaceWithFeedAsync(HttpClient owner, string feed, string historyFrom)
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        await owner.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "spacerow")]));
        var attach = await owner.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feed, "acct1", historyFrom));
        Assert.True(attach.IsSuccessStatusCode, await attach.Content.ReadAsStringAsync());
        return spaceId;
    }

    /// <summary>What the app writes when a writer moves the space's start date: the synced link row alone.</summary>
    private static async Task MoveDateAsync(HttpClient writer, string spaceId, string feed, string historyFrom, string hlc)
    {
        var moved = await writer.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
            [new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "accountLink", ImportIds.AccountLinkId(spaceId, feed),
                new() { ["feedSpaceId"] = Json(feed), ["accountId"] = Json("acct1"), ["historyFrom"] = Json(historyFrom), ["archived"] = Json(0) }, hlc)]));
        Assert.True(moved.IsSuccessStatusCode);
    }

    private static async Task<string?> ReadableFromAsync(HttpClient who, string feed)
    {
        var heads = await who.GetFromJsonAsync<System.Text.Json.Nodes.JsonArray>("/sync/heads");
        var head = heads!.Single(h => h!["spaceId"]!.GetValue<string>() == feed)!;
        return head["readableFrom"]?.GetValue<string>();
    }

    private static async Task<List<string>> PulledIdsAsync(HttpClient who, string feed) =>
        [.. (await who.GetFromJsonAsync<PullResponse>($"/sync/{feed}/pull?since=0"))!.Ops.Select(o => o.EntityId).Distinct().Order(StringComparer.Ordinal)];

    private static async Task<List<string>> BootstrappedIdsAsync(HttpClient who, string feed) =>
        [.. (await who.GetFromJsonAsync<BootstrapResponse>($"/sync/{feed}/bootstrap"))!.Rows.Select(r => r.EntityId).Order(StringComparer.Ordinal)];

    private async Task WriteAsync(string spaceId, List<SyncOpDto> ops)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var space = await db.Spaces.FirstAsync(s => s.Id == spaceId);
        await new SyncWriter(db).ApplyAsync(space, null, ops);
        await db.SaveChangesAsync();
    }

    private async Task SetRoleAsync(string spaceId, string sub, string role)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var userId = (await db.Users.FirstAsync(u => u.Sub == sub)).Id;
        (await db.SpaceMembers.FirstAsync(m => m.SpaceId == spaceId && m.UserId == userId)).Role = role;
        await db.SaveChangesAsync();
    }

    private async Task AddMemberAsync(string spaceId, string sub, string role = SpaceRoles.Contributor)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var user = await db.Users.FirstOrDefaultAsync(u => u.Sub == sub);
        if (user is null)
        {
            user = new User { Id = Guid.NewGuid(), Sub = sub };
            db.Users.Add(user);
        }
        db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = user.Id, Role = role });
        await db.SaveChangesAsync();
    }

    private async Task<Guid> UserIdAsync(string sub)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return (await db.Users.FirstAsync(u => u.Sub == sub)).Id;
    }
}

public class FeedsApiFactory : MunniApiFactory
{
    // a database per test class: several classes take this factory, and a repair that reads the WHOLE database
    // counted the rows another class had just written (TxMetaOverlayRepairTests failed with one repair too many)
    private readonly string _databaseName = $"feeds-tests-{Guid.NewGuid():N}";

    protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
    {
        builder.UseSetting("Auth:TestMode", "true");
        builder.UseSetting("Db:AutoMigrate", "false");
        builder.ConfigureServices(services =>
        {
            foreach (var d in services
                         .Where(d =>
                             d.ServiceType == typeof(DbContextOptions<AppDbContext>) ||
                             d.ServiceType == typeof(DbContextOptions) ||
                             d.ServiceType == typeof(AppDbContext) ||
                             d.ServiceType.Name.Contains("IDbContextOptionsConfiguration"))
                         .ToList())
            {
                services.Remove(d);
            }
            services.AddDbContext<AppDbContext>(o => ConfigureDb(o.UseInMemoryDatabase(_databaseName)));
        });
    }

    protected virtual void ConfigureDb(DbContextOptionsBuilder options)
    {
    }
}

/// answers the first save that adds a feed as PostgreSQL's key does when another request wrote the same rows first:
/// the in-memory database checks no key that way
public sealed class FeedInsertRace : Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesInterceptor
{
    private IServiceProvider? _winner;

    public void Arm(IServiceProvider services) => _winner = services;

    public override async ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int>> SavingChangesAsync(
        Microsoft.EntityFrameworkCore.Diagnostics.DbContextEventData eventData,
        Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int> result,
        CancellationToken cancellationToken = default)
    {
        var added = eventData.Context!.ChangeTracker.Entries().Where(e => e.State == Microsoft.EntityFrameworkCore.EntityState.Added).ToList();
        if (!added.Exists(e => e.Entity is FeedSpace)) return result;
        if (Interlocked.Exchange(ref _winner, null) is not { } services) return result;
        using (var scope = services.CreateScope())
        {
            var other = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            foreach (var entry in added) other.Add(entry.CurrentValues.ToObject());
            await other.SaveChangesAsync(cancellationToken);
        }
        throw new DbUpdateException("An error occurred while saving the entity changes.",
            new Npgsql.PostgresException("duplicate key value violates unique constraint", "ERROR", "ERROR", "23505"));
    }
}

public class RacedFeedsApiFactory : FeedsApiFactory
{
    public FeedInsertRace Race { get; } = new();

    protected override void ConfigureDb(DbContextOptionsBuilder options) => options.AddInterceptors(Race);
}

// a statement import tapped twice registers the same new IBAN twice at once
public class FeedRegisterRaceTests : IClassFixture<RacedFeedsApiFactory>
{
    private readonly RacedFeedsApiFactory _factory;

    public FeedRegisterRaceTests(RacedFeedsApiFactory factory) => _factory = factory;

    [Fact]
    public async Task A_register_that_lost_the_insert_race_answers_with_the_feed_the_winner_wrote()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", $"race_{Guid.NewGuid():N}");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        var iban = $"NL00TEST{Random.Shared.NextInt64(10_000_000_000):D10}";
        _factory.Race.Arm(_factory.Services);

        using var registered = await client.PostAsJsonAsync("/feeds", new RegisterFeedRequest(null, iban));

        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        var body = await registered.Content.ReadFromJsonAsync<RegisterFeedResponse>();
        Assert.Equal(ImportIds.FeedSpaceId(iban), body!.FeedSpaceId);
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.Equal(1, await db.FeedSpaces.CountAsync(f => f.Id == body.FeedSpaceId));
    }
}
