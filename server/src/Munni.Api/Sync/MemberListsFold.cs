using System.Globalization;
using System.Linq.Expressions;
using System.Text.Json;
using System.Text.Json.Nodes;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Events;

namespace Munni.Api.Sync;

/// <summary><c>Rows</c>: rows that still held such a list whole; <c>Changes</c>: what was written for them.</summary>
public sealed record MemberListsFoldCounts(int Rows, int Changes);

/// lists of independent answers were kept whole in one field, so of two devices that each changed one apart one lost its
/// change. Each becomes a field per member on the same row. Once per database. Every device writes the very same ops for
/// what it holds (apps/web/src/domain/memberListsFold.ts). Both sides read the same vectors in
/// server/tests/fixtures/member-lists-vectors.json
public static class MemberListsFold
{
    public const string SettingKey = "fold:member-lists:2026-12-30";

    private const string Plan = "plan";
    private const string OneOffs = "oneOffs";
    private const string Segments = "segments";
    private const string SegmentOrder = "segmentOrder";
    private const string Skips = "skips";
    private const string Goal = "goal";
    private const string CashOut = "cashOut";
    private const string CashedOut = "cashedOut";
    private const string CopyDeclined = "copyDeclined";
    private const string HomeBlocks = "homeBlocks";
    private const string TxDetailBlocks = "txDetailBlocks";
    private const string Transaction = "transaction";
    private const string NoBankTxIds = "noBankTxIds";
    private const string RejectedTxIds = "rejectedTxIds";
    private const string AlsoTxIds = "alsoTxIds";
    /// a row's fields in one change; the app cuts them at the same place
    private const int Piece = 150;

    private static readonly string OneOffsMark = $"\"{OneOffs}\"";
    private static readonly string SegmentsMark = $"\"{Segments}\"";
    private static readonly string SkipsMark = $"\"{Skips}\"";
    private static readonly string CashOutMark = $"\"{CashOut}\"";
    private static readonly string CopyDeclinedMark = $"\"{CopyDeclined}\"";
    private static readonly string HomeBlocksMark = $"\"{HomeBlocks}\"";
    private static readonly string TxDetailBlocksMark = $"\"{TxDetailBlocks}\"";
    private static readonly string NoBankTxIdsMark = $"\"{NoBankTxIds}\"";
    private static readonly string RejectedTxIdsMark = $"\"{RejectedTxIds}\"";
    /// nearly every link names the field with a null: only the ones that hold a list are read
    private static readonly string AlsoTxIdsMark = $"\"{AlsoTxIds}\":[";

    /// <c>Word</c>: the new field that keeps the list's null, where null was somebody's word and not just nothing yet.
    /// <c>Fields</c>: the fields a list becomes; null for what is no list
    private sealed record MemberList(string Entity, string Field, string? Word, Func<JsonNode?, List<KeyValuePair<string, object?>>?> Fields);

    private static readonly MemberList[] Lists =
    [
        new(Plan, OneOffs, null, OneOffFields),
        new(EventScopes.SplitEntity, Skips, null, node => TickFields("ignored", node)),
        new(Goal, CashOut, CashedOut, CashOutFields),
        new(RowFold.SpaceEntity, CopyDeclined, null, DeclinedFields),
        new(RowFold.SpaceEntity, HomeBlocks, null, node => Arrangement(node, "homeOrder", "homeHidden", "id")),
        new(RowFold.SpaceEntity, TxDetailBlocks, null, node => Arrangement(node, "txDetailOrder", "txDetailHidden", "id")),
        // null there was the default order, taken over with the rest of a plan
        new(Plan, Segments, SegmentOrder, node => Arrangement(node, SegmentOrder, "segmentHidden", "kind") ?? [new(SegmentOrder, null)]),
        new(Transaction, NoBankTxIds, null, node => TickFields("notBank", node)),
        new(ReceiptFeeds.LinkEntity, RejectedTxIds, null, node => TickFields("rejected", node)),
        // the payment txId names is on the receipt without a tick, so a link to one payment alone writes nothing
        new(ReceiptFeeds.LinkEntity, AlsoTxIds, null, node => TickFields("on", node)),
    ];

    private static readonly (string Entity, Expression<Func<EntityRow, bool>> HoldsOld)[] Kinds =
    [
        (Plan, r => r.DataJson.Contains(OneOffsMark) || r.DataJson.Contains(SegmentsMark)),
        (EventScopes.SplitEntity, r => r.DataJson.Contains(SkipsMark)),
        (Goal, r => r.DataJson.Contains(CashOutMark)),
        (RowFold.SpaceEntity, r => r.DataJson.Contains(CopyDeclinedMark) || r.DataJson.Contains(HomeBlocksMark) || r.DataJson.Contains(TxDetailBlocksMark)),
        (Transaction, r => r.DataJson.Contains(NoBankTxIdsMark)),
        (ReceiptFeeds.LinkEntity, r => r.DataJson.Contains(RejectedTxIdsMark) || r.DataJson.Contains(AlsoTxIdsMark)),
    ];

    public static async Task<MemberListsFoldCounts?> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return null;
        var counts = await FoldAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{counts} at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("lists of answers: {Rows} row(s) moved them to a field per member in {Changes} change(s)", counts.Rows, counts.Changes);
        }
        return counts;
    }

    /// safe to run again, also after a start cut short: every op is known by its id
    public static async Task<MemberListsFoldCounts> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var (rows, changes) = (0, 0);
        foreach (var (entity, holdsOld) in Kinds)
        {
            List<SyncOpDto> OpsOf(RowFold.Held row) => OpsFor(entity, row.SpaceId, row.EntityId, row.Deleted, row.Data, row.Stamps);
            var folded = entity == RowFold.SpaceEntity
                ? await RowFold.FoldSpacesAsync(db, holdsOld, OpsOf, ct)
                : await RowFold.FoldAsync(db, entity, holdsOld, OpsOf, ct);
            rows += folded.Rows;
            changes += folded.Changes;
        }
        return new MemberListsFoldCounts(rows, changes);
    }

    // ── the shapes both writers agree on ───────────────────────────────────────────────────────────────────────────────

    /// <summary>What a row in the old shape writes; nothing for one in the new shape.</summary>
    public static List<SyncOpDto> OpsFor(string entity, string spaceId, string entityId, bool deleted, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        ArgumentNullException.ThrowIfNull(data);
        ArgumentNullException.ThrowIfNull(stamps);
        var row = new RowFold.Held(spaceId, entityId, deleted, data, stamps);
        return [.. Lists.Where(list => list.Entity == entity).SelectMany(list => ListOps(row, list))];
    }

    private static IEnumerable<SyncOpDto> ListOps(RowFold.Held row, MemberList list)
    {
        var (entity, field, word, fieldsOf) = list;
        if (!row.Stamps.TryGetValue(field, out var stamp) || stamp.Length == 0) return [];
        if (word is not null && RowFold.HasMoved(row.Stamps, field, word)) return [];
        var hlc = ReceiptFeeds.Behind(stamp);
        // a removed row may come back with what it held, but never by its move
        if (row.Deleted && row.Stamps.TryGetValue(LwwMerge.DeletedField, out var removed) && string.CompareOrdinal(hlc, removed) > 0) return [];
        if (fieldsOf(row.Data[field]) is not { } members) return [];
        // a member that needs a longer name than a change may carry is none the app ever wrote
        var all = members.Prepend(new(field, null)).Where(f => f.Key.Length <= Validation.SyncOpDtoValidator.MaxFieldNameLength);
        return all.Chunk(Piece).Select((piece, part) => new SyncOpDto(
            ImportIds.OpId(string.Create(CultureInfo.InvariantCulture, $"fold:member-lists:{row.SpaceId}:{entity}:{row.EntityId}:{field}:{part}:{hlc}")),
            row.SpaceId, entity, row.EntityId, RowFold.Fields(piece), hlc));
    }

    /// a field per member, the last word on one that is named twice, in its first place: as the app builds its object
    private static List<KeyValuePair<string, object?>> Named(IEnumerable<KeyValuePair<string, object?>> fields)
    {
        var named = new List<KeyValuePair<string, object?>>();
        var places = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var field in fields)
        {
            if (places.TryAdd(field.Key, named.Count)) named.Add(field);
            else named[places[field.Key]] = field;
        }
        return named;
    }

    private static List<KeyValuePair<string, object?>>? TickFields(string set, JsonNode? node) =>
        RowFold.Texts(node) is { } members ? [.. RowFold.Members(set, members)] : null;

    /// money a plan gives an unplanned row: its amount
    private static List<KeyValuePair<string, object?>>? OneOffFields(JsonNode? node)
    {
        if (node is not JsonArray list) return null;
        return Named(list.OfType<JsonObject>()
            .Select(given => (Key: RowFold.Text(given["key"]), Cents: Whole(given["fundedCents"])))
            .Where(given => given.Key is not null && given.Cents is not null and not 0)
            .Select(given => new KeyValuePair<string, object?>($"oneOff/{given.Key}", given.Cents)));
    }

    /// what spent a goal; null was the undo of it
    private static List<KeyValuePair<string, object?>> CashOutFields(JsonNode? node)
    {
        if (node is not JsonObject old || RowFold.Text(old["date"]) is not { Length: > 0 } date) return [new(CashedOut, null)];
        return
        [
            new(CashedOut, date),
            .. RowFold.Members("paidBy", RowFold.Texts(old["txIds"]) ?? []),
            .. RowFold.Members("bought", RowFold.Texts(old["purchaseTxIds"]) ?? []),
        ];
    }

    /// a suggested copy a space said no to, with the sub names then on offer. The key can hold a main's name as somebody
    /// typed it, so the field is named by an id derived from it, as the app does (domain/catalog.ts)
    private static List<KeyValuePair<string, object?>>? DeclinedFields(JsonNode? node) =>
        node is JsonObject answers
            ? [.. answers
                .Select(answer => (answer.Key, Names: RowFold.Texts(answer.Value)))
                .Where(answer => answer.Names is not null)
                .Select(answer => new KeyValuePair<string, object?>($"declined/{ImportIds.OpId($"copy-declined:{answer.Key}")}", answer.Names))]
            : null;

    /// an order that carried a hide switch per entry: the order stays one list, each switch that was said is a tick
    private static List<KeyValuePair<string, object?>>? Arrangement(JsonNode? node, string order, string hidden, string id)
    {
        if (node is not JsonArray list) return null;
        var entries = list.OfType<JsonObject>()
            .Select(entry => (Id: RowFold.Text(entry[id]), Hidden: Whole(entry["hidden"])))
            .Where(entry => entry.Id is not null)
            .DistinctBy(entry => entry.Id, StringComparer.Ordinal)
            .ToList();
        return
        [
            new(order, entries.Select(entry => entry.Id).ToList()),
            .. entries.Where(entry => entry.Hidden is 0 or 1).Select(entry => new KeyValuePair<string, object?>($"{hidden}/{entry.Id}", entry.Hidden)),
        ];
    }

    private static long? Whole(JsonNode? node) =>
        node is JsonValue value && value.GetValueKind() == JsonValueKind.Number && value.TryGetValue<long>(out var whole) ? whole : null;
}
