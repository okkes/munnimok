using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;

namespace Munni.Api.Sync;

// the entry the app makes on a hand-kept account for a payment that names it had an id made of the payment alone, so two
// spaces that each named an account of their own for one bank payment kept their entries under one id, and a device,
// which keeps one row per id, held only one of the two. Once per database each such entry gets the id every app gives a
// new one (payment and account), what names it follows, and the old row ends. An entry only one space holds keeps its id
public static class SharedMintFold
{
    public const string SettingKey = "repair:shared-mint:2026-12-25";
    private const string TransactionEntity = "transaction";
    private const string OverlayEntity = "txMeta";
    private const string AccountField = "accountId";
    private const string PeerField = "transferPeerId";
    private const string LinkedField = "linkedAccountId";
    private const string PartsField = "splits";
    private const string OverlayOfField = "txId";
    // the space whose payment the entry stands for: what lets an app tell an entry that payment no longer names
    private const string MintedForField = "mintedFor";
    private const string PeerMark = "\"transferPeerId\":\"";

    /// <param name="Moved">entries given an id of their own</param>
    /// <param name="Repointed">pointers that follow their entry</param>
    /// <param name="PointersLeft">pointers to an old id whose account holds no entry under it</param>
    /// <param name="OtherReferences">rows that name an old id in another way, by kind: counted, never changed</param>
    public sealed record Outcome(int Moved, int Repointed, int PointersLeft, IReadOnlyDictionary<string, int> OtherReferences)
    {
        public static readonly Outcome None = new(0, 0, 0, new Dictionary<string, int>());
    }

    private sealed record Entry(string SpaceId, string OldId, string NewId, string AccountId, string SourceRef, Dictionary<string, JsonElement> Data, Dictionary<string, string> Stamps)
    {
        public string? MintedFor { get; set; }
    }

    private sealed class Tally
    {
        public int Repointed { get; set; }
        public int Left { get; set; }
        public SortedDictionary<string, int> Others { get; } = new(StringComparer.Ordinal);

        public void Other(string kind) => Others[kind] = Others.GetValueOrDefault(kind) + 1;
    }

    public static async Task<int> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return 0;
        var outcome = await FoldAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{outcome.Moved} entries at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            var others = outcome.OtherReferences.Count == 0 ? "none" : string.Join(", ", outcome.OtherReferences.Select(kv => $"{kv.Key} {kv.Value}"));
            logger.LogInformation(
                "shared counter entries: {Moved} given an id of their own, {Repointed} pointer(s) followed, {Left} left as they were, other rows naming an old id: {Others}",
                outcome.Moved, outcome.Repointed, outcome.PointersLeft, others);
        }
        return outcome.Moved;
    }

    public static async Task<Outcome> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var entries = await SharedEntriesAsync(db, ct);
        if (entries.Count == 0) return Outcome.None;
        var tally = new Tally();
        var follow = await FollowersAsync(db, entries, tally, ct);

        // in a space the new entry comes first and the old one ends last, so no pointer ever names a row that is not there
        var moved = 0;
        foreach (var spaceId in entries.Select(e => e.SpaceId).Concat(follow.Keys).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal))
        {
            var space = await db.Spaces.FindAsync([spaceId], ct);
            if (space is null) continue;
            var own = entries.Where(e => e.SpaceId == spaceId).ToList();
            var ops = own.SelectMany(Born)
                .Concat(follow.TryGetValue(spaceId, out var pointers) ? pointers : [])
                .Concat(own.Select(e => ReceiptFeeds.GoneOp(e.SpaceId, TransactionEntity, e.OldId, e.Stamps)))
                .ToList();
            await new SyncWriter(db).ApplyAsync(space, null, ops);
            await db.SaveChangesAsync(ct);
            moved += own.Count;
        }
        return new Outcome(moved, tally.Repointed, tally.Left, tally.Others);
    }

    /// per space, what the rows that name an old id write to follow their entry
    private static async Task<Dictionary<string, List<SyncOpDto>>> FollowersAsync(AppDbContext db, List<Entry> entries, Tally tally, CancellationToken ct)
    {
        var follow = new Dictionary<string, List<SyncOpDto>>(StringComparer.Ordinal);
        foreach (var group in entries.ToLookup(e => e.OldId, StringComparer.Ordinal))
        {
            var naming = await db.EntityRows.AsNoTracking()
                .Where(r => !r.Deleted && r.DataJson.Contains(group.Key) && !(r.Entity == TransactionEntity && r.EntityId == group.Key))
                .ToListAsync(ct);
            foreach (var row in naming)
            {
                var op = Followed(row, group.Key, [.. group], tally);
                if (op is null) continue;
                if (!follow.TryGetValue(row.SpaceId, out var list)) follow[row.SpaceId] = list = [];
                list.Add(op);
            }
        }
        return follow;
    }

    // every value right behind the stamp it had, as any row that moves: a change made since still wins
    private static List<SyncOpDto> Born(Entry entry)
    {
        var fields = new Dictionary<string, JsonElement>(entry.Data);
        var stamps = new Dictionary<string, string>(entry.Stamps);
        if (entry.MintedFor is not null && stamps.TryGetValue(PeerField, out var named))
        {
            fields[MintedForField] = JsonSerializer.SerializeToElement(entry.MintedFor);
            stamps[MintedForField] = named;
        }
        return ReceiptFeeds.MoveOps(entry.SpaceId, TransactionEntity, entry.NewId, fields, stamps);
    }

    /// the live entries under an id that more than one space holds, each with the id it gets
    private static async Task<List<Entry>> SharedEntriesAsync(AppDbContext db, CancellationToken ct)
    {
        var paired = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == TransactionEntity && !r.Deleted && r.DataJson.Contains(PeerMark))
            .Select(r => new { r.SpaceId, r.EntityId, r.DataJson, r.FieldVersionsJson })
            .ToListAsync(ct);
        var entries = new List<Entry>();
        foreach (var row in paired)
        {
            var data = Parse(row.DataJson);
            if (Text(data, PeerField) is not { } sourceRef || Text(data, AccountField) is not { } accountId) continue;
            if (!string.Equals(row.EntityId, ImportIds.LegacyMintId(sourceRef), StringComparison.Ordinal)) continue;
            entries.Add(new Entry(row.SpaceId, row.EntityId, ImportIds.MintId(sourceRef, accountId), accountId, sourceRef, data, StampsOf(row.FieldVersionsJson)));
        }
        if (entries.Count == 0) return entries;
        var ids = entries.Select(e => e.OldId).Distinct(StringComparer.Ordinal).ToList();
        var held = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == TransactionEntity && ids.Contains(r.EntityId))
            .Select(r => new { r.EntityId, r.SpaceId })
            .ToListAsync(ct);
        var shared = held.GroupBy(r => r.EntityId, StringComparer.Ordinal).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet(StringComparer.Ordinal);
        // two rows under one id on one account would get one new id again: nothing tells them apart, so they stay
        return [.. entries
            .Where(e => shared.Contains(e.OldId))
            .GroupBy(e => (e.OldId, e.AccountId))
            .Where(g => g.Count() == 1)
            .Select(g => g.Single())];
    }

    // what a row that names an old id does about it: a payment's own pointer, or a part's, follows the entry on the
    // account it names. Any other mention is only counted
    private static SyncOpDto? Followed(EntityRow row, string oldId, IReadOnlyList<Entry> entries, Tally tally)
    {
        if (row.Entity is not (TransactionEntity or OverlayEntity))
        {
            tally.Other(row.Entity);
            return null;
        }
        var data = Parse(row.DataJson);
        var paymentId = row.Entity == OverlayEntity ? Text(data, OverlayOfField) : row.EntityId;
        return Text(data, PeerField) == oldId
            ? OwnPointer(row, data, paymentId, entries, tally)
            : PartPointers(row, data, oldId, paymentId, entries, tally);
    }

    private static Entry? On(IReadOnlyList<Entry> entries, string? accountId) => entries.FirstOrDefault(e => e.AccountId == accountId);

    private static SyncOpDto? OwnPointer(EntityRow row, Dictionary<string, JsonElement> data, string? paymentId, IReadOnlyList<Entry> entries, Tally tally)
    {
        if (On(entries, Text(data, LinkedField)) is not { } entry)
        {
            tally.Left++;
            return null;
        }
        if (paymentId == entry.SourceRef) entry.MintedFor ??= row.SpaceId;
        tally.Repointed++;
        return PointerOp(row, PeerField, JsonSerializer.SerializeToElement(entry.NewId), StampsOf(row.FieldVersionsJson));
    }

    private static SyncOpDto? PartPointers(EntityRow row, Dictionary<string, JsonElement> data, string oldId, string? paymentId, IReadOnlyList<Entry> entries, Tally tally)
    {
        if (!data.TryGetValue(PartsField, out var raw) || raw.ValueKind != JsonValueKind.Array || JsonNode.Parse(raw.GetRawText()) is not JsonArray parts)
        {
            tally.Other(row.Entity);
            return null;
        }
        var followed = 0;
        var named = 0;
        foreach (var part in parts.OfType<JsonObject>().Where(p => TextOf(p[PeerField]) == oldId))
        {
            named++;
            if (On(entries, TextOf(part[LinkedField])) is not { } entry) continue;
            if (IsPartOf(paymentId, part, entry)) entry.MintedFor ??= row.SpaceId;
            part[PeerField] = entry.NewId;
            followed++;
        }
        if (named == 0) tally.Other(row.Entity);
        tally.Left += named - followed;
        tally.Repointed += followed;
        return followed == 0 ? null : PointerOp(row, PartsField, JsonSerializer.SerializeToElement(parts), StampsOf(row.FieldVersionsJson));
    }

    /// the part is the one the entry stands for
    private static bool IsPartOf(string? paymentId, JsonObject part, Entry entry) =>
        paymentId is not null && TextOf(part["id"]) is { } partId && ImportIds.PartMintRef(paymentId, partId) == entry.SourceRef;

    private static SyncOpDto PointerOp(EntityRow row, string field, JsonElement value, Dictionary<string, string> stamps)
    {
        var stamp = stamps.TryGetValue(field, out var kept) && kept.Length > 0 ? kept : ServerHlc.Floor;
        return new SyncOpDto(
            ImportIds.OpId($"mint-move:{row.SpaceId}:{row.Entity}:{row.EntityId}:{field}:{stamp}"),
            row.SpaceId,
            row.Entity,
            row.EntityId,
            new Dictionary<string, JsonElement> { [field] = value },
            ReceiptFeeds.Behind(stamp));
    }

    private static Dictionary<string, JsonElement> Parse(string json) => JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json) ?? [];

    private static Dictionary<string, string> StampsOf(string json) => JsonSerializer.Deserialize<Dictionary<string, string>>(json) ?? [];

    private static string? Text(Dictionary<string, JsonElement> data, string field) =>
        data.TryGetValue(field, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static string? TextOf(JsonNode? node) => node is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;
}
