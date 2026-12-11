using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Events;

/// once a payment leaves an event the other spaces stop reading it: emptied in the row and in every change of the log, a
/// pull from any cursor or a bootstrap finds nothing of it. Nothing here deletes a row: the caller's push still writes
public static class EventContentPurge
{
    private const string AtField = "at";

    // what the devices match a claim by; the rest, the card with it, goes
    private static readonly HashSet<string> ClaimKeeps = new(StringComparer.Ordinal)
    {
        EventScopes.EventIdField, EventScopes.TxIdField, EventScopes.KeyField, EventScopes.ClaimSpaceField, EventScopes.HomeField, AtField,
    };

    private static readonly HashSet<string> FileKeeps = new(StringComparer.Ordinal) { EventScopes.EventIdField, EventScopes.ClaimIdField };

    /// <summary>After a push was merged, before it is saved. The row's state after the merge decides, not the op: a stale
    /// change that arrives after the end is emptied too.</summary>
    public static async Task DropAsync(AppDbContext db, Space scope, IReadOnlyList<SyncOpDto> applied, CancellationToken ct = default)
    {
        var ended = await EmptyEndedClaimsAsync(db, scope.Id, Touched(applied, EventScopes.TxEntity), ct);
        await EndFilesAsync(db, scope, Touched(applied, EventScopes.FileEntity), ended, ct);
    }

    /// <summary>A space that leaves an event takes its payments along: ended by server ops, so every device of the other
    /// spaces sees them go. The caller saves.</summary>
    public static async Task LeaveAsync(AppDbContext db, string scopeId, string spaceId, CancellationToken ct = default)
    {
        if (await db.Spaces.FindAsync([scopeId], ct) is not { } scope) return;
        // a claim this same push wrote is not in the database yet
        await db.EntityRows.Where(r => r.SpaceId == scopeId && r.Entity == EventScopes.TxEntity && !r.Deleted).LoadAsync(ct);
        var claims = db.EntityRows.Local
            .Where(r => r.SpaceId == scopeId && r.Entity == EventScopes.TxEntity && !r.Deleted
                        && EventScopes.Text(EventScopes.Parse(r.DataJson), EventScopes.ClaimSpaceField) == spaceId)
            .ToList();
        if (claims.Count == 0) return;
        await EndAsync(db, scope, claims);
        var ended = await EmptyEndedClaimsAsync(db, scopeId, [.. claims.Select(c => c.EntityId)], ct);
        await EndFilesAsync(db, scope, [], ended, ct);
    }

    private static List<string> Touched(IReadOnlyList<SyncOpDto> applied, string entity) =>
        [.. applied.Where(op => op.Entity == entity).Select(op => op.EntityId).Distinct(StringComparer.Ordinal)];

    private static async Task<HashSet<string>> EmptyEndedClaimsAsync(AppDbContext db, string scopeId, IReadOnlyList<string> claimIds, CancellationToken ct)
    {
        var ended = new HashSet<string>(StringComparer.Ordinal);
        foreach (var claimId in claimIds)
        {
            // a change made after the end brought the claim back: what it holds is the space's to show again
            if (await db.EntityRows.FindAsync([scopeId, EventScopes.TxEntity, claimId], ct) is not { Deleted: true } row) continue;
            await EmptyAsync(db, row, ClaimKeeps, ct);
            ended.Add(claimId);
        }
        return ended;
    }

    private static async Task EndFilesAsync(AppDbContext db, Space scope, IReadOnlyList<string> fileIds, IReadOnlySet<string> endedClaims, CancellationToken ct)
    {
        var files = new List<EntityRow>();
        foreach (var fileId in fileIds)
        {
            if (await db.EntityRows.FindAsync([scope.Id, EventScopes.FileEntity, fileId], ct) is { } row) files.Add(row);
        }
        files = [.. files.Concat(await FilesOfAsync(db, scope.Id, endedClaims, ct)).Distinct()];
        var orphans = new List<EntityRow>();
        foreach (var file in files.Where(f => !f.Deleted))
        {
            if (!await ClaimLivesAsync(db, scope.Id, file, ct)) orphans.Add(file);
        }
        await EndAsync(db, scope, orphans);
        foreach (var file in files.Where(f => f.Deleted)) await EmptyAsync(db, file, FileKeeps, ct);
    }

    private static async Task<bool> ClaimLivesAsync(AppDbContext db, string scopeId, EntityRow file, CancellationToken ct) =>
        EventScopes.Text(EventScopes.Parse(file.DataJson), EventScopes.ClaimIdField) is { } claimId
        && await db.EntityRows.FindAsync([scopeId, EventScopes.TxEntity, claimId], ct) is { Deleted: false };

    // a picture's row is large: the database picks the claim's out by its id, and only those are read
    private static async Task<List<EntityRow>> FilesOfAsync(AppDbContext db, string scopeId, IReadOnlySet<string> claimIds, CancellationToken ct)
    {
        if (claimIds.Count == 0) return [];
        foreach (var claimId in claimIds)
        {
            var needle = $"\"{EventScopes.ClaimIdField}\":{JsonSerializer.Serialize(claimId)}";
            await db.EntityRows.Where(r => r.SpaceId == scopeId && r.Entity == EventScopes.FileEntity && r.DataJson.Contains(needle)).LoadAsync(ct);
        }
        return [.. db.EntityRows.Local.Where(r => r.SpaceId == scopeId && r.Entity == EventScopes.FileEntity
                                                && EventScopes.Text(EventScopes.Parse(r.DataJson), EventScopes.ClaimIdField) is { } claimId
                                                && claimIds.Contains(claimId))];
    }

    private static async Task EmptyAsync(AppDbContext db, EntityRow row, IReadOnlySet<string> keeps, CancellationToken ct)
    {
        row.DataJson = Kept(row.DataJson, keeps);
        // an op of this same push is not in the database yet
        await db.SyncOps.Where(o => o.SpaceId == row.SpaceId && o.Entity == row.Entity && o.EntityId == row.EntityId).LoadAsync(ct);
        foreach (var op in db.SyncOps.Local.Where(o => o.SpaceId == row.SpaceId && o.Entity == row.Entity && o.EntityId == row.EntityId))
            op.PayloadJson = Kept(op.PayloadJson, keeps);
    }

    private static string Kept(string json, IReadOnlySet<string> keeps)
    {
        var fields = EventScopes.Parse(json);
        if (fields.Keys.All(keeps.Contains)) return json;
        return JsonSerializer.Serialize(fields.Where(field => keeps.Contains(field.Key)).ToDictionary(field => field.Key, field => field.Value));
    }

    private static async Task EndAsync(AppDbContext db, Space scope, IReadOnlyList<EntityRow> rows)
    {
        if (rows.Count == 0) return;
        var ends = rows.Select((row, i) => new SyncOpDto(Guid.NewGuid().ToString(), scope.Id, row.Entity, row.EntityId, new(), Over(row, ServerHlc.Now(i)), Deleted: true));
        await new SyncWriter(db).ApplyAsync(scope, null, [.. ends]);
    }

    // a device's stamp may run ahead of this clock (ClientHlc.Ahead), and a row stays live while any of its changes is
    // newer than its end: the end is stamped right after the row's newest change
    private static string Over(EntityRow row, string now)
    {
        var versions = JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? new();
        var newest = versions.Values.DefaultIfEmpty(now).Max(StringComparer.Ordinal)!;
        return string.CompareOrdinal(now, newest) > 0 ? now : newest + "~";
    }
}
