using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Auth;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Events;
using Munni.Api.Social;
using Munni.Api.Splits;

namespace Munni.Api.Sync;

/// <summary>What a finished pass did, as kept beside the restore it belongs to: counts and kinds, never who or what.
/// <c>Whole</c>: false when something of who has access stands as the night had it. <c>WithoutOwner</c>: spaces whose
/// owner since the night is somebody the night does not know as a member.</summary>
public sealed record AccessCarried(
    DateTimeOffset At, bool Whole, IReadOnlyDictionary<string, int> Done, IReadOnlyDictionary<string, int> LeftAlone,
    IReadOnlyList<string> Unread, int WithoutOwner);

// a restore puts back who had access that night. The database it replaced stands beside it under the name the restore
// wrote down, so who lost access since loses it again before anybody is answered. Once per restore: the row written with
// the last change ends it, and every step finds nothing left to do when a start that was cut short is made again
public sealed class RestoreAccessCarry(
    AppDbContext db, IAccessBefore before, AccountDeletion deletion, ConnectorDisconnector? connectors, TimeProvider time, ILogger logger)
{
    public const string NotCarried =
        "restore access: the database from before the restore could not be used — nobody is let in on who had access at the backup; it is asked again every minute, and deploy/nas/README.md names the way out";

    /// <summary>The start said already that it could not be read: asked again in the background, it is no second error.</summary>
    public bool Again { get; init; }

    /// <summary>Beside each other these do not say who has access: a sign-in that waits to be renewed, a space nobody has here.</summary>
    private static readonly HashSet<string> NotAboutAccess = new(StringComparer.Ordinal) { AccessKinds.Connections, AccessKinds.Spaces };

    private readonly Dictionary<string, int> _done = new(StringComparer.Ordinal);

    /// <summary>Every start, and again while people wait for it: finishes what the newest restore still owes. Never stops
    /// the API from starting.</summary>
    public static Task<AccessCarried?> RunAsync(IServiceProvider services, ILogger logger, bool again, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(services);
        var db = services.GetRequiredService<AppDbContext>();
        return new RestoreAccessCarry(
            db, new PostgresAccessBefore(db.Database.GetConnectionString() ?? ""), services.GetRequiredService<AccountDeletion>(),
            services.GetService<ConnectorDisconnector>(), services.GetRequiredService<TimeProvider>(), logger) { Again = again }.RunOnceAsync(ct);
    }

    public async Task<AccessCarried?> RunOnceAsync(CancellationToken ct)
    {
        var carried = await TryCarryAsync(ct);
        // not caught: a start that answers without the hold would go on fetching for connections somebody removed
        await HoldUnsureAsync(ct);
        return carried;
    }

    private async Task<AccessCarried?> TryCarryAsync(CancellationToken ct)
    {
        try
        {
            return await CarryAsync(ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            db.ChangeTracker.Clear();
            logger.Log(Again ? LogLevel.Debug : LogLevel.Error, ex, NotCarried);
            return null;
        }
    }

    private async Task<AccessCarried?> CarryAsync(CancellationToken ct)
    {
        var generation = await RestoreGenerations.CurrentAsync(db, ct);
        if (generation == RestoreGenerations.None) return null;
        if (await SettingAsync(RestoreGenerations.CarriedPrefix + generation, ct) is not null) return null;
        // none is named for a server that was made anew: what stood there before was empty and says nothing
        if (await SettingAsync(RestoreGenerations.BeforePrefix + generation, ct) is not { } database) return null;
        var mode = RestoreGenerations.ModeOf(await SettingAsync(RestoreGenerations.KeyPrefix + generation, ct));

        var then = await before.ReadAsync(database, ct);
        var now = await LiveAccess.ReadAsync(db, ct);
        if (RestoreAccessRule.SaysNothing(now, then)) throw new InvalidOperationException("the database from before holds no people, spaces or members");
        var restoredAt = RestoreAccessRule.MomentOf(generation);
        var plan = RestoreAccessRule.Plan(now, then, mode, restoredAt);

        // what the night does not hold is written with the closing row: nothing else of the pass comes after it
        foreach (var action in plan.Actions.Where(a => a is not KeepForOwners)) await ApplyAsync(action, ct);
        await NarrowAgainAsync(then, mode, restoredAt, ct);
        if (!plan.Unread.Contains(AccessKinds.Connections)) await ReleaseProvenAsync(generation, then, ct);
        foreach (var action in plan.Actions.OfType<KeepForOwners>()) await ApplyAsync(action, ct);

        var carried = new AccessCarried(
            time.GetUtcNow(), plan.Unread.Count == 0 && plan.LeftAlone.Keys.All(NotAboutAccess.Contains),
            _done, plan.LeftAlone, plan.Unread, await WithoutOwnerAsync(now, ct));
        db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.CarriedPrefix + generation, Value = JsonSerializer.Serialize(carried) });
        await db.SaveChangesAsync(ct);
        Report(carried);
        return carried;
    }

    // which connections were removed since the backup is not known: every one it holds waits for its owner's word
    private async Task HoldUnsureAsync(CancellationToken ct)
    {
        var generation = await RestoreGenerations.CurrentAsync(db, ct);
        if (generation == RestoreGenerations.None || await SettingAsync(RestoreGenerations.HeldPrefix + generation, ct) is not null) return;
        if (!await UnsureAsync(generation, ct)) return;
        var now = time.GetUtcNow();
        // whole seconds: the database keeps fewer digits than the clock gives, and a later pass compares this moment
        now = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerSecond));
        var restoredAt = RestoreAccessRule.MomentOf(generation);
        var sessions = await db.ConnectorSessions.Where(s => s.HeldAt == null).ToListAsync(ct);
        var unsure = sessions.Where(s => restoredAt is not { } at || s.CreatedAt <= at).ToList();
        // a connection made after the restore is told by its moment: none to hold now is none at any later start
        if (unsure.Count == 0 && restoredAt is not null) return;
        foreach (var session in unsure) await ConnectorGate.HoldAsync(db, session, now, ct);
        db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.HeldPrefix + generation, Value = now.ToString("O", CultureInfo.InvariantCulture) });
        await db.SaveChangesAsync(ct);
        logger.LogWarning("restore access: {Count} bank and shop connection(s) are on hold until their owner confirms or removes them: nothing can say which were removed since the backup", unsure.Count);
    }

    private async Task<bool> UnsureAsync(string generation, CancellationToken ct)
    {
        if (await SettingAsync(RestoreGenerations.HoldPrefix + generation, ct) is not null) return true;
        if (await SettingAsync(RestoreGenerations.CarriedPrefix + generation, ct) is { } carried)
        {
            return JsonSerializer.Deserialize<AccessCarried>(carried)!.Unread.Contains(AccessKinds.Connections);
        }
        return await SettingAsync(RestoreGenerations.BeforePrefix + generation, ct) is not null;
    }

    // the database from before could be read after all: what stood there unheld was not removed, so its hold has no reason left
    private async Task ReleaseProvenAsync(string generation, AccessState then, CancellationToken ct)
    {
        if (await SettingAsync(RestoreGenerations.HeldPrefix + generation, ct) is not { } since) return;
        var heldAt = DateTimeOffset.Parse(since, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);
        var stood = (then.Connections ?? []).Where(c => then.HeldSessions?.Contains(c.SessionId) != true).Select(c => (c.UserId, c.ConnectionId)).ToHashSet();
        var held = await db.ConnectorSessions.Where(s => s.HeldAt == heldAt).ToListAsync(ct);
        foreach (var session in held.Where(s => stood.Contains((s.UserId, s.ConnectionId)))) session.HeldAt = null;
        await db.SaveChangesAsync(ct);
    }

    private async Task<string?> SettingAsync(string key, CancellationToken ct) =>
        await db.AppSettings.AsNoTracking().Where(s => s.Key == key).Select(s => s.Value).FirstOrDefaultAsync(ct);

    // the paths below make somebody an owner when the last one goes: whoever the database from before does not know as one
    // is put back to the role it names
    private async Task NarrowAgainAsync(AccessState then, string mode, DateTimeOffset? restoredAt, CancellationToken ct)
    {
        var again = RestoreAccessRule.Plan(await LiveAccess.ReadAsync(db, ct), then, mode, restoredAt);
        foreach (var role in again.Actions.OfType<NarrowRole>()) await NarrowAsync(role, ct);
        await db.SaveChangesAsync(ct);
    }

    private async Task<int> WithoutOwnerAsync(AccessState night, CancellationToken ct)
    {
        var members = await db.SpaceMembers.AsNoTracking().Select(m => new { m.SpaceId, m.Role }).ToListAsync(ct);
        var owned = members.Where(m => SpaceRoles.IsOwner(m.Role)).Select(m => m.SpaceId).ToHashSet(StringComparer.Ordinal);
        var ownedThatNight = (night.Members ?? []).Where(m => SpaceRoles.IsOwner(m.Role)).Select(m => m.SpaceId).ToHashSet(StringComparer.Ordinal);
        return members.Select(m => m.SpaceId).Distinct(StringComparer.Ordinal)
            .Count(id => !owned.Contains(id) && ownedThatNight.Contains(id) && night.Feeds?.ContainsKey(id) != true);
    }

    private void Report(AccessCarried carried)
    {
        if (logger.IsEnabled(LogLevel.Information))
        {
            foreach (var (kind, count) in carried.Done) logger.LogInformation("restore access: {Kind}: {Count} taken away since the backup, taken away again", kind, count);
            foreach (var (kind, count) in carried.LeftAlone) logger.LogInformation("restore access: {Kind}: {Count} left as the backup had it", kind, count);
        }
        if (carried.Unread.Count > 0 && logger.IsEnabled(LogLevel.Warning))
        {
            logger.LogWarning("restore access: could not be read from the database from before and stands as the backup had it: {Kinds}", string.Join(", ", carried.Unread));
        }
        if (carried.WithoutOwner > 0) logger.LogWarning("restore access: {Count} space(s) have no owner left and need one by hand", carried.WithoutOwner);
    }

    private async Task ApplyAsync(AccessAction action, CancellationToken ct)
    {
        var acted = action switch
        {
            HandOver or RemoveMember or NarrowRole => await MemberAsync(action, ct),
            EraseAccount or FinishErasure => await AccountAsync(action, ct),
            EraseSpace or KeepErased or KeepForOwners => await SpaceAsync(action, ct),
            RevokeDevice or EndGrant or EndPush or EndSyncDevice or EndCipher => await DeviceAsync(action, ct),
            EndInvite or EmptyFriendRequest or EndFriendship => await PersonAsync(action, ct),
            SuspendAgain suspended => await SuspendAsync(suspended, ct),
            EndConnection or HoldConnection or ExcludeAccount or EndHolding or CapHolding => await BankAsync(action, ct),
            DetachAccount or ArchiveAccount or NarrowHistory or DetachShop or UnlinkEvent => await SharingAsync(action, ct),
            _ => await SplitAsync(action, ct),
        };
        if (acted) _done[action.Kind] = _done.GetValueOrDefault(action.Kind) + 1;
        // the row that ends the pass goes with the last of these
        if (action is not KeepForOwners) await db.SaveChangesAsync(ct);
    }

    private async Task<bool> MemberAsync(AccessAction action, CancellationToken ct)
    {
        switch (action)
        {
            case HandOver next:
                if (await db.SpaceMembers.FindAsync([next.SpaceId, next.UserId], ct) is not { } heir) return false;
                heir.Role = SpaceRoles.Owner;
                return false;
            case RemoveMember gone:
                if (await db.SpaceMembers.FindAsync([gone.SpaceId, gone.UserId], ct) is not { } member) return false;
                await SocialEndpoints.RemoveMembershipAsync(db, gone.SpaceId, gone.UserId, member, ct);
                return true;
            default:
                return await NarrowAsync((NarrowRole)action, ct);
        }
    }

    private async Task<bool> NarrowAsync(NarrowRole narrow, CancellationToken ct)
    {
        if (await db.SpaceMembers.FindAsync([narrow.SpaceId, narrow.UserId], ct) is not { } member || member.Role == narrow.Role) return false;
        if (SpaceRoles.IsOwner(member.Role)) await SocialEndpoints.WithdrawInvitationsAsync(db, narrow.SpaceId, narrow.UserId, ct);
        member.Role = narrow.Role;
        return true;
    }

    private async Task<bool> AccountAsync(AccessAction action, CancellationToken ct)
    {
        if (action is EraseAccount gone)
        {
            if (await db.Users.FindAsync([gone.UserId], ct) is not { } user) return false;
            // a step that fails is kept and tried again by the background service; the sign-in lets go of the account first
            await deletion.DeleteUserAsync(user, gone.DeleteIdentity);
            return true;
        }
        var owed = ((FinishErasure)action).Erasure;
        if (await db.AccountErasures.FindAsync([owed.Id], ct) is not null) return false;
        db.AccountErasures.Add(new AccountErasure
        {
            Id = owed.Id,
            UserId = owed.UserId,
            Sub = owed.Sub,
            DeleteIdentity = owed.DeleteIdentity,
            ControlPlaneDone = owed.ControlPlaneDone,
            IdentityDone = owed.IdentityDone,
            CreatedAt = owed.CreatedAt,
            NextAttemptAt = time.GetUtcNow(),
        });
        return true;
    }

    private async Task<bool> SpaceAsync(AccessAction action, CancellationToken ct)
    {
        switch (action)
        {
            case EraseSpace gone:
                return await EraseAsync(gone.SpaceId, ct);
            case KeepErased kept:
                if (await db.ErasedSpaces.FindAsync([kept.SpaceId], ct) is not null) return false;
                db.ErasedSpaces.Add(new ErasedSpace { SpaceId = kept.SpaceId });
                return true;
            default:
                var (spaceId, owners) = (KeepForOwners)action;
                return await RestoreGenerations.KeepForOwnersAsync(db, spaceId, owners, ct);
        }
    }

    private async Task<bool> EraseAsync(string spaceId, CancellationToken ct)
    {
        if (await db.Spaces.FindAsync([spaceId], ct) is null) return false;
        List<string> scopes = [];
        if (await EventScopes.IsScopeAsync(db, spaceId))
        {
            db.SpaceEventLinks.RemoveRange(await db.SpaceEventLinks.Where(l => l.EventSpaceId == spaceId).ToListAsync(ct));
            await EventScopes.SealAsync(db, spaceId, ct);
        }
        else
        {
            scopes = await SpaceErasure.SealAsync(db, spaceId, ct);
        }
        await db.SaveChangesAsync(ct);
        // what is erased a table at a time must not be written again from here
        db.ChangeTracker.Clear();
        foreach (var gone in scopes.Prepend(spaceId)) await SpaceErasure.EraseRowsAsync(db, gone, ct);
        return true;
    }

    private async Task<bool> DeviceAsync(AccessAction action, CancellationToken ct)
    {
        switch (action)
        {
            case RevokeDevice revoke:
                return await RevokeAsync(revoke.Device, ct);
            case EndGrant { Grant: var grant }:
                // unconfirmed again: the sign-in service was put back too, and there the grant lives
                await DeviceGrants.RecordAsync(db, grant.UserId, grant.GrantId, grant.SessionUid, time.GetUtcNow());
                return true;
            case EndPush push:
                return await RemoveAsync(db.PushSubscriptions, push.Id, ct);
            case EndSyncDevice device:
                return await RemoveAsync(db.ConnectionSyncDevices, device.Id, ct);
            default:
                return await RemoveAsync(db.ConnectionCiphers, ((EndCipher)action).Id, ct);
        }
    }

    // a device that signed in after the night has no row here: without one it would be a new device at its next request
    private async Task<bool> RevokeAsync(DeviceFact revoked, CancellationToken ct)
    {
        var at = revoked.RevokedAt ?? time.GetUtcNow();
        if (await db.UserDevices.FindAsync([revoked.UserId, revoked.Id], ct) is { } device)
        {
            device.RevokedAt ??= at;
            return true;
        }
        db.UserDevices.Add(new UserDevice
        {
            Id = revoked.Id, UserId = revoked.UserId, CreatedAt = at, LastSeenAt = at, RevokedAt = at, GrantId = revoked.GrantId, SessionUid = revoked.SessionUid,
        });
        return true;
    }

    private static async Task<bool> RemoveAsync<T>(DbSet<T> set, object id, CancellationToken ct) where T : class
    {
        if (await set.FindAsync([id], ct) is not { } row) return false;
        set.Remove(row);
        return true;
    }

    // the sign-in service may have been put back too, or never heard of it: it is told what stands here
    private async Task<bool> SuspendAsync(SuspendAgain again, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        if (!await AccessSuspensions.SuspendAsync(db, again.Sub, again.By, now, ct)) return false;
        await SignInStandings.OweAsync(db, again.Sub, now, ct);
        return true;
    }

    private async Task<bool> PersonAsync(AccessAction action, CancellationToken ct)
    {
        switch (action)
        {
            case EndInvite invite:
                return await RemoveAsync(db.SpaceInvites, invite.Id, ct);
            case EndFriendship friendship:
                return await RemoveAsync(db.Friendships, friendship.Id, ct);
            default:
                if (await db.Friendships.FindAsync([((EmptyFriendRequest)action).Id], ct) is not { } request) return false;
                request.SpaceId = null;
                request.SpaceRole = null;
                request.SpaceName = null;
                return true;
        }
    }

    private async Task<bool> BankAsync(AccessAction action, CancellationToken ct)
    {
        switch (action)
        {
            case EndConnection { SessionId: var session }:
                // told in the background: this start waits for nobody
                if (connectors is not null) return await connectors.ForgetSessionAsync(session, ct);
                if (await db.ConnectorSessions.FindAsync([session], ct) is not { } unasked) return false;
                await ConnectorEnds.OweAsync(db, unasked, time.GetUtcNow(), ct);
                db.ConnectorSessions.Remove(unasked);
                return true;
            case HoldConnection { SessionId: var waiting }:
                if (await db.ConnectorSessions.FindAsync([waiting], ct) is not { HeldAt: null } open) return false;
                await ConnectorGate.HoldAsync(db, open, time.GetUtcNow(), ct);
                return true;
            case ExcludeAccount { AccountRefId: var id }:
                if (await db.ConnectorAccountRefs.FindAsync([id], ct) is not { Excluded: false } reference) return false;
                reference.Excluded = true;
                return true;
            case EndHolding ended:
                if (await db.FeedSpaces.FindAsync([ended.FeedSpaceId], ct) is not { } feed) return false;
                await FeedDeletion.RemoveMyViewAsync(db, feed, ended.UserId);
                return true;
            default:
                var (feedId, holder, seq) = (CapHolding)action;
                if (await db.FeedOwners.FindAsync([feedId, holder], ct) is not { } held) return false;
                // the log is shorter than it was: what is fetched again would otherwise fall under a cap from before
                var head = await db.Spaces.Where(s => s.Id == feedId).Select(s => s.LastSeq).FirstOrDefaultAsync(ct);
                held.ReadCapSeq = Math.Min(seq, head);
                return true;
        }
    }

    private async Task<bool> SharingAsync(AccessAction action, CancellationToken ct)
    {
        switch (action)
        {
            case DetachShop shop:
                if (await db.SpaceStoreLinks.FindAsync([shop.LinkId], ct) is not { } store) return false;
                await StoreLinkEndpoints.ForgetAsync(db, [store]);
                return true;
            case UnlinkEvent(var spaceId, var scopeId):
                if (await db.SpaceEventLinks.FindAsync([spaceId, scopeId], ct) is not { } link) return false;
                await UnlinkAsync(link, ct);
                return true;
            case DetachAccount detach:
                if (await db.SpaceAccountLinks.FindAsync([detach.LinkId], ct) is not { } account) return false;
                await AccountEndpoints.DetachAsync(db, account);
                return true;
            case ArchiveAccount archive:
                if (await db.SpaceAccountLinks.FindAsync([archive.LinkId], ct) is not { Archived: false } open) return false;
                await AccountEndpoints.ArchiveAsync(db, open.SpaceId, [open]);
                return true;
            default:
                var narrow = (NarrowHistory)action;
                if (await db.SpaceAccountLinks.FindAsync([narrow.LinkId], ct) is not { } dated) return false;
                await AccountEndpoints.NarrowHistoryAsync(db, dated, narrow.HistoryFrom);
                return true;
        }
    }

    private async Task UnlinkAsync(SpaceEventLink link, CancellationToken ct)
    {
        var scopeId = link.EventSpaceId;
        if (!await EventScopes.LeaveSpaceAsync(db, link, ct)) return;
        await db.SaveChangesAsync(ct);
        db.ChangeTracker.Clear();
        await SpaceErasure.EraseRowsAsync(db, scopeId, ct);
    }

    private async Task<bool> SplitAsync(AccessAction action, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        switch (action)
        {
            case HandOverSplit(var splitId, var userId):
                if (await db.SplitMembers.FindAsync([splitId, userId], ct) is { } heir) heir.Role = SplitWords.Owner;
                return false;
            case LeaveSplit(var splitId, var userId, var state):
                if (await db.SplitMembers.FindAsync([splitId, userId], ct) is not { State: SplitWords.Active } leaver) return false;
                SplitStore.Gone(leaver, state, now);
                return true;
            case NarrowSplitRole(var splitId, var userId):
                if (await db.SplitMembers.FindAsync([splitId, userId], ct) is not { } owner) return false;
                owner.Role = SplitWords.Contributor;
                return true;
            case EndSplitLink link:
                return await RemoveAsync(db.SplitInvites, link.Token, ct);
            case SpendSplitLink(var token, var uses):
                if (await db.SplitInvites.FindAsync([token], ct) is not { } spent) return false;
                spent.Uses = uses;
                return true;
            case RefuseSplitRequest request:
                if (await db.SplitJoinRequests.FindAsync([request.Id], ct) is not { } asked) return false;
                (asked.Status, asked.AnsweredAt) = ("refused", now);
                return true;
            default:
                if (await db.SplitFriendInvites.FindAsync([((CancelSplitInvite)action).Id], ct) is not { } invited) return false;
                (invited.Status, invited.AnsweredAt) = ("cancelled", now);
                return true;
        }
    }
}
