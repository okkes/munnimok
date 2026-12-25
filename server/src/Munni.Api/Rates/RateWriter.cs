using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Rates;

public static class RateWriter
{
    // the full history is some 7,000 days: saved in parts so a backfill never holds it all in the change tracker
    private const int DaysPerSave = 64;

    /// <summary>Writes what is new or corrected and returns how many figures that was. A part holds whole days and is
    /// saved at once, so a day is never stored half.</summary>
    public static async Task<int> UpsertAsync(AppDbContext db, IReadOnlyList<EcbDay> days, DateTimeOffset fetchedAt, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(days);
        var written = 0;
        foreach (var part in days.Chunk(DaysPerSave))
        {
            written += await UpsertPartAsync(db, part, fetchedAt, ct);
            db.ChangeTracker.Clear();
        }
        return written;
    }

    private static async Task<int> UpsertPartAsync(AppDbContext db, EcbDay[] part, DateTimeOffset fetchedAt, CancellationToken ct)
    {
        var first = part.Min(d => d.Day);
        var last = part.Max(d => d.Day);
        var stored = await db.ExchangeRates
            .Where(r => r.Source == ExchangeRate.Ecb && r.Day >= first && r.Day <= last)
            .ToDictionaryAsync(r => (r.Day, r.Currency), ct);
        var written = 0;
        foreach (var day in part)
        {
            foreach (var (currency, perEur) in day.PerEur)
            {
                if (Write(db, stored, day.Day, currency, perEur, fetchedAt)) written++;
            }
        }
        if (written > 0) await db.SaveChangesAsync(ct);
        return written;
    }

    private static bool Write(
        AppDbContext db, Dictionary<(DateOnly, string), ExchangeRate> stored, DateOnly day, string currency, decimal perEur,
        DateTimeOffset fetchedAt)
    {
        if (stored.TryGetValue((day, currency), out var row))
        {
            if (row.PerEur == perEur) return false;
            row.PerEur = perEur;
            row.FetchedAt = fetchedAt;
            return true;
        }
        db.ExchangeRates.Add(new ExchangeRate
        {
            Source = ExchangeRate.Ecb, Day = day, Currency = currency, PerEur = perEur, FetchedAt = fetchedAt,
        });
        return true;
    }
}
