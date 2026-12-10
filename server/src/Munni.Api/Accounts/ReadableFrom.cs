using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Social;

namespace Munni.Api.Accounts;

/// <summary>
/// The first day of a feed's transactions a person may obtain. Whoever holds the feed, or may write a space it is
/// attached to, obtains all of it (they can move that space's date themselves); someone who only reads the spaces it
/// is attached to obtains it from the earliest of those spaces' dates, and a space without a date gives everything.
/// </summary>
public static class ReadableFrom
{
    private const string TransactionEntity = "transaction";
    private const string AccountLinkEntity = "accountLink";

    private sealed record Gate(string SpaceId, string FeedSpaceId, string HistoryFrom);

    /// <summary>Null: the whole feed.</summary>
    public static async Task<string?> OfAsync(AppDbContext db, Guid userId, string feedSpaceId) =>
        (await DatesAsync(db, userId, feedSpaceId)).GetValueOrDefault(feedSpaceId);

    /// <summary>Every feed the person obtains only from a date, with that date; a feed obtained whole is absent.</summary>
    public static Task<Dictionary<string, string>> AllAsync(AppDbContext db, Guid userId) => DatesAsync(db, userId, null);

    private static async Task<Dictionary<string, string>> DatesAsync(AppDbContext db, Guid userId, string? onlyFeed)
    {
        var dates = new Dictionary<string, string>(StringComparer.Ordinal);
        var roles = await db.SpaceMembers.Where(m => m.UserId == userId).Select(m => new { m.SpaceId, m.Role }).ToListAsync();
        var readerSpaces = roles.Where(r => !SpaceRoles.CanWrite(r.Role)).Select(r => r.SpaceId).ToList();
        if (readerSpaces.Count == 0) return dates;
        var gates = await db.SpaceAccountLinks
            .Where(l => readerSpaces.Contains(l.SpaceId) && (onlyFeed == null || l.FeedSpaceId == onlyFeed))
            .Select(l => new Gate(l.SpaceId, l.FeedSpaceId, l.HistoryFrom))
            .ToListAsync();
        if (gates.Count == 0) return dates;

        var writerSpaces = roles.Where(r => SpaceRoles.CanWrite(r.Role)).Select(r => r.SpaceId).ToList();
        var whole = await WholeAsync(db, userId, gates.Select(g => g.FeedSpaceId).Distinct().ToList(), writerSpaces, [.. roles.Select(r => r.SpaceId)]);
        var moved = await SpaceDatesAsync(db, gates);
        foreach (var feed in gates.Where(g => !whole.Contains(g.FeedSpaceId)).GroupBy(g => g.FeedSpaceId, StringComparer.Ordinal))
        {
            var starts = feed.Select(g => moved.TryGetValue((g.SpaceId, ImportIds.AccountLinkId(g.SpaceId, g.FeedSpaceId)), out var date) ? date : g.HistoryFrom).ToList();
            if (starts.Exists(string.IsNullOrEmpty)) continue;
            dates[feed.Key] = starts.Min(StringComparer.Ordinal)!;
        }
        return dates;
    }

    private static async Task<HashSet<string>> WholeAsync(AppDbContext db, Guid userId, List<string> feeds, List<string> writerSpaces, List<string> mySpaces)
    {
        var whole = new HashSet<string>(StringComparer.Ordinal);
        whole.UnionWith(await db.FeedSpaces.Where(f => feeds.Contains(f.Id) && f.OwnerUserId == userId).Select(f => f.Id).ToListAsync());
        // a holder a verified holder capped reads no further than a stranger would: the spaces they read set their date
        whole.UnionWith(await db.FeedOwners.Where(o => feeds.Contains(o.FeedSpaceId) && o.UserId == userId && o.ReadCapSeq == null).Select(o => o.FeedSpaceId).ToListAsync());
        whole.UnionWith(await db.SpaceAccountLinks.Where(l => feeds.Contains(l.FeedSpaceId) && writerSpaces.Contains(l.SpaceId)).Select(l => l.FeedSpaceId).ToListAsync());
        // a shop's receipts a space includes carry no date: read whole, as the read cap has them
        whole.UnionWith(await db.SpaceStoreLinks.Where(l => feeds.Contains(l.FeedSpaceId) && mySpaces.Contains(l.SpaceId)).Select(l => l.FeedSpaceId).ToListAsync());
        return whole;
    }

    // the space's own synced link row is the date as its writers last set it (a new start date in the settings moves only
    // that row); the attach request's date stands where the row is missing or carries none
    private static async Task<Dictionary<(string SpaceId, string EntityId), string>> SpaceDatesAsync(AppDbContext db, List<Gate> gates)
    {
        var spaceIds = gates.Select(g => g.SpaceId).Distinct().ToList();
        var ids = gates.Select(g => ImportIds.AccountLinkId(g.SpaceId, g.FeedSpaceId)).Distinct().ToList();
        var rows = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == AccountLinkEntity && !r.Deleted && spaceIds.Contains(r.SpaceId) && ids.Contains(r.EntityId))
            .Select(r => new { r.SpaceId, r.EntityId, r.DataJson })
            .ToListAsync();
        var dates = new Dictionary<(string SpaceId, string EntityId), string>();
        foreach (var row in rows)
        {
            if (TextOf(row.DataJson, "historyFrom") is { } date) dates[(row.SpaceId, row.EntityId)] = date;
        }
        return dates;
    }

    /// <summary>A transaction row dated before the date; a row without a date, and every other entity, is never hidden.</summary>
    public static bool Hides(string? readableFrom, string entity, string dataJson) =>
        readableFrom is not null && entity == TransactionEntity && Before(TextOf(dataJson, "date"), readableFrom);

    /// <summary>The ops of a pull page, without those of transaction rows dated before the date.</summary>
    public static async Task<List<SyncOpRow>> ShownAsync(AppDbContext db, string feedSpaceId, List<SyncOpRow> ops, string readableFrom)
    {
        var ids = ops.Where(o => o.Entity == TransactionEntity).Select(o => o.EntityId).Distinct().ToList();
        if (ids.Count == 0) return ops;
        // the row's date as it stands now: an op that carries no date (a later change of one field) goes with its row
        var rows = await db.EntityRows.AsNoTracking()
            .Where(r => r.SpaceId == feedSpaceId && r.Entity == TransactionEntity && ids.Contains(r.EntityId))
            .Select(r => new { r.EntityId, r.DataJson })
            .ToListAsync();
        var hidden = rows.Where(r => Before(TextOf(r.DataJson, "date"), readableFrom)).Select(r => r.EntityId).ToHashSet(StringComparer.Ordinal);
        return hidden.Count == 0 ? ops : [.. ops.Where(o => o.Entity != TransactionEntity || !hidden.Contains(o.EntityId))];
    }

    private static bool Before(string? date, string readableFrom) => !string.IsNullOrEmpty(date) && string.CompareOrdinal(date, readableFrom) < 0;

    private static string? TextOf(string dataJson, string field)
    {
        using var data = JsonDocument.Parse(dataJson);
        return data.RootElement.ValueKind == JsonValueKind.Object
               && data.RootElement.TryGetProperty(field, out var value)
               && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;
    }
}
