using System.Collections.Concurrent;
using System.Globalization;

namespace Munni.Api.Shopping;

public sealed record ReadCategory(string Id, string Name);

public sealed record ReceiptPhoto(byte[] Bytes, string MediaType);

/// <c>Kind</c> is item, discount, deposit or fee; money is in cents
public sealed record ReadLine(string? Name, decimal? Quantity, int? UnitCents, int? TotalCents, string? Kind, string? CategoryId);

/// #726: <c>Time</c> and <c>Number</c> tell two purchases of the same amount at the same shop on the same day apart
public sealed record ReadReceipt(string? Merchant, string? Date, string? Currency, int? TotalCents, IReadOnlyList<ReadLine>? Lines, string? Time = null, string? Number = null);

/// null: the reader could not read the photos (a refusal, an answer that is no receipt, a provider that is away)
public interface IReceiptReader
{
    string Provider { get; }

    string DefaultModel { get; }

    /// <param name="model">the operator's choice in the admin portal; null = the provider's default</param>
    Task<ReadReceipt?> ReadAsync(IReadOnlyList<ReceiptPhoto> photos, IReadOnlyList<ReadCategory> categories, string? model, CancellationToken ct);

    /// #648: the lines of receipts a shop handed over carry no category — a category id per name, in the order given
    /// (null where none fits, an empty id where the provider said nothing); null when the provider gave no usable answer
    Task<IReadOnlyList<string?>?> CategoriseAsync(string? merchant, IReadOnlyList<string> names, IReadOnlyList<ReadCategory> categories, string? model, CancellationToken ct);
}

/// <summary>A category per name asked about, or null; <c>Unanswered</c> holds the lines whose answer was no id the app
/// offered — asked again later, where a null is the reader's "none fits".</summary>
public sealed record CheckedCategories(IReadOnlyList<string?> Ids, IReadOnlyList<int> Unanswered);

public sealed record ReceiptLine(string Name, decimal Quantity, int UnitCents, int TotalCents, string Kind, string? CategoryId);

/// <summary>The receipt the app gets back. <c>Reconciled</c>: the lines add up to the total.</summary>
public sealed record ReceiptReadResult(string? Merchant, string? Date, string? Currency, int TotalCents, IReadOnlyList<ReceiptLine> Lines, bool Reconciled, string? Time = null, string? Number = null);

/// nothing a model wrote is trusted to add up, to name a real category, or to be a date
public static class ReceiptReadCheck
{
    public const int MaxLines = 200;
    public const int MaxNameLength = 120;
    private static readonly string[] Kinds = ["item", "discount", "deposit", "fee"];

    /// <summary>A category per name the app asked about: an id the app does not know is no answer, and an answer of
    /// another length counts for nothing.</summary>
    public static CheckedCategories? Categories(IReadOnlyList<string?>? answer, int asked, IReadOnlyList<ReadCategory> categories)
    {
        if (answer is null || answer.Count != asked) return null;
        var known = categories.Select(c => c.Id).ToHashSet(StringComparer.Ordinal);
        var unanswered = Enumerable.Range(0, asked).Where(line => answer[line] is { } id && !known.Contains(id)).ToList();
        // an older app reads only the ids: there an unanswered line is still a null, as it always was
        return new CheckedCategories(answer.Select(id => id is not null && known.Contains(id) ? id : null).ToList(), unanswered);
    }

    public static ReceiptReadResult? Normalize(ReadReceipt? read, IReadOnlyList<ReadCategory> categories)
    {
        if (read?.Lines is null) return null;
        var known = categories.Select(c => c.Id).ToHashSet(StringComparer.Ordinal);
        var lines = read.Lines.Take(MaxLines).Select(l => Line(l, known)).OfType<ReceiptLine>().ToList();
        if (lines.Count == 0) return null;

        var sum = lines.Sum(l => l.TotalCents);
        // a receipt without a printed total is worth what its lines are
        var total = read.TotalCents is { } printed and > 0 ? printed : sum;
        return new ReceiptReadResult(Text(read.Merchant, 80), Day(read.Date), Currency(read.Currency), total, lines, sum == total, Clock(read.Time), Number(read.Number));
    }

    private static ReceiptLine? Line(ReadLine line, HashSet<string> known)
    {
        var name = Text(line.Name, MaxNameLength);
        if (name is null || line.TotalCents is not { } total) return null;
        var kind = Kinds.Contains(line.Kind) ? line.Kind! : "item";
        // a discount takes off, whatever sign the reader gave it; the rest is never negative
        var cents = kind == "discount" ? -Math.Abs(total) : Math.Abs(total);
        var quantity = line.Quantity is { } q and > 0 and < 10_000 ? q : 1m;
        var unit = line.UnitCents is { } u and > 0 ? u : (int)Math.Round(Math.Abs(cents) / quantity, MidpointRounding.AwayFromZero);
        // a fee can be spending of its own kind (a restaurant's service charge, a tip); a discount or a deposit never is
        var category = kind is "item" or "fee" && line.CategoryId is { } id && known.Contains(id) ? id : null;
        return new ReceiptLine(name, quantity, unit, cents, kind, category);
    }

    private static string? Text(string? value, int max)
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

    /// <summary>A read that came to nothing does not count against the person.</summary>
    public void Refund(Guid user)
    {
        var key = (user, DateOnly.FromDateTime(Now.UtcDateTime));
        _today.AddOrUpdate(key, 0, (_, used) => Math.Max(0, used - 1));
    }
}
