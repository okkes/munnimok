using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Shopping;
using Munni.Api.Splits;
using Munni.Currency;

namespace Munni.Api.Sync;

// every writer stored hundredths of the major unit, whatever the currency. Once per database a row in a currency without
// two decimals gets its amounts in that currency's minor units and the marker beside them, written exactly as every device
// writes it (apps/web/src/application/minorUnitFold.ts): the same id, a stamp right behind the newest of the fields it
// replaces, so a later write always wins and the copies settle on one
public static class MinorUnitFold
{
    public const string SettingKey = "repair:minor-units:2026-12-22";
    // the web's FLOOR_STAMP (apps/web/src/sync/hlc.ts): what the change stands behind where no field was ever stamped
    private const string FloorStamp = "000000000-0000-derived";
    private const string LineCats = "lineCats";

    public sealed record Change(SyncOpDto Op, int Rounded);

    public sealed record Tally(IReadOnlyDictionary<string, int> Rows, int Rounded, int SplitEntries, int OddSpaces);

    public static async Task<Tally?> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return null;
        var (rows, rounded) = await FoldAsync(db, ct);
        // the shares and the key commit together: a second start must never rescale them again
        var entries = await RescaleSharesAsync(db, ct);
        var oddSpaces = await OddSpacesAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{rows.Values.Sum()} rows at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        var tally = new Tally(rows, rounded, entries, oddSpaces);
        if (logger.IsEnabled(LogLevel.Information))
        {
            var perEntity = string.Join(", ", rows.Select(r => $"{r.Key} {r.Value}"));
            logger.LogInformation(
                "minor units fold: rows rescaled per entity: {PerEntity}; amounts that held a fraction of a minor unit, rounded: {Rounded}; split entries rescaled: {Entries}; spaces in a currency without two decimals, left: {OddSpaces}",
                perEntity.Length == 0 ? "none" : perEntity, rounded, entries, oddSpaces);
        }
        return tally;
    }

    /// the synced rows: per entity, the rows whose currency another row holds first, written per space
    public static async Task<(Dictionary<string, int> Rows, int Rounded)> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var parents = new Dictionary<MinorUnitFields.CurrencyFrom, Dictionary<string, string>>
        {
            [MinorUnitFields.CurrencyFrom.Transaction] = await PendingCurrenciesAsync(db, "transaction", ct),
            [MinorUnitFields.CurrencyFrom.Holding] = await PendingCurrenciesAsync(db, "holding", ct),
        };
        var rows = new Dictionary<string, int>(StringComparer.Ordinal);
        var rounded = 0;
        foreach (var entity in MinorUnitFields.Order)
        {
            var changes = await ChangesOfAsync(db, entity, parents, ct);
            var written = 0;
            foreach (var bySpace in changes.GroupBy(c => c.Op.SpaceId, StringComparer.Ordinal))
            {
                var space = await db.Spaces.FindAsync([bySpace.Key], ct);
                if (space is null) continue;
                var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, [.. bySpace.Select(c => c.Op)]);
                await db.SaveChangesAsync(ct);
                written += accepted;
                rounded += bySpace.Sum(c => c.Rounded);
            }
            if (written > 0) rows[entity] = written;
        }
        return (rows, rounded);
    }

    /// <summary>The one change for one row, pinned against the web's minorUnitChange on the shared vectors; null where the
    /// row keeps what it holds: a two-decimal currency, an unknown one, a row already marked or one without amounts.</summary>
    public static Change? ChangeOf(string spaceId, string entity, string id, JsonObject data, IReadOnlyDictionary<string, string> stamps, string? currency)
    {
        ArgumentNullException.ThrowIfNull(data);
        ArgumentNullException.ThrowIfNull(stamps);
        if (currency is null || !MinorUnitFields.ByEntity.TryGetValue(entity, out var rule)) return null;
        var digits = CurrencyMinorUnits.Of(currency);
        if (digits == 2 || HasValue(data, MinorUnitFields.Marker)) return null;
        var names = rule.Fields.Where(f => HasValue(data, f)).ToList();
        if (names.Count == 0) return null;
        var before = new JsonObject();
        var after = new JsonObject();
        foreach (var name in names)
        {
            before[name] = data[name]!.DeepClone();
            after[name] = data[name]!.DeepClone();
        }
        var rounded = MinorUnitFields.Rescale(after, rule, currency);
        MinorUnitFields.KeepPartsWhole(entity, before, after);
        if (entity == "receipt" && data[LineCats] is JsonObject lineCats)
        {
            after[LineCats] = Remarked(lineCats, before["items"] as JsonArray, after["items"] as JsonArray);
            names.Add(LineCats);
        }
        names.Sort(StringComparer.Ordinal);
        var stamp = names.Select(n => stamps.GetValueOrDefault(n)).Where(s => !string.IsNullOrEmpty(s)).Max(StringComparer.Ordinal) ?? FloorStamp;
        var digest = ImportIds.OpId($"minor-units:{digits}:{string.Join(',', names)}")[..8];
        var fields = after.ToDictionary(p => p.Key, p => JsonSerializer.SerializeToElement(p.Value), StringComparer.Ordinal);
        fields[MinorUnitFields.Marker] = JsonSerializer.SerializeToElement(digits);
        var op = new SyncOpDto(
            ImportIds.OpId($"minor-units:{entity}:{id}:{stamp}:{digest}"),
            spaceId,
            entity,
            id,
            fields,
            ManualOpeningFold.StampBehind(stamp, digest));
        return new Change(op, rounded);
    }

    // an answer said for a line as it read keeps standing for the same line in minor units; one said for a line the shop
    // rewrote since stays as unmatched as it was
    private static JsonObject Remarked(JsonObject lineCats, JsonArray? before, JsonArray? after)
    {
        var remarked = (JsonObject)lineCats.DeepClone();
        foreach (var (key, answer) in remarked)
        {
            if (answer is not JsonObject said || !int.TryParse(key, NumberStyles.None, CultureInfo.InvariantCulture, out var index)) continue;
            if (MarkOf(before, index) is { } old && Text(said, "of") == old && MarkOf(after, index) is { } now) said["of"] = now;
        }
        return remarked;
    }

    private static string? MarkOf(JsonArray? items, int index)
    {
        if (items is null || index >= items.Count || items[index] is not JsonObject item) return null;
        if (item["name"] is not JsonValue name || !name.TryGetValue<string>(out var text)) return null;
        if (MinorUnitFields.Whole(item["totalCents"]) is not { } cents) return null;
        return ReceiptLineCats.Hash(text + "\u0001" + cents.ToString(CultureInfo.InvariantCulture));
    }

    /// the parents whose rows still need it, by id: what their children are written in
    private static async Task<Dictionary<string, string>> PendingCurrenciesAsync(AppDbContext db, string entity, CancellationToken ct)
    {
        var pending = new Dictionary<string, string>(StringComparer.Ordinal);
        var rows = db.EntityRows.AsNoTracking().Where(r => r.Entity == entity).Select(r => new { r.EntityId, r.DataJson }).AsAsyncEnumerable();
        await foreach (var row in rows.WithCancellation(ct))
        {
            if (JsonNode.Parse(row.DataJson) is not JsonObject data || Text(data, "currency") is not { } currency) continue;
            if (CurrencyMinorUnits.Of(currency) != 2 && !HasValue(data, MinorUnitFields.Marker)) pending.TryAdd(row.EntityId, currency);
        }
        return pending;
    }

    private static async Task<List<Change>> ChangesOfAsync(
        AppDbContext db, string entity, Dictionary<MinorUnitFields.CurrencyFrom, Dictionary<string, string>> parents, CancellationToken ct)
    {
        var rule = MinorUnitFields.ByEntity[entity];
        var changes = new List<Change>();
        var rows = db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == entity && !r.Deleted)
            .Select(r => new { r.SpaceId, r.EntityId, r.DataJson, r.FieldVersionsJson })
            .AsAsyncEnumerable();
        await foreach (var row in rows.WithCancellation(ct))
        {
            if (JsonNode.Parse(row.DataJson) is not JsonObject data) continue;
            var currency = CurrencyOf(rule.From, data, parents);
            if (currency is null || CurrencyMinorUnits.Of(currency) == 2) continue;
            var stamps = JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? [];
            if (ChangeOf(row.SpaceId, entity, row.EntityId, data, stamps, currency) is { } change) changes.Add(change);
        }
        return changes;
    }

    private static string? CurrencyOf(MinorUnitFields.CurrencyFrom from, JsonObject data, Dictionary<MinorUnitFields.CurrencyFrom, Dictionary<string, string>> parents)
    {
        if (from == MinorUnitFields.CurrencyFrom.Own) return Text(data, "currency");
        var parentId = Text(data, from == MinorUnitFields.CurrencyFrom.Transaction ? "txId" : "holdingId");
        return parentId is null ? null : parents[from].GetValueOrDefault(parentId);
    }

    /// the split tables' amounts moved in the migration (MinorUnitSplits); the shares inside an entry move here, and keep
    /// adding up to the entry where they did. Not saved: the caller commits them with its key
    public static async Task<int> RescaleSharesAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var splits = await db.Splits.AsNoTracking().Select(s => new { s.Id, s.Currency }).ToListAsync(ct);
        var odd = splits.Where(s => CurrencyMinorUnits.Of(s.Currency) != 2).ToDictionary(s => s.Id, s => s.Currency, StringComparer.Ordinal);
        if (odd.Count == 0) return 0;
        var ids = odd.Keys.ToList();
        var entries = await db.SplitEntries.Where(e => ids.Contains(e.SplitId)).ToListAsync(ct);
        var moved = 0;
        foreach (var entry in entries)
        {
            var shares = SplitRules.SharesOf(entry);
            if (shares.Count == 0) continue;
            var currency = odd[entry.SplitId];
            var rescaled = shares.Select(s => s with { Cents = MinorUnitFields.Rescaled(s.Cents, currency) ?? s.Cents }).ToList();
            if (MinorUnitFields.Rescaled(shares.Sum(s => s.Cents), currency) == entry.AmountCents) rescaled = Whole(rescaled, entry.AmountCents);
            entry.SharesJson = JsonSerializer.Serialize(rescaled);
            moved++;
        }
        return moved;
    }

    private static List<SplitShareDto> Whole(List<SplitShareDto> shares, long amount)
    {
        var gap = amount - shares.Sum(s => s.Cents);
        if (gap == 0) return shares;
        var at = 0;
        for (var i = 1; i < shares.Count; i++)
        {
            if (shares[i].Cents > shares[at].Cents) at = i;
        }
        shares[at] = shares[at] with { Cents = shares[at].Cents + gap };
        return shares;
    }

    /// spaces whose own currency has other than two decimals: their budgets, goals and plans are not rescaled (none can be
    /// chosen in the app), so they are only counted
    private static async Task<int> OddSpacesAsync(AppDbContext db, CancellationToken ct)
    {
        var count = 0;
        var rows = db.EntityRows.AsNoTracking().Where(r => r.Entity == "space" && !r.Deleted).Select(r => r.DataJson).AsAsyncEnumerable();
        await foreach (var json in rows.WithCancellation(ct))
        {
            if (JsonNode.Parse(json) is JsonObject data && Text(data, "currency") is { } currency && CurrencyMinorUnits.Of(currency) != 2) count++;
        }
        return count;
    }

    private static string? Text(JsonObject data, string field) =>
        data[field] is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    private static bool HasValue(JsonObject data, string field) => data[field] is not null;
}
