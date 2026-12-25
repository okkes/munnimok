using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Rates;

/// <summary>The figures that answer one day, each from its own currency's newest fixing on or before it.</summary>
public sealed record DayFixing(DateOnly Date, IReadOnlyDictionary<string, decimal> PerEur);

/// <summary>Reads the stored fixings. A day is answered per currency by its newest fixing on or before that day, and never
/// by one older than <see cref="MaxAgeDays"/>: a currency the ECB stopped publishing stops answering.</summary>
public static class RateBook
{
    // the ECB's longest pause is four days (Easter); a week without a figure means the currency is no longer published
    public const int MaxAgeDays = 7;

    public static async Task<DateOnly?> NewestDayAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        return await db.ExchangeRates.AsNoTracking()
            .Where(r => r.Source == ExchangeRate.Ecb)
            .Select(r => (DateOnly?)r.Day)
            .MaxAsync(ct);
    }

    public static async Task<DayFixing?> OnAsync(AppDbContext db, DateOnly day, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var oldest = day.AddDays(-MaxAgeDays);
        var rows = await db.ExchangeRates.AsNoTracking()
            .Where(r => r.Source == ExchangeRate.Ecb && r.Day <= day && r.Day >= oldest)
            .ToListAsync(ct);
        if (rows.Count == 0) return null;
        var newest = rows.GroupBy(r => r.Currency, StringComparer.Ordinal).Select(g => g.MaxBy(r => r.Day)!).ToList();
        return new DayFixing(newest.Max(r => r.Day), newest.ToDictionary(r => r.Currency, r => r.PerEur, StringComparer.Ordinal));
    }

    /// <summary>Every fixing day from <paramref name="from"/> to <paramref name="to"/>, oldest first, led by the newest one
    /// before <paramref name="from"/> (within <see cref="MaxAgeDays"/>) when that day itself has none.</summary>
    public static async Task<List<DayFixing>> RangeAsync(
        AppDbContext db, DateOnly from, DateOnly to, IReadOnlyCollection<string> currencies, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var oldest = from.AddDays(-MaxAgeDays);
        var codes = currencies.ToList();
        var rows = await db.ExchangeRates.AsNoTracking()
            .Where(r => r.Source == ExchangeRate.Ecb && r.Day >= oldest && r.Day <= to && codes.Contains(r.Currency))
            .ToListAsync(ct);
        var days = rows.GroupBy(r => r.Day)
            .OrderBy(g => g.Key)
            .Select(g => new DayFixing(g.Key, g.ToDictionary(r => r.Currency, r => r.PerEur, StringComparer.Ordinal)))
            .ToList();
        var inside = days.FindIndex(d => d.Date >= from);
        var firstInside = inside < 0 ? days.Count : inside;
        var fromHasOne = inside >= 0 && days[inside].Date == from;
        var skip = firstInside > 0 && !fromHasOne ? firstInside - 1 : firstInside;
        return days.GetRange(skip, days.Count - skip);
    }

    /// <summary>How many units of <paramref name="to"/> one unit of <paramref name="from"/> buys, through the euro, in
    /// decimals; null when either side has no figure.</summary>
    public static decimal? Cross(IReadOnlyDictionary<string, decimal> perEur, string from, string to)
    {
        ArgumentNullException.ThrowIfNull(perEur);
        if (!PerEurOf(perEur, from, out var fromPerEur) || !PerEurOf(perEur, to, out var toPerEur)) return null;
        return from == to ? 1m : toPerEur / fromPerEur;
    }

    /// <summary>The figure as decimal text, without the trailing zeros the column's fixed scale adds.</summary>
    public static string Text(decimal perEur) => perEur.ToString("0.##########", CultureInfo.InvariantCulture);

    /// <summary>The figure without the column's padding, so a JSON number reads as the ECB wrote it.</summary>
    public static decimal Trimmed(decimal perEur) => decimal.Parse(Text(perEur), CultureInfo.InvariantCulture);

    private static bool PerEurOf(IReadOnlyDictionary<string, decimal> perEur, string code, out decimal value)
    {
        if (code == "EUR")
        {
            value = 1m;
            return true;
        }
        return perEur.TryGetValue(code, out value);
    }
}
