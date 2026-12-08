using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Connectors;
using Munni.Api.Data;

namespace Munni.Api.Accounts;

/// #238: a statement import into a bank-connected account attached the file's own account beside the bank's to the same
/// space, and the app, which shows one account per feed and space, flipped between them. Once per database the import's
/// link goes where the same space also holds a live link to the bank-fed account of that feed; both accounts are proven
/// by the ids the feed's reference derives and by the source on their rows
public static class TwinLinkRepair
{
    public const string SettingKey = "repair:twin-links:2026-12-08";
    private const string ImportSource = "camt053";
    private static readonly HashSet<string> BankSources = new(StringComparer.Ordinal) { ConnectorIngest.Source, "gocardless" };

    public static async Task<int> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return 0;
        var removed = await RepairAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{removed} import links at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("twin-link repair: {Removed} statement import link(s) beside a bank-fed account removed", removed);
        }
        return removed;
    }

    public static async Task<int> RepairAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var links = await db.SpaceAccountLinks.ToListAsync(ct);
        var doomed = new List<SpaceAccountLink>();
        foreach (var pair in links.GroupBy(l => (l.SpaceId, l.FeedSpaceId)).Where(g => g.Select(l => l.AccountId).Distinct().Count() > 1))
        {
            doomed.AddRange(await ImportLinksBesideBankAsync(db, pair.Key.FeedSpaceId, [.. pair], ct));
        }
        if (doomed.Count == 0) return 0;
        db.SpaceAccountLinks.RemoveRange(doomed);
        await db.SaveChangesAsync(ct);
        return doomed.Count;
    }

    private static async Task<List<SpaceAccountLink>> ImportLinksBesideBankAsync(AppDbContext db, string feedId, List<SpaceAccountLink> links, CancellationToken ct)
    {
        var feed = await db.FeedSpaces.FindAsync([feedId], ct);
        if (feed is null) return [];
        var reference = ImportIds.Normalize(feed.AccountRef);
        var accountIds = links.Select(l => l.AccountId).Distinct().ToList();
        var sources = (await db.EntityRows
                .Where(r => r.SpaceId == feedId && r.Entity == "account" && accountIds.Contains(r.EntityId))
                .Select(r => new { r.EntityId, r.Deleted, r.DataJson })
                .ToListAsync(ct))
            .ToDictionary(r => r.EntityId, r => (r.Deleted, Source: SourceOf(r.DataJson)), StringComparer.Ordinal);

        // the bank's row is the canonical id, or its fork when an import owned that id first
        string[] bankIds = [ImportIds.AccountId(reference), ImportIds.BankAccountId(reference)];
        string[] importIds = [ImportIds.AccountId(reference), ImportIds.ImportAccountId(reference)];
        var bank = links.FirstOrDefault(l =>
            !l.Archived && bankIds.Contains(l.AccountId)
            && sources.TryGetValue(l.AccountId, out var row) && !row.Deleted && row.Source is { } source && BankSources.Contains(source));
        if (bank is null) return [];
        // a deleted import row counts too: the app's merge retired the account and left its link behind
        return [.. links.Where(l =>
            l.AccountId != bank.AccountId && importIds.Contains(l.AccountId)
            && sources.TryGetValue(l.AccountId, out var row) && row.Source == ImportSource)];
    }

    private static string? SourceOf(string dataJson)
    {
        using var data = JsonDocument.Parse(dataJson);
        return data.RootElement.ValueKind == JsonValueKind.Object
               && data.RootElement.TryGetProperty("source", out var source)
               && source.ValueKind == JsonValueKind.String
            ? source.GetString()
            : null;
    }
}
