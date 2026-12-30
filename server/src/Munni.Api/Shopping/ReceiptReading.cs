using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using Munni.Currency;

namespace Munni.Api.Shopping;

public sealed record ReceiptPhoto(byte[] Bytes, string MediaType);

/// <summary>What a reader says a discount takes off: <c>Scope</c> lines (<c>Lines</c> are places in the same answer),
/// receipt or unknown.</summary>
public sealed record ReadRelation(string? Scope, IReadOnlyList<int>? Lines);

/// <c>Kind</c> is item, discount, deposit or fee; <c>Result</c> is category, no_matching_category or not_applicable;
/// <c>Unit</c> count, kg, g, l or ml; money is in cents; <c>Bag</c>: a bag to carry the purchase in; <c>UnitPrice</c>: the
/// price per unit as printed, in whole units of the currency
public sealed record ReadLine(
    string? Name, decimal? Quantity, int? UnitCents, int? TotalCents, string? Kind,
    string? Result = null, string? Category = null, ReadRelation? DiscountOf = null, string? Unit = null, bool Bag = false,
    string? UnitPrice = null);

/// #726: <c>Time</c> and <c>Number</c> tell two purchases of the same amount at the same shop on the same day apart
public sealed record ReadReceipt(string? Merchant, string? Date, string? Currency, int? TotalCents, IReadOnlyList<ReadLine>? Lines, string? Time = null, string? Number = null);

/// <summary>The reader's word on one line of a stored receipt, by the line's place in the receipt's items.
/// <c>Bag</c>: a bag to carry the purchase in.</summary>
public sealed record LineAnswer(int? Line, string? Result, string? Category, ReadRelation? DiscountOf, bool Bag = false);

/// <summary>A stored line as the reader is shown it. <c>Kind</c> is item, fee, deposit, discount, adjustment or
/// unattributed — a shop's negative line without a kind reads as a discount. <c>ProductId</c> is the shop's id of the
/// product, kept from the reader.</summary>
public sealed record ReceiptContextLine(int Line, string Kind, string Name, decimal? Quantity, string? Unit, int? UnitCents, int? TotalCents, int? DiscountCents, string? ProductId = null);

/// <summary>A line answered before, shown as context: a key, no_matching_category or not_applicable.</summary>
public sealed record AnsweredLine(int Line, string Said);

/// <summary>The whole receipt a categorisation is asked with: what it says, its lines and what was answered before.</summary>
public sealed record ReceiptContext(
    string? Merchant, string? Date, string? Time, string? Currency, int? TotalCents, bool LinesAddUp,
    IReadOnlyList<ReceiptContextLine> Lines, IReadOnlyList<AnsweredLine> Answered);

/// <summary>The reader's answers for a receipt's lines, and the model that gave them (a fallback may have).</summary>
public sealed record ReaderLines(IReadOnlyList<LineAnswer> Lines, string Model);

/// null: the reader could not read the photos (a refusal, an answer that is no receipt, a provider that is away)
public interface IReceiptReader
{
    string Provider { get; }

    string DefaultModel { get; }

    /// <param name="model">the operator's choice in the admin portal; null = the provider's default</param>
    Task<ReadReceipt?> ReadAsync(IReadOnlyList<ReceiptPhoto> photos, ReaderCatalog catalog, string? model, CancellationToken ct);

    /// <summary>The reader's answers for the asked lines of a receipt it sees whole; null when it gave no usable answer
    /// (a refusal, an answer cut off or unreadable).</summary>
    Task<ReaderLines?> AnswerLinesAsync(ReceiptContext receipt, IReadOnlyList<int> asked, ReaderCatalog catalog, string? model, CancellationToken ct);
}

/// <summary>A read line as the app gets it. <c>Result</c> is cat, none, na or failed; <c>Key</c> the reader's key when
/// cat; <c>OffLines</c> / <c>OffReceipt</c> what a discount takes off (neither: not known). <c>TotalCents</c> null: the
/// price could not be read; <c>Sure</c> "est": the total is worked out (quantity times unit price), not printed.
/// <c>UnitExact</c>: the unit price in whole units, only where <c>UnitCents</c> cannot hold it.</summary>
public sealed record ReceiptLine(
    string Name, decimal Quantity, string? Unit, int? UnitCents, int? TotalCents, string Kind,
    string Result, string? Key, IReadOnlyList<int>? OffLines = null, bool OffReceipt = false, string? Sure = null, string? UnitExact = null);

/// <summary>The receipt the app gets back. <c>TotalCents</c> null: no total printed and a line without a price;
/// <c>TotalSure</c> "est": the sum of the lines, as none was printed. <c>Reconciled</c>: the lines add up to the printed
/// total; null when there was nothing to check. <c>Catalog</c>: the version of the reader's list the lines were answered
/// against.</summary>
public sealed record ReceiptReadResult(string? Merchant, string? Date, string? Currency, int? TotalCents, IReadOnlyList<ReceiptLine> Lines, bool? Reconciled, string? TotalSure, string? Time = null, string? Number = null, string? Catalog = null);

/// <summary>One asked line's outcome; <c>Cached</c>: answered from what is known of the product, not read now.</summary>
public sealed record LineResult(int Line, string Result, string? Key, IReadOnlyList<int>? OffLines, bool OffReceipt, bool Cached);

/// <summary>Counted, never logged with content: <c>Extra</c> answers named a line nobody asked about.</summary>
public sealed record AnswerCounts(int Asked, int Answered, int Missing, int Duplicate, int Invalid, int Extra);

/// <summary><c>Bags</c>: the lines the reader said are bags to carry the purchase in — never told the app, never
/// remembered for a product.</summary>
public sealed record CheckedAnswers(IReadOnlyList<LineResult> Lines, AnswerCounts Counts, IReadOnlySet<int> Bags);

/// <summary>A line as the carrier-bag rule sees it: <c>Product</c> a line that buys something (no kind, above zero),
/// <c>UnitCents</c> only as printed, <c>Key</c> its category when it has one.</summary>
public sealed record BagLine(int Line, bool Product, bool Bag, int TotalCents, decimal? Quantity, int? UnitCents, string? Key);

/// the reader only says that a line is a bag to carry the purchase in; what follows is munni's own rule, the same for a
/// photo and for a stored receipt: a cheap bag is part of what the purchase is mostly about, a dear one a product
public static class CarrierBags
{
    /// <summary>Per bag: two of the receipt's own currency, in its minor units.</summary>
    public static long ProductFrom(string? currency) => CurrencyMinorUnits.ToMinor(2m, currency);

    /// <summary>The Other key each bag below <see cref="ProductFrom"/> takes: that of the main most of the receipt's
    /// money is in. Nothing when no other product has a category or that main has no Other: the reader's answer stays.</summary>
    public static Dictionary<int, string> Moved(IReadOnlyList<BagLine> lines, ReaderCatalog catalog, string? currency)
    {
        var dear = ProductFrom(currency);
        var cheap = lines.Where(l => l.Product && l.Bag && PerBag(l) < dear).Select(l => l.Line).ToList();
        if (cheap.Count == 0 || MainOfMoney(lines, catalog) is not { } main || catalog.OtherOf(main) is not { } other) return [];
        return cheap.ToDictionary(line => line, _ => other);
    }

    private static decimal PerBag(BagLine line)
    {
        if (line.UnitCents is { } unit and > 0) return unit;
        if (line.Quantity is { } count and >= 1 && count == decimal.Truncate(count)) return line.TotalCents / count;
        return line.TotalCents;
    }

    /// <summary>By the printed totals of the other products that have a category; a tie goes to the main whose first
    /// such line is printed first.</summary>
    private static string? MainOfMoney(IReadOnlyList<BagLine> lines, ReaderCatalog catalog)
    {
        var money = new Dictionary<string, (long Cents, int First)>(StringComparer.Ordinal);
        foreach (var line in lines.Where(l => l.Product && !l.Bag && l.Key is not null).OrderBy(l => l.Line))
        {
            if (catalog.MainOf(line.Key!) is not { } main) continue;
            var (cents, first) = money.GetValueOrDefault(main, (0L, line.Line));
            money[main] = (cents + line.TotalCents, first);
        }
        return money.OrderByDescending(m => m.Value.Cents).ThenBy(m => m.Value.First).Select(m => m.Key).FirstOrDefault();
    }
}

/// nothing a model wrote is trusted to add up, to name a real category, or to be a date
public static class ReceiptReadCheck
{
    public const int MaxLines = 200;
    public const int MaxNameLength = 120;

    /// what the reader says of a line, in its own words
    public const string SaidCategory = "category";
    public const string SaidNone = "no_matching_category";
    public const string SaidNotApplicable = "not_applicable";
    public const string ScopeLines = "lines";
    public const string ScopeReceipt = "receipt";

    /// what the app stores of a line
    public const string Cat = "cat";
    public const string None = "none";
    public const string NotApplicable = "na";
    public const string Failed = "failed";

    public const string Item = "item";
    public const string Discount = "discount";
    public const string Deposit = "deposit";
    private const string Fee = "fee";
    private static readonly string[] Kinds = [Item, Discount, Deposit, Fee];
    private static readonly string[] Units = ["kg", "g", "l", "ml"];

    public static ReceiptReadResult? Normalize(ReadReceipt? read, ReaderCatalog catalog)
    {
        if (read?.Lines is null) return null;
        // the reply's own places: a line dropped here takes none, and a discount's relation to it goes with it
        var places = new Dictionary<int, int>();
        var kept = new List<(ReceiptLine Line, ReadLine Read)>();
        var currency = Currency(read.Currency);
        var taken = read.Lines.Take(MaxLines).ToList();
        for (var index = 0; index < taken.Count; index++)
        {
            if (Line(taken[index], currency, catalog) is not { } line) continue;
            places[index] = kept.Count;
            kept.Add((line, taken[index]));
        }
        if (kept.Count == 0) return null;

        var lines = kept.Select((entry, place) => entry.Line.Kind == Discount ? Related(entry.Line, place, entry.Read.DiscountOf, places, kept) : entry.Line).ToList();
        // a line without a price is no product to weigh a bag against, so its missing price is never counted
        var bags = kept.Select((entry, place) => new BagLine(
            place, entry.Line is { Kind: Item, TotalCents: > 0 }, entry.Read.Bag, entry.Line.TotalCents ?? 0, entry.Line.Quantity,
            entry.Read.UnitCents is > 0 ? entry.Read.UnitCents : null, entry.Line.Result == Cat ? entry.Line.Key : null)).ToList();
        foreach (var (place, other) in CarrierBags.Moved(bags, catalog, currency)) lines[place] = lines[place] with { Result = Cat, Key = other };
        var (total, reconciled, sure) = Totalled(read.TotalCents, lines);
        return new ReceiptReadResult(Text(read.Merchant, 80), Day(read.Date), currency, total, lines, reconciled, sure, Clock(read.Time), Number(read.Number), catalog.Version);
    }

    /// the mark on a figure worked out rather than read (the app's FigureSure)
    public const string Estimated = "est";

    // a receipt without a printed total is worth what its lines are, as an estimate; with a line whose price is missing
    // that sum is not known, and a printed total cannot be checked
    private static (int? Total, bool? Reconciled, string? Sure) Totalled(int? printed, List<ReceiptLine> lines)
    {
        int? sum = lines.TrueForAll(l => l.TotalCents is not null) ? lines.Sum(l => l.TotalCents ?? 0) : null;
        if (printed is { } stated and > 0) return (stated, sum is { } all ? all == stated : null, null);
        return sum is { } worked ? (worked, null, Estimated) : (null, null, null);
    }

    private static ReceiptLine Related(ReceiptLine line, int place, ReadRelation? said, Dictionary<int, int> places, List<(ReceiptLine Line, ReadLine Read)> kept)
    {
        var mapped = said is null ? null : said with { Lines = (said.Lines ?? []).Where(places.ContainsKey).Select(index => places[index]).ToList() };
        var (offLines, offReceipt) = Relation(mapped, place, other => kept[other].Line is { Kind: Item, TotalCents: > 0 });
        return line with { OffLines = offLines, OffReceipt = offReceipt };
    }

    private static ReceiptLine? Line(ReadLine line, string? currency, ReaderCatalog catalog)
    {
        // a line whose price cannot be read is kept for its name: what it was is worth knowing without a figure
        var name = Text(line.Name, MaxNameLength);
        if (name is null) return null;
        var kind = Kinds.Contains(line.Kind) ? line.Kind! : Item;
        var said = line.Quantity is > 0 and < 10_000;
        var quantity = said ? line.Quantity!.Value : 1m;
        var (printedUnit, exact) = UnitPrice(line, currency);
        var (total, sure) = LineTotal(line.TotalCents, said ? quantity : null, printedUnit, exact, currency);
        // a discount takes off, whatever sign the reader gave it; any other line keeps the receipt's own sign, since
        // bottles handed in or a product brought back lower what was paid
        int? cents = total is { } read && kind == Discount ? -Math.Abs(read) : total;
        var unit = printedUnit ?? (cents is { } known ? (int)Math.Round(Math.Abs(known) / quantity, MidpointRounding.AwayFromZero) : null);
        // a fee can be spending of its own kind (a restaurant's service charge, a tip); a discount or a deposit never is
        var (result, key) = kind is Item or Fee ? Judged(line.Result, line.Category, catalog) : (NotApplicable, null);
        return new ReceiptLine(name, quantity, said ? UnitOf(line.Unit) : null, unit, cents, kind, result, key, Sure: sure,
            UnitExact: exact is { } price ? ExactPrice.Finer(price, currency) : null);
    }

    // the printed price is taken only where it is the price the minor units say, or where those are not given: of two that
    // contradict each other the reader misread one, and nobody can tell which. One that does not read is left out
    private static (int? Cents, decimal? Exact) UnitPrice(ReadLine line, string? currency)
    {
        var cents = line.UnitCents is { } u and > 0 ? u : (int?)null;
        if (ExactPrice.Read(line.UnitPrice?.Trim()) is not { } price || price <= 0) return (cents, null);
        if (cents is { } stated) return (cents, Math.Abs((price * CurrencyMinorUnits.Factor(currency)) - stated) < 1 ? price : null);
        return ExactPrice.Times(price, 1, currency) is { } rounded and > 0 and <= int.MaxValue ? ((int)rounded, price) : (null, null);
    }

    // a line total the receipt leaves out is its printed quantity times its printed unit price, as an estimate; with
    // either missing the price is not known. The price as printed is worked with, and the rounding falls on the total alone
    private static (int? Total, string? Sure) LineTotal(int? printed, decimal? quantity, int? unit, decimal? exact, string? currency)
    {
        if (printed is { } total) return (total, null);
        if (quantity is not { } count || unit is not { } each) return (null, null);
        var worked = exact is { } price ? ExactPrice.Times(price, count, currency) : (long)Math.Round(count * each, MidpointRounding.AwayFromZero);
        return worked is { } amount and <= int.MaxValue ? ((int)amount, Estimated) : (null, null);
    }

    /// <summary>The reader's word on a line: a category must be one of the list's keys, else the line failed — a key it
    /// made up is never "no category fits".</summary>
    private static (string Result, string? Key) Judged(string? result, string? category, ReaderCatalog catalog) => result switch
    {
        SaidCategory when catalog.Has(category) => (Cat, category),
        SaidNone => (None, null),
        SaidNotApplicable => (NotApplicable, null),
        _ => (Failed, null),
    };

    /// <summary>What a discount takes off, kept only where it names products of this receipt other than itself; naming
    /// none of them is not knowing.</summary>
    private static (IReadOnlyList<int>? Lines, bool Receipt) Relation(ReadRelation? said, int self, Func<int, bool> isProduct)
    {
        if (said?.Scope == ScopeReceipt) return (null, true);
        if (said?.Scope != ScopeLines) return (null, false);
        var lines = (said.Lines ?? []).Where(line => line != self && isProduct(line)).Distinct().Order().ToList();
        return lines.Count == 0 ? (null, false) : (lines, false);
    }

    /// <summary>Every asked line gets exactly one outcome: a line the reader left out, named twice or answered with
    /// something that is not on the list failed — asked again later, never taken as "no category fits".</summary>
    public static CheckedAnswers Answers(IReadOnlyList<LineAnswer> answer, IReadOnlyList<int> asked, ReceiptContext receipt, ReaderCatalog catalog)
    {
        var wanted = asked.ToHashSet();
        var byLine = answer.Where(a => a.Line is { } line && wanted.Contains(line)).GroupBy(a => a.Line!.Value).ToDictionary(g => g.Key, g => g.ToList());
        var byPlace = receipt.Lines.ToDictionary(l => l.Line);
        var results = new List<LineResult>();
        var bags = new HashSet<int>();
        int missing = 0, duplicate = 0, invalid = 0;
        foreach (var line in asked)
        {
            var said = byLine.GetValueOrDefault(line);
            if (said is null) missing++;
            else if (said.Count > 1) duplicate++;
            var result = said is [var only] ? Answered(only, byPlace[line], byPlace, catalog) : FailedLine(line);
            if (said is [_] && result.Result == Failed) invalid++;
            if (said is [{ Bag: true }]) bags.Add(line);
            results.Add(result);
        }
        var extra = answer.Count(a => a.Line is not { } line || !wanted.Contains(line));
        var counts = new AnswerCounts(asked.Count, results.Count(r => r.Result != Failed), missing, duplicate, invalid, extra);
        var moved = CarrierBags.Moved(BagLines(receipt, results, bags, catalog), catalog, receipt.Currency);
        return new CheckedAnswers(results.Select(r => moved.TryGetValue(r.Line, out var other) ? r with { Result = Cat, Key = other } : r).ToList(), counts, bags);
    }

    /// <summary>The receipt's money by category: what this answer says, and for the other lines what was said before.</summary>
    private static List<BagLine> BagLines(ReceiptContext receipt, List<LineResult> results, HashSet<int> bags, ReaderCatalog catalog)
    {
        var now = results.ToDictionary(r => r.Line, r => r.Result == Cat ? r.Key : null);
        var before = receipt.Answered.Where(a => catalog.Has(a.Said)).ToDictionary(a => a.Line, a => (string?)a.Said);
        return receipt.Lines.Select(line => new BagLine(
            line.Line, IsProduct(line), bags.Contains(line.Line), line.TotalCents ?? 0, line.Quantity, line.UnitCents,
            now.TryGetValue(line.Line, out var key) ? key : before.GetValueOrDefault(line.Line))).ToList();
    }

    public static LineResult FailedLine(int line) => new(line, Failed, null, null, false, false);

    private static LineResult Answered(LineAnswer said, ReceiptContextLine line, Dictionary<int, ReceiptContextLine> lines, ReaderCatalog catalog)
    {
        // what a line is decides before what was said of it: a deposit is no purchase, a discount belongs to others
        if (line.Kind == Deposit) return new LineResult(line.Line, NotApplicable, null, null, false, false);
        if (IsTakingOff(line))
        {
            var (offLines, offReceipt) = Relation(said.DiscountOf, line.Line, other => lines.TryGetValue(other, out var target) && IsProduct(target));
            return new LineResult(line.Line, NotApplicable, null, offLines, offReceipt, false);
        }
        var (result, key) = Judged(said.Result, said.Category, catalog);
        return new LineResult(line.Line, result, key, null, false, false);
    }

    /// <summary>A line that lowers what was paid: a discount or adjustment, or a shop's line without a kind (or an
    /// unattributed one) below zero.</summary>
    public static bool IsTakingOff(ReceiptContextLine line) =>
        line.Kind is Discount or "adjustment" || (line.Kind is "unattributed" && line.TotalCents < 0);

    public static bool IsProduct(ReceiptContextLine line) => line.Kind == Item && line.TotalCents > 0;

    public static string? UnitOf(string? unit) => Units.Contains(unit) ? unit : null;

    internal static string? Text(string? value, int max)
    {
        var text = string.Join(' ', (value ?? string.Empty).Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (text.Length == 0) return null;
        return text.Length <= max ? text : text[..max];
    }

    private static string? Day(string? value) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day) ? day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : null;

    private static string? Clock(string? value)
    {
        var text = value?.Trim();
        if (text is null || text.Length < 5) return null;
        return TimeOnly.TryParseExact(text[..5], "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var time) ? time.ToString("HH:mm", CultureInfo.InvariantCulture) : null;
    }

    /// a receipt's own number has a digit and no spaces worth keeping; anything longer is no number
    private static string? Number(string? value)
    {
        var text = string.Concat((value ?? string.Empty).Where(c => !char.IsWhiteSpace(c)));
        return text.Length is > 0 and <= 40 && text.Any(char.IsAsciiDigit) ? text : null;
    }

    private static string? Currency(string? value)
    {
        var code = value?.Trim().ToUpperInvariant();
        return code is { Length: 3 } && code.All(char.IsAsciiLetterUpper) ? code : null;
    }
}

/// <summary>A stored receipt's lines and what the reader said of them before (<c>lineCats</c>, written by the device):
/// which lines still want an answer under the current list. <c>Source</c>: the shop that handed it over, or photo.</summary>
public sealed record StoredReceipt(ReceiptContext Context, IReadOnlyList<int> Open, string? Source = null)
{
    /// <summary>The lines a call asks: the ones named that the receipt has, else every open one; at most
    /// <see cref="ReceiptLineCats.MostAskedPerCall"/>, <c>More</c> when some were left for a next call.</summary>
    public (IReadOnlyList<int> Asked, bool More) Ask(IReadOnlyList<int>? named)
    {
        var candidates = named is null
            ? Open
            : named.Distinct().Where(line => line >= 0 && line < Context.Lines.Count && Context.Lines[line].Name.Length > 0).Order().ToList();
        return (candidates.Take(ReceiptLineCats.MostAskedPerCall).ToList(), candidates.Count > ReceiptLineCats.MostAskedPerCall);
    }
}

public static class ReceiptLineCats
{
    public const int MostAskedPerCall = 120;

    /// a line that failed this often under the same list is asked again only once the list changes
    public const int MostTries = 6;

    private static readonly JsonSerializerOptions Lenient = new() { NumberHandling = JsonNumberHandling.AllowReadingFromString };

    /// <summary>What a line's answer was said for: FNV-1a over the UTF-16 code units of name and amount, the device's
    /// own <c>lineMark</c> — a line the shop rewrote since reads as not asked.</summary>
    public static string Mark(string name, long? totalCents) =>
        Hash(name + "\u0001" + (totalCents?.ToString(CultureInfo.InvariantCulture) ?? "null"));

    public static string Hash(string text)
    {
        var hash = 0x811c9dc5u;
        unchecked
        {
            foreach (var unit in text)
            {
                hash ^= unit;
                hash *= 0x01000193u;
            }
        }
        return Base36(hash);
    }

    private static string Base36(uint value)
    {
        const string digits = "0123456789abcdefghijklmnopqrstuvwxyz";
        if (value == 0) return "0";
        var text = new System.Text.StringBuilder();
        while (value > 0)
        {
            text.Insert(0, digits[(int)(value % 36)]);
            value /= 36;
        }
        return text.ToString();
    }

    /// <summary>The receipt row as the reader is shown it; a row the server cannot read has no lines to ask.</summary>
    public static StoredReceipt Load(string dataJson, ReaderCatalog catalog)
    {
        Row? row;
        try
        {
            row = JsonSerializer.Deserialize<Row>(dataJson, Lenient);
        }
        catch (JsonException)
        {
            row = null;
        }
        var items = row?.Items ?? [];
        var lines = items.Select((item, place) => Shown(item, place)).ToList();
        var answers = row?.LineCats ?? [];
        var answered = new List<AnsweredLine>();
        var open = new List<int>();
        foreach (var line in lines.Where(l => l.Name.Length > 0))
        {
            var said = answers.GetValueOrDefault(line.Line.ToString(CultureInfo.InvariantCulture));
            var current = said is not null && said.Of == Mark(items[line.Line].Name ?? string.Empty, line.TotalCents) ? said : null;
            if (current is null || Due(current, catalog)) open.Add(line.Line);
            else if (ContextOf(current) is { } shown) answered.Add(new AnsweredLine(line.Line, shown));
        }
        var total = row?.TotalCents;
        int? sum = lines.TrueForAll(l => l.TotalCents is not null) ? lines.Sum(l => (l.TotalCents ?? 0) + (l.DiscountCents ?? 0)) : null;
        // a worked-out total adds up by construction and a missing figure gives nothing to add: neither is a check made
        var addsUp = row?.Reconciled != false && row?.TotalSure is null && total is { } stated && sum is { } all && Math.Abs(all - stated) <= 1;
        var context = new ReceiptContext(
            ReceiptReadCheck.Text(row?.Merchant, 80), row?.Date, row?.Time, row?.Currency, total, addsUp, lines, answered);
        return new StoredReceipt(context, open, row?.Source);
    }

    /// <summary>A stored answer that no longer holds: its key left the list, its "none fits" or its failure was said
    /// under another list, or it failed too often to try by itself again.</summary>
    private static bool Due(RowLineCat said, ReaderCatalog catalog) => said.State switch
    {
        ReceiptReadCheck.Cat => !catalog.Has(said.Key),
        ReceiptReadCheck.None => said.Version != catalog.Version,
        ReceiptReadCheck.NotApplicable => false,
        ReceiptReadCheck.Failed => said.Version != catalog.Version || (said.Tries ?? 0) < MostTries,
        _ => true,
    };

    private static string? ContextOf(RowLineCat said) => said.State switch
    {
        ReceiptReadCheck.Cat => said.Key,
        ReceiptReadCheck.None => ReceiptReadCheck.SaidNone,
        ReceiptReadCheck.NotApplicable => ReceiptReadCheck.SaidNotApplicable,
        _ => null,
    };

    private static ReceiptContextLine Shown(RowItem item, int place)
    {
        var kind = item.Kind ?? (item.TotalCents < 0 ? ReceiptReadCheck.Discount : ReceiptReadCheck.Item);
        return new ReceiptContextLine(place, kind, ReceiptReadCheck.Text(item.Name, ReceiptReadCheck.MaxNameLength) ?? string.Empty,
            item.Qty, item.Unit, item.UnitCents, item.TotalCents, item.DiscountCents, item.ProductId);
    }

    private sealed record Row(
        [property: JsonPropertyName("source")] string? Source,
        [property: JsonPropertyName("merchant")] string? Merchant,
        [property: JsonPropertyName("date")] string? Date,
        [property: JsonPropertyName("time")] string? Time,
        [property: JsonPropertyName("currency")] string? Currency,
        [property: JsonPropertyName("totalCents")] int? TotalCents,
        [property: JsonPropertyName("totalSure")] string? TotalSure,
        [property: JsonPropertyName("reconciled")] bool? Reconciled,
        [property: JsonPropertyName("items")] List<RowItem>? Items,
        [property: JsonPropertyName("lineCats")] Dictionary<string, RowLineCat>? LineCats);

    private sealed record RowItem(
        [property: JsonPropertyName("name")] string? Name,
        [property: JsonPropertyName("qty")] decimal? Qty,
        [property: JsonPropertyName("unit")] string? Unit,
        [property: JsonPropertyName("unitCents")] int? UnitCents,
        [property: JsonPropertyName("totalCents")] int? TotalCents,
        [property: JsonPropertyName("discountCents")] int? DiscountCents,
        [property: JsonPropertyName("kind")] string? Kind,
        [property: JsonPropertyName("productId")] string? ProductId);

    private sealed record RowLineCat(
        [property: JsonPropertyName("of")] string? Of,
        [property: JsonPropertyName("s")] string? State,
        [property: JsonPropertyName("k")] string? Key,
        [property: JsonPropertyName("v")] string? Version,
        [property: JsonPropertyName("n")] int? Tries);
}

/// per person per day in memory (a restart forgets a day's count: a few reads at most); per month for the environment
/// in the database, so a restart cannot reopen a month the operator capped
public sealed class ReceiptReadCounts(TimeProvider time)
{
    private readonly ConcurrentDictionary<(Guid User, DateOnly Day), int> _today = new();

    public DateTimeOffset Now => time.GetUtcNow();

    public DateTimeOffset Tomorrow => new(Now.UtcDateTime.Date.AddDays(1), TimeSpan.Zero);

    public DateTimeOffset NextMonth
    {
        get
        {
            var first = new DateTime(Now.Year, Now.Month, 1, 0, 0, 0, DateTimeKind.Utc).AddMonths(1);
            return new DateTimeOffset(first, TimeSpan.Zero);
        }
    }

    public string MonthKey => Now.ToString("yyyy-MM", CultureInfo.InvariantCulture);

    /// <summary>Counts one read for a person; false when today's are used up (no limit: always true).</summary>
    public bool TrySpend(Guid user, int? dailyLimit)
    {
        var key = (user, DateOnly.FromDateTime(Now.UtcDateTime));
        foreach (var stale in _today.Keys.Where(k => k.Day < key.Item2).ToList()) _today.TryRemove(stale, out _);
        while (true)
        {
            var used = _today.GetOrAdd(key, 0);
            if (dailyLimit is { } limit && used >= limit) return false;
            if (_today.TryUpdate(key, used + 1, used)) return true;
        }
    }

    public int UsedToday(Guid user) => _today.GetValueOrDefault((user, DateOnly.FromDateTime(Now.UtcDateTime)));

    /// <summary>A read that came to nothing does not count against the person.</summary>
    public void Refund(Guid user)
    {
        var key = (user, DateOnly.FromDateTime(Now.UtcDateTime));
        _today.AddOrUpdate(key, 0, (_, used) => Math.Max(0, used - 1));
    }
}

/// <summary>What one route asked of one model since the API started, in requests and tokens.</summary>
public sealed record ReaderUse(string Route, string Model, long Requests, long InputTokens, long CacheReadTokens, long CacheWriteTokens, long OutputTokens);

/// the operator's only way to see whether the cached part of the prompt is reused; kept in memory, so a restart starts
/// it afresh, and holding counts only — never what a receipt says or who sent it
public sealed class ReaderUsage
{
    private readonly ConcurrentDictionary<(string Route, string Model), ReaderUse> _used = new();
    private readonly ConcurrentDictionary<(string Route, string Asked), ReadTokens> _unsaved = new();

    /// <summary>One answer the provider gave, by the model that gave it: a refusal or a cut-off answer was paid for too.
    /// Its share in the average goes to the model that was asked, which is the one an estimate is made for.</summary>
    public void Add(string route, string asked, string model, ReadTokens took)
    {
        _unsaved.AddOrUpdate((route, asked), took, (_, so) => so.Plus(took));
        var (_, input, cacheRead, cacheWrite, output) = took;
        _used.AddOrUpdate(
            (route, model),
            _ => new ReaderUse(route, model, 1, input, cacheRead, cacheWrite, output),
            (_, so) => so with
            {
                Requests = so.Requests + 1,
                InputTokens = so.InputTokens + input,
                CacheReadTokens = so.CacheReadTokens + cacheRead,
                CacheWriteTokens = so.CacheWriteTokens + cacheWrite,
                OutputTokens = so.OutputTokens + output,
            });
    }

    public IReadOnlyList<(string Route, string Asked)> Unsaved() => _unsaved.Keys.ToList();

    public ReadTokens? UnsavedOf(string route, string asked) => _unsaved.GetValueOrDefault((route, asked));

    /// <summary>These are in the settings now; what was added meanwhile stays.</summary>
    public void Saved(string route, string asked, ReadTokens saved)
    {
        while (_unsaved.TryGetValue((route, asked), out var now))
        {
            var left = new ReadTokens(now.Requests - saved.Requests, now.Input - saved.Input, now.CacheRead - saved.CacheRead, now.CacheWrite - saved.CacheWrite, now.Output - saved.Output);
            if (left.Requests == 0 ? _unsaved.TryRemove(new((route, asked), now)) : _unsaved.TryUpdate((route, asked), left, now)) return;
        }
    }

    public IReadOnlyList<ReaderUse> Rows() =>
        _used.Values.OrderBy(use => use.Route, StringComparer.Ordinal).ThenBy(use => use.Model, StringComparer.Ordinal).ToList();
}
