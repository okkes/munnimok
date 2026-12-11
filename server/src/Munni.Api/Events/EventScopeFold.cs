using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Splits;
using Munni.Api.Sync;

namespace Munni.Api.Events;

public sealed record EventScopeFoldCounts(int Events, int Splits, int Adopted, int Skipped);

/// an event was a row of one space and now lives in a scope its spaces link; once per database the old rows move there.
/// A device writes the very same ops for a row it still holds (apps/web/src/application/eventMove.ts): whoever comes
/// second changes nothing
public static class EventScopeFold
{
    public const string SettingKey = "fold:event-scopes:2026-12-11";
    public const string OldEntity = "event";

    private const string SpaceEntity = "space";
    private const string NameField = "name";
    private const string EventIdField = "eventId";
    private const string LinkedSpaceField = "linkedSpaceId";
    private const string SpaceNameField = "spaceName";
    private const string SplitIdField = "splitId";
    private const string SplitSkipsField = "splitSkips";
    private const string SkipsField = "skips";
    private const int EntityIdMaximumLength = 128;
    /// events per save: one can carry its picture, and the whole table does not fit the memory a NAS gives the api
    private const int Batch = 50;

    /// what a device keeps beside a row's values, and the Splitser bond, which becomes a row of its own
    private static readonly HashSet<string> NotInfo = new(StringComparer.Ordinal)
    {
        "id", "spaceId", "fieldVersions", "deleted", SplitIdField, SplitSkipsField,
    };

    public static async Task<EventScopeFoldCounts?> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return null;
        var counts = await FoldAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{counts} at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "event scopes: {Events} event(s) moved into a scope of their own, {Splits} Splitser link(s) moved with them, {Adopted} older Splitser link(s) adopted, {Skipped} event(s) left where they were (their scope id was taken or erased)",
                counts.Events, counts.Splits, counts.Adopted, counts.Skipped);
        }
        return counts;
    }

    /// safe to run again, also after a start cut short: a moved row is removed, and every op is known by its id
    public static async Task<EventScopeFoldCounts> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var mover = new Mover(db, ct);
        await mover.MoveAllAsync();
        var adopted = await AdoptBindingsAsync(db, ct);
        return new EventScopeFoldCounts(mover.Events, mover.Splits, adopted, mover.Skipped);
    }

    // ── the shapes both writers agree on ───────────────────────────────────────────────────────────────────────────────

    /// <summary>What an old event row of a space writes into its scope: its values, the space's link, its Splitser bond.</summary>
    public static List<SyncOpDto> ScopeOps(
        string spaceId, string eventId, IReadOnlyDictionary<string, JsonElement> data, IReadOnlyDictionary<string, string> stamps, string? spaceName)
    {
        var scopeId = EventScopes.ScopeId(eventId);
        var info = data.Where(kv => !NotInfo.Contains(kv.Key)).ToDictionary(kv => kv.Key, kv => kv.Value, StringComparer.Ordinal);
        var ops = ReceiptFeeds.MoveOps(scopeId, EventScopes.InfoEntity, eventId, info, stamps);
        ops.Add(LinkOp(scopeId, eventId, spaceId, spaceName, stamps));
        ops.AddRange(SplitOps(scopeId, eventId, data, stamps));
        return ops;
    }

    /// the link sits right behind the row's OLDEST value: the event was in the space from its first write, and any later
    /// change of the link outranks it
    private static SyncOpDto LinkOp(string scopeId, string eventId, string spaceId, string? spaceName, IReadOnlyDictionary<string, string> stamps)
    {
        var oldest = stamps.Where(kv => kv.Key != LwwMerge.DeletedField && kv.Value.Length > 0).Select(kv => kv.Value).Min(StringComparer.Ordinal) ?? ServerHlc.Floor;
        var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal)
        {
            [EventIdField] = JsonSerializer.SerializeToElement(eventId),
            [LinkedSpaceField] = JsonSerializer.SerializeToElement(spaceId),
        };
        if (spaceName is not null) fields[SpaceNameField] = JsonSerializer.SerializeToElement(spaceName);
        return new SyncOpDto(
            ImportIds.OpId($"eventlink:{eventId}:{spaceId}"), scopeId, EventScopes.LinkEntity, EventScopes.EventSpaceId(eventId, spaceId), fields, ReceiptFeeds.Behind(oldest));
    }

    /// the bond carries the stamps of the fields it came from; the name is the server's to add (a device may not know it)
    private static List<SyncOpDto> SplitOps(string scopeId, string eventId, IReadOnlyDictionary<string, JsonElement> data, IReadOnlyDictionary<string, string> stamps)
    {
        if (SplitOf(data) is not { } splitId || !stamps.TryGetValue(SplitIdField, out var bound)) return [];
        var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal)
        {
            [EventIdField] = JsonSerializer.SerializeToElement(eventId),
            [SplitIdField] = JsonSerializer.SerializeToElement(splitId),
        };
        var fieldStamps = new Dictionary<string, string>(StringComparer.Ordinal) { [EventIdField] = bound, [SplitIdField] = bound };
        if (data.TryGetValue(SplitSkipsField, out var skips) && stamps.TryGetValue(SplitSkipsField, out var skipped))
        {
            fields[SkipsField] = skips;
            fieldStamps[SkipsField] = skipped;
        }
        return ReceiptFeeds.MoveOps(scopeId, EventScopes.SplitEntity, EventScopes.EventSplitId(eventId, splitId), fields, fieldStamps);
    }

    /// the lowest stamp there is: every name a device sets later wins
    public static SyncOpDto SplitNameOp(string scopeId, string rowId, string name) => new(
        ImportIds.OpId($"eventsplit-name:{scopeId}:{rowId}"),
        scopeId,
        EventScopes.SplitEntity,
        rowId,
        new Dictionary<string, JsonElement>(StringComparer.Ordinal) { [NameField] = JsonSerializer.SerializeToElement(name) },
        ServerHlc.Floor);

    /// a member's link from before the bond lived on the event; stamped lowest, so any device's opinion wins
    public static SyncOpDto AdoptOp(string scopeId, string eventId, string splitId, string name)
    {
        var rowId = EventScopes.EventSplitId(eventId, splitId);
        return new SyncOpDto(
            ImportIds.OpId($"eventsplit-adopt:{scopeId}:{rowId}"),
            scopeId,
            EventScopes.SplitEntity,
            rowId,
            new Dictionary<string, JsonElement>(StringComparer.Ordinal)
            {
                [EventIdField] = JsonSerializer.SerializeToElement(eventId),
                [SplitIdField] = JsonSerializer.SerializeToElement(splitId),
                [NameField] = JsonSerializer.SerializeToElement(name),
            },
            ServerHlc.Floor);
    }

    private static string? SplitOf(IReadOnlyDictionary<string, JsonElement> data) =>
        data.TryGetValue(SplitIdField, out var value) && value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 0 } id ? id : null;

    // ── the move ───────────────────────────────────────────────────────────────────────────────────────────────────────

    private sealed record RowKey(string SpaceId, string EntityId);

    private sealed class Mover(AppDbContext db, CancellationToken ct)
    {
        private readonly Dictionary<string, string?> _spaceNames = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string?> _splitNames = new(StringComparer.Ordinal);

        public int Events { get; private set; }

        public int Splits { get; private set; }

        public int Skipped { get; private set; }

        public async Task MoveAllAsync()
        {
            var notOrdinary = await NotOrdinaryAsync();
            var keys = (await db.EntityRows.AsNoTracking()
                    .Where(r => r.Entity == OldEntity && !r.Deleted)
                    .OrderBy(r => r.SpaceId).ThenBy(r => r.EntityId)
                    .Select(r => new RowKey(r.SpaceId, r.EntityId))
                    .ToListAsync(ct))
                .Where(k => !notOrdinary.Contains(k.SpaceId))
                .ToList();
            foreach (var batch in keys.Chunk(Batch))
            {
                foreach (var key in batch) await MoveAsync(key);
                await db.SaveChangesAsync(ct);
                // the pictures just written are not needed again
                db.ChangeTracker.Clear();
            }
        }

        /// a feed, a scope or an erased space holds no event of its own
        private async Task<HashSet<string>> NotOrdinaryAsync()
        {
            var ids = await db.FeedSpaces.AsNoTracking().Select(f => f.Id).ToListAsync(ct);
            ids.AddRange(await db.EventSpaces.AsNoTracking().Select(e => e.Id).ToListAsync(ct));
            ids.AddRange(await db.ErasedSpaces.AsNoTracking().Select(e => e.SpaceId).ToListAsync(ct));
            return ids.ToHashSet(StringComparer.Ordinal);
        }

        private async Task MoveAsync(RowKey key)
        {
            var row = await db.EntityRows.FindAsync([key.SpaceId, OldEntity, key.EntityId], ct);
            if (row is null || row.Deleted) return;
            var space = await db.Spaces.FindAsync([key.SpaceId], ct);
            var scope = space is null ? null : await OpenScopeAsync(key.SpaceId, key.EntityId);
            if (space is null || scope is null)
            {
                Skipped++;
                return;
            }

            var data = Parse(row.DataJson);
            var stamps = StampsOf(row.FieldVersionsJson);
            var ops = ScopeOps(key.SpaceId, key.EntityId, data, stamps, await SpaceNameAsync(key.SpaceId));
            if (SplitOf(data) is { } splitId && stamps.ContainsKey(SplitIdField))
            {
                Splits++;
                if (await SplitNameAsync(splitId) is { Length: > 0 } name) ops.Add(SplitNameOp(scope.Id, EventScopes.EventSplitId(key.EntityId, splitId), name));
            }
            var writer = new SyncWriter(db);
            // the scope before the row it replaces: a pull cut anywhere never loses the event
            await writer.ApplyAsync(scope, null, ops);
            await writer.ApplyAsync(space, null, [ReceiptFeeds.GoneOp(key.SpaceId, OldEntity, key.EntityId, stamps)]);
            await RegisterAsync(key.SpaceId, key.EntityId, scope.Id);
            Events++;
        }

        /// the scope this row may move into; null when its id is taken by an ordinary space, erased, or reached by other
        /// spaces only (the same event id in two spaces, or a space the event was taken out of): those stay where they are
        private async Task<Space?> OpenScopeAsync(string spaceId, string eventId)
        {
            var scopeId = EventScopes.ScopeId(eventId);
            if (eventId.Length > EntityIdMaximumLength || await SpaceErasure.IsErasedAsync(db, scopeId, ct)) return null;
            var registry = await db.EventSpaces.FindAsync([scopeId], ct);
            var space = await db.Spaces.FindAsync([scopeId], ct);
            if (registry is null)
            {
                if (space is not null) return null;
                db.EventSpaces.Add(new EventSpace { Id = scopeId, EventId = eventId });
                return db.Spaces.Add(new Space { Id = scopeId }).Entity;
            }
            if (registry.EventId != eventId || !await OursAsync(registry, spaceId)) return null;
            return space ?? db.Spaces.Add(new Space { Id = scopeId }).Entity;
        }

        private async Task<bool> OursAsync(EventSpace registry, string spaceId)
        {
            await db.SpaceEventLinks.Where(l => l.EventSpaceId == registry.Id).LoadAsync(ct);
            var linked = db.SpaceEventLinks.Local.Where(l => l.EventSpaceId == registry.Id).Select(l => l.SpaceId).ToList();
            if (linked.Count > 0) return linked.Contains(spaceId, StringComparer.Ordinal);
            // a scope a device made and no space links yet: only its maker's space may take it
            return registry.CreatedBy is not { } maker || await db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == maker, ct);
        }

        /// the registry follows the link row as the merge left it: a link someone ended since is not brought back
        private async Task RegisterAsync(string spaceId, string eventId, string scopeId)
        {
            var link = await db.EntityRows.FindAsync([scopeId, EventScopes.LinkEntity, EventScopes.EventSpaceId(eventId, spaceId)], ct);
            if (link is null || link.Deleted) return;
            if (await db.SpaceEventLinks.FindAsync([spaceId, scopeId], ct) is null)
                db.SpaceEventLinks.Add(new SpaceEventLink { SpaceId = spaceId, EventSpaceId = scopeId });
        }

        private async Task<string?> SpaceNameAsync(string spaceId)
        {
            if (_spaceNames.TryGetValue(spaceId, out var known)) return known;
            var row = await db.EntityRows.AsNoTracking().FirstOrDefaultAsync(r => r.SpaceId == spaceId && r.Entity == SpaceEntity && r.EntityId == spaceId, ct);
            var name = row is null ? null : Text(Parse(row.DataJson), NameField);
            _spaceNames[spaceId] = name;
            return name;
        }

        private async Task<string?> SplitNameAsync(string splitId)
        {
            if (_splitNames.TryGetValue(splitId, out var known)) return known;
            var name = await db.Splits.AsNoTracking().Where(s => s.Id == splitId).Select(s => s.Name).FirstOrDefaultAsync(ct);
            _splitNames[splitId] = name;
            return name;
        }

        private static Dictionary<string, JsonElement> Parse(string json) =>
            JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json) ?? new();

        private static string? Text(Dictionary<string, JsonElement> data, string field) =>
            data.TryGetValue(field, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
    }

    // ── the legacy member binding ──────────────────────────────────────────────────────────────────────────────────────

    private sealed record Binding(string SplitId, Guid UserId, string EventId);

    /// a member's Splitser link that lived on their membership, written onto the event once — as the app did, only onto an
    /// event that never named a split, and only by someone who writes a space the event is in
    private static async Task<int> AdoptBindingsAsync(AppDbContext db, CancellationToken ct)
    {
        var bindings = await db.SplitMembers.AsNoTracking()
            .Where(m => m.AttachedEventId != null && m.AttachedEventId != "" && m.State == SplitWords.Active)
            .OrderBy(m => m.SplitId).ThenBy(m => m.UserId)
            .Select(m => new Binding(m.SplitId, m.UserId, m.AttachedEventId!))
            .ToListAsync(ct);
        var adopted = 0;
        foreach (var batch in bindings.Chunk(Batch))
        {
            foreach (var binding in batch)
            {
                if (await AdoptAsync(db, binding, ct)) adopted++;
            }
            await db.SaveChangesAsync(ct);
            db.ChangeTracker.Clear();
        }
        return adopted;
    }

    private static async Task<bool> AdoptAsync(AppDbContext db, Binding binding, CancellationToken ct)
    {
        var scopeId = EventScopes.ScopeId(binding.EventId);
        if (await db.EventSpaces.FindAsync([scopeId], ct) is not { } registry || registry.EventId != binding.EventId) return false;
        if (await db.Spaces.FindAsync([scopeId], ct) is not { } scope) return false;
        // a row for that split, live or removed, is somebody's later word
        if (await db.EntityRows.FindAsync([scopeId, EventScopes.SplitEntity, EventScopes.EventSplitId(binding.EventId, binding.SplitId)], ct) is not null) return false;
        var name = await db.Splits.AsNoTracking().Where(s => s.Id == binding.SplitId).Select(s => s.Name).FirstOrDefaultAsync(ct);
        if (name is null || !await NeverBoundAsync(db, binding, scopeId, ct)) return false;
        await new SyncWriter(db).ApplyAsync(scope, null, [AdoptOp(scopeId, binding.EventId, binding.SplitId, name)]);
        return true;
    }

    /// the event's old row in a space the person writes never had a splitId: one set or cleared since is the later word
    private static async Task<bool> NeverBoundAsync(AppDbContext db, Binding binding, string scopeId, CancellationToken ct)
    {
        var linked = db.SpaceEventLinks.Where(l => l.EventSpaceId == scopeId).Select(l => l.SpaceId);
        var memberships = await db.SpaceMembers.AsNoTracking()
            .Where(m => m.UserId == binding.UserId && linked.Contains(m.SpaceId))
            .Select(m => new { m.SpaceId, m.Role })
            .ToListAsync(ct);
        var writable = memberships.Where(m => SpaceRoles.CanWrite(m.Role)).Select(m => m.SpaceId).ToList();
        if (writable.Count == 0) return false;
        var rows = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == OldEntity && r.EntityId == binding.EventId && writable.Contains(r.SpaceId))
            .Select(r => r.FieldVersionsJson)
            .ToListAsync(ct);
        return rows.Count > 0 && rows.TrueForAll(stamps => !StampsOf(stamps).ContainsKey(SplitIdField));
    }

    private static Dictionary<string, string> StampsOf(string json) =>
        JsonSerializer.Deserialize<Dictionary<string, string>>(json) ?? new();
}
