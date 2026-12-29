using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Push;
using Munni.Api.Requests;
using Munni.Api.Validation;

namespace Munni.Api.Social;

public sealed record MeResponse(Guid UserId, string? DisplayName, string? Picture, string? Country = null, string? DisplayCurrency = null);
public sealed record UpdateMeRequest(string DisplayName, string? Picture = null, string? Country = null, string? DisplayCurrency = null);
public sealed record FriendDto(Guid UserId, string? DisplayName, string? Picture = null);
public sealed record FriendRequestDto(Guid Id, Guid FromUserId, string? FromName, Guid ToUserId, string? ToName, string? SpaceName = null);
public sealed record FriendsResponse(List<FriendDto> Friends, List<FriendRequestDto> SentPending, List<FriendRequestDto> ReceivedPending);
// #169: a request may piggyback a space — accepting also joins it
public sealed record SendFriendRequest(Guid ToUserId, string? SpaceId = null, string? Role = null, string? SpaceName = null);
public sealed record SendSpaceInvite(Guid ToUserId, string Role, string? SpaceName);
public sealed record ChangeRoleRequest(string Role, string? SpaceName = null);
public sealed record SpaceInviteDto(Guid Id, string SpaceId, string? SpaceName, Guid FromUserId, string? FromName, string Role);
public sealed record OutgoingInviteDto(Guid Id, Guid ToUserId, string? ToName, string Role);
public sealed record MemberDto(Guid UserId, string? DisplayName, string Role, string? Picture = null, DateTimeOffset? JoinedAt = null);

public static class SocialEndpoints
{
    public const string MutationsPolicy = "social-mutations";

    private const string StatusAccepted = "accepted";
    private const string StatusPending = "pending";
    private const string StatusDeclined = "declined";

    public static void MapSocial(this IEndpointRouteBuilder app)
    {
        var authed = app.MapGroup("").RequireAuthorization().WithSafeRouteParams();

        authed.MapGet("/me", GetMe);
        // IP-based country only here, for signed-in users, never on the login screen
        authed.MapGet("/geo", GetGeoAsync);
        authed.MapPut("/me", UpdateMe).WithValidation<UpdateMeRequest>();
        // Apple guideline 5.1.1(v) wants an in-app account deletion; the strict limiter also throttles double-taps
        authed.MapDelete("/me", DeleteMe).RequireRateLimiting(MutationsPolicy);
        authed.MapGet("/friends", GetFriends);
        // writes that reach OTHER people get the stricter limiter (invite spam)
        authed.MapPost("/friends/requests", SendFriendRequestAsync).WithValidation<SendFriendRequest>().WithOneEffect<SendFriendRequest>().RequireRateLimiting(MutationsPolicy);
        authed.MapPost("/friends/requests/{id:guid}/accept", AcceptFriendRequest).RequireRateLimiting(MutationsPolicy);
        authed.MapDelete("/friends/{userId:guid}", RemoveFriend).WithOneEffect().RequireRateLimiting(MutationsPolicy);
        authed.MapPost("/spaces/{spaceId}/invites", SendSpaceInviteAsync).WithValidation<SendSpaceInvite>().WithOneEffect<SendSpaceInvite>().RequireRateLimiting(MutationsPolicy);
        authed.MapGet("/spaces/{spaceId}/invites", GetSpaceInvites);
        authed.MapDelete("/spaces/invites/{id:guid}", RevokeInvite).WithOneEffect().RequireRateLimiting(MutationsPolicy);
        authed.MapGet("/me/invites", GetMyInvites);
        authed.MapPost("/spaces/invites/{id:guid}/{action}", RespondToInvite).WithOneEffect().RequireRateLimiting(MutationsPolicy);
        authed.MapGet("/spaces/{spaceId}/members", GetMembers);
        authed.MapPut("/spaces/{spaceId}/members/{userId:guid}/role", ChangeMemberRole).WithValidation<ChangeRoleRequest>().WithOneEffect<ChangeRoleRequest>().RequireRateLimiting(MutationsPolicy);
        authed.MapDelete("/spaces/{spaceId}/members/{userId:guid}", RemoveMember).WithOneEffect().RequireRateLimiting(MutationsPolicy);
    }

    /// IP to ISO country for the onboarding default: cached per IP, fails open to null (the client keeps its own default)
    private static readonly ConcurrentDictionary<string, string?> GeoCache = new();

    // a local or private address names no country, and sent to the vendor it would describe this network instead
    private static readonly System.Net.IPNetwork[] NotLookedUp =
    [
        System.Net.IPNetwork.Parse("127.0.0.0/8"), System.Net.IPNetwork.Parse("10.0.0.0/8"),
        System.Net.IPNetwork.Parse("172.16.0.0/12"), System.Net.IPNetwork.Parse("192.168.0.0/16"),
        System.Net.IPNetwork.Parse("169.254.0.0/16"), System.Net.IPNetwork.Parse("100.64.0.0/10"),
        System.Net.IPNetwork.Parse("::1/128"), System.Net.IPNetwork.Parse("fc00::/7"), System.Net.IPNetwork.Parse("fe80::/10"),
    ];

    private static async Task<IResult> GetGeoAsync(HttpContext ctx, IHttpClientFactory httpFactory)
    {
        // the address the environment's own proxy saw (TrustedProxies), never one the caller wrote; it lands in the lookup's URL
        var address = Munni.Network.TrustedProxies.CallerOf(ctx);
        if (address is null || NotLookedUp.Any(network => network.Contains(address))) return Results.Ok(new { country = (string?)null });
        var ip = address.ToString();
        if (GeoCache.TryGetValue(ip, out var cached)) return Results.Ok(new { country = cached });
        string? country = null;
        try
        {
            // ipwho.is: free and speaks TLS; ip-api.com's free tier is plaintext-only
            using var client = httpFactory.CreateClient("geo");
            var res = await client.GetFromJsonAsync<GeoLookup>($"https://ipwho.is/{ip}?fields=success,country_code");
            if (res?.Success == true && !string.IsNullOrEmpty(res.CountryCode)) country = res.CountryCode;
        }
        catch
        {
            // lookup down — the client default stands
        }
        if (GeoCache.Count > 10_000) GeoCache.Clear(); // bounded, coarse
        GeoCache[ip] = country;
        return Results.Ok(new { country });
    }

    private sealed record GeoLookup(
        [property: System.Text.Json.Serialization.JsonPropertyName("success")] bool? Success,
        [property: System.Text.Json.Serialization.JsonPropertyName("country_code")] string? CountryCode);

    private static async Task<IResult> GetMe(AppDbContext db, HttpContext http)
    {
        var user = await db.Users.FindAsync(http.GetUserId());
        return Results.Ok(new MeResponse(user!.Id, user.DisplayName, user.Picture, user.Country, user.DisplayCurrency));
    }

    private static async Task<IResult> DeleteMe(AppDbContext db, HttpContext http, AccountDeletion deletion, bool keepIdentity = false)
    {
        var user = await db.Users.FindAsync(http.GetUserId());
        if (user is null) return Results.NotFound();
        // keepIdentity: the go-offline conversion; munni data dies, the Logto login survives (dev and prod share identities)
        // so a later sign-in provisions a fresh account
        // finished false: the account is gone for the person, a step outside is still being retried
        var finished = await deletion.DeleteUserAsync(user, !keepIdentity);
        return Results.Ok(new { deleted = true, finished });
    }

    private static async Task<IResult> UpdateMe(UpdateMeRequest request, AppDbContext db, HttpContext http)
    {
        var user = await db.Users.FindAsync(http.GetUserId());
        user!.DisplayName = request.DisplayName.Trim();
        if (request.Picture is not null) user.Picture = request.Picture;
        if (request.Country is not null) user.Country = request.Country.ToUpperInvariant();
        // '' clears back to "as recorded", null leaves it alone
        if (request.DisplayCurrency is not null)
            user.DisplayCurrency = request.DisplayCurrency.Length == 0 ? null : request.DisplayCurrency.ToUpperInvariant();
        await db.SaveChangesAsync();
        return Results.Ok(new MeResponse(user.Id, user.DisplayName, user.Picture, user.Country, user.DisplayCurrency));
    }

    private static async Task<IResult> GetFriends(AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        var edges = await db.Friendships.Where(f => f.UserAId == me || f.UserBId == me).ToListAsync();
        var otherIds = edges.Select(f => f.UserAId == me ? f.UserBId : f.UserAId).Distinct().ToList();
        var users = await db.Users.Where(u => otherIds.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, u => new { u.DisplayName, u.Picture });
        var names = users.ToDictionary(kv => kv.Key, kv => kv.Value.DisplayName);

        FriendRequestDto Req(Friendship f)
        {
            var other = f.UserAId == me ? f.UserBId : f.UserAId;
            var (from, to) = f.RequestedBy == me ? (me, other) : (other, me);
            return new FriendRequestDto(f.Id, from, from == me ? null : names.GetValueOrDefault(from), to,
                to == me ? null : names.GetValueOrDefault(to), f.SpaceName);
        }

        return Results.Ok(new FriendsResponse(
            edges.Where(f => f.Status == StatusAccepted)
                .Select(f => f.UserAId == me ? f.UserBId : f.UserAId)
                .Select(id => new FriendDto(id, names.GetValueOrDefault(id), users.GetValueOrDefault(id)?.Picture)).ToList(),
            edges.Where(f => f.Status == StatusPending && f.RequestedBy == me).Select(Req).ToList(),
            edges.Where(f => f.Status == StatusPending && f.RequestedBy != me).Select(Req).ToList()));
    }

    private readonly record struct SpaceIntent(string SpaceId, string Role, string? SpaceName);

    private static async Task<IResult> SendFriendRequestAsync(SendFriendRequest request, AppDbContext db, PushNotifier push, HttpContext http, CancellationToken ct)
    {
        var me = http.GetUserId();
        if (request.ToUserId == me) return Results.BadRequest();
        if (await db.Users.FindAsync([request.ToUserId], ct) is null) return Results.NotFound();
        // #169: a piggybacked space requires the sender to own it, the same gate a direct space invite passes
        var role = SpaceRoles.Assignable.Contains(request.Role ?? "") ? request.Role! : SpaceRoles.Contributor;
        if (request.SpaceId is not null)
        {
            var membership = await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == request.SpaceId && m.UserId == me, ct);
            if (membership is null || !SpaceRoles.IsOwner(membership.Role)) return Results.Forbid();
        }

        var (a, b) = me < request.ToUserId ? (me, request.ToUserId) : (request.ToUserId, me);
        var existing = await db.Friendships.FirstOrDefaultAsync(f => f.UserAId == a && f.UserBId == b, ct);
        if (existing is not null) await AutoAcceptReciprocalAsync(db, push, existing, me, request, role, ct);
        else await CreatePendingRequestAsync(db, push, (a, b), me, request, role, ct);
        return Results.Ok();
    }

    private static async Task AutoAcceptReciprocalAsync(AppDbContext db, PushNotifier push, Friendship existing, Guid me, SendFriendRequest request, string role, CancellationToken ct)
    {
        if (existing.Status != StatusPending || existing.RequestedBy == me) return;
        existing.Status = StatusAccepted;
        await db.SaveChangesAsync(ct);
        await push.NotifyFriendAcceptedAsync(request.ToUserId, await NameOf(db, me, ct), ct);
        // already friends: the space intent survives as a regular pending invite (joining still needs their yes)
        if (request.SpaceId is not null)
            await AddSpaceInviteIfMissingAsync(db, push, new SpaceIntent(request.SpaceId, role, request.SpaceName), me, request.ToUserId, ct);
    }

    private static async Task CreatePendingRequestAsync(AppDbContext db, PushNotifier push, (Guid A, Guid B) pair, Guid me, SendFriendRequest request, string role, CancellationToken ct)
    {
        db.Friendships.Add(new Friendship
        {
            Id = Guid.NewGuid(),
            UserAId = pair.A,
            UserBId = pair.B,
            RequestedBy = me,
            Status = StatusPending,
            SpaceId = request.SpaceId,
            SpaceRole = request.SpaceId is null ? null : role,
            SpaceName = request.SpaceId is null ? null : request.SpaceName,
        });
        await db.SaveChangesAsync(ct);
        await push.NotifyFriendRequestAsync(request.ToUserId, await NameOf(db, me, ct), ct);
    }

    private static async Task AddSpaceInviteIfMissingAsync(
        AppDbContext db, PushNotifier push, SpaceIntent intent, Guid fromUserId, Guid toUserId, CancellationToken ct)
    {
        if (await db.SpaceMembers.AnyAsync(m => m.SpaceId == intent.SpaceId && m.UserId == toUserId, ct)) return;
        if (await db.SpaceInvites.AnyAsync(i => i.SpaceId == intent.SpaceId && i.ToUserId == toUserId && i.Status == StatusPending, ct)) return;
        db.SpaceInvites.Add(new SpaceInvite
        {
            Id = Guid.NewGuid(),
            SpaceId = intent.SpaceId,
            FromUserId = fromUserId,
            ToUserId = toUserId,
            Role = intent.Role,
            Status = StatusPending,
            SpaceName = intent.SpaceName,
        });
        await db.SaveChangesAsync(ct);
        await push.NotifySpaceInviteAsync(toUserId, await NameOf(db, fromUserId, ct), intent.SpaceName, ct);
    }

    private static async Task<IResult> AcceptFriendRequest(Guid id, AppDbContext db, PushNotifier push, HttpContext http, CancellationToken ct)
    {
        var me = http.GetUserId();
        using var held = await KeyedLock.AcquireAsync($"friend-request:{id}", ct);
        var f = await db.Friendships.FindAsync([id], ct);
        if (f is null || (f.UserAId != me && f.UserBId != me) || f.RequestedBy == me) return Results.NotFound();
        // a request is taken up once: a second yes, after being removed from the space it carried, opened that space again
        if (f.Status != StatusPending) return Results.Ok();
        f.Status = StatusAccepted;
        var space = f.SpaceId;
        var spaceName = f.SpaceName;
        // #169: accepting a request that carries a space also creates the membership
        var joinsSpace = space is not null
            && await MayStillInviteAsync(db, space, f.RequestedBy, ct)
            && !await db.SpaceMembers.AnyAsync(m => m.SpaceId == space && m.UserId == me, ct);
        if (joinsSpace)
        {
            var role = SpaceRoles.Assignable.Contains(f.SpaceRole ?? "") ? f.SpaceRole! : SpaceRoles.Contributor;
            db.SpaceMembers.Add(new SpaceMember { SpaceId = space!, UserId = me, Role = role });
            // rejoining member with a still-connected bank: their archived account attachments in this space reconnect
            await Accounts.AccountEndpoints.ReviveLinksOnJoinAsync(db, space!, me);
        }
        // spent with the yes: the friendship that stays carries no way into a space
        f.SpaceId = null;
        f.SpaceRole = null;
        f.SpaceName = null;
        await db.SaveChangesAsync(ct);
        var myName = await NameOf(db, me, ct);
        await push.NotifyFriendAcceptedAsync(f.RequestedBy, myName, ct);
        if (joinsSpace)
        {
            await push.NotifySpaceJoinAsync(f.RequestedBy, myName, space!, spaceName, ct);
        }
        return Results.Ok();
    }

    /// an invitation is worth what its sender may do when it is taken up, not when it was written
    private static Task<bool> MayStillInviteAsync(AppDbContext db, string spaceId, Guid senderId, CancellationToken ct) =>
        db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == senderId && m.Role == SpaceRoles.Owner, ct);

    /// what a person sent as an owner of the space goes with that ownership
    internal static async Task WithdrawInvitationsAsync(AppDbContext db, string spaceId, Guid senderId, CancellationToken ct)
    {
        var invites = await db.SpaceInvites.Where(i => i.SpaceId == spaceId && i.FromUserId == senderId && i.Status == StatusPending).ToListAsync(ct);
        db.SpaceInvites.RemoveRange(invites);
        var requests = await db.Friendships.Where(f => f.SpaceId == spaceId && f.RequestedBy == senderId && f.Status == StatusPending).ToListAsync(ct);
        foreach (var request in requests)
        {
            request.SpaceId = null;
            request.SpaceRole = null;
            request.SpaceName = null;
        }
    }

    private static async Task<IResult> RemoveFriend(Guid userId, AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        var (a, b) = me < userId ? (me, userId) : (userId, me);
        // also used to decline a pending request
        var edge = await db.Friendships.FirstOrDefaultAsync(f => f.UserAId == a && f.UserBId == b);
        if (edge is not null)
        {
            db.Friendships.Remove(edge);
            await db.SaveChangesAsync();
        }
        return Results.Ok();
    }

    private static async Task<IResult> SendSpaceInviteAsync(string spaceId, SendSpaceInvite request, AppDbContext db, PushNotifier push, HttpContext http, CancellationToken ct)
    {
        var me = http.GetUserId();
        var membership = await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == me, ct);
        if (membership is null || !SpaceRoles.IsOwner(membership.Role)) return Results.Forbid();

        var (a, b) = me < request.ToUserId ? (me, request.ToUserId) : (request.ToUserId, me);
        var friends = await db.Friendships.AnyAsync(f => f.UserAId == a && f.UserBId == b && f.Status == StatusAccepted, ct);
        if (!friends) return Results.BadRequest(new { error = "not friends" });
        if (await db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == request.ToUserId, ct))
            return Results.BadRequest(new { error = "already member" });

        var pending = await db.SpaceInvites.AnyAsync(i => i.SpaceId == spaceId && i.ToUserId == request.ToUserId && i.Status == StatusPending, ct);
        if (!pending)
        {
            db.SpaceInvites.Add(new SpaceInvite
            {
                Id = Guid.NewGuid(),
                SpaceId = spaceId,
                FromUserId = me,
                ToUserId = request.ToUserId,
                Role = SpaceRoles.Assignable.Contains(request.Role) ? request.Role : SpaceRoles.Contributor,
                Status = StatusPending,
                SpaceName = request.SpaceName,
            });
            await db.SaveChangesAsync(ct);
            await push.NotifySpaceInviteAsync(request.ToUserId, await NameOf(db, me, ct), request.SpaceName, ct);
        }
        return Results.Ok();
    }

    private static async Task<IResult> GetSpaceInvites(string spaceId, AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        var myRole = (await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == me))?.Role;
        if (myRole is null || !SpaceRoles.IsOwner(myRole)) return Results.Forbid();

        var invites = await db.SpaceInvites.Where(i => i.SpaceId == spaceId && i.Status == StatusPending).ToListAsync();
        var toIds = invites.Select(i => i.ToUserId).Distinct().ToList();
        var names = await db.Users.Where(u => toIds.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.DisplayName);
        return Results.Ok(invites.Select(i =>
            new OutgoingInviteDto(i.Id, i.ToUserId, names.GetValueOrDefault(i.ToUserId), i.Role)).ToList());
    }

    private static async Task<IResult> RevokeInvite(Guid id, AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        var invite = await db.SpaceInvites.FindAsync(id);
        if (invite is null || invite.Status != StatusPending) return Results.NotFound();
        var myRole = (await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == invite.SpaceId && m.UserId == me))?.Role;
        if (myRole is null || !SpaceRoles.IsOwner(myRole)) return Results.Forbid();
        db.SpaceInvites.Remove(invite);
        await db.SaveChangesAsync();
        return Results.Ok();
    }

    private static async Task<IResult> GetMyInvites(AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        var invites = await db.SpaceInvites.Where(i => i.ToUserId == me && i.Status == StatusPending).ToListAsync();
        var fromIds = invites.Select(i => i.FromUserId).Distinct().ToList();
        var names = await db.Users.Where(u => fromIds.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.DisplayName);
        return Results.Ok(invites.Select(i =>
            new SpaceInviteDto(i.Id, i.SpaceId, i.SpaceName, i.FromUserId, names.GetValueOrDefault(i.FromUserId), i.Role)).ToList());
    }

    private static async Task<IResult> RespondToInvite(Guid id, string action, AppDbContext db, PushNotifier push, HttpContext http, CancellationToken ct)
    {
        var me = http.GetUserId();
        using var held = await KeyedLock.AcquireAsync($"space-invite:{id}", ct);
        var invite = await db.SpaceInvites.FindAsync([id], ct);
        if (invite is null || invite.ToUserId != me || invite.Status != StatusPending) return Results.NotFound();
        if (action == "accept" && !await MayStillInviteAsync(db, invite.SpaceId, invite.FromUserId, ct))
        {
            // its sender owns the space no longer: gone, like one an owner took back
            db.SpaceInvites.Remove(invite);
            await db.SaveChangesAsync(ct);
            return Results.NotFound();
        }
        if (action == "accept")
        {
            invite.Status = StatusAccepted;
            if (!await db.SpaceMembers.AnyAsync(m => m.SpaceId == invite.SpaceId && m.UserId == me, ct))
                db.SpaceMembers.Add(new SpaceMember { SpaceId = invite.SpaceId, UserId = me, Role = invite.Role });
            // rejoining member with a still-connected bank: their archived account attachments in this space reconnect
            await Accounts.AccountEndpoints.ReviveLinksOnJoinAsync(db, invite.SpaceId, me);
        }
        else invite.Status = StatusDeclined;
        await db.SaveChangesAsync(ct);
        if (invite.Status == StatusAccepted)
        {
            await push.NotifySpaceJoinAsync(invite.FromUserId, await NameOf(db, me, ct), invite.SpaceId, invite.SpaceName, ct);
        }
        return Results.Ok();
    }

    private static async Task<IResult> GetMembers(string spaceId, AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        if (!await db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == me)) return Results.Forbid();
        var members = await db.SpaceMembers.Where(m => m.SpaceId == spaceId).ToListAsync();
        var ids = members.Select(m => m.UserId).ToList();
        var users = await db.Users.Where(u => ids.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, u => new { u.DisplayName, u.Picture });
        return Results.Ok(members.Select(m => new MemberDto(
            m.UserId,
            users.GetValueOrDefault(m.UserId)?.DisplayName,
            m.Role,
            users.GetValueOrDefault(m.UserId)?.Picture,
            m.JoinedAt)).ToList());
    }

    /// Owner-only; also how ownership is transferred (promote to owner)
    private static async Task<IResult> ChangeMemberRole(string spaceId, Guid userId, ChangeRoleRequest request, AppDbContext db, PushNotifier push, HttpContext http, CancellationToken ct)
    {
        var me = http.GetUserId();
        // two owners demoting each other at once each passed the check and left the space with no owner
        using var held = await KeyedLock.AcquireAsync(MembersLock(spaceId), ct);
        var myRole = (await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == me, ct))?.Role;
        if (myRole is null || !SpaceRoles.IsOwner(myRole)) return Results.Forbid();

        var member = await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == userId, ct);
        if (member is null) return Results.NotFound();

        var stepsDown = SpaceRoles.IsOwner(member.Role) && request.Role != SpaceRoles.Owner;
        if (stepsDown && !await HasAnotherOwner(db, spaceId, userId))
            return Results.BadRequest(new { error = "last owner" });

        member.Role = request.Role;
        if (stepsDown) await WithdrawInvitationsAsync(db, spaceId, userId, ct);
        await db.SaveChangesAsync(ct);
        if (userId != me)
        {
            await push.NotifyMemberRoleChangedAsync(userId, spaceId, request.SpaceName, request.Role, ct);
        }
        return Results.Ok();
    }

    private static async Task<IResult> RemoveMember(string spaceId, Guid userId, string? spaceName, AppDbContext db, PushNotifier push, HttpContext http, CancellationToken ct)
    {
        var me = http.GetUserId();
        using var held = await KeyedLock.AcquireAsync(MembersLock(spaceId), ct);
        var myRole = (await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == me, ct))?.Role;
        var removingSelf = userId == me;
        if (myRole is null || (!removingSelf && !SpaceRoles.IsOwner(myRole))) return Results.Forbid();
        var member = await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == userId, ct);
        if (member is null) return Results.Ok();
        await RemoveMembershipAsync(db, spaceId, userId, member, ct);
        // #172/#173: being removed notifies the victim with who did it; a self-leave stays silent
        if (!removingSelf) await NotifyRemovedAsync(db, push, userId, spaceName, me, ct);
        return Results.Ok();
    }

    internal static async Task RemoveMembershipAsync(AppDbContext db, string spaceId, Guid userId, SpaceMember member, CancellationToken ct)
    {
        db.SpaceMembers.Remove(member);
        if (SpaceRoles.IsOwner(member.Role)) await WithdrawInvitationsAsync(db, spaceId, userId, ct);
        // the leaver's attached bank accounts freeze in this space: history stays readable, new data stops flowing
        await Accounts.AccountEndpoints.ArchiveLinksOnLeaveAsync(db, spaceId, userId);
        await Accounts.StoreLinkEndpoints.RemoveOnLeaveAsync(db, spaceId, userId);
        // never leave a space ownerless: the lowest user id among the rest is promoted when the last owner goes
        if (SpaceRoles.IsOwner(member.Role) && !await HasAnotherOwner(db, spaceId, userId))
        {
            var successor = await db.SpaceMembers
                .Where(m => m.SpaceId == spaceId && m.UserId != userId)
                .OrderBy(m => m.UserId)
                .FirstOrDefaultAsync(ct);
            if (successor is not null) successor.Role = SpaceRoles.Owner;
        }
        await db.SaveChangesAsync(ct);
    }

    /// spaces keep no server-side name: it travels with the request, capped like the invite validator caps it
    private static async Task NotifyRemovedAsync(AppDbContext db, PushNotifier push, Guid userId, string? spaceName, Guid actorId, CancellationToken ct)
    {
        var cappedName = spaceName is { Length: > 200 } ? spaceName[..200] : spaceName;
        await push.NotifyMemberRemovedAsync(userId, cappedName, await NameOf(db, actorId, ct), ct);
    }

    /// who is a member of a space, and as what, changes one request at a time
    private static string MembersLock(string spaceId) => $"space-members:{spaceId}";

    private static async Task<bool> HasAnotherOwner(AppDbContext db, string spaceId, Guid excludingUserId) =>
        await db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId != excludingUserId && m.Role == SpaceRoles.Owner);

    private static async Task<string?> NameOf(AppDbContext db, Guid userId, CancellationToken ct) =>
        (await db.Users.FindAsync([userId], ct))?.DisplayName;
}
