using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Accounts;

public sealed record FeedReadCapCounts(int Feeds, int Holders, int OwnersHandedOver);

/// the IBAN feeds shared before sources decided who may share one: where a verified holder and holders nobody verified
/// hold the same feed, the latter keep what the feed held before the server first wrote into it and read no further.
/// Once per database, after the source fold; nothing is deleted or moved, and the log carries counts only
public static class FeedReadCapFold
{
    public const string SettingKey = "fold:feed-read-caps:2026-12-10";

    private const string ConnectorSource = "\"source\":\"connector\"";

    public static async Task<FeedReadCapCounts?> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return null;
        var counts = await FoldAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{counts.Holders} holders capped at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "feed read caps: {Holders} holder(s) nobody verified capped on {Feeds} shared feed(s), {Owners} of them the owner, who handed the feed to a verified holder",
                counts.Holders, counts.Feeds, counts.OwnersHandedOver);
        }
        return counts;
    }

    public static async Task<FeedReadCapCounts> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var feeds = (await db.FeedSpaces.ToListAsync(ct))
            .Where(f => AccountSourceBook.IsAccountFeed(f.AccountRef) && f.Id == ImportIds.FeedSpaceId(f.AccountRef))
            .ToList();
        var feedIds = feeds.Select(f => f.Id).ToList();
        var verified = (await db.AccountSources
                .Where(s => feedIds.Contains(s.FeedSpaceId) && s.Proof == SourceProofs.Verified)
                .Select(s => new { s.FeedSpaceId, s.UserId, s.ProvenAt })
                .ToListAsync(ct))
            .GroupBy(s => s.FeedSpaceId)
            .ToDictionary(g => g.Key, g => g.OrderBy(s => s.ProvenAt ?? DateTimeOffset.MaxValue).Select(s => s.UserId).Distinct().ToList(), StringComparer.Ordinal);
        var coOwners = (await db.FeedOwners.Where(o => feedIds.Contains(o.FeedSpaceId) && o.ReadCapSeq == null).ToListAsync(ct))
            .ToLookup(o => o.FeedSpaceId, o => o.UserId);

        var (capped, handed, folded) = (0, 0, 0);
        foreach (var feed in feeds)
        {
            var holders = coOwners[feed.Id].Append(feed.OwnerUserId).ToHashSet();
            var proven = verified.GetValueOrDefault(feed.Id, []).Where(holders.Contains).ToList();
            if (proven.Count == 0 || holders.All(proven.Contains)) continue;

            var lead = proven.Contains(feed.OwnerUserId) ? feed.OwnerUserId : proven[0];
            var ownerCapped = !proven.Contains(feed.OwnerUserId);
            capped += await FeedHolders.CapAssertedAsync(db, feed, lead, await BeforeTheBankAsync(db, feed.Id, ct), ct);
            if (ownerCapped) handed++;
            folded++;
        }
        await db.SaveChangesAsync(ct);
        return new FeedReadCapCounts(folded, capped, handed);
    }

    /// the last Seq before the first account row the connector wrote (it writes an account before that account's rows),
    /// so nothing the bank delivered is under the cap; the feed's head when it wrote none
    private static async Task<long> BeforeTheBankAsync(AppDbContext db, string feedId, CancellationToken ct)
    {
        var first = await db.SyncOps.AsNoTracking()
            .Where(o => o.SpaceId == feedId && o.UserId == null && o.Entity == "account" && o.PayloadJson.Contains(ConnectorSource))
            .OrderBy(o => o.Seq)
            .Select(o => (long?)o.Seq)
            .FirstOrDefaultAsync(ct);
        if (first is { } seq) return seq - 1;
        return await db.Spaces.Where(s => s.Id == feedId).Select(s => s.LastSeq).FirstOrDefaultAsync(ct);
    }
}
