using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Shopping;

/// <summary>What the product memory knows of one product of one shop. Nobody's purchase is in it: no person, space,
/// receipt, day, price, quantity, branch, other line or product name — the name only as a mark, so an id reused or
/// forged for another product is another entry.</summary>
public class CachedProductCategory
{
    public required string Provider { get; set; }
    public required string ProductKey { get; set; }
    public required string NameMark { get; set; }
    public required string Outcome { get; set; }
    public string? CategoryKey { get; set; }
    public required string CatalogVersion { get; set; }
    public required string Model { get; set; }
    // the operator's statistics: never a reason to serve or drop an entry
    public DateOnly UpdatedAt { get; set; }
    public int Hits { get; set; }
}

/// <summary>Whether a fetched receipt may teach the product memory: the stamp the ingest last wrote its lines with, and
/// where that fetch ran.</summary>
public class ReceiptProvenance
{
    public required string SpaceId { get; set; }
    public required string ReceiptId { get; set; }
    public required string ItemsStamp { get; set; }
    public string? RanOn { get; set; }
}

public static class ReceiptProvenances
{
    public const int MaxSpaceId = 64;
    public const int MaxReceiptId = 128;
    public const int MaxStamp = 64;
    public const int MaxRanOn = 32;

    private const string ItemsField = "items";

    /// <summary>Notes the receipts whose lines this write put on the row: a write that lost to a newer one vouches for
    /// nothing, and a later write by anybody else leaves another stamp behind.</summary>
    public static async Task NoteAsync(AppDbContext db, string spaceId, IEnumerable<SyncOpDto> ops, string? ranOn, CancellationToken ct)
    {
        if (spaceId.Length > MaxSpaceId) return;
        var noted = false;
        foreach (var op in ops.Where(o => o.Fields.ContainsKey(ItemsField) && o.EntityId.Length <= MaxReceiptId && o.Hlc.Length <= MaxStamp))
        {
            var row = await db.EntityRows.FindAsync([spaceId, op.Entity, op.EntityId], ct);
            if (row is null || ItemsStampOf(row.FieldVersionsJson) != op.Hlc) continue;
            var place = ranOn is { Length: <= MaxRanOn } ? ranOn : null;
            var kept = await db.ReceiptProvenances.FindAsync([spaceId, op.EntityId], ct);
            if (kept is null) db.ReceiptProvenances.Add(new ReceiptProvenance { SpaceId = spaceId, ReceiptId = op.EntityId, ItemsStamp = op.Hlc, RanOn = place });
            else (kept.ItemsStamp, kept.RanOn) = (op.Hlc, place);
            noted = true;
        }
        if (noted) await db.SaveChangesAsync(ct);
    }

    public static string? ItemsStampOf(string fieldVersionsJson)
    {
        try
        {
            return JsonSerializer.Deserialize<Dictionary<string, string>>(fieldVersionsJson)?.GetValueOrDefault(ItemsField);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>A space's or a feed's rows are erased: what was noted of its receipts goes with them. The caller saves.</summary>
    public static async Task ForgetSpaceAsync(AppDbContext db, string spaceId, CancellationToken ct = default) =>
        db.ReceiptProvenances.RemoveRange(await db.ReceiptProvenances.Where(p => p.SpaceId == spaceId).ToListAsync(ct));
}

/// one environment's memory of what fetched products were categorised as, shared by everybody in it: whoever may ask
/// about a receipt reads it; only a receipt the environment fetched, its lines as the ingest wrote them, fills it.
/// One per request: what it served and learned is saved once, and a conflict there is never the request's failure
public sealed class ProductCategoryCache(AppDbContext db, ILogger logger)
{
    public const string PhotoSource = "photo";
    public const int MaxProvider = 40;
    public const int MaxProductKey = 80;
    public const int MaxNameMark = 16;
    public const int MaxOutcome = 8;
    public const int MaxCategoryKey = 64;
    public const int MaxVersion = 16;
    public const int MaxModel = 80;
    public const int MaxProductId = 64;

    private const string IdPrefix = "id:";

    private readonly Dictionary<EntryKey, CachedProductCategory> _known = [];
    private readonly Dictionary<EntryKey, int> _served = [];
    private readonly Dictionary<EntryKey, Taught> _taught = [];

    private readonly record struct EntryKey(string Provider, string ProductKey, string NameMark);

    private sealed record Taught(string Outcome, string? CategoryKey, string CatalogVersion, string Model);

    /// <summary>The connector kit's rule, applied again: an id is checked, never repaired — a cut or cleaned id could
    /// name another product.</summary>
    public static string? ProductIdOf(string? raw)
    {
        var id = raw?.Trim();
        return id is { Length: > 0 and <= MaxProductId } && id.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or ':' or '/' or '-') ? id : null;
    }

    public static string NameMarkOf(string name) => ReceiptLineCats.Hash(name.ToLowerInvariant());

    /// <summary>An entry answers under a list when its key is still on it, and — for a main's Other or a "none fits",
    /// which a new sub may now beat — only under the very list it was given under.</summary>
    public static bool Serves(CachedProductCategory entry, ReaderCatalog catalog) => entry.Outcome switch
    {
        ReceiptReadCheck.Cat => catalog.Has(entry.CategoryKey) && (entry.CatalogVersion == catalog.Version || !catalog.IsOther(entry.CategoryKey!)),
        ReceiptReadCheck.None => entry.CatalogVersion == catalog.Version,
        _ => false,
    };

    /// <summary>What the memory answers of these lines: only product lines of a shop's receipt that name their product.</summary>
    public async Task<List<LineResult>> RecallAsync(string? source, IEnumerable<ReceiptContextLine> lines, ReaderCatalog catalog, CancellationToken ct)
    {
        var keyed = lines.Select(line => (Line: line.Line, Key: KeyOf(source, line))).Where(l => l.Key is not null).Select(l => (l.Line, Key: l.Key!.Value)).ToList();
        if (keyed.Count == 0) return [];
        var provider = keyed[0].Key.Provider;
        var products = keyed.Select(l => l.Key.ProductKey).Distinct().ToList();
        foreach (var entry in await db.ProductCategoryCache.Where(e => e.Provider == provider && products.Contains(e.ProductKey)).ToListAsync(ct))
        {
            _known[new EntryKey(entry.Provider, entry.ProductKey, entry.NameMark)] = entry;
        }

        var answers = new List<LineResult>();
        foreach (var (line, key) in keyed)
        {
            if (!_known.TryGetValue(key, out var entry) || !Serves(entry, catalog)) continue;
            _served[key] = _served.GetValueOrDefault(key) + 1;
            answers.Add(new LineResult(line, entry.Outcome, entry.Outcome == ReceiptReadCheck.Cat ? entry.CategoryKey : null, null, false, true));
        }
        return answers;
    }

    /// <summary>Only a receipt the environment fetched, and that nobody rewrote since, may teach everybody: a device or
    /// a person's own machine that wrote its lines leaves another stamp or another place behind.</summary>
    public async Task<bool> MayLearnFromAsync(EntityRow receipt, CancellationToken ct)
    {
        var origin = await db.ReceiptProvenances.AsNoTracking()
            .FirstOrDefaultAsync(p => p.SpaceId == receipt.SpaceId && p.ReceiptId == receipt.EntityId, ct);
        return origin is { RanOn: AccountSourceBook.RanOnEnvironment }
               && origin.ItemsStamp == ReceiptProvenances.ItemsStampOf(receipt.FieldVersionsJson);
    }

    /// <summary>Takes in a checked answer for a product line: a key or "none fits" — a failure or "needs none" says
    /// nothing about the product.</summary>
    public void Learn(string? source, ReceiptContextLine line, LineResult said, ReaderCatalog catalog, string model)
    {
        if (said.Result is not (ReceiptReadCheck.Cat or ReceiptReadCheck.None) || said.Key is { Length: > MaxCategoryKey }) return;
        if (KeyOf(source, line) is not { } key) return;
        var answeredBy = model.Length <= MaxModel ? model : model[..MaxModel];
        _taught[key] = new Taught(said.Result, said.Key, catalog.Version, answeredBy);
    }

    public async Task SaveAsync(DateOnly today, CancellationToken ct)
    {
        if (_served.Count == 0 && _taught.Count == 0) return;
        foreach (var (key, times) in _served)
        {
            var entry = _known[key];
            entry.Hits += times;
            entry.UpdatedAt = today;
        }
        foreach (var (key, taught) in _taught)
        {
            if (!_known.TryGetValue(key, out var entry))
            {
                entry = new CachedProductCategory
                {
                    Provider = key.Provider, ProductKey = key.ProductKey, NameMark = key.NameMark,
                    Outcome = taught.Outcome, CatalogVersion = taught.CatalogVersion, Model = taught.Model,
                };
                db.ProductCategoryCache.Add(entry);
            }
            (entry.Outcome, entry.CategoryKey, entry.CatalogVersion, entry.Model, entry.UpdatedAt, entry.Hits) =
                (taught.Outcome, taught.CategoryKey, taught.CatalogVersion, taught.Model, today, 0);
        }

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e)
        {
            // another request wrote or dropped the same entries meanwhile: the device has its answers either way
            foreach (var tracked in db.ChangeTracker.Entries<CachedProductCategory>().ToList()) tracked.State = Microsoft.EntityFrameworkCore.EntityState.Detached;
#pragma warning disable S6667 // deliberate: a database error may quote the row, only its type is logged
            logger.LogWarning("product memory: {Served} served and {Taught} learned left unsaved: {Kind}", _served.Count, _taught.Count, e.GetType().Name);
#pragma warning restore S6667
        }
    }

    private static EntryKey? KeyOf(string? source, ReceiptContextLine line) =>
        source is { Length: > 0 and <= MaxProvider } && source != PhotoSource && ReceiptReadCheck.IsProduct(line) && ProductIdOf(line.ProductId) is { } id
            ? new EntryKey(source, IdPrefix + id, NameMarkOf(line.Name))
            : null;
}
