using System.Linq.Expressions;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;

namespace Munni.Api.Sync;

/// what every fold of a list on a synced row shares. Each writes what every device writes for the same row
/// (apps/web/src/domain/rowFold.ts): derived ids, stamped right behind the list, so whoever comes second changes nothing
/// and a later write wins
internal static class RowFold
{
    public const string SpaceEntity = "space";
    private const string All = "all";
    private const string Some = "some";
    /// rows per save: the whole table does not fit the memory a NAS gives the api
    private const int Batch = 50;

    /// one row as it is stored
    public sealed record Held(string SpaceId, string EntityId, bool Deleted, JsonObject Data, IReadOnlyDictionary<string, string> Stamps);

    private sealed record RowKey(string SpaceId, string EntityId);

    /// a space's own row, while it lives
    public static Task<(int Rows, int Changes)> FoldSpacesAsync(AppDbContext db, Expression<Func<EntityRow, bool>> holdsOld, Func<Held, List<SyncOpDto>> opsFor, CancellationToken ct) =>
        FoldAsync(db, SpaceEntity, holdsOld, row => row.Deleted || row.EntityId != row.SpaceId ? [] : opsFor(row), ct);

    /// safe to run again, also after a start cut short: every op is known by its id
    public static async Task<(int Rows, int Changes)> FoldAsync(
        AppDbContext db, string entity, Expression<Func<EntityRow, bool>> holdsOld, Func<Held, List<SyncOpDto>> opsFor, CancellationToken ct)
    {
        // keys alone first: the rows themselves are read a batch at a time
        var keys = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == entity)
            .Where(holdsOld)
            .OrderBy(r => r.SpaceId).ThenBy(r => r.EntityId)
            .Select(r => new RowKey(r.SpaceId, r.EntityId))
            .ToListAsync(ct);
        var (rows, changes) = (0, 0);
        foreach (var batch in keys.Chunk(Batch))
        {
            foreach (var key in batch)
            {
                var accepted = await FoldRowAsync(db, entity, key, opsFor, ct);
                if (accepted > 0) rows++;
                changes += accepted;
            }
            await db.SaveChangesAsync(ct);
            db.ChangeTracker.Clear();
        }
        return (rows, changes);
    }

    private static async Task<int> FoldRowAsync(AppDbContext db, string entity, RowKey key, Func<Held, List<SyncOpDto>> opsFor, CancellationToken ct)
    {
        var row = await db.EntityRows.FindAsync([key.SpaceId, entity, key.EntityId], ct);
        if (row is null) return 0;
        var data = JsonNode.Parse(row.DataJson) as JsonObject ?? new JsonObject();
        var stamps = JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? new();
        var ops = opsFor(new Held(row.SpaceId, row.EntityId, row.Deleted, data, stamps));
        if (ops.Count == 0 || await db.Spaces.FindAsync([row.SpaceId], ct) is not { } space) return 0;
        // an op the space already holds (a device moved the row first) moved nothing
        var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, ops);
        return accepted;
    }

    /// whether an old field that could be null by choice has moved: its stamps say so, not its value
    public static bool HasMoved(IReadOnlyDictionary<string, string> stamps, string field, string set) =>
        stamps.TryGetValue(field, out var stamp) && stamp.EndsWith('~')
        && stamps.TryGetValue(set, out var moved) && string.CompareOrdinal(moved, stamp) >= 0;

    /// a set as the app keeps it (apps/web/src/domain/tickSet.ts); null = everything, or what its rule takes
    public static List<KeyValuePair<string, object?>> Ticks(string set, List<string>? picked) =>
        picked is null ? [new(set, All)] : [new(set, Some), .. Members(set, picked)];

    public static IEnumerable<KeyValuePair<string, object?>> Members(string set, List<string> picked) =>
        picked.Select(member => new KeyValuePair<string, object?>($"{set}/{member}", 1));

    public static Dictionary<string, JsonElement> Fields(IEnumerable<KeyValuePair<string, object?>> fields) =>
        fields.ToDictionary(f => f.Key, f => JsonSerializer.SerializeToElement(f.Value), StringComparer.Ordinal);

    public static List<string>? Texts(JsonNode? node) =>
        node is JsonArray list ? [.. list.Select(Text).OfType<string>().Distinct(StringComparer.Ordinal)] : null;

    public static string? Text(JsonNode? node) =>
        node is JsonValue value && value.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;
}
