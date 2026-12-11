using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Shopping;

namespace Munni.Api.Sync;

/// <summary><c>ByLine</c>: receipts whose lines carried the reader's answers; <c>ByName</c>: receipts whose answers were
/// kept by line name; <c>Answers</c>: the answers per line they hold now.</summary>
public sealed record ReceiptLineCatsFoldCounts(int ByLine, int ByName, int Answers)
{
    public ReceiptLineCatsFoldCounts Plus(ReceiptLineCatsFoldCounts more) => new(ByLine + more.ByLine, ByName + more.ByName, Answers + more.Answers);
}

/// the reader's answers lived on a photo's lines (items[].catId) and by line NAME on a fetched receipt (itemCats,
/// itemCatsFor); they move to one answer per line (lineCats), the same for every space. Once per database. A device
/// writes the very same ops for a row it still holds in the old shape (apps/web/src/application/receiptLineCatsMove.ts):
/// the same ids, stamped right behind the value they replace — whoever comes second changes nothing, a later write wins
public static class ReceiptLineCatsFold
{
    public const string SettingKey = "fold:receipt-line-cats:2026-12-11";

    private const string ItemsField = "items";
    private const string ItemCatsField = "itemCats";
    private const string ItemCatsForField = "itemCatsFor";
    private const string LineCatsField = "lineCats";
    private const string CatIdField = "catId";
    private const string NameField = "name";
    private const string TotalField = "totalCents";
    private const string QuantityField = "qty";
    private const string UnitField = "unit";
    private const string KindField = "kind";
    /// the old reader was told to give weights in kilograms: a photo's quantity that is no whole number was one
    private const string Kilograms = "kg";
    /// no reader list ever has this version: a "none fits" moved under it is asked once more
    private const string NoCatalog = "0";
    /// rows per save: the whole table does not fit the memory a NAS gives the api
    private const int Batch = 50;

    private static readonly string CatIdMark = $"\"{CatIdField}\"";
    private static readonly string ItemCatsMark = $"\"{ItemCatsField}\"";
    private static readonly string PhotoMark = $"\"{ReceiptFeeds.ScanSource}\"";
    private static readonly ReceiptLineCatsFoldCounts Nothing = new(0, 0, 0);
    private static readonly JsonElement NullValue = JsonSerializer.SerializeToElement<object?>(null);

    public static async Task<ReceiptLineCatsFoldCounts?> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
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
                "receipt line answers: {ByLine} receipt(s) whose lines carried answers and {ByName} whose answers were kept by line name now hold {Answers} answer(s), one per line",
                counts.ByLine, counts.ByName, counts.Answers);
        }
        return counts;
    }

    /// safe to run again, also after a start cut short: every op is known by its id
    public static async Task<ReceiptLineCatsFoldCounts> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        // keys alone first: the rows themselves are read a batch at a time
        var keys = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == ReceiptFeeds.ReceiptEntity && !r.Deleted
                && (r.DataJson.Contains(CatIdMark) || r.DataJson.Contains(ItemCatsMark) || r.DataJson.Contains(PhotoMark)))
            .OrderBy(r => r.SpaceId).ThenBy(r => r.EntityId)
            .Select(r => new RowKey(r.SpaceId, r.EntityId))
            .ToListAsync(ct);
        var counts = Nothing;
        foreach (var batch in keys.Chunk(Batch))
        {
            foreach (var key in batch) counts = counts.Plus(await FoldRowAsync(db, key, ct));
            await db.SaveChangesAsync(ct);
            db.ChangeTracker.Clear();
        }
        return counts;
    }

    private sealed record RowKey(string SpaceId, string EntityId);

    private static async Task<ReceiptLineCatsFoldCounts> FoldRowAsync(AppDbContext db, RowKey key, CancellationToken ct)
    {
        var row = await db.EntityRows.FindAsync([key.SpaceId, ReceiptFeeds.ReceiptEntity, key.EntityId], ct);
        if (row is null || row.Deleted) return Nothing;
        var data = JsonNode.Parse(row.DataJson) as JsonObject ?? new JsonObject();
        var stamps = JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? new();
        var ops = OpsFor(row.SpaceId, row.EntityId, data, stamps);
        if (ops.Count == 0 || await db.Spaces.FindAsync([row.SpaceId], ct) is not { } space) return Nothing;
        var writer = new SyncWriter(db);
        var counts = Nothing;
        foreach (var op in ops)
        {
            // an op the space already holds (a device moved the row first) moved nothing
            var (_, accepted) = await writer.ApplyAsync(space, null, [op]);
            if (accepted == 0) continue;
            var answers = op.Fields[LineCatsField].EnumerateObject().Count();
            counts = counts.Plus(op.Fields.ContainsKey(ItemsField) ? new(1, 0, answers) : new(0, 1, answers));
        }
        return counts;
    }

    // ── the shapes both writers agree on ───────────────────────────────────────────────────────────────────────────────

    /// <summary>What a receipt row in the old shape writes: its lines without their answers, and its answers by name,
    /// each as one answer per line. Nothing for a row in the new shape.</summary>
    public static List<SyncOpDto> OpsFor(string spaceId, string receiptId, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        ArgumentNullException.ThrowIfNull(data);
        ArgumentNullException.ThrowIfNull(stamps);
        var ops = new List<SyncOpDto>();
        if (LinesOp(spaceId, receiptId, data, stamps) is { } lines) ops.Add(lines);
        if (NamesOp(spaceId, receiptId, data, stamps) is { } names) ops.Add(names);
        return ops;
    }

    /// a key of munni's own list becomes the line's answer; a space's own category, or an id the list never had, leaves
    /// none — the line is asked again
    private static SyncOpDto? LinesOp(string spaceId, string receiptId, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        if (!stamps.TryGetValue(ItemsField, out var stamp) || stamp.Length == 0 || data[ItemsField] is not JsonArray items) return null;
        // a reading that keeps answers per line says its unit itself
        var photo = Text(data["source"]) == ReceiptFeeds.ScanSource && !data.ContainsKey(LineCatsField);
        if (!items.Any(item => item is JsonObject line && (line.ContainsKey(CatIdField) || Weighed(photo, line)))) return null;
        var moved = new JsonArray();
        var lineCats = new JsonObject();
        for (var index = 0; index < items.Count; index++)
        {
            if (items[index] is not JsonObject line)
            {
                moved.Add(items[index]?.DeepClone());
                continue;
            }
            var shaped = (JsonObject)line.DeepClone();
            shaped.Remove(CatIdField);
            if (Weighed(photo, line)) shaped[UnitField] = Kilograms;
            moved.Add(shaped);
            if (Text(line[CatIdField]) is { Length: > 0 } key && ReaderCatalog.Bundled.Has(key)) lineCats[Place(index)] = Answer(line, ReceiptReadCheck.Cat, key);
        }
        return Op(spaceId, receiptId, ItemsField, new() { [ItemsField] = Element(moved), [LineCatsField] = Element(lineCats) }, stamp);
    }

    /// <summary>A fetched receipt's lines are never written here: the product memory learns only from lines that still
    /// carry the stamp the ingest wrote them with.</summary>
    private static SyncOpDto? NamesOp(string spaceId, string receiptId, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        if (!stamps.TryGetValue(ItemCatsField, out var stamp) || stamp.Length == 0 || data[ItemCatsField] is not JsonObject byName) return null;
        var lineCats = new JsonObject();
        var items = data[ItemsField] as JsonArray ?? [];
        for (var index = 0; index < items.Count; index++)
        {
            if (items[index] is not JsonObject line || Truthy(line[KindField]) || NothingBought(line)) continue;
            if (!TryKept(byName, Text(line[NameField]) ?? string.Empty, out var kept) || Text(kept) is not { } said) continue;
            if (ReaderCatalog.Bundled.Has(said)) lineCats[Place(index)] = Answer(line, ReceiptReadCheck.Cat, said);
            // "none fits" is asked once more: no list's version is the one it was said against
            else if (said.Length == 0) lineCats[Place(index)] = Answer(line, ReceiptReadCheck.None, null);
        }
        return Op(spaceId, receiptId, ItemCatsField, new() { [LineCatsField] = Element(lineCats), [ItemCatsField] = NullValue, [ItemCatsForField] = NullValue }, stamp);
    }

    private static SyncOpDto Op(string spaceId, string receiptId, string part, Dictionary<string, JsonElement> fields, string stamp) =>
        new(ImportIds.OpId($"repair:receipt-line-cats:{spaceId}:{receiptId}:{part}"), spaceId, ReceiptFeeds.ReceiptEntity, receiptId, fields, ReceiptFeeds.Behind(stamp));

    private static JsonObject Answer(JsonObject line, string state, string? key)
    {
        var answer = new JsonObject { ["of"] = Mark(line), ["s"] = state };
        if (key is not null) answer["k"] = key;
        answer["v"] = NoCatalog;
        return answer;
    }

    /// <summary>The device's lineMark over the line as JS writes it into a template: a missing value reads "undefined".</summary>
    private static string Mark(JsonObject line) => ReceiptLineCats.Hash(Templated(line, NameField) + "\u0001" + Templated(line, TotalField));

    private static string Templated(JsonObject line, string field)
    {
        if (!line.TryGetPropertyValue(field, out var value)) return "undefined";
        return value is null ? "null" : Text(value) ?? value.ToJsonString();
    }

    private static string Place(int index) => index.ToString(CultureInfo.InvariantCulture);

    private static JsonElement Element(JsonNode node) => JsonSerializer.SerializeToElement(node);

    private static string? Text(JsonNode? node) =>
        node is JsonValue value && value.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;

    private static decimal? Number(JsonNode? node) =>
        node is JsonValue value && value.GetValueKind() == JsonValueKind.Number && value.TryGetValue<decimal>(out var number) ? number : null;

    /// <summary>As JS reads a value in a condition.</summary>
    private static bool Truthy(JsonNode? node) => node switch
    {
        null => false,
        JsonValue value => value.GetValueKind() switch
        {
            JsonValueKind.String => value.GetValue<string>().Length > 0,
            JsonValueKind.Number => Number(value) != 0,
            JsonValueKind.True => true,
            _ => false,
        },
        _ => true,
    };

    /// <summary>An old photo's quantity that is no whole number, without a unit.</summary>
    private static bool Weighed(bool oldPhoto, JsonObject line) =>
        oldPhoto && line.TryGetPropertyValue(QuantityField, out var quantity) && !IsWhole(quantity) && !Truthy(line[UnitField]);

    private static bool IsWhole(JsonNode? node) => Number(node) is { } count && count == decimal.Truncate(count);

    /// <summary>A line that adds nothing: its amount is zero or less, or null (as JS compares it).</summary>
    private static bool NothingBought(JsonObject line) =>
        line.TryGetPropertyValue(TotalField, out var total) && (total is null || Number(total) <= 0);

    /// <summary>The answer kept for a name: under its plain key, else under its Turkish one.</summary>
    private static bool TryKept(JsonObject byName, string name, out JsonNode? kept) =>
        byName.TryGetPropertyValue(PlainNameKey(name), out kept) || byName.TryGetPropertyValue(TurkishNameKey(name), out kept);

    /// <summary>A line's name as the device keys it too (receiptLineCatsMove.ts plainNameKey): İ and Σ go first, the two
    /// letters JS lowercases otherwise than ToLowerInvariant (a dot kept, a final sigma).</summary>
    public static string PlainNameKey(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        return Spaced(name.Replace("\u0130", "i\u0307", StringComparison.Ordinal).Replace('\u03A3', '\u03C3').ToLowerInvariant());
    }

    /// <summary>The same name as a device set to Turkish keyed it: I is ı there, İ is i.</summary>
    public static string TurkishNameKey(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        return PlainNameKey(name.Replace('I', '\u0131').Replace('\u0130', 'i'));
    }

    /// <summary>Every run of white space one space, none at either end.</summary>
    private static string Spaced(string text)
    {
        var spaced = new StringBuilder(text.Length);
        var gap = false;
        foreach (var c in text)
        {
            if (IsJsSpace(c))
            {
                gap = spaced.Length > 0;
                continue;
            }
            if (gap) spaced.Append(' ');
            gap = false;
            spaced.Append(c);
        }
        return spaced.ToString();
    }

    /// what JS takes for white space: char.IsWhiteSpace also takes U+0085 and leaves out U+FEFF
    private static bool IsJsSpace(char c) =>
        c is '\t' or '\n' or '\v' or '\f' or '\r' or ' ' or '\u00A0' or '\u1680' or (>= '\u2000' and <= '\u200A') or '\u2028' or '\u2029' or '\u202F' or '\u205F' or '\u3000' or '\uFEFF';
}
