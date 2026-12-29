using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Events;

/// the registry follows the link rows; an event that leaves its last space is erased with everything in it
public static partial class EventScopes
{
    /// the link rows as the merge left them decide, not the ops (a stale op changes nothing). True: the push ended the
    /// event's last link, the scope is sealed and its rows go after the caller's save
    public static async Task<bool> AfterApplyAsync(AppDbContext db, string scopeId, Guid userId, IReadOnlyList<SyncOpDto> applied)
    {
        var rows = new List<(string SpaceId, bool Deleted)>();
        foreach (var rowId in applied.Where(op => op.Entity == LinkEntity).Select(op => op.EntityId).Distinct(StringComparer.Ordinal))
        {
            var row = await db.EntityRows.FindAsync([scopeId, LinkEntity, rowId]);
            if (row is not null && Text(Parse(row.DataJson), LinkedSpaceField) is { } spaceId) rows.Add((spaceId, row.Deleted));
        }
        // the new links first: an event that moves from one space to another in one push is never in none
        foreach (var (spaceId, _) in rows.Where(r => !r.Deleted))
        {
            if (await db.SpaceEventLinks.FindAsync([spaceId, scopeId]) is null)
                db.SpaceEventLinks.Add(new SpaceEventLink { SpaceId = spaceId, EventSpaceId = scopeId, AttachedBy = userId });
        }
        var erased = false;
        foreach (var (spaceId, _) in rows.Where(r => r.Deleted))
        {
            if (await db.SpaceEventLinks.FindAsync([spaceId, scopeId]) is { } link && db.Entry(link).State != Microsoft.EntityFrameworkCore.EntityState.Deleted)
                erased |= await UnlinkAsync(db, link);
        }
        return erased;
    }

    /// the event leaves one space and that space's payments leave the event with it; true when that was its last space:
    /// the scope is sealed and its rows go after the caller's save
    public static async Task<bool> UnlinkAsync(AppDbContext db, SpaceEventLink link, CancellationToken ct = default)
    {
        db.SpaceEventLinks.Remove(link);
        if (await HasLinkAsync(db, link.EventSpaceId, ct))
        {
            await EventContentPurge.LeaveAsync(db, link.EventSpaceId, link.SpaceId, ct);
            return false;
        }
        await SealAsync(db, link.EventSpaceId, ct);
        return true;
    }

    /// the spaces a push put the event in that it was not in before, read before the registry follows the rows; the
    /// event's very first space is where it was made, not a share
    public static async Task<List<string>> SharedWithAsync(AppDbContext db, string scopeId, IReadOnlyList<SyncOpDto> applied)
    {
        var before = await db.SpaceEventLinks.Where(l => l.EventSpaceId == scopeId).Select(l => l.SpaceId).ToListAsync();
        var added = new List<string>();
        foreach (var rowId in applied.Where(op => op.Entity == LinkEntity).Select(op => op.EntityId).Distinct(StringComparer.Ordinal))
        {
            var row = await db.EntityRows.FindAsync([scopeId, LinkEntity, rowId]);
            if (row is { Deleted: false } && Text(Parse(row.DataJson), LinkedSpaceField) is { } spaceId && !before.Contains(spaceId) && !added.Contains(spaceId))
                added.Add(spaceId);
        }
        return before.Count == 0 ? [.. added.Skip(1)] : added;
    }

    /// <summary>Counts what the caller's unit of work added or removed, saved or not.</summary>
    public static async Task<bool> HasLinkAsync(AppDbContext db, string scopeId, CancellationToken ct = default)
    {
        await db.SpaceEventLinks.Where(l => l.EventSpaceId == scopeId).LoadAsync(ct);
        return db.SpaceEventLinks.Local.Any(l => l.EventSpaceId == scopeId);
    }

    /// <summary>Out of reach for good: no registry row any more, and the id is never born again.</summary>
    public static async Task SealAsync(AppDbContext db, string scopeId, CancellationToken ct = default)
    {
        if (await db.EventSpaces.FindAsync([scopeId], ct) is { } scope) db.EventSpaces.Remove(scope);
        await SpaceErasure.SealAsync(db, scopeId, ct);
    }

    /// a space that goes takes its links along. The events it was the last space of are sealed and returned, so the
    /// caller erases their rows after its save; the others lose the space's link row by a server op, for every device
    public static async Task<List<string>> UnlinkSpaceAsync(AppDbContext db, string spaceId, CancellationToken ct = default)
    {
        var erased = new List<string>();
        foreach (var link in await db.SpaceEventLinks.Where(l => l.SpaceId == spaceId).ToListAsync(ct))
        {
            if (await LeaveSpaceAsync(db, link, ct)) erased.Add(link.EventSpaceId);
        }
        return erased;
    }

    /// the server's own unlink, where no device ended the link row itself; true when that was the event's last space
    internal static async Task<bool> LeaveSpaceAsync(AppDbContext db, SpaceEventLink link, CancellationToken ct = default)
    {
        if (await UnlinkAsync(db, link, ct)) return true;
        await EndLinkRowAsync(db, link, ct);
        return false;
    }

    private static async Task EndLinkRowAsync(AppDbContext db, SpaceEventLink link, CancellationToken ct)
    {
        var scope = await db.EventSpaces.FindAsync([link.EventSpaceId], ct);
        var space = await db.Spaces.FindAsync([link.EventSpaceId], ct);
        if (scope is null || space is null) return;
        var rowId = EventSpaceId(scope.EventId, link.SpaceId);
        var row = await db.EntityRows.FindAsync([link.EventSpaceId, LinkEntity, rowId], ct);
        if (row is null || row.Deleted) return;
        var ended = new SyncOpDto(Guid.NewGuid().ToString(), link.EventSpaceId, LinkEntity, rowId, new(), ServerHlc.Now(), Deleted: true);
        await new SyncWriter(db).ApplyAsync(space, null, [ended]);
    }
}
