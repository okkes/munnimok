using System.Globalization;
using Munni.Api.Social;
using Munni.Api.Splits;

namespace Munni.Api.Sync;

// what one database says about who may do what. Plain records, so the rule below is a function of two of them: a null
// list means "this kind could not be read", which is never the same as "there is none of it"
// Since: when a row of the live database came to be, so nothing made by hand after the restore is taken for the night's
public sealed record AccessState
{
    /// <summary>Every person's sign-in name by their id.</summary>
    public IReadOnlyDictionary<Guid, string>? People { get; init; }
    public IReadOnlySet<string>? Spaces { get; init; }
    public IReadOnlySet<string>? ErasedSpaces { get; init; }
    public IReadOnlySet<string>? EventScopes { get; init; }

    /// <summary>Whose remote access is suspended, by their sign-in name, with where it was put on; null reads as nobody.</summary>
    public IReadOnlyDictionary<string, string>? Suspended { get; init; }
    public IReadOnlyList<ErasureFact>? Erasures { get; init; }
    public IReadOnlyList<MemberFact>? Members { get; init; }
    public IReadOnlyList<DeviceFact>? Devices { get; init; }
    public IReadOnlyList<GrantFact>? Grants { get; init; }
    public IReadOnlyList<InviteFact>? Invites { get; init; }
    public IReadOnlyList<FriendFact>? Friends { get; init; }
    public IReadOnlyList<PushFact>? Pushes { get; init; }
    public IReadOnlyList<SyncDeviceFact>? SyncDevices { get; init; }
    public IReadOnlyList<CipherFact>? Ciphers { get; init; }
    public IReadOnlyList<ConnectionFact>? Connections { get; init; }

    /// <summary>The sessions that wait for their owner's word; null reads as none.</summary>
    public IReadOnlySet<string>? HeldSessions { get; init; }
    public IReadOnlyList<AccountRefFact>? AccountRefs { get; init; }
    /// <summary>Every feed's owner by the feed's id.</summary>
    public IReadOnlyDictionary<string, Guid>? Feeds { get; init; }
    public IReadOnlyList<HolderFact>? Holders { get; init; }
    public IReadOnlyList<AccountLinkFact>? AccountLinks { get; init; }
    public IReadOnlyList<StoreLinkFact>? StoreLinks { get; init; }
    public IReadOnlyList<EventLinkFact>? EventLinks { get; init; }
    public IReadOnlyList<SplitMemberFact>? SplitMembers { get; init; }
    public IReadOnlyList<SplitLinkFact>? SplitLinks { get; init; }
    public IReadOnlyList<SplitAskFact>? SplitRequests { get; init; }
    public IReadOnlyList<SplitAskFact>? SplitFriendInvites { get; init; }

    /// <summary>The kinds a table or a column was missing for.</summary>
    public IReadOnlyList<string> Unread { get; init; } = [];
}

public sealed record ErasureFact(
    Guid Id, Guid UserId, string Sub, bool DeleteIdentity, bool ControlPlaneDone, bool IdentityDone, DateTimeOffset CreatedAt, bool Finished);
public sealed record MemberFact(string SpaceId, Guid UserId, string Role, DateTimeOffset Since);
public sealed record DeviceFact(string Id, Guid UserId, DateTimeOffset? RevokedAt, string? GrantId, string? SessionUid);
public sealed record GrantFact(string GrantId, Guid UserId, string? SessionUid);
public sealed record InviteFact(Guid Id, string Status, DateTimeOffset Since);
public sealed record FriendFact(Guid Id, Guid UserAId, Guid UserBId, string Status, string? SpaceId, DateTimeOffset Since);
public sealed record PushFact(Guid Id, Guid UserId, string Endpoint, DateTimeOffset Since);
public sealed record SyncDeviceFact(Guid Id, Guid UserId, string DeviceId, string PublicJwk, DateTimeOffset Since);
public sealed record CipherFact(Guid Id, Guid UserId, string ConnectionId, DateTimeOffset Since);
public sealed record ConnectionFact(string SessionId, Guid UserId, string ConnectionId, DateTimeOffset Since);
public sealed record AccountRefFact(string Id, Guid UserId, string? ConnectionId, bool Excluded);
public sealed record HolderFact(string FeedSpaceId, Guid UserId, long? ReadCapSeq, DateTimeOffset Since);
public sealed record AccountLinkFact(
    Guid Id, string SpaceId, string FeedSpaceId, string AccountId, string HistoryFrom, bool Archived, DateTimeOffset Since);
public sealed record StoreLinkFact(Guid Id, string SpaceId, string FeedSpaceId, DateTimeOffset Since);
public sealed record EventLinkFact(string SpaceId, string EventSpaceId, DateTimeOffset Since);
public sealed record SplitMemberFact(string SplitId, Guid UserId, string Role, string State, DateTimeOffset Since);
public sealed record SplitLinkFact(string Token, int Uses, DateTimeOffset Since);
public sealed record SplitAskFact(Guid Id, string Status, DateTimeOffset Since);

/// <summary>The words a kind is counted under, in the log and in the row a finished pass leaves.</summary>
public static class AccessKinds
{
    public const string Accounts = "accounts";
    public const string Suspensions = "suspensions";
    public const string Memberships = "memberships";
    public const string Roles = "roles";
    public const string Spaces = "spaces";
    public const string Devices = "devices";
    public const string SignIns = "sign-ins";
    public const string Invitations = "invitations";
    public const string Friendships = "friendships";
    public const string Notifications = "notifications";
    public const string SyncedSignIns = "synced-sign-ins";
    public const string Connections = "connections";
    public const string Holders = "account-holders";
    public const string AccountSharing = "account-sharing";
    public const string ShopSharing = "shop-sharing";
    public const string EventSharing = "event-sharing";
    public const string Splits = "splits";
    public const string SplitInvitations = "split-invitations";
}

/// <summary>One thing the live database still allows and the database from before no longer did.</summary>
public abstract record AccessAction(string Kind);

/// <summary>The database from before names this member as an owner, and nobody else would be left to own the space.</summary>
public sealed record HandOver(string SpaceId, Guid UserId) : AccessAction(AccessKinds.Roles);
public sealed record RemoveMember(string SpaceId, Guid UserId) : AccessAction(AccessKinds.Memberships);
public sealed record NarrowRole(string SpaceId, Guid UserId, string Role) : AccessAction(AccessKinds.Roles);
public sealed record SuspendAgain(string Sub, string By) : AccessAction(AccessKinds.Suspensions);
public sealed record EraseAccount(Guid UserId, bool DeleteIdentity) : AccessAction(AccessKinds.Accounts);
/// <summary>The night never knew this person, and their deletion still owed a step outside this database.</summary>
public sealed record FinishErasure(ErasureFact Erasure) : AccessAction(AccessKinds.Accounts);
public sealed record EraseSpace(string SpaceId) : AccessAction(AccessKinds.Spaces);
/// <summary>The night does not hold the space, a device that was away still may: it cannot bring it back.</summary>
public sealed record KeepErased(string SpaceId) : AccessAction(AccessKinds.Spaces);
/// <summary>The night does not hold the space yet: only the people who owned it make it again.</summary>
public sealed record KeepForOwners(string SpaceId, IReadOnlyList<Guid> Owners) : AccessAction(AccessKinds.Spaces);
public sealed record RevokeDevice(DeviceFact Device) : AccessAction(AccessKinds.Devices);
public sealed record EndGrant(GrantFact Grant) : AccessAction(AccessKinds.SignIns);
public sealed record EndInvite(Guid Id) : AccessAction(AccessKinds.Invitations);
/// <summary>The friend request stays a request; the way into a space it carried is spent or withdrawn.</summary>
public sealed record EmptyFriendRequest(Guid Id) : AccessAction(AccessKinds.Invitations);
public sealed record EndFriendship(Guid Id) : AccessAction(AccessKinds.Friendships);
public sealed record EndPush(Guid Id) : AccessAction(AccessKinds.Notifications);
public sealed record EndSyncDevice(Guid Id) : AccessAction(AccessKinds.SyncedSignIns);
public sealed record EndCipher(Guid Id) : AccessAction(AccessKinds.SyncedSignIns);
public sealed record EndConnection(string SessionId) : AccessAction(AccessKinds.Connections);
public sealed record HoldConnection(string SessionId) : AccessAction(AccessKinds.Connections);
public sealed record ExcludeAccount(string AccountRefId) : AccessAction(AccessKinds.Connections);
public sealed record EndHolding(string FeedSpaceId, Guid UserId) : AccessAction(AccessKinds.Holders);
public sealed record CapHolding(string FeedSpaceId, Guid UserId, long Seq) : AccessAction(AccessKinds.Holders);
public sealed record DetachAccount(Guid LinkId) : AccessAction(AccessKinds.AccountSharing);
public sealed record ArchiveAccount(Guid LinkId) : AccessAction(AccessKinds.AccountSharing);
public sealed record NarrowHistory(Guid LinkId, string HistoryFrom) : AccessAction(AccessKinds.AccountSharing);
public sealed record DetachShop(Guid LinkId) : AccessAction(AccessKinds.ShopSharing);
public sealed record UnlinkEvent(string SpaceId, string EventSpaceId) : AccessAction(AccessKinds.EventSharing);
public sealed record HandOverSplit(string SplitId, Guid UserId) : AccessAction(AccessKinds.Splits);
public sealed record LeaveSplit(string SplitId, Guid UserId, string State) : AccessAction(AccessKinds.Splits);
public sealed record NarrowSplitRole(string SplitId, Guid UserId) : AccessAction(AccessKinds.Splits);
public sealed record EndSplitLink(string Token) : AccessAction(AccessKinds.SplitInvitations);
public sealed record SpendSplitLink(string Token, int Uses) : AccessAction(AccessKinds.SplitInvitations);
public sealed record RefuseSplitRequest(Guid Id) : AccessAction(AccessKinds.SplitInvitations);
public sealed record CancelSplitInvite(Guid Id) : AccessAction(AccessKinds.SplitInvitations);

/// <summary><c>LeftAlone</c>: differences per kind that do not say plainly that access was taken away.</summary>
public sealed record AccessPlan(IReadOnlyList<AccessAction> Actions, IReadOnlyDictionary<string, int> LeftAlone, IReadOnlyList<string> Unread);

// after a restore the live database says about access what the night said. The database it replaced knows what was taken
// away since: every difference that narrows access is acted on, one that widens it never is, and one that could mean
// either is left alone and counted. Data is erased only where a deletion left its mark (AccountErasures, ErasedSpaces),
// while a row that is merely gone ends access and erases nothing
public sealed class RestoreAccessRule
{
    private const string Accepted = "accepted";
    private const string Pending = "pending";
    private const string Refused = "refused";

    private readonly AccessState _now;
    private readonly AccessState _before;
    private readonly bool _rollback;
    private readonly DateTimeOffset? _restoredAt;
    private readonly List<AccessAction> _actions = [];
    private readonly Dictionary<string, int> _leftAlone = new(StringComparer.Ordinal);
    private readonly HashSet<string> _unread;
    private readonly HashSet<Guid> _erasedPeople;
    private readonly HashSet<string> _erasedSpaces;
    private readonly HashSet<string> _feeds;

    private RestoreAccessRule(AccessState now, AccessState before, string mode, DateTimeOffset? restoredAt)
    {
        _now = now;
        _before = before;
        _rollback = mode == RestoreGenerations.Rollback;
        _restoredAt = restoredAt;
        _unread = [.. before.Unread, .. now.Unread];
        _erasedPeople = [.. (before.Erasures ?? []).Select(e => e.UserId)];
        _erasedSpaces = [.. before.ErasedSpaces ?? new HashSet<string>()];
        _feeds = [.. (now.Feeds?.Keys ?? []).Concat(before.Feeds?.Keys ?? [])];
    }

    /// <summary>When a restore was made, from its name; null when the name does not say.</summary>
    public static DateTimeOffset? MomentOf(string generation)
    {
        ArgumentNullException.ThrowIfNull(generation);
        return DateTimeOffset.TryParseExact(
            generation.Split('-')[0], "yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var at) ? at : null;
    }

    /// <summary>A database that lost its people, its spaces or everybody in them lost them itself: read as "all of them
    /// were removed" it would empty the server. Spaces that all went by a deletion are another matter: that left its marks.</summary>
    public static bool SaysNothing(AccessState now, AccessState before)
    {
        ArgumentNullException.ThrowIfNull(now);
        ArgumentNullException.ThrowIfNull(before);
        if (before.People is null || before.Spaces is null || before.Members is null) return true;
        if (before.People.Count == 0 && now.People?.Count > 0) return true;
        if (before.Spaces.Count > 0) return before.Members.Count == 0 && now.Members?.Count > 0;
        return before.Erasures is not { Count: > 0 } && now.Spaces?.Any(id => before.ErasedSpaces?.Contains(id) != true) == true;
    }

    public static AccessPlan Plan(AccessState now, AccessState before, string mode, DateTimeOffset? restoredAt)
    {
        ArgumentNullException.ThrowIfNull(now);
        ArgumentNullException.ThrowIfNull(before);
        var rule = new RestoreAccessRule(now, before, mode, restoredAt);
        // members first: a space whose last member's account goes is erased with it, once the others have left it
        rule.Members();
        rule.People();
        rule.Spaces();
        rule.SignIns();
        rule.Suspensions();
        rule.Invitations();
        rule.Friendships();
        rule.OwnDevices();
        rule.Connections();
        rule.Holders();
        rule.AccountSharing();
        rule.OtherSharing();
        rule.SplitMembers();
        rule.SplitInvitations();
        return new AccessPlan(rule._actions, rule._leftAlone, [.. rule._unread.Order(StringComparer.Ordinal)]);
    }

    private bool Stood(DateTimeOffset since) => _restoredAt is not { } at || since <= at;

    private void LeaveAlone(string kind) => _leftAlone[kind] = _leftAlone.GetValueOrDefault(kind) + 1;

    // of what stands for years, everybody losing every one of it is not what people do: the table lost its rows
    private IReadOnlyList<T>? Standing<T>(string kind, IReadOnlyList<T>? now, IReadOnlyList<T>? before)
    {
        if (before is not { Count: 0 } || now is not { Count: > 1 }) return before;
        _unread.Add(kind);
        return null;
    }

    private bool KnownBefore(Guid userId) => _before.People?.ContainsKey(userId) == true;

    /// the space goes on in the database from before, so what it says about the space's access is what stood
    private bool WentOn(string spaceId) => _before.Spaces?.Contains(spaceId) == true && !_erasedSpaces.Contains(spaceId);

    private void People()
    {
        var people = _now.People ?? new Dictionary<Guid, string>();
        foreach (var erasure in (_before.Erasures ?? []).DistinctBy(e => e.UserId))
        {
            if (people.TryGetValue(erasure.UserId, out var sub))
            {
                // a sign-in that opened a new account since is that account's: only the old data goes
                var usedAgain = _before.People?.Values.Contains(sub) == true;
                _actions.Add(new EraseAccount(erasure.UserId, erasure.DeleteIdentity && !usedAgain));
            }
            else if (!erasure.Finished && _now.Erasures?.Any(e => e.UserId == erasure.UserId) != true)
            {
                _actions.Add(new FinishErasure(erasure));
            }
        }
        foreach (var _ in people.Keys.Where(id => !KnownBefore(id) && !_erasedPeople.Contains(id))) LeaveAlone(AccessKinds.Accounts);
    }

    private enum Missing
    {
        Stays,
        Goes,
        Unclear,
    }

    private void Members()
    {
        var members = (_now.Members ?? []).Where(m => !_feeds.Contains(m.SpaceId)).ToList();
        var roles = (_before.Members ?? []).ToDictionary(m => (m.SpaceId, m.UserId), m => m.Role);
        foreach (var space in members.GroupBy(m => m.SpaceId, StringComparer.Ordinal))
        {
            var changes = SpaceChanges([.. space], roles);
            // before the others: the space is never without an owner in between, so nobody is made one by default
            if (Successor([.. space], changes, roles) is { } successor) _actions.Add(new HandOver(space.Key, successor));
            _actions.AddRange(changes);
        }
    }

    private List<AccessAction> SpaceChanges(List<MemberFact> members, Dictionary<(string, Guid), string> roles)
    {
        var changes = new List<AccessAction>();
        foreach (var member in members.Where(m => !_erasedPeople.Contains(m.UserId) && Stood(m.Since)))
        {
            if (roles.TryGetValue((member.SpaceId, member.UserId), out var role))
            {
                if (Narrower(role, member.Role)) changes.Add(new NarrowRole(member.SpaceId, member.UserId, role));
                continue;
            }
            switch (MissingMember(member, members))
            {
                case Missing.Goes:
                    changes.Add(new RemoveMember(member.SpaceId, member.UserId));
                    break;
                case Missing.Unclear:
                    LeaveAlone(AccessKinds.Memberships);
                    break;
                default:
                    break;
            }
        }
        return changes;
    }

    private Missing MissingMember(MemberFact member, List<MemberFact> members)
    {
        if (!KnownBefore(member.UserId)) return Missing.Unclear;
        // an erased space keeps nothing about who was in it: erased again, or back as the night had it
        if (_erasedSpaces.Contains(member.SpaceId)) return _rollback ? Missing.Unclear : Missing.Stays;
        if (_before.Spaces?.Contains(member.SpaceId) == true) return Missing.Goes;
        // a space goes without a mark only with the account of its last member: everybody else had left it by then
        return members.Exists(m => _erasedPeople.Contains(m.UserId)) ? Missing.Goes : Missing.Unclear;
    }

    private Guid? Successor(List<MemberFact> members, List<AccessAction> changes, Dictionary<(string, Guid), string> roles)
    {
        var losing = changes.Select(c => c is RemoveMember gone ? gone.UserId : ((NarrowRole)c).UserId).Concat(_erasedPeople).ToHashSet();
        var staying = members.Where(m => !losing.Contains(m.UserId)).ToList();
        if (!members.Exists(m => SpaceRoles.IsOwner(m.Role)) || staying.Exists(m => SpaceRoles.IsOwner(m.Role))) return null;
        return staying
            .Where(m => SpaceRoles.IsOwner(roles.GetValueOrDefault((m.SpaceId, m.UserId), "")))
            .OrderBy(m => m.UserId)
            .Select(m => (Guid?)m.UserId)
            .FirstOrDefault();
    }

    private static int RankOf(string role) => role switch
    {
        SpaceRoles.Reader => 1,
        SpaceRoles.Contributor => 2,
        SpaceRoles.Owner => 3,
        _ => 0,
    };

    private static bool Narrower(string role, string than) => RankOf(role) > 0 && RankOf(role) < RankOf(than);

    private void Spaces()
    {
        var spaces = _now.Spaces ?? new HashSet<string>();
        foreach (var gone in _erasedSpaces.Where(id => !_feeds.Contains(id)).Order(StringComparer.Ordinal))
        {
            if (_now.ErasedSpaces?.Contains(gone) == true) continue;
            if (!spaces.Contains(gone)) _actions.Add(new KeepErased(gone));
            else if (!_rollback) _actions.Add(new EraseSpace(gone));
        }
        var owners = (_before.Members ?? []).Where(m => SpaceRoles.IsOwner(m.Role)).ToLookup(m => m.SpaceId, m => m.UserId, StringComparer.Ordinal);
        foreach (var later in (_before.Spaces ?? new HashSet<string>()).Where(id => !spaces.Contains(id) && IsPlain(id)).Order(StringComparer.Ordinal))
        {
            // somebody new since the night gets another id here, so a space of theirs cannot be kept for them
            if (owners[later].Any() && owners[later].All(id => _now.People?.ContainsKey(id) == true)) _actions.Add(new KeepForOwners(later, [.. owners[later].Order()]));
            else LeaveAlone(AccessKinds.Spaces);
        }
    }

    private bool IsPlain(string spaceId) =>
        !_erasedSpaces.Contains(spaceId) && !_feeds.Contains(spaceId) && _before.EventScopes?.Contains(spaceId) != true;

    private void SignIns()
    {
        var known = (_now.Devices ?? []).ToDictionary(d => (d.UserId, d.Id));
        var revoked = (_before.Devices ?? []).Where(d => d.RevokedAt is not null && _now.People?.ContainsKey(d.UserId) == true
            && known.GetValueOrDefault((d.UserId, d.Id))?.RevokedAt is null).ToList();
        _actions.AddRange(revoked.Select(d => new RevokeDevice(d)));

        var ended = (_now.Grants ?? []).Select(g => g.GrantId).ToHashSet(StringComparer.Ordinal);
        var inUse = (_before.Devices ?? []).Where(d => d.RevokedAt is null).Select(d => d.GrantId).OfType<string>().ToHashSet(StringComparer.Ordinal);
        // the record of an ended grant is let go of after a while, the disconnected device still names it. One that
        // another device of the person goes on using was not ended with it
        var named = revoked.Where(d => d.GrantId is not null && !inUse.Contains(d.GrantId)).Select(d => new GrantFact(d.GrantId!, d.UserId, d.SessionUid));
        _actions.AddRange((_before.Grants ?? []).Concat(named)
            .Where(g => !ended.Contains(g.GrantId)).DistinctBy(g => g.GrantId, StringComparer.Ordinal).Select(g => new EndGrant(g)));
    }

    // a sign-in that reached munni only after the night has no row here, and its token would make it one
    private void Suspensions() =>
        _actions.AddRange((_before.Suspended ?? new Dictionary<string, string>())
            .Where(p => _now.Suspended?.ContainsKey(p.Key) != true).OrderBy(p => p.Key, StringComparer.Ordinal).Select(p => new SuspendAgain(p.Key, p.Value)));

    private void Invitations()
    {
        if (_before.Invites is not { } invites) return;
        var open = invites.Where(i => i.Status == Pending).Select(i => i.Id).ToHashSet();
        _actions.AddRange((_now.Invites ?? []).Where(i => i.Status == Pending && Stood(i.Since) && !open.Contains(i.Id)).Select(i => new EndInvite(i.Id)));
    }

    private void Friendships()
    {
        var now = (_now.Friends ?? []).Where(f => Stood(f.Since)).ToList();
        if (Standing(AccessKinds.Friendships, now, _before.Friends) is not { } friends) return;
        var pairs = friends.ToDictionary(f => (f.UserAId, f.UserBId));
        foreach (var edge in now)
        {
            var then = pairs.GetValueOrDefault((edge.UserAId, edge.UserBId));
            // ended and asked for again since: the asking is not carried, the end is
            if (then is null || (edge.Status == Accepted && then.Status != Accepted)) _actions.Add(new EndFriendship(edge.Id));
            else if (edge.SpaceId is not null && !SameOffer(edge, then)) _actions.Add(new EmptyFriendRequest(edge.Id));
        }
    }

    private static bool SameOffer(FriendFact now, FriendFact then) => then.Id == now.Id && then.Status == Pending && then.SpaceId == now.SpaceId;

    private void OwnDevices()
    {
        if (_before.Pushes is { } pushes)
        {
            var kept = pushes.Select(p => (p.UserId, p.Endpoint)).ToHashSet();
            _actions.AddRange((_now.Pushes ?? []).Where(p => Stood(p.Since) && !kept.Contains((p.UserId, p.Endpoint))).Select(p => new EndPush(p.Id)));
        }
        if (_before.SyncDevices is { } devices)
        {
            var kept = devices.Select(d => (d.UserId, d.DeviceId, d.PublicJwk)).ToHashSet();
            _actions.AddRange((_now.SyncDevices ?? []).Where(d => Stood(d.Since) && !kept.Contains((d.UserId, d.DeviceId, d.PublicJwk))).Select(d => new EndSyncDevice(d.Id)));
        }
        if (_before.Ciphers is { } ciphers)
        {
            var kept = ciphers.Select(c => (c.UserId, c.ConnectionId)).ToHashSet();
            _actions.AddRange((_now.Ciphers ?? []).Where(c => Stood(c.Since) && !kept.Contains((c.UserId, c.ConnectionId))).Select(c => new EndCipher(c.Id)));
        }
    }

    private void Connections()
    {
        var now = (_now.Connections ?? []).Where(c => Stood(c.Since) && !_erasedPeople.Contains(c.UserId)).ToList();
        if (_before.AccountRefs is not { } refs) return;
        ExcludedAccounts(refs);
        if (Standing(AccessKinds.Connections, now, _before.Connections) is not { } connections) return;
        var live = connections.Select(c => (c.UserId, c.ConnectionId)).ToHashSet();
        var waiting = refs.Where(r => r.ConnectionId is not null && !r.Excluded).Select(r => (r.UserId, r.ConnectionId!)).ToHashSet();
        foreach (var connection in now.Where(c => !live.Contains((c.UserId, c.ConnectionId))))
        {
            // its accounts still name it: the sign-in ran out and waits to be renewed, nobody removed the connection
            if (waiting.Contains((connection.UserId, connection.ConnectionId))) LeaveAlone(AccessKinds.Connections);
            else _actions.Add(new EndConnection(connection.SessionId));
        }
        if (_before.HeldSessions is not { Count: > 0 } held) return;
        _actions.AddRange(now
            .Where(c => live.Contains((c.UserId, c.ConnectionId)) && held.Contains(c.SessionId) && _now.HeldSessions?.Contains(c.SessionId) != true)
            .Select(c => new HoldConnection(c.SessionId)));
    }

    private void ExcludedAccounts(IReadOnlyList<AccountRefFact> refs)
    {
        var excluded = refs.Where(r => r.Excluded).Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
        _actions.AddRange((_now.AccountRefs ?? [])
            .Where(r => !r.Excluded && !_erasedPeople.Contains(r.UserId) && excluded.Contains(r.Id))
            .Select(r => new ExcludeAccount(r.Id)));
    }

    private void Holders()
    {
        var now = (_now.Holders ?? []).Where(h => Stood(h.Since) && !_erasedPeople.Contains(h.UserId)).ToList();
        if (_before.Feeds is not { } feeds || _before.Holders is not { } holders) return;
        var caps = holders.ToDictionary(h => (h.FeedSpaceId, h.UserId), h => h.ReadCapSeq);
        foreach (var held in now.Where(h => feeds.ContainsKey(h.FeedSpaceId) && feeds[h.FeedSpaceId] != h.UserId))
        {
            if (!caps.TryGetValue((held.FeedSpaceId, held.UserId), out var cap)) _actions.Add(new EndHolding(held.FeedSpaceId, held.UserId));
            else if (cap is { } seq && (held.ReadCapSeq is not { } own || own > seq)) _actions.Add(new CapHolding(held.FeedSpaceId, held.UserId, seq));
        }
        foreach (var (feed, owner) in (_now.Feeds ?? new Dictionary<string, Guid>()).Where(f => !_erasedPeople.Contains(f.Value)))
        {
            // an account its holder deleted leaves no mark, and to end it here would erase what it holds
            if (!feeds.TryGetValue(feed, out var then)) LeaveAlone(AccessKinds.Holders);
            else if (then != owner) FormerOwner(feed, owner, now, caps);
        }
    }

    private void FormerOwner(string feed, Guid owner, List<HolderFact> now, Dictionary<(string, Guid), long?> caps)
    {
        if (caps.TryGetValue((feed, owner), out var cap) && cap is null) return;
        var goes = !caps.ContainsKey((feed, owner)) && now.Exists(h => h.FeedSpaceId == feed && h.UserId != owner && h.ReadCapSeq is null);
        if (goes) _actions.Add(new EndHolding(feed, owner));
        else LeaveAlone(AccessKinds.Holders);
    }

    private void AccountSharing()
    {
        var now = (_now.AccountLinks ?? []).Where(l => WentOn(l.SpaceId) && Stood(l.Since)).ToList();
        if (Standing(AccessKinds.AccountSharing, now, _before.AccountLinks) is not { } links) return;
        var kept = links.ToDictionary(l => (l.SpaceId, l.FeedSpaceId, l.AccountId));
        foreach (var link in now)
        {
            if (!kept.TryGetValue((link.SpaceId, link.FeedSpaceId, link.AccountId), out var then))
            {
                _actions.Add(new DetachAccount(link.Id));
                continue;
            }
            if (then.Archived && !link.Archived) _actions.Add(new ArchiveAccount(link.Id));
            if (string.CompareOrdinal(then.HistoryFrom, link.HistoryFrom) > 0) _actions.Add(new NarrowHistory(link.Id, then.HistoryFrom));
        }
    }

    private void OtherSharing()
    {
        var shops = (_now.StoreLinks ?? []).Where(l => WentOn(l.SpaceId) && Stood(l.Since)).ToList();
        if (Standing(AccessKinds.ShopSharing, shops, _before.StoreLinks) is { } shopLinks)
        {
            var kept = shopLinks.Select(l => (l.SpaceId, l.FeedSpaceId)).ToHashSet();
            _actions.AddRange(shops.Where(l => !kept.Contains((l.SpaceId, l.FeedSpaceId))).Select(l => new DetachShop(l.Id)));
        }
        var events = (_now.EventLinks ?? []).Where(l => WentOn(l.SpaceId) && _before.EventScopes?.Contains(l.EventSpaceId) == true && Stood(l.Since)).ToList();
        if (Standing(AccessKinds.EventSharing, events, _before.EventLinks) is { } eventLinks)
        {
            var kept = eventLinks.Select(l => (l.SpaceId, l.EventSpaceId)).ToHashSet();
            _actions.AddRange(events.Where(l => !kept.Contains((l.SpaceId, l.EventSpaceId))).Select(l => new UnlinkEvent(l.SpaceId, l.EventSpaceId)));
        }
    }

    private void SplitMembers()
    {
        if (_before.SplitMembers is not { } before) return;
        var then = before.ToDictionary(m => (m.SplitId, m.UserId));
        foreach (var split in (_now.SplitMembers ?? []).Where(m => m.State == SplitWords.Active).GroupBy(m => m.SplitId, StringComparer.Ordinal))
        {
            var changes = new List<AccessAction>();
            foreach (var member in split.Where(m => !_erasedPeople.Contains(m.UserId)))
            {
                // who leaves a shared event stays on its list, so a missing row means the event itself is gone
                if (!then.TryGetValue((member.SplitId, member.UserId), out var known)) LeaveAlone(AccessKinds.Splits);
                else if (known.State != SplitWords.Active) changes.Add(new LeaveSplit(member.SplitId, member.UserId, known.State));
                else if (member.Role == SplitWords.Owner && known.Role != SplitWords.Owner) changes.Add(new NarrowSplitRole(member.SplitId, member.UserId));
            }
            _actions.AddRange(SplitSuccessors([.. split], changes, then));
            _actions.AddRange(changes);
        }
    }

    private List<HandOverSplit> SplitSuccessors(List<SplitMemberFact> members, List<AccessAction> changes, Dictionary<(string, Guid), SplitMemberFact> then)
    {
        var losing = changes.Select(c => c is LeaveSplit gone ? gone.UserId : ((NarrowSplitRole)c).UserId).Concat(_erasedPeople).ToHashSet();
        var staying = members.Where(m => !losing.Contains(m.UserId)).ToList();
        if (staying.Count == members.Count || staying.Exists(m => m.Role == SplitWords.Owner)) return [];
        return [.. staying
            .Where(m => then.GetValueOrDefault((m.SplitId, m.UserId)) is { State: SplitWords.Active, Role: SplitWords.Owner })
            .Select(m => new HandOverSplit(m.SplitId, m.UserId))];
    }

    private void SplitInvitations()
    {
        if (_before.SplitLinks is { } links)
        {
            var uses = links.ToDictionary(l => l.Token, l => l.Uses, StringComparer.Ordinal);
            foreach (var link in (_now.SplitLinks ?? []).Where(l => Stood(l.Since)))
            {
                if (!uses.TryGetValue(link.Token, out var used)) _actions.Add(new EndSplitLink(link.Token));
                else if (used > link.Uses) _actions.Add(new SpendSplitLink(link.Token, used));
            }
        }
        if (_before.SplitRequests is { } requests)
        {
            // one an owner approved since asks again: it lets nobody in until an owner says yes
            var standing = requests.Where(r => r.Status != Refused).Select(r => r.Id).ToHashSet();
            _actions.AddRange(Open(_now.SplitRequests).Where(r => !standing.Contains(r.Id)).Select(r => new RefuseSplitRequest(r.Id)));
        }
        if (_before.SplitFriendInvites is { } invites)
        {
            var standing = invites.Where(i => i.Status == SplitWords.Pending).Select(i => i.Id).ToHashSet();
            _actions.AddRange(Open(_now.SplitFriendInvites).Where(i => !standing.Contains(i.Id)).Select(i => new CancelSplitInvite(i.Id)));
        }
    }

    private IEnumerable<SplitAskFact> Open(IReadOnlyList<SplitAskFact>? asks) =>
        (asks ?? []).Where(a => a.Status == SplitWords.Pending && Stood(a.Since));
}
