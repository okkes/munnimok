using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Connectors;

public sealed record RemovedConnectionCounts(int Forgotten, int Reserved, int Tombstoned, int Unproven);

// the hub's removal ended the binding but kept the connection's account references, so their reserved rows never
// settled. A missing binding alone proves nothing (an expired session drops it while the connection waits to be signed
// in again): only the person's own tombstoned connection row, with no binding left, says the connection is gone
public static class RemovedConnectionRepair
{
    public const string SettingKey = "repair:removed-connections:2026-12-08";

    public static async Task<RemovedConnectionCounts?> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return null;
        var counts = await RepairAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{counts} at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "removed-connection repair: {Forgotten} account reference(s) of removed connections forgotten, {Reserved} reserved row(s) they tracked ({Tombstoned} tombstoned, the rest handed to a live reference); {Unproven} reference(s) without a binding left alone",
                counts.Forgotten, counts.Reserved, counts.Tombstoned, counts.Unproven);
        }
        return counts;
    }

    public static async Task<RemovedConnectionCounts> RepairAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var bound = (await db.ConnectorSessions.Select(s => new { s.UserId, s.ConnectionId }).ToListAsync(ct))
            .Select(s => (s.UserId, s.ConnectionId))
            .ToHashSet();
        var unbound = (await db.ConnectorAccountRefs.Where(a => a.ConnectionId != null).ToListAsync(ct))
            .Where(a => !bound.Contains((a.UserId, a.ConnectionId!)))
            .ToList();
        if (unbound.Count == 0) return new RemovedConnectionCounts(0, 0, 0, 0);

        var connectionIds = unbound.Select(a => a.ConnectionId!).Distinct().ToList();
        var listed = await db.EntityRows
            .Where(r => r.Entity == ReceiptFeeds.StoreConnEntity && connectionIds.Contains(r.EntityId))
            .Select(r => new { r.SpaceId, r.EntityId, r.Deleted })
            .ToListAsync(ct);
        var feedIds = listed.Select(r => r.SpaceId).Distinct().ToList();
        var owners = await db.FeedSpaces.Where(f => feedIds.Contains(f.Id)).ToDictionaryAsync(f => f.Id, f => f.OwnerUserId, ct);
        // a connection row still live anywhere outweighs a tombstone, and only the person's own feed speaks for them
        var live = listed.Where(r => !r.Deleted).Select(r => r.EntityId).ToHashSet(StringComparer.Ordinal);
        var removed = listed
            .Where(r => r.Deleted && !live.Contains(r.EntityId) && owners.ContainsKey(r.SpaceId))
            .Select(r => (owners[r.SpaceId], r.EntityId))
            .ToHashSet();
        var dead = unbound.Where(a => removed.Contains((a.UserId, a.ConnectionId!))).ToList();
        if (dead.Count == 0) return new RemovedConnectionCounts(0, 0, 0, unbound.Count);

        var deadIds = dead.Select(a => a.Id).ToList();
        var reserved = await db.ConnectorPendingTxs.Where(p => deadIds.Contains(p.AccountRefId)).Select(p => p.EntityId).Distinct().CountAsync(ct);
        var tombstoned = await PendingHandover.HandOverAsync(db, dead, ct);
        db.ConnectorAccountRefs.RemoveRange(dead);
        await db.SaveChangesAsync(ct);
        return new RemovedConnectionCounts(dead.Count, reserved, tombstoned, unbound.Count - dead.Count);
    }
}
