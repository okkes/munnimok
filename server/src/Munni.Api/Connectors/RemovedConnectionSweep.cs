using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Connectors;

// Ended and StillBound count connections, not references: removed in the app while a binding stood here. StillBound is
// what is left where no control plane runs to end them at
public sealed record RemovedConnectionCounts(int Forgotten, int Reserved, int Tombstoned, int Unproven, int StillBound, int Ended = 0);

// a removal an older app made, or one that never reached the relay, leaves the connection's account references behind,
// and their reserved rows never settle. A missing binding alone proves nothing (an ended sign-in drops it while the
// connection waits to be signed in again): only the person's own tombstoned connection row, with no live row left, does.
// A binding the proven removal left standing is ended as the relay's disconnect ends one: the scheduler kept fetching it
public static class RemovedConnectionSweep
{
    public static async Task<RemovedConnectionCounts> SweepAsync(
        AppDbContext db, ILogger logger, CancellationToken ct, ConnectorDisconnector? connectors = null)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        var counts = await SettleAsync(db, ct, connectors);
        if ((counts.Forgotten > 0 || counts.StillBound > 0 || counts.Ended > 0) && logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "removed connections: {Ended} binding(s) of a connection removed in the app ended and forgotten; {Forgotten} account reference(s) forgotten, {Reserved} reserved row(s) they tracked ({Tombstoned} tombstoned, the rest handed to a live reference); {StillBound} connection(s) removed in the app still bound here; {Unproven} reference(s) without a binding left alone",
                counts.Ended, counts.Forgotten, counts.Reserved, counts.Tombstoned, counts.StillBound, counts.Unproven);
        }
        return counts;
    }

    public static async Task<RemovedConnectionCounts> SettleAsync(AppDbContext db, CancellationToken ct, ConnectorDisconnector? connectors = null)
    {
        ArgumentNullException.ThrowIfNull(db);
        // told in the background: a start waits for nobody
        var ended = connectors is null ? 0 : await EndRemovedAsync(db, null, connectors.ForgetSessionAsync, ct);
        var bound = (await db.ConnectorSessions.Select(s => new { s.UserId, s.ConnectionId }).ToListAsync(ct))
            .Select(s => (s.UserId, s.ConnectionId))
            .ToHashSet();
        var unbound = (await db.ConnectorAccountRefs.Where(a => a.ConnectionId != null).ToListAsync(ct))
            .Where(a => !bound.Contains((a.UserId, a.ConnectionId!)))
            .ToList();
        var removed = await RemovedAsync(db, [.. unbound.Select(a => a.ConnectionId!), .. bound.Select(b => b.ConnectionId)], ct);
        var stillBound = bound.Count(removed.Contains);
        var dead = unbound.Where(a => removed.Contains((a.UserId, a.ConnectionId!))).ToList();
        if (dead.Count == 0) return new RemovedConnectionCounts(0, 0, 0, unbound.Count, stillBound, ended);

        var deadIds = dead.Select(a => a.Id).ToList();
        var reserved = await db.ConnectorPendingTxs.Where(p => deadIds.Contains(p.AccountRefId)).Select(p => p.EntityId).Distinct().CountAsync(ct);
        await AccountSourceBook.RetireAsync(db, dead, DateTimeOffset.UtcNow, ct);
        var tombstoned = await PendingHandover.HandOverAsync(db, dead, ct);
        db.ConnectorAccountRefs.RemoveRange(dead);
        await db.SaveChangesAsync(ct);
        return new RemovedConnectionCounts(dead.Count, reserved, tombstoned, unbound.Count - dead.Count, stillBound, ended);
    }

    /// <summary>
    /// Ends every binding whose connection the person proved removed, of the named connections or of all of them:
    /// forgotten with its references and signed out at the party where it can be (an aggregator's consent with it).
    /// </summary>
    /// <param name="db">the database the bindings are in</param>
    /// <param name="connectionIds">the connections to look at; null for all of them</param>
    /// <param name="end">ends one session; false when it was not there any more</param>
    /// <param name="ct">stops between two sessions</param>
    public static async Task<int> EndRemovedAsync(
        AppDbContext db, IReadOnlyCollection<string>? connectionIds, Func<string, CancellationToken, Task<bool>> end, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(end);
        var sessions = connectionIds is null
            ? await db.ConnectorSessions.AsNoTracking().Select(s => new { s.Id, s.UserId, s.ConnectionId }).ToListAsync(ct)
            : await db.ConnectorSessions.AsNoTracking().Where(s => connectionIds.Contains(s.ConnectionId))
                .Select(s => new { s.Id, s.UserId, s.ConnectionId }).ToListAsync(ct);
        if (sessions.Count == 0) return 0;

        var removed = await RemovedAsync(db, [.. sessions.Select(s => s.ConnectionId)], ct);
        var ended = 0;
        foreach (var session in sessions.Where(s => removed.Contains((s.UserId, s.ConnectionId))))
        {
            if (await end(session.Id, ct)) ended++;
        }
        return ended;
    }

    /// <summary>The (owner, connection) pairs whose connection row the owner tombstoned in a feed of their own.</summary>
    private static async Task<HashSet<(Guid, string)>> RemovedAsync(AppDbContext db, List<string> connectionIds, CancellationToken ct)
    {
        var ids = connectionIds.Distinct(StringComparer.Ordinal).ToList();
        if (ids.Count == 0) return [];
        var listed = await db.EntityRows
            .Where(r => r.Entity == ReceiptFeeds.StoreConnEntity && ids.Contains(r.EntityId))
            .Select(r => new { r.SpaceId, r.EntityId, r.Deleted })
            .ToListAsync(ct);
        var feedIds = listed.Select(r => r.SpaceId).Distinct().ToList();
        var owners = await db.FeedSpaces.Where(f => feedIds.Contains(f.Id)).ToDictionaryAsync(f => f.Id, f => f.OwnerUserId, ct);
        // a connection row still live anywhere outweighs a tombstone, and only the person's own feed speaks for them
        var live = listed.Where(r => !r.Deleted).Select(r => r.EntityId).ToHashSet(StringComparer.Ordinal);
        return listed
            .Where(r => r.Deleted && !live.Contains(r.EntityId) && owners.ContainsKey(r.SpaceId))
            .Select(r => (owners[r.SpaceId], r.EntityId))
            .ToHashSet();
    }
}
