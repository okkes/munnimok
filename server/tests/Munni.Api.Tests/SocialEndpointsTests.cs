using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

public class SocialEndpointsTests : IClassFixture<SyncApiFactory>
{
    private readonly SyncApiFactory _factory;

    public SocialEndpointsTests(SyncApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private static async Task<Guid> UserIdOf(HttpClient client)
    {
        var me = await client.GetFromJsonAsync<MeResponse>("/me");
        return me!.UserId;
    }

    [Fact]
    public async Task Geo_answers_null_country_for_local_or_unknown_addresses()
    {
        // TestServer has no remote IP → the lookup must fail OPEN to null
        var client = ClientFor($"geo-{Guid.NewGuid():N}");
        var res = await client.GetFromJsonAsync<JsonElement>("/geo");
        Assert.Equal(JsonValueKind.Null, res.GetProperty("country").ValueKind);
    }

    [Fact]
    public async Task Geo_resolves_public_addresses_and_caches_per_ip()
    {
        var ip = $"203.0.113.{Random.Shared.Next(1, 250)}";
        var client = ThroughProxy($"geo2-{Guid.NewGuid():N}", ip);

        var res = await client.GetFromJsonAsync<JsonElement>("/geo");
        Assert.Equal("NL", res.GetProperty("country").GetString());

        var before = FakeGeoLookupHandler.Calls;
        var cached = await client.GetFromJsonAsync<JsonElement>("/geo");
        Assert.Equal("NL", cached.GetProperty("country").GetString());
        Assert.Equal(before, FakeGeoLookupHandler.Calls);
    }

    // the header used to be read by the endpoint itself, first entry first: the caller's own word picked the lookup
    [Fact]
    public async Task Geo_looks_up_only_the_address_the_proxy_saw_written_the_canonical_way()
    {
        var junk = ThroughProxy($"geo3-{Guid.NewGuid():N}", "tracker.example.test/x?y=");
        Assert.Equal(JsonValueKind.Null, (await junk.GetFromJsonAsync<JsonElement>("/geo")).GetProperty("country").ValueKind);
        Assert.DoesNotContain(FakeGeoLookupHandler.Asked, uri => uri.AbsoluteUri.Contains("tracker"));

        var group = Random.Shared.Next(1, 0xffff);
        var forged = $"192.0.2.{Random.Shared.Next(1, 250)}";
        var spelled = ThroughProxy($"geo4-{Guid.NewGuid():N}", $"{forged}, 2001:0DB8:0000:0000:0000:0000:{group:X4}:0001");
        Assert.Equal("NL", (await spelled.GetFromJsonAsync<JsonElement>("/geo")).GetProperty("country").GetString());
        Assert.Contains(FakeGeoLookupHandler.Asked, uri => uri.AbsolutePath == $"/2001:db8::{group:x}:1");
        Assert.DoesNotContain(FakeGeoLookupHandler.Asked, uri => uri.AbsolutePath == $"/{forged}");

        // from a peer that is not the proxy, the header is ignored and a private peer is asked about nowhere
        var direct = ClientFor($"geo5-{Guid.NewGuid():N}");
        direct.DefaultRequestHeaders.Add(PeerAddress.Header, "172.18.0.1");
        direct.DefaultRequestHeaders.Add("X-Forwarded-For", forged);
        Assert.Equal(JsonValueKind.Null, (await direct.GetFromJsonAsync<JsonElement>("/geo")).GetProperty("country").ValueKind);
        Assert.DoesNotContain(FakeGeoLookupHandler.Asked, uri => uri.AbsolutePath == "/172.18.0.1" || uri.AbsolutePath == $"/{forged}");
    }

    private HttpClient ThroughProxy(string sub, string forwardedFor)
    {
        var client = ClientFor(sub);
        client.DefaultRequestHeaders.Add(PeerAddress.Header, RateLimitedApiFactory.Proxy);
        client.DefaultRequestHeaders.Add("X-Forwarded-For", forwardedFor);
        return client;
    }

    [Fact]
    public async Task A_profile_picture_is_a_photo_the_app_made_or_a_preset_never_an_address()
    {
        var client = ClientFor($"pic-{Guid.NewGuid():N}");

        foreach (var outside in new[]
                 {
                     "https://tracker.example.test/p.png", "//tracker.example.test/p.png", "data:image/svg+xml;base64,PHN2Zy8+",
                     "cat|url(https://tracker.example.test/p)", "cat|#E67E22/*", "javascript:alert(1)",
                 })
        {
            Assert.True((await client.PutAsJsonAsync("/me", new UpdateMeRequest("Pic", outside))).StatusCode == HttpStatusCode.BadRequest, outside);
        }
        foreach (var made in new[] { "data:image/jpeg;base64,/9j/4AAQ", "data:image/png;base64,iVBORw0KGgo=", "data:image/webp;base64,UklGRg==", "cat|#E67E22", "account-outline|#08372b" })
        {
            Assert.True((await client.PutAsJsonAsync("/me", new UpdateMeRequest("Pic", made))).IsSuccessStatusCode, made);
            Assert.Equal(made, (await client.GetFromJsonAsync<MeResponse>("/me"))!.Picture);
        }
    }

    [Fact]
    public async Task DisplayCurrency_sets_uppercases_and_clears_with_the_empty_sentinel()
    {
        var client = ClientFor($"fx-{Guid.NewGuid():N}");

        await client.PutAsJsonAsync("/me", new UpdateMeRequest("Fx", DisplayCurrency: "try"));
        Assert.Equal("TRY", (await client.GetFromJsonAsync<MeResponse>("/me"))!.DisplayCurrency);

        await client.PutAsJsonAsync("/me", new UpdateMeRequest("Fx"));
        Assert.Equal("TRY", (await client.GetFromJsonAsync<MeResponse>("/me"))!.DisplayCurrency);

        await client.PutAsJsonAsync("/me", new UpdateMeRequest("Fx", DisplayCurrency: ""));
        Assert.Null((await client.GetFromJsonAsync<MeResponse>("/me"))!.DisplayCurrency);

        var bad = await client.PutAsJsonAsync("/me", new UpdateMeRequest("Fx", DisplayCurrency: "EURO"));
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
    }

    [Fact]
    public async Task FullFlow_FriendRequest_SpaceInvite_MembershipAndSync()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"alice-{suffix}");
        var bob = ClientFor($"bob-{suffix}");

        await alice.PutAsJsonAsync("/me", new UpdateMeRequest("Alice"));
        await bob.PutAsJsonAsync("/me", new UpdateMeRequest("Bob"));
        var aliceId = await UserIdOf(alice);
        var bobId = await UserIdOf(bob);

        Assert.True((await alice.PostAsJsonAsync("/friends/requests", new SendFriendRequest(bobId))).IsSuccessStatusCode);
        var bobFriends = await bob.GetFromJsonAsync<FriendsResponse>("/friends");
        var request = Assert.Single(bobFriends!.ReceivedPending);
        Assert.Equal("Alice", request.FromName);

        await bob.PostAsync($"/friends/requests/{request.Id}/accept", null);
        var aliceFriends = await alice.GetFromJsonAsync<FriendsResponse>("/friends");
        Assert.Equal("Bob", Assert.Single(aliceFriends!.Friends).DisplayName);

        var spaceId = $"space_{suffix}";
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devA",
            [new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "space", spaceId,
                new() { ["name"] = JsonSerializer.SerializeToElement("Household") }, "000000100-0000-devA")]));
        Assert.True((await alice.PostAsJsonAsync($"/spaces/{spaceId}/invites",
            new SendSpaceInvite(bobId, "contributor", "Household"))).IsSuccessStatusCode);

        var invites = await bob.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites");
        var invite = Assert.Single(invites!);
        Assert.Equal("Household", invite.SpaceName);
        await bob.PostAsync($"/spaces/invites/{invite.Id}/accept", null);

        var bobSpaces = await bob.GetFromJsonAsync<List<string>>("/me/spaces");
        Assert.Contains(spaceId, bobSpaces!);
        var pull = await bob.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        Assert.Single(pull!.Ops);

        var members = await alice.GetFromJsonAsync<List<MemberDto>>($"/spaces/{spaceId}/members");
        Assert.Equal(2, members!.Count);
        Assert.Equal("owner", members.Single(m => m.UserId == aliceId).Role);

        Assert.Equal(HttpStatusCode.Forbidden,
            (await bob.DeleteAsync($"/spaces/{spaceId}/members/{aliceId}")).StatusCode);
        Assert.True((await alice.DeleteAsync($"/spaces/{spaceId}/members/{bobId}")).IsSuccessStatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await bob.GetAsync($"/sync/{spaceId}/pull?since=0")).StatusCode);
    }

    private async Task SeedSpaceWithOwnerAsync(string spaceId, Guid ownerId, params (Guid UserId, string Role)[] others)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.Spaces.Add(new Space { Id = spaceId });
        db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = ownerId, Role = SpaceRoles.Owner });
        foreach (var (userId, role) in others)
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = userId, Role = role });
        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task FriendRequest_with_space_requires_space_ownership()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"fro-a-{suffix}");
        var bob = ClientFor($"fro-b-{suffix}");
        var aliceId = await UserIdOf(alice);
        var bobId = await UserIdOf(bob);

        var spaceId = $"space_fro_{suffix}";
        var res = await alice.PostAsJsonAsync("/friends/requests",
            new SendFriendRequest(bobId, SpaceId: spaceId, Role: "contributor", SpaceName: "Nope"));
        Assert.Equal(HttpStatusCode.Forbidden, res.StatusCode);

        await SeedSpaceWithOwnerAsync(spaceId, bobId, (aliceId, SpaceRoles.Contributor));
        res = await alice.PostAsJsonAsync("/friends/requests",
            new SendFriendRequest(bobId, SpaceId: spaceId, Role: "contributor", SpaceName: "Nope"));
        Assert.Equal(HttpStatusCode.Forbidden, res.StatusCode);

        var friends = await bob.GetFromJsonAsync<FriendsResponse>("/friends");
        Assert.Empty(friends!.ReceivedPending);
    }

    [Fact]
    public async Task Space_carrying_friend_request_joins_on_accept_with_the_stored_role()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"pig-a-{suffix}");
        var bob = ClientFor($"pig-b-{suffix}");
        await alice.PutAsJsonAsync("/me", new UpdateMeRequest("Alice"));
        await bob.PutAsJsonAsync("/me", new UpdateMeRequest("Bob"));
        var aliceId = await UserIdOf(alice);
        var bobId = await UserIdOf(bob);
        var spaceId = $"space_pig_{suffix}";
        await SeedSpaceWithOwnerAsync(spaceId, aliceId);

        Assert.True((await alice.PostAsJsonAsync("/friends/requests",
            new SendFriendRequest(bobId, SpaceId: spaceId, Role: "reader", SpaceName: "Piggy"))).IsSuccessStatusCode);

        var bobFriends = await bob.GetFromJsonAsync<FriendsResponse>("/friends");
        var request = Assert.Single(bobFriends!.ReceivedPending);
        Assert.Equal("Piggy", request.SpaceName);

        Assert.True((await bob.PostAsync($"/friends/requests/{request.Id}/accept", null)).IsSuccessStatusCode);

        var members = await alice.GetFromJsonAsync<List<MemberDto>>($"/spaces/{spaceId}/members");
        var bobRow = Assert.Single(members!, m => m.UserId == bobId);
        Assert.Equal("reader", bobRow.Role);
        Assert.NotNull(bobRow.JoinedAt);
    }

    [Fact]
    public async Task Plain_friend_request_accept_creates_no_membership()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"pln-a-{suffix}");
        var bob = ClientFor($"pln-b-{suffix}");
        var aliceId = await UserIdOf(alice);
        var bobId = await UserIdOf(bob);
        await SeedSpaceWithOwnerAsync($"space_pln_{suffix}", aliceId);

        Assert.True((await alice.PostAsJsonAsync("/friends/requests", new SendFriendRequest(bobId))).IsSuccessStatusCode);
        var request = Assert.Single((await bob.GetFromJsonAsync<FriendsResponse>("/friends"))!.ReceivedPending);
        Assert.Null(request.SpaceName);
        Assert.True((await bob.PostAsync($"/friends/requests/{request.Id}/accept", null)).IsSuccessStatusCode);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.SpaceMembers.AnyAsync(m => m.UserId == bobId));
    }

    [Fact]
    public async Task InviteRequiresFriendshipAndOwnership()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"alice2-{suffix}");
        var mallory = ClientFor($"mallory2-{suffix}");
        var malloryId = await UserIdOf(mallory);

        var spaceId = $"space2_{suffix}";
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devA",
            [new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "space", spaceId, new(), "000000100-0000-devA")]));

        var response = await alice.PostAsJsonAsync($"/spaces/{spaceId}/invites", new SendSpaceInvite(malloryId, "contributor", null));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);

        Assert.Equal(HttpStatusCode.Forbidden,
            (await mallory.PostAsJsonAsync($"/spaces/{spaceId}/invites", new SendSpaceInvite(malloryId, "contributor", null))).StatusCode);
    }

    private async Task<string?> RoleInAsync(string spaceId, Guid userId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return (await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == userId))?.Role;
    }

    /// <summary>#668: a request is taken up once. Its second yes used to put a removed member back, with the role it carried.</summary>
    [Fact]
    public async Task A_member_who_was_removed_stays_out_when_the_old_request_is_accepted_again()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"rej-a-{suffix}");
        var mallory = ClientFor($"rej-m-{suffix}");
        var aliceId = await UserIdOf(alice);
        var malloryId = await UserIdOf(mallory);
        var spaceId = $"space_rej_{suffix}";
        await SeedSpaceWithOwnerAsync(spaceId, aliceId);

        await alice.PostAsJsonAsync("/friends/requests", new SendFriendRequest(malloryId, SpaceId: spaceId, Role: "owner", SpaceName: "Home"));
        var request = Assert.Single((await mallory.GetFromJsonAsync<FriendsResponse>("/friends"))!.ReceivedPending);
        Assert.True((await mallory.PostAsync($"/friends/requests/{request.Id}/accept", null)).IsSuccessStatusCode);
        Assert.Equal(SpaceRoles.Owner, await RoleInAsync(spaceId, malloryId));

        Assert.True((await alice.DeleteAsync($"/spaces/{spaceId}/members/{malloryId}")).IsSuccessStatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await mallory.GetAsync($"/sync/{spaceId}/pull?since=0")).StatusCode);

        // answered like any repeated tap; what matters is that it opens nothing
        Assert.True((await mallory.PostAsync($"/friends/requests/{request.Id}/accept", null)).IsSuccessStatusCode);

        Assert.Null(await RoleInAsync(spaceId, malloryId));
        Assert.Equal(HttpStatusCode.Forbidden, (await mallory.GetAsync($"/sync/{spaceId}/pull?since=0")).StatusCode);
        // still friends: only the way into the space is spent
        Assert.Contains((await alice.GetFromJsonAsync<FriendsResponse>("/friends"))!.Friends, f => f.UserId == malloryId);
    }

    /// <summary>#668: an invitation is worth what its sender may do when it is taken up. A removed owner's invitations
    /// used to let their invitee in afterwards, as owner.</summary>
    [Theory]
    [InlineData("removed")]
    [InlineData("stepped down")]
    public async Task What_an_owner_sent_admits_nobody_once_that_owner_is_no_owner(string how)
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"inv-a-{suffix}");
        var bob = ClientFor($"inv-b-{suffix}");
        var eve = ClientFor($"inv-e-{suffix}");
        var frank = ClientFor($"inv-f-{suffix}");
        var aliceId = await UserIdOf(alice);
        var bobId = await UserIdOf(bob);
        var eveId = await UserIdOf(eve);
        var frankId = await UserIdOf(frank);
        var spaceId = $"space_inv_{suffix}";
        await SeedSpaceWithOwnerAsync(spaceId, aliceId, (bobId, SpaceRoles.Owner));

        // bob's two open doors: an invitation to a friend, and a friend request that carries the space
        await bob.PostAsJsonAsync("/friends/requests", new SendFriendRequest(eveId));
        var friendship = Assert.Single((await eve.GetFromJsonAsync<FriendsResponse>("/friends"))!.ReceivedPending);
        await eve.PostAsync($"/friends/requests/{friendship.Id}/accept", null);
        Assert.True((await bob.PostAsJsonAsync($"/spaces/{spaceId}/invites", new SendSpaceInvite(eveId, "owner", "Home"))).IsSuccessStatusCode);
        var invite = Assert.Single((await eve.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites"))!);
        await bob.PostAsJsonAsync("/friends/requests", new SendFriendRequest(frankId, SpaceId: spaceId, Role: "owner", SpaceName: "Home"));
        var carried = Assert.Single((await frank.GetFromJsonAsync<FriendsResponse>("/friends"))!.ReceivedPending);

        var gone = how == "removed"
            ? await alice.DeleteAsync($"/spaces/{spaceId}/members/{bobId}")
            : await alice.PutAsJsonAsync($"/spaces/{spaceId}/members/{bobId}/role", new ChangeRoleRequest("reader", "Home"));
        Assert.True(gone.IsSuccessStatusCode);

        Assert.Empty((await eve.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites"))!);
        Assert.Equal(HttpStatusCode.NotFound, (await eve.PostAsync($"/spaces/invites/{invite.Id}/accept", null)).StatusCode);
        Assert.Null(await RoleInAsync(spaceId, eveId));

        // the friend request itself stands; the space it carried does not
        Assert.True((await frank.PostAsync($"/friends/requests/{carried.Id}/accept", null)).IsSuccessStatusCode);
        Assert.Null(await RoleInAsync(spaceId, frankId));
    }

    /// <summary>#668: an invitation written before, taken up after: the check is at the door, not only in the clean-up.</summary>
    [Fact]
    public async Task An_invitation_whose_sender_lost_the_space_is_refused_at_the_door()
    {
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var alice = ClientFor($"door-a-{suffix}");
        var eve = ClientFor($"door-e-{suffix}");
        var aliceId = await UserIdOf(alice);
        var eveId = await UserIdOf(eve);
        var formerOwner = Guid.NewGuid();
        var spaceId = $"space_door_{suffix}";
        await SeedSpaceWithOwnerAsync(spaceId, aliceId);
        var inviteId = Guid.NewGuid();
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.SpaceInvites.Add(new SpaceInvite { Id = inviteId, SpaceId = spaceId, FromUserId = formerOwner, ToUserId = eveId, Role = SpaceRoles.Owner, Status = "pending" });
            await db.SaveChangesAsync();
        }

        Assert.Equal(HttpStatusCode.NotFound, (await eve.PostAsync($"/spaces/invites/{inviteId}/accept", null)).StatusCode);
        Assert.Null(await RoleInAsync(spaceId, eveId));
        Assert.Empty((await eve.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites"))!);
    }

    /// <summary>#668: two owners who step each other down in the same instant each passed the check; the space had no owner left.</summary>
    [Fact]
    public async Task Two_owners_stepping_each_other_down_at_once_leave_the_space_an_owner()
    {
        for (var round = 0; round < 25; round++)
        {
            var suffix = Guid.NewGuid().ToString("N")[..8];
            var alice = ClientFor($"own-a-{suffix}");
            var bob = ClientFor($"own-b-{suffix}");
            var aliceId = await UserIdOf(alice);
            var bobId = await UserIdOf(bob);
            var spaceId = $"space_own_{suffix}";
            await SeedSpaceWithOwnerAsync(spaceId, aliceId, (bobId, SpaceRoles.Owner));

            await Task.WhenAll(
                alice.PutAsJsonAsync($"/spaces/{spaceId}/members/{bobId}/role", new ChangeRoleRequest("reader", null)),
                bob.PutAsJsonAsync($"/spaces/{spaceId}/members/{aliceId}/role", new ChangeRoleRequest("reader", null)));

            var roles = new[] { await RoleInAsync(spaceId, aliceId), await RoleInAsync(spaceId, bobId) };
            Assert.Single(roles, role => role == SpaceRoles.Owner);
        }
    }
}
