using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Data;
using Munni.Api.Push;
using Munni.Api.Social;
using Xunit;

namespace Munni.Api.Tests;

public class PushTests : IClassFixture<SyncApiFactory>
{
    private readonly SyncApiFactory _factory;

    public PushTests(SyncApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    [Fact]
    public async Task Subscribe_upserts_by_endpoint_and_unsubscribe_removes()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var client = ClientFor($"push-{suffix}");
        var endpoint = $"https://fcm.googleapis.com/fcm/send/{suffix}";

        var create = await client.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest(endpoint, "p256", "auth1"));
        Assert.True(create.IsSuccessStatusCode);
        await client.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest(endpoint, "p256-rotated", "auth2"));

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var row = Assert.Single(await db.PushSubscriptions.Where(s => s.Endpoint == endpoint).ToListAsync());
            Assert.Equal("p256-rotated", row.P256dh);
        }

        Assert.True((await client.DeleteAsync($"/me/push-subscriptions?endpoint={Uri.EscapeDataString(endpoint)}")).IsSuccessStatusCode);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            Assert.Empty(await db.PushSubscriptions.Where(s => s.Endpoint == endpoint).ToListAsync());
        }
    }

    [Fact]
    public async Task Subscribe_rejects_non_https_endpoints()
    {
        var client = ClientFor($"push-bad-{Guid.NewGuid():N}");
        var response = await client.PostAsJsonAsync("/me/push-subscriptions",
            new SubscribeRequest("http://insecure.example/x", "p", "a"));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Native_fcm_subscriptions_store_the_device_token_without_keys()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var client = ClientFor($"push-fcm-{suffix}");
        var token = $"fcm-device-token-{suffix}";

        var create = await client.PostAsJsonAsync("/me/push-subscriptions",
            new SubscribeRequest(token, Kind: "fcm"));
        Assert.True(create.IsSuccessStatusCode);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var row = Assert.Single(await db.PushSubscriptions.Where(s => s.Endpoint == token).ToListAsync());
        Assert.Equal("fcm", row.Kind);
        Assert.Null(row.P256dh);

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/me/push-subscriptions",
            new SubscribeRequest("https://fcm.googleapis.com/fcm/send/nokeys"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/me/push-subscriptions",
            new SubscribeRequest(token, Kind: "carrier-pigeon"))).StatusCode);
    }

    [Fact]
    public async Task Routing_sender_picks_the_transport_by_kind_and_tolerates_missing_ones()
    {
        var web = new FakeSender();
        var fcm = new FakeSender();
        var router = new RoutingPushSender(web, fcm);
        var webRow = new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = Guid.NewGuid(), Endpoint = "https://fcm.googleapis.com/fcm/send/w", P256dh = "k", Auth = "a" };
        var fcmRow = new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = Guid.NewGuid(), Kind = "fcm", Endpoint = "tok-1" };

        Assert.True(await router.SendAsync(webRow, "{}", CancellationToken.None));
        Assert.True(await router.SendAsync(fcmRow, "{}", CancellationToken.None));
        Assert.Equal(webRow.UserId, Assert.Single(web.Sent).UserId);
        Assert.Equal(fcmRow.UserId, Assert.Single(fcm.Sent).UserId);

        var partial = new RoutingPushSender(web, null);
        Assert.True(await partial.SendAsync(fcmRow, "{}", CancellationToken.None));
        Assert.Single(fcm.Sent);
    }

    [Fact]
    public async Task Test_push_reaches_every_device_of_the_caller_and_reports_the_count()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var sender = new FakeSender();
        using var factory = _factory.WithWebHostBuilder(b =>
            b.ConfigureServices(s => s.AddSingleton<IPushSender>(sender)));
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", $"push-test-{suffix}");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");

        var none = await client.PostAsync("/me/push-subscriptions/test", null);
        Assert.True(none.IsSuccessStatusCode);
        Assert.Equal(0, (await none.Content.ReadFromJsonAsync<TestResult>())!.Sent);

        await client.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"https://fcm.googleapis.com/fcm/send/t-{suffix}", "p", "a", Lang: "nl"));
        await client.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"fcm-{suffix}", Kind: "fcm"));
        var both = await client.PostAsync("/me/push-subscriptions/test", null);
        Assert.Equal(2, (await both.Content.ReadFromJsonAsync<TestResult>())!.Sent);
        Assert.Equal(2, sender.Sent.Count);
        Assert.All(sender.Sent, s => Assert.Contains("\"type\":\"test\"", s.Payload));
        foreach (var lang in new[] { "en", "nl", "tr" })
            Assert.NotNull(FcmTexts.Build(JsonDocument.Parse("{\"type\":\"test\"}").RootElement, lang));
    }

    private sealed record TestResult(int Sent);

    private sealed class FakeSender : IPushSender
    {
        public List<(Guid UserId, string Payload, string Endpoint)> Sent { get; } = [];
        public HashSet<string> DeadEndpoints { get; } = [];

        public Task<bool> SendAsync(PushSubscriptionRow subscription, string payload, CancellationToken ct)
        {
            if (DeadEndpoints.Contains(subscription.Endpoint)) return Task.FromResult(false);
            Sent.Add((subscription.UserId, payload, subscription.Endpoint));
            return Task.FromResult(true);
        }
    }

    [Fact]
    public async Task A_web_push_endpoint_is_taken_only_from_a_browsers_push_service()
    {
        string[] refused =
        [
            "https://127.0.0.1:8443/x", "https://169.254.169.254/latest/meta-data", "https://postgres:5432/x", "https://[::1]/x",
            "https://push.example.test/x", "https://fcm.googleapis.com.attacker.example.test/x", "https://notfcm.googleapis.com/x",
            "https://fcm.googleapis.com:8443/fcm/send/x",
        ];
        string[] taken =
        [
            "https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x",
            "https://wns2-am3p.notify.windows.com/w/?token=x", "https://web.push.apple.com/x",
        ];
        var client = ClientFor($"push-host-{Guid.NewGuid():N}");

        foreach (var endpoint in refused)
        {
            var response = await client.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest(endpoint, "p", "a"));
            Assert.True(response.StatusCode == HttpStatusCode.BadRequest, endpoint);
        }
        foreach (var endpoint in taken)
        {
            var response = await client.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"{endpoint}-{Guid.NewGuid():N}", "p", "a"));
            Assert.True(response.IsSuccessStatusCode, endpoint);
        }
    }

    [Fact]
    public async Task A_stored_row_naming_another_host_is_never_sent_to_and_is_dropped()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var user = new User { Id = Guid.NewGuid(), Sub = $"foreign-{suffix}" };
        db.Users.Add(user);
        var foreign = $"https://169.254.169.254/{suffix}";
        db.PushSubscriptions.AddRange(
            new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = user.Id, Endpoint = foreign, P256dh = "k", Auth = "a" },
            new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = user.Id, Endpoint = $"https://fcm.googleapis.com/fcm/send/{suffix}", P256dh = "k", Auth = "a" },
            new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = user.Id, Kind = "fcm", Endpoint = $"fcm-token-{suffix}" });
        await db.SaveChangesAsync();

        var sender = new FakeSender();
        var tried = await new PushNotifier(db, sender, NullLogger<PushNotifier>.Instance).NotifyTestAsync(user.Id, null, CancellationToken.None);

        Assert.Equal(2, tried);
        Assert.Equal(2, sender.Sent.Count);
        Assert.DoesNotContain(sender.Sent, s => s.Endpoint == foreign);
        Assert.False(await db.PushSubscriptions.AnyAsync(s => s.Endpoint == foreign));
    }

    [Fact]
    public async Task Social_events_notify_the_affected_user()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var sender = new FakeSender();
        using var factory = _factory.WithWebHostBuilder(b =>
            b.ConfigureServices(s => s.AddSingleton<IPushSender>(sender)));

        HttpClient ClientOf(string sub)
        {
            var client = factory.CreateClient();
            client.DefaultRequestHeaders.Add("X-User-Sub", sub);
            client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
            return client;
        }
        var alice = ClientOf($"soc-a-{suffix}");
        var bob = ClientOf($"soc-b-{suffix}");
        await alice.PutAsJsonAsync("/me", new UpdateMeRequest("Alice"));
        await bob.PutAsJsonAsync("/me", new UpdateMeRequest("Bob"));
        var aliceId = (await alice.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        var bobId = (await bob.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        await alice.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"https://fcm.googleapis.com/fcm/send/{suffix}/alice", "p", "a"));
        await bob.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"https://fcm.googleapis.com/fcm/send/{suffix}/bob", "p", "a"));

        Assert.True((await alice.PostAsJsonAsync("/friends/requests", new SendFriendRequest(bobId))).IsSuccessStatusCode);
        var sent = Assert.Single(sender.Sent);
        Assert.Equal(bobId, sent.UserId);
        Assert.Contains("\"type\":\"friend-request\"", sent.Payload);
        Assert.Contains("Alice", sent.Payload);

        var friends = await bob.GetFromJsonAsync<FriendsResponse>("/friends");
        var requestId = Assert.Single(friends!.ReceivedPending).Id;
        Assert.True((await bob.PostAsync($"/friends/requests/{requestId}/accept", null)).IsSuccessStatusCode);
        Assert.Contains(sender.Sent, s => s.UserId == aliceId && s.Payload.Contains("\"type\":\"friend-accept\"") && s.Payload.Contains("Bob"));

        var spaceId = $"space_soc_{suffix}";
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.Spaces.Add(new Space { Id = spaceId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = aliceId, Role = SpaceRoles.Owner });
            await db.SaveChangesAsync();
        }
        Assert.True((await alice.PostAsJsonAsync($"/spaces/{spaceId}/invites",
            new SendSpaceInvite(bobId, "contributor", "Push Space"))).IsSuccessStatusCode);
        Assert.Contains(sender.Sent, s => s.UserId == bobId && s.Payload.Contains("\"type\":\"space-invite\"") && s.Payload.Contains("Push Space"));
        var outgoing = await alice.GetFromJsonAsync<List<OutgoingInviteDto>>($"/spaces/{spaceId}/invites");
        Assert.Equal(bobId, Assert.Single(outgoing!).ToUserId);

        var invites = await bob.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites");
        var inviteId = Assert.Single(invites!).Id;
        Assert.True((await bob.PostAsync($"/spaces/invites/{inviteId}/accept", null)).IsSuccessStatusCode);
        Assert.Contains(sender.Sent, s => s.UserId == aliceId && s.Payload.Contains("\"type\":\"space-join\"") && s.Payload.Contains("Bob"));
        Assert.Empty((await alice.GetFromJsonAsync<List<OutgoingInviteDto>>($"/spaces/{spaceId}/invites"))!);
    }

    [Fact]
    public async Task Member_removal_and_role_change_notify_the_affected_member()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var sender = new FakeSender();
        using var factory = _factory.WithWebHostBuilder(b =>
            b.ConfigureServices(s => s.AddSingleton<IPushSender>(sender)));

        HttpClient ClientOf(string sub)
        {
            var client = factory.CreateClient();
            client.DefaultRequestHeaders.Add("X-User-Sub", sub);
            client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
            return client;
        }
        var alice = ClientOf($"mem-a-{suffix}");
        var bob = ClientOf($"mem-b-{suffix}");
        await alice.PutAsJsonAsync("/me", new UpdateMeRequest("Alice"));
        await bob.PutAsJsonAsync("/me", new UpdateMeRequest("Bob"));
        var aliceId = (await alice.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        var bobId = (await bob.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        await bob.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"https://fcm.googleapis.com/fcm/send/{suffix}/bobm", "p", "a"));

        var spaceId = $"space_mem_{suffix}";
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.Spaces.Add(new Space { Id = spaceId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = aliceId, Role = SpaceRoles.Owner });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = bobId, Role = SpaceRoles.Contributor });
            await db.SaveChangesAsync();
        }

        Assert.True((await alice.PutAsJsonAsync($"/spaces/{spaceId}/members/{bobId}/role",
            new ChangeRoleRequest("reader", "Mem Space"))).IsSuccessStatusCode);
        Assert.Contains(sender.Sent, s => s.UserId == bobId
            && s.Payload.Contains("\"type\":\"member-role\"")
            && s.Payload.Contains("\"role\":\"reader\"")
            && s.Payload.Contains("Mem Space"));

        Assert.True((await alice.DeleteAsync($"/spaces/{spaceId}/members/{bobId}?spaceName=Mem%20Space")).IsSuccessStatusCode);
        Assert.Contains(sender.Sent, s => s.UserId == bobId
            && s.Payload.Contains("\"type\":\"member-removed\"")
            && s.Payload.Contains("Alice")
            && s.Payload.Contains("Mem Space"));

        // a self-leave stays silent (leaveSpace goes through the same endpoint)
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = bobId, Role = SpaceRoles.Contributor });
            await db.SaveChangesAsync();
        }
        var removedBefore = sender.Sent.Count(s => s.Payload.Contains("\"type\":\"member-removed\""));
        Assert.True((await bob.DeleteAsync($"/spaces/{spaceId}/members/{bobId}")).IsSuccessStatusCode);
        Assert.Equal(removedBefore, sender.Sent.Count(s => s.Payload.Contains("\"type\":\"member-removed\"")));
    }

    [Fact]
    public async Task Remove_friend_declines_pending_requests_and_is_idempotent()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"rm-a-{suffix}");
        var bob = ClientFor($"rm-b-{suffix}");
        var aliceId = (await alice.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        var bobId = (await bob.GetFromJsonAsync<MeResponse>("/me"))!.UserId;

        Assert.True((await alice.PostAsJsonAsync("/friends/requests", new SendFriendRequest(bobId))).IsSuccessStatusCode);
        Assert.True((await bob.DeleteAsync($"/friends/{aliceId}")).IsSuccessStatusCode);
        var friends = await alice.GetFromJsonAsync<FriendsResponse>("/friends");
        Assert.Empty(friends!.SentPending);
        Assert.Empty(friends.Friends);
        Assert.True((await bob.DeleteAsync($"/friends/{aliceId}")).IsSuccessStatusCode);
    }

    [Fact]
    public async Task Declined_space_invites_disappear_without_membership()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"dec-a-{suffix}");
        var bob = ClientFor($"dec-b-{suffix}");
        var aliceId = (await alice.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        var bobId = (await bob.GetFromJsonAsync<MeResponse>("/me"))!.UserId;

        var spaceId = $"space_dec_{suffix}";
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var (a, b) = aliceId < bobId ? (aliceId, bobId) : (bobId, aliceId);
            db.Friendships.Add(new Friendship { Id = Guid.NewGuid(), UserAId = a, UserBId = b, RequestedBy = aliceId, Status = "accepted" });
            db.Spaces.Add(new Space { Id = spaceId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = aliceId, Role = SpaceRoles.Owner });
            await db.SaveChangesAsync();
        }
        Assert.True((await alice.PostAsJsonAsync($"/spaces/{spaceId}/invites",
            new SendSpaceInvite(bobId, "contributor", "Dec Space"))).IsSuccessStatusCode);
        var invite = Assert.Single((await bob.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites"))!);

        Assert.True((await bob.PostAsync($"/spaces/invites/{invite.Id}/decline", null)).IsSuccessStatusCode);
        Assert.Empty((await bob.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites"))!);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            Assert.False(await db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == bobId));
        }
    }

    [Fact]
    public async Task Pending_invite_can_be_revoked_by_an_owner_only()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"rev-a-{suffix}");
        var bob = ClientFor($"rev-b-{suffix}");
        var aliceId = (await alice.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        var bobId = (await bob.GetFromJsonAsync<MeResponse>("/me"))!.UserId;

        var spaceId = $"space_rev_{suffix}";
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var (a, b) = aliceId < bobId ? (aliceId, bobId) : (bobId, aliceId);
            db.Friendships.Add(new Friendship { Id = Guid.NewGuid(), UserAId = a, UserBId = b, RequestedBy = aliceId, Status = "accepted" });
            db.Spaces.Add(new Space { Id = spaceId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = aliceId, Role = SpaceRoles.Owner });
            await db.SaveChangesAsync();
        }
        Assert.True((await alice.PostAsJsonAsync($"/spaces/{spaceId}/invites",
            new SendSpaceInvite(bobId, "contributor", "Rev Space"))).IsSuccessStatusCode);
        var inviteId = Assert.Single((await alice.GetFromJsonAsync<List<OutgoingInviteDto>>($"/spaces/{spaceId}/invites"))!).Id;

        Assert.Equal(HttpStatusCode.Forbidden, (await bob.DeleteAsync($"/spaces/invites/{inviteId}")).StatusCode);
        Assert.True((await alice.DeleteAsync($"/spaces/invites/{inviteId}")).IsSuccessStatusCode);
        Assert.Empty((await alice.GetFromJsonAsync<List<OutgoingInviteDto>>($"/spaces/{spaceId}/invites"))!);
        Assert.Empty((await bob.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites"))!);
    }

    [Fact]
    public async Task Notifier_sends_to_all_members_and_prunes_dead_subscriptions()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var spaceId = $"space_push_{suffix}";
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        var userA = new User { Id = Guid.NewGuid(), Sub = $"pa-{suffix}" };
        var userB = new User { Id = Guid.NewGuid(), Sub = $"pb-{suffix}" };
        db.Users.AddRange(userA, userB);
        db.Spaces.Add(new Space { Id = spaceId });
        db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = userA.Id, Role = SpaceRoles.Owner });
        db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = userB.Id, Role = SpaceRoles.Reader });
        db.PushSubscriptions.Add(new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = userA.Id, Endpoint = $"https://fcm.googleapis.com/fcm/send/{suffix}/a", P256dh = "k", Auth = "a" });
        db.PushSubscriptions.Add(new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = userB.Id, Endpoint = $"https://fcm.googleapis.com/fcm/send/{suffix}/b-dead", P256dh = "k", Auth = "a" });
        await db.SaveChangesAsync();

        var sender = new FakeSender();
        sender.DeadEndpoints.Add($"https://fcm.googleapis.com/fcm/send/{suffix}/b-dead");
        await new PushNotifier(db, sender, NullLogger<PushNotifier>.Instance)
            .NotifyNewTransactionsAsync(spaceId, 3, CancellationToken.None);

        var sent = Assert.Single(sender.Sent);
        Assert.Equal(userA.Id, sent.UserId);
        Assert.Contains("\"count\":3", sent.Payload);
        Assert.Contains(spaceId, sent.Payload);
        Assert.Empty(await db.PushSubscriptions.Where(s => s.UserId == userB.Id).ToListAsync());
    }

    // #610: a deleted space keeps its members and accounts on the server and its row states no name,
    // so its pushes arrived untitled
    [Fact]
    public async Task Nobody_is_told_about_new_transactions_in_a_space_that_was_deleted()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var spaceId = $"space_gone_{suffix}";
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var owner = new User { Id = Guid.NewGuid(), Sub = $"gone-{suffix}" };
        db.Users.Add(owner);
        db.Spaces.Add(new Space { Id = spaceId });
        db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = owner.Id, Role = SpaceRoles.Owner });
        db.EntityRows.Add(new EntityRow { SpaceId = spaceId, Entity = "space", EntityId = spaceId, Deleted = true, DataJson = """{"name":"Old household"}""", FieldVersionsJson = "{}" });
        db.PushSubscriptions.Add(new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = owner.Id, Endpoint = $"https://fcm.googleapis.com/fcm/send/{suffix}/gone", P256dh = "k", Auth = "a" });
        await db.SaveChangesAsync();

        var sender = new FakeSender();
        await new PushNotifier(db, sender, NullLogger<PushNotifier>.Instance).NotifyNewTransactionsAsync(spaceId, 3, CancellationToken.None);

        Assert.Empty(sender.Sent);
    }

    private static HttpClient ClientIn(WebApplicationFactory<Program> factory, string sub)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private sealed record OffList(List<string> Off);
    private sealed record ClearedMoment(DateTimeOffset? ClearedAt, Dictionary<string, DateTimeOffset>? Scopes = null);

    [Fact]
    public async Task Each_member_chooses_a_spaces_notifications_and_the_new_transactions_push_names_the_space()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var sender = new FakeSender();
        using var factory = _factory.WithWebHostBuilder(b => b.ConfigureServices(s => s.AddSingleton<IPushSender>(sender)));
        var alice = ClientIn(factory, $"sn-a-{suffix}");
        var bob = ClientIn(factory, $"sn-b-{suffix}");
        var aliceId = (await alice.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        var bobId = (await bob.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        await alice.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"https://fcm.googleapis.com/fcm/send/{suffix}/alice", "p", "a"));
        await bob.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"https://fcm.googleapis.com/fcm/send/{suffix}/bob", "p", "a"));

        var spaceId = $"space_sn_{suffix}";
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.Spaces.Add(new Space { Id = spaceId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = aliceId, Role = SpaceRoles.Owner });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = bobId, Role = SpaceRoles.Reader });
            db.EntityRows.Add(new EntityRow { SpaceId = spaceId, Entity = "space", EntityId = spaceId, DataJson = """{"name":"Household"}""", FieldVersionsJson = "{}" });
            await db.SaveChangesAsync();
        }

        // on unless switched off — and a reader may switch it too: it is their own choice, not the space's data
        Assert.Empty((await bob.GetFromJsonAsync<OffList>("/me/space-notifications"))!.Off);
        Assert.True((await bob.PutAsJsonAsync($"/me/space-notifications/{spaceId}", new SpaceNotifyRequest(false))).IsSuccessStatusCode);
        Assert.Equal(spaceId, Assert.Single((await bob.GetFromJsonAsync<OffList>("/me/space-notifications"))!.Off));
        Assert.Empty((await alice.GetFromJsonAsync<OffList>("/me/space-notifications"))!.Off);

        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await new PushNotifier(db, sender, NullLogger<PushNotifier>.Instance).NotifyNewTransactionsAsync(spaceId, 2, CancellationToken.None);
        }
        var sent = Assert.Single(sender.Sent);
        Assert.Equal(aliceId, sent.UserId);
        Assert.Contains("\"spaceName\":\"Household\"", sent.Payload);

        Assert.True((await bob.PutAsJsonAsync($"/me/space-notifications/{spaceId}", new SpaceNotifyRequest(true))).IsSuccessStatusCode);
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await new PushNotifier(db, sender, NullLogger<PushNotifier>.Instance).NotifyNewTransactionsAsync(spaceId, 1, CancellationToken.None);
        }
        Assert.Contains(sender.Sent, s => s.UserId == bobId);

        Assert.Equal(HttpStatusCode.NotFound, (await bob.PutAsJsonAsync($"/me/space-notifications/space_other_{suffix}", new SpaceNotifyRequest(false))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await bob.PutAsJsonAsync("/me/space-notifications/bad%20id", new SpaceNotifyRequest(false))).StatusCode);
    }

    [Fact]
    public async Task A_join_or_a_role_change_stays_quiet_for_a_member_who_switched_the_space_off()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var spaceId = $"space_jr_{suffix}";
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var owner = new User { Id = Guid.NewGuid(), Sub = $"jr-o-{suffix}" };
        var quiet = new User { Id = Guid.NewGuid(), Sub = $"jr-q-{suffix}" };
        db.Users.AddRange(owner, quiet);
        db.Spaces.Add(new Space { Id = spaceId });
        db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = owner.Id, Role = SpaceRoles.Owner });
        db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = quiet.Id, Role = SpaceRoles.Contributor, Notify = false });
        db.PushSubscriptions.Add(new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = owner.Id, Endpoint = $"https://fcm.googleapis.com/fcm/send/{suffix}/o", P256dh = "k", Auth = "a" });
        db.PushSubscriptions.Add(new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = quiet.Id, Endpoint = $"https://fcm.googleapis.com/fcm/send/{suffix}/q", P256dh = "k", Auth = "a" });
        await db.SaveChangesAsync();

        var sender = new FakeSender();
        var notifier = new PushNotifier(db, sender, NullLogger<PushNotifier>.Instance);
        await notifier.NotifySpaceJoinAsync(quiet.Id, "Bob", spaceId, "Jr Space", CancellationToken.None);
        await notifier.NotifyMemberRoleChangedAsync(quiet.Id, spaceId, "Jr Space", "reader", CancellationToken.None);
        Assert.Empty(sender.Sent);

        await notifier.NotifySpaceJoinAsync(owner.Id, "Bob", spaceId, "Jr Space", CancellationToken.None);
        await notifier.NotifyMemberRoleChangedAsync(owner.Id, spaceId, "Jr Space", "contributor", CancellationToken.None);
        Assert.Equal(2, sender.Sent.Count);
        Assert.All(sender.Sent, s => Assert.Contains($"\"spaceId\":\"{spaceId}\"", s.Payload));

        // a removal still reaches them: the choice left with the membership
        await notifier.NotifyMemberRemovedAsync(quiet.Id, "Jr Space", "Alice", CancellationToken.None);
        Assert.Contains(sender.Sent, s => s.UserId == quiet.Id && s.Payload.Contains("\"type\":\"member-removed\""));
    }

    [Fact]
    public async Task A_test_push_sent_from_a_space_names_it_and_only_ones_own_space()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var sender = new FakeSender();
        using var factory = _factory.WithWebHostBuilder(b => b.ConfigureServices(s => s.AddSingleton<IPushSender>(sender)));
        var client = ClientIn(factory, $"tp-{suffix}");
        var me = (await client.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        await client.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"https://fcm.googleapis.com/fcm/send/{suffix}/tp", "p", "a"));
        var spaceId = $"space_tp_{suffix}";
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.Spaces.Add(new Space { Id = spaceId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = me, Role = SpaceRoles.Owner });
            db.EntityRows.Add(new EntityRow { SpaceId = spaceId, Entity = "space", EntityId = spaceId, DataJson = """{"name":"Trip"}""", FieldVersionsJson = "{}" });
            await db.SaveChangesAsync();
        }

        Assert.True((await client.PostAsync($"/me/push-subscriptions/test?spaceId={spaceId}", null)).IsSuccessStatusCode);
        Assert.Contains("\"spaceName\":\"Trip\"", Assert.Single(sender.Sent).Payload);

        Assert.True((await client.PostAsync($"/me/push-subscriptions/test?spaceId=space_x_{suffix}", null)).IsSuccessStatusCode);
        Assert.DoesNotContain("space_x_", sender.Sent[1].Payload);
    }

    [Fact]
    public async Task Clearing_notifications_moves_one_moment_forward_never_back_and_never_past_the_server_clock()
    {
        var client = ClientFor($"clr-{Guid.NewGuid():N}");
        Assert.Null((await client.GetFromJsonAsync<ClearedMoment>("/me/notifications/cleared"))!.ClearedAt);

        var first = DateTimeOffset.UtcNow.AddMinutes(-10);
        var put = await client.PutAsJsonAsync("/me/notifications/cleared", new NotificationsClearedRequest(first));
        Assert.Equal(first, (await put.Content.ReadFromJsonAsync<ClearedMoment>())!.ClearedAt);

        await client.PutAsJsonAsync("/me/notifications/cleared", new NotificationsClearedRequest(first.AddMinutes(-5)));
        Assert.Equal(first, (await client.GetFromJsonAsync<ClearedMoment>("/me/notifications/cleared"))!.ClearedAt);

        await client.PutAsJsonAsync("/me/notifications/cleared", new NotificationsClearedRequest(DateTimeOffset.UtcNow.AddDays(2)));
        var held = (await client.GetFromJsonAsync<ClearedMoment>("/me/notifications/cleared"))!.ClearedAt!.Value;
        Assert.True(held <= DateTimeOffset.UtcNow && held > first);
    }

    [Fact]
    public async Task Clearing_a_part_of_the_list_moves_that_part_only()
    {
        var client = ClientFor($"clr-{Guid.NewGuid():N}");
        var at = DateTimeOffset.UtcNow.AddMinutes(-10);

        var put = await client.PutAsJsonAsync("/me/notifications/cleared", new NotificationsClearedRequest(at, ["general", "space_a"]));
        var held = (await put.Content.ReadFromJsonAsync<ClearedMoment>())!;
        // #614: a space the bell did not show keeps its rows, so the whole-list moment stays where it was
        Assert.Null(held.ClearedAt);
        Assert.Equal(at, held.Scopes!["general"]);
        Assert.Equal(at, held.Scopes["space_a"]);

        await client.PutAsJsonAsync("/me/notifications/cleared", new NotificationsClearedRequest(at.AddMinutes(-5), ["space_a"]));
        await client.PutAsJsonAsync("/me/notifications/cleared", new NotificationsClearedRequest(at.AddMinutes(5), ["space_b"]));
        var read = (await client.GetFromJsonAsync<ClearedMoment>("/me/notifications/cleared"))!;
        Assert.Equal(at, read.Scopes!["space_a"]);
        Assert.Equal(at.AddMinutes(5), read.Scopes["space_b"]);
        Assert.False(read.Scopes.ContainsKey("space_c"));
    }

    [Theory]
    [InlineData("")]
    [InlineData("a b")]
    [InlineData("<script>")]
    public async Task A_scope_that_is_not_a_name_is_refused(string scope)
    {
        var client = ClientFor($"clr-{Guid.NewGuid():N}");

        var put = await client.PutAsJsonAsync("/me/notifications/cleared", new NotificationsClearedRequest(DateTimeOffset.UtcNow, [scope]));

        Assert.Equal(System.Net.HttpStatusCode.BadRequest, put.StatusCode);
    }

    [Fact]
    public async Task A_cleared_moment_given_in_another_time_zone_is_kept_as_the_same_instant_in_utc()
    {
        var client = ClientFor($"clr-{Guid.NewGuid():N}");
        var local = DateTimeOffset.UtcNow.AddMinutes(-10).ToOffset(TimeSpan.FromHours(2));

        var put = await client.PutAsJsonAsync("/me/notifications/cleared", new NotificationsClearedRequest(local));

        // postgres takes a timestamptz at offset zero only: another offset must not reach it
        var kept = (await put.Content.ReadFromJsonAsync<ClearedMoment>())!.ClearedAt!.Value;
        Assert.Equal(local, kept);
        Assert.Equal(TimeSpan.Zero, kept.Offset);
    }
}
