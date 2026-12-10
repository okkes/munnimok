using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Connectors;

/// <summary>
/// The runs a party fetched by the relay alone spent per account and bank day (<see cref="BankFetchDay"/>): a run
/// reaches every account its consent covers, so the account that spent most is the connection's count.
/// </summary>
internal static class BankFetchBudget
{
    internal static DateOnly DayOf(DateTimeOffset at, TimeZoneInfo zone) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(at, zone).DateTime);

    /// <summary>The bank's next midnight, where a run over the day's budget waits.</summary>
    internal static DateTimeOffset NextDay(DateTimeOffset now, TimeZoneInfo zone)
    {
        var midnight = TimeZoneInfo.ConvertTime(now, zone).Date.AddDays(1);
        return new DateTimeOffset(midnight, zone.GetUtcOffset(midnight));
    }

    internal static async Task<int> SpentAsync(AppDbContext db, ConnectorSession row, DateOnly day, CancellationToken ct)
    {
        var refs = await RefsAsync(db, row, ct);
        if (refs.Count == 0) return 0;
        var counts = await db.BankFetchDays
            .Where(d => d.Provider == row.Provider && d.Day == day && refs.Contains(d.AccountRef))
            .Select(d => d.Count)
            .ToListAsync(ct);
        return counts.Count == 0 ? 0 : counts.Max();
    }

    /// <summary>One run more for every account the connection reaches; the caller saves.</summary>
    internal static async Task CountAsync(AppDbContext db, ConnectorSession row, DateOnly day, CancellationToken ct)
    {
        var refs = await RefsAsync(db, row, ct);
        var known = await db.BankFetchDays
            .Where(d => d.Provider == row.Provider && d.Day == day && refs.Contains(d.AccountRef))
            .ToListAsync(ct);
        foreach (var accountRef in refs)
        {
            if (known.Find(d => d.AccountRef == accountRef) is { } spent)
            {
                spent.Count++;
            }
            else
            {
                db.BankFetchDays.Add(new BankFetchDay { Provider = row.Provider, AccountRef = accountRef, Day = day, Count = 1 });
            }
        }
    }

    internal static async Task PruneAsync(AppDbContext db, DateOnly before, CancellationToken ct)
    {
        var past = await db.BankFetchDays.Where(d => d.Day < before).ToListAsync(ct);
        if (past.Count == 0) return;
        db.BankFetchDays.RemoveRange(past);
        await db.SaveChangesAsync(ct);
    }

    // a first run has no references yet: what it reached is counted once the ingest filed them
    private static Task<List<string>> RefsAsync(AppDbContext db, ConnectorSession row, CancellationToken ct) =>
        db.ConnectorAccountRefs
            .Where(a => a.UserId == row.UserId && a.Provider == row.Provider && a.ConnectionId == row.ConnectionId)
            .Select(a => a.AccountRef)
            .Distinct()
            .ToListAsync(ct);
}
