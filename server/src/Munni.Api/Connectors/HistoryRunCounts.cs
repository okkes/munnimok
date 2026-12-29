using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Connectors;

/// <summary>A shop's runs over older receipts in the last three months, and the connections whose rest waits now.
/// DeviceAway: of those, the ones no device has synced for a week.</summary>
public sealed record ShopHistoryDto(
    string Provider, int Started, int Completed, int StoppedMunni, int StoppedShop, int StoppedSignIn, int StoppedLimit, int StoppedRemoved, int Waiting, int DeviceAway);

/// how often a shop's older receipts stop coming before all are in: what says whether the runs need more than a device's
/// next sync to go on
public static class HistoryRunCounts
{
    public const string Started = "started";
    public const string Completed = "completed";
    public const string StoppedMunni = "stopped-munni";
    public const string StoppedShop = "stopped-shop";

    /// <summary>The shop no longer takes the sign-in: the one stop a person has to mend.</summary>
    public const string StoppedSignIn = "stopped-sign-in";

    /// <summary>A run takes so many steps and leaves the rest to the next one.</summary>
    public const string StoppedLimit = "stopped-limit";

    /// <summary>The person removed the connection.</summary>
    public const string StoppedRemoved = "stopped-removed";

    private const int MonthsShown = 3;
    private static readonly TimeSpan AwayAfter = TimeSpan.FromDays(7);

    /// <summary>One more, saved with whatever the caller's context holds.</summary>
    public static async Task AddAsync(AppDbContext db, string provider, string outcome, DateTimeOffset now, CancellationToken ct)
    {
        var month = MonthOf(now);
        // a sync that starts a run and the follower that ends one count at the same moment, each in a context of its own
        using var held = await KeyedLock.AcquireAsync("history-run-counts", ct);
        var row = await db.HistoryRunCounts.FindAsync([provider, month, outcome], ct);
        if (row is null) db.HistoryRunCounts.Add(new HistoryRunCount { Provider = provider, Month = month, Outcome = outcome, Count = 1 });
        else
        {
            await db.Entry(row).ReloadAsync(ct);
            row.Count++;
        }
        await db.SaveChangesAsync(ct);
    }

    public static async Task<List<ShopHistoryDto>> ReadAsync(AppDbContext db, DateTimeOffset now, CancellationToken ct)
    {
        var months = Enumerable.Range(0, MonthsShown).Select(back => MonthOf(now.AddDays(1 - now.Day).AddMonths(-back))).ToList();
        var counts = await db.HistoryRunCounts.AsNoTracking().Where(c => months.Contains(c.Month)).ToListAsync(ct);
        var waiting = await db.ConnectorSessions.AsNoTracking()
            .Where(s => s.FetchedTo != null && s.BackfillUntil != null && s.HistoryJobId == null)
            .Select(s => new { s.Provider, s.LastSeenAt })
            .ToListAsync(ct);

        return [.. counts.Select(c => c.Provider).Concat(waiting.Select(w => w.Provider)).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).Select(provider =>
        {
            int Of(string outcome) => counts.Where(c => c.Provider == provider && c.Outcome == outcome).Sum(c => c.Count);
            return new ShopHistoryDto(
                provider, Of(Started), Of(Completed), Of(StoppedMunni), Of(StoppedShop), Of(StoppedSignIn), Of(StoppedLimit), Of(StoppedRemoved),
                waiting.Count(w => w.Provider == provider),
                waiting.Count(w => w.Provider == provider && now - w.LastSeenAt > AwayAfter));
        })];
    }

    private static string MonthOf(DateTimeOffset at) => at.UtcDateTime.ToString("yyyy-MM", CultureInfo.InvariantCulture);
}
