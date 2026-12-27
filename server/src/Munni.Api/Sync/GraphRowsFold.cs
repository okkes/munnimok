using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;

namespace Munni.Api.Sync;

/// <summary><c>Spaces</c>: space rows that still held graphs in the old shape; <c>Changes</c>: what was written for them.</summary>
public sealed record GraphRowsFoldCounts(int Spaces, int Changes);

/// the graphs of Trends were whole lists on the space row, so of two devices that changed them apart one lost its change.
/// Each graph becomes a row and each of its ticks a field with a stamp of its own. Once per database. Every device writes
/// the very same ops for what it holds (apps/web/src/domain/graphFold.ts): the same ids, stamped right behind the list
/// they replace, so whoever comes second changes nothing and a later write wins. Both sides read the same vectors in
/// server/tests/fixtures/graph-rows-vectors.json
public static class GraphRowsFold
{
    public const string SettingKey = "fold:graph-rows:2026-12-27";

    private const string SpaceEntity = "space";
    private const string GraphEntity = "graph";
    private const string Spending = "spending";
    private const string Cashflow = "cashflow";
    private const string Recurring = "recurring";
    private const string OldSpending = "trendGraphs";
    private const string OldCashflow = "cashflowGraphs";
    private const string OldRecurring = "recurringGraphs";
    private const string OldAllExpenses = "allExpensesAccountIds";
    private const string AllExpenses = "allExpenses";
    private const string Accounts = "accounts";
    private const string Cats = "cats";
    private const string Kinds = "kinds";
    private const string Luxury = "luxury";
    private const string SkipGoals = "skipGoalSpending";
    private const string All = "all";
    private const string Some = "some";
    /// a graph's fields in one change; the app cuts them at the same place
    private const int Piece = 150;
    /// rows per save: the whole table does not fit the memory a NAS gives the api
    private const int Batch = 50;

    private static readonly string SpendingMark = $"\"{OldSpending}\"";
    private static readonly string CashflowMark = $"\"{OldCashflow}\"";
    private static readonly string RecurringMark = $"\"{OldRecurring}\"";
    private static readonly string AllExpensesMark = $"\"{OldAllExpenses}\"";

    public static async Task<GraphRowsFoldCounts?> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return null;
        var counts = await FoldAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{counts} at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("trend graphs: {Spaces} space(s) moved their graphs to rows of their own in {Changes} change(s)", counts.Spaces, counts.Changes);
        }
        return counts;
    }

    /// safe to run again, also after a start cut short: every op is known by its id
    public static async Task<GraphRowsFoldCounts> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        // keys alone first: the rows themselves are read a batch at a time
        var keys = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == SpaceEntity && !r.Deleted
                && (r.DataJson.Contains(SpendingMark) || r.DataJson.Contains(CashflowMark) || r.DataJson.Contains(RecurringMark) || r.DataJson.Contains(AllExpensesMark)))
            .OrderBy(r => r.SpaceId).ThenBy(r => r.EntityId)
            .Select(r => new RowKey(r.SpaceId, r.EntityId))
            .ToListAsync(ct);
        var (spaces, changes) = (0, 0);
        foreach (var batch in keys.Chunk(Batch))
        {
            foreach (var key in batch)
            {
                var accepted = await FoldRowAsync(db, key, ct);
                if (accepted > 0) spaces++;
                changes += accepted;
            }
            await db.SaveChangesAsync(ct);
            db.ChangeTracker.Clear();
        }
        return new GraphRowsFoldCounts(spaces, changes);
    }

    private sealed record RowKey(string SpaceId, string EntityId);

    private static async Task<int> FoldRowAsync(AppDbContext db, RowKey key, CancellationToken ct)
    {
        var row = await db.EntityRows.FindAsync([key.SpaceId, SpaceEntity, key.EntityId], ct);
        if (row is null || row.Deleted || row.EntityId != row.SpaceId) return 0;
        var data = JsonNode.Parse(row.DataJson) as JsonObject ?? new JsonObject();
        var stamps = JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? new();
        var ops = OpsFor(row.SpaceId, data, stamps);
        if (ops.Count == 0 || await db.Spaces.FindAsync([row.SpaceId], ct) is not { } space) return 0;
        // an op the space already holds (a device moved the row first) moved nothing
        var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, ops);
        return accepted;
    }

    // ── the shapes both writers agree on ───────────────────────────────────────────────────────────────────────────────

    /// <summary>What a space row in the old shape writes; nothing for one in the new shape.</summary>
    public static List<SyncOpDto> OpsFor(string spaceId, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        ArgumentNullException.ThrowIfNull(data);
        ArgumentNullException.ThrowIfNull(stamps);
        var ops = new List<SyncOpDto>();
        ops.AddRange(ListOps(spaceId, Spending, OldSpending, data, stamps));
        ops.AddRange(ListOps(spaceId, Cashflow, OldCashflow, data, stamps));
        ops.AddRange(ListOps(spaceId, Recurring, OldRecurring, data, stamps));
        if (AllExpensesOp(spaceId, data, stamps) is { } op) ops.Add(op);
        return ops;
    }

    private static List<SyncOpDto> ListOps(string spaceId, string chart, string field, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        if (!stamps.TryGetValue(field, out var stamp) || stamp.Length == 0 || data[field] is not JsonArray list) return [];
        var hlc = ReceiptFeeds.Behind(stamp);
        var ops = new List<SyncOpDto>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (var place = 0; place < list.Count; place++)
        {
            if (list[place] is not JsonObject graph || Text(graph["id"]) is not { Length: > 0 } id || !seen.Add(id)) continue;
            var pieces = FieldsOf(chart, graph, place).Chunk(Piece).ToList();
            for (var part = 0; part < pieces.Count; part++)
            {
                ops.Add(new SyncOpDto(ImportIds.OpId($"fold:graph-rows:{spaceId}:{chart}:{id}:{part}:{hlc}"), spaceId, GraphEntity, id, Fields(pieces[part]), hlc));
            }
        }
        ops.Add(SpaceOp(spaceId, field, [], hlc));
        return ops;
    }

    /// null was a choice there ("every account"), so its own stamp says whether it moved, not its value
    private static SyncOpDto? AllExpensesOp(string spaceId, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        if (!stamps.TryGetValue(OldAllExpenses, out var stamp) || stamp.Length == 0) return null;
        if (stamp.EndsWith('~') && stamps.TryGetValue(AllExpenses, out var moved) && string.CompareOrdinal(moved, stamp) >= 0) return null;
        return SpaceOp(spaceId, OldAllExpenses, Ticks(AllExpenses, Texts(data[OldAllExpenses])), ReceiptFeeds.Behind(stamp));
    }

    private static SyncOpDto SpaceOp(string spaceId, string field, IEnumerable<KeyValuePair<string, object?>> more, string hlc) =>
        new(ImportIds.OpId($"fold:graph-rows:{spaceId}:{field}:{hlc}"), spaceId, SpaceEntity, spaceId, Fields([new(field, null), .. more]), hlc);

    private static List<KeyValuePair<string, object?>> FieldsOf(string chart, JsonObject graph, int place)
    {
        List<KeyValuePair<string, object?>> fields = [new("chart", chart), new("name", Text(graph["name"]) ?? string.Empty), new("place", place)];
        switch (chart)
        {
            case Spending:
                fields.Add(new(SkipGoals, IsTrue(graph[SkipGoals]) ? 1 : 0));
                fields.AddRange(Ticks(Cats, Texts(graph["catIds"]) ?? []));
                fields.AddRange(Ticks(Accounts, Texts(graph["accountIds"])));
                break;
            case Cashflow:
                fields.AddRange(Ticks(Accounts, Texts(graph["accountIds"]) ?? []));
                break;
            default:
                fields.Add(new(Luxury, Text(graph[Luxury]) is "only" or "without" ? Text(graph[Luxury]) : null));
                fields.AddRange(Ticks(Kinds, Texts(graph[Kinds])));
                fields.AddRange(Ticks(Cats, Texts(graph["catIds"])));
                break;
        }
        return fields;
    }

    /// a set as the app keeps it (apps/web/src/domain/tickSet.ts); null = everything, what comes later included
    private static List<KeyValuePair<string, object?>> Ticks(string set, List<string>? picked)
    {
        if (picked is null) return [new(set, All)];
        return [new(set, Some), .. picked.Select(member => new KeyValuePair<string, object?>($"{set}/{member}", 1))];
    }

    private static Dictionary<string, JsonElement> Fields(IEnumerable<KeyValuePair<string, object?>> fields) =>
        fields.ToDictionary(f => f.Key, f => JsonSerializer.SerializeToElement(f.Value), StringComparer.Ordinal);

    private static List<string>? Texts(JsonNode? node) =>
        node is JsonArray list ? [.. list.Select(Text).OfType<string>().Distinct(StringComparer.Ordinal)] : null;

    private static string? Text(JsonNode? node) =>
        node is JsonValue value && value.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;

    private static bool IsTrue(JsonNode? node) => node is JsonValue value && value.GetValueKind() == JsonValueKind.True;
}
