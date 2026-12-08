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

    [Fact]
    public async Task Registration_makes_the_caller_owner_and_is_idempotent_but_conflicts_for_others()
    {
        var feed = FeedId();
        var alice = ClientFor($"alice_{Guid.NewGuid():N}");
        var mallory = ClientFor($"mallory_{Guid.NewGuid():N}");

        var register = await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"));
        Assert.Equal(HttpStatusCode.OK, register.StatusCode);

        var push = await alice.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed)]));
        Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());

        Assert.Equal(HttpStatusCode.OK,
            (await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"))).StatusCode);

        Assert.Equal(HttpStatusCode.Conflict,
            (await mallory.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await mallory.GetAsync($"/sync/{feed}/pull?since=0")).StatusCode);

        var feeds = await alice.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds");
        Assert.Contains(feeds!, f => f.FeedSpaceId == feed);
    }

    [Fact]
    public async Task An_orphaned_feed_is_reclaimable_but_a_living_owner_still_conflicts()
    {
        var feed = FeedId();
        var aliceSub = $"alice_{Guid.NewGuid():N}";
        var alice = ClientFor(aliceSub);
        var bob = ClientFor($"bob_{Guid.NewGuid():N}");

        Assert.Equal(HttpStatusCode.OK,
            (await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"))).StatusCode);

        Assert.Equal(HttpStatusCode.Conflict,
            (await bob.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"))).StatusCode);

        // the owner's user row disappears (account deletion / going offline left the feed behind):
        // the feed becomes claimable, not a 409 forever
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var owner = await db.Users.FirstAsync(u => u.Sub == aliceSub);
            db.Users.Remove(owner);
            await db.SaveChangesAsync();
        }

        Assert.Equal(HttpStatusCode.OK,
            (await bob.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"))).StatusCode);
        var feeds = await bob.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds");
        Assert.Contains(feeds!, f => f.FeedSpaceId == feed);
        var push = await bob.PostAsJsonAsync($"/sync/{feed}/push", new PushRequest("dev1", [Op(feed)]));
        Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task A_co_owner_registering_the_feed_is_answered_as_its_owner_while_a_stranger_still_conflicts()
    {
        var feed = FeedId();
        var aliceSub = $"alice_{Guid.NewGuid():N}";
        var bobSub = $"bob_{Guid.NewGuid():N}";
        var alice = ClientFor(aliceSub);
        var bob = ClientFor(bobSub);
        var mallory = ClientFor($"mallory_{Guid.NewGuid():N}");
        var request = new RegisterFeedRequest(feed, "NL12MOCK0000000103");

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

        Assert.Equal(HttpStatusCode.Conflict, (await mallory.PostAsJsonAsync("/feeds", request)).StatusCode);
        var aliceId = await UserIdAsync(aliceSub);
        using var verify = _factory.Services.CreateScope();
        Assert.Equal(aliceId, (await verify.ServiceProvider.GetRequiredService<AppDbContext>().FeedSpaces.SingleAsync(f => f.Id == feed)).OwnerUserId);
    }

    [Fact]
    public async Task Attachment_derives_member_read_access_and_discovery()
    {
        var feed = FeedId();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var owner = $"owner_{Guid.NewGuid():N}";
        var member = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(owner);
        var bob = ClientFor(member);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"));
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
        var feed = FeedId();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor($"owner_{Guid.NewGuid():N}");
        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"));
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
        var feed = FeedId();
        var first = $"space_{Guid.NewGuid():N}";
        var second = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor($"owner_{Guid.NewGuid():N}");
        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL02INGB0123456780"));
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
        var feed = FeedId();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var memberSub = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var bob = ClientFor(memberSub);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"));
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
        var feed = FeedId();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var memberSub = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var bob = ClientFor(memberSub);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"));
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
        var feed = FeedId();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var ownerSub = $"owner_{Guid.NewGuid():N}";
        var memberSub = $"member_{Guid.NewGuid():N}";
        var alice = ClientFor(ownerSub);
        var bob = ClientFor(memberSub);

        await alice.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feed, "NL69INGB0123456789"));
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

    private async Task AddMemberAsync(string spaceId, string sub)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var user = await db.Users.FirstOrDefaultAsync(u => u.Sub == sub);
        if (user is null)
        {
            user = new User { Id = Guid.NewGuid(), Sub = sub };
            db.Users.Add(user);
        }
        db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = user.Id, Role = SpaceRoles.Contributor });
        await db.SaveChangesAsync();
    }

    private async Task<Guid> UserIdAsync(string sub)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return (await db.Users.FirstAsync(u => u.Sub == sub)).Id;
    }
}

public class FeedsApiFactory : WebApplicationFactory<Program>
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
            services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(_databaseName));
        });
    }
}
