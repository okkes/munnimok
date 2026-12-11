using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Social;

namespace Munni.Api.Accounts;

/// <summary>One way a person reaches a feed: up to a point in its log and, through a space they only read, from a day on.</summary>
public readonly record struct ReachPath(long Cap, string? From)
{
    /// <summary>Reads every row the other way reads.</summary>
    public bool Covers(ReachPath other) =>
        Cap >= other.Cap && (From is null || (other.From is not null && string.CompareOrdinal(From, other.From) <= 0));

    public bool Reads(long seq, string? date) => seq <= Cap && !ReadableFrom.Before(date, From);
}

/// <summary>
/// What a person reads of a feed they do not read whole up to one point: the ways they reach it that none of their
/// other ways covers. A row is theirs when one way reads it, never by one way's reach joined to another's day
/// </summary>
public sealed class FeedReach
{
    private readonly List<ReachPath> _paths;

    private FeedReach(List<ReachPath> paths) => _paths = paths;

    /// <summary>The day a device holds the feed's transactions from.</summary>
    public string? From => _paths.Where(p => p.From is not null).Select(p => p.From).Order(StringComparer.Ordinal).FirstOrDefault();

    /// <summary>Rows before that day are read another way: a device that dropped them fetches the feed again.</summary>
    public bool ReadsOlder => _paths.Exists(p => p.From is null);

    /// <summary>No one way reads all of it, so rows as they stand cannot be handed over as a snapshot.</summary>
    public bool Mixed => _paths.Count > 1;

    public bool Shows(long seq, string? date) => _paths.Exists(p => p.Reads(seq, date));

    /// <summary>Null: one way without a day covers the others, so the point it reads up to says everything.</summary>
    public static FeedReach? Of(IReadOnlyCollection<ReachPath> paths)
    {
        var widest = paths.Distinct().Where(p => !paths.Any(other => other != p && other.Covers(p))).ToList();
        return widest.Count == 0 || (widest.Count == 1 && widest[0].From is null) ? null : new FeedReach(widest);
    }
}

/// <summary>
/// The first day of a feed's transactions a person may obtain. Whoever holds the feed, or may write a space it is
/// attached to, obtains all that way reaches (they can move that space's date themselves); someone who only reads the
/// spaces it is attached to obtains it from the earliest of those spaces' dates, and a space without a date gives everything.
/// </summary>
public static class ReadableFrom
{
    private const string TransactionEntity = "transaction";
    private const string AccountLinkEntity = "accountLink";

    private sealed record Gate(string SpaceId, string FeedSpaceId, string HistoryFrom, Guid AttachedBy, bool Archived, long? ArchivedAtSeq);

    /// <summary>Null: the feed is read whole up to the point the read cap names.</summary>
    public static async Task<FeedReach?> OfAsync(AppDbContext db, Guid userId, string feedSpaceId) =>
        (await ReachesAsync(db, userId, feedSpaceId)).GetValueOrDefault(feedSpaceId);

    /// <summary>Every feed the person does not read whole up to one point; a feed read that way is absent.</summary>
    public static Task<Dictionary<string, FeedReach>> AllAsync(AppDbContext db, Guid userId) => ReachesAsync(db, userId, null);

    private static async Task<Dictionary<string, FeedReach>> ReachesAsync(AppDbContext db, Guid userId, string? onlyFeed)
    {
        var reaches = new Dictionary<string, FeedReach>(StringComparer.Ordinal);
        var roles = await db.SpaceMembers.Where(m => m.UserId == userId).Select(m => new { m.SpaceId, m.Role }).ToListAsync();
        var readerSpaces = roles.Where(r => !SpaceRoles.CanWrite(r.Role)).Select(r => r.SpaceId).ToHashSet(StringComparer.Ordinal);
        if (readerSpaces.Count == 0) return reaches;
        // only a feed attached to a space they merely read can carry a date
        var feeds = await db.SpaceAccountLinks
            .Where(l => readerSpaces.Contains(l.SpaceId) && (onlyFeed == null || l.FeedSpaceId == onlyFeed))
            .Select(l => l.FeedSpaceId)
            .Distinct()
            .ToListAsync();
        if (feeds.Count == 0) return reaches;

        var mySpaces = roles.Select(r => r.SpaceId).ToList();
        var gates = await db.SpaceAccountLinks
            .Where(l => mySpaces.Contains(l.SpaceId) && feeds.Contains(l.FeedSpaceId))
            .Select(l => new Gate(l.SpaceId, l.FeedSpaceId, l.HistoryFrom, l.AttachedBy, l.Archived, l.ArchivedAtSeq))
            .ToListAsync();
        var whole = await WholeAsync(db, userId, feeds, mySpaces);
        var held = await db.FeedOwners
            .Where(o => feeds.Contains(o.FeedSpaceId) && o.UserId == userId && o.ReadCapSeq != null)
            .ToDictionaryAsync(o => o.FeedSpaceId, o => o.ReadCapSeq!.Value);
        var links = gates.ConvertAll(g => new FeedAccess.LinkReach(g.FeedSpaceId, g.AttachedBy, g.Archived, g.ArchivedAtSeq));
        var attachers = await FeedAccess.AttacherCapsAsync(db, links);
        var moved = await SpaceDatesAsync(db, [.. gates.Where(g => readerSpaces.Contains(g.SpaceId))]);

        foreach (var feed in gates.Where(g => !whole.Contains(g.FeedSpaceId)).GroupBy(g => g.FeedSpaceId, StringComparer.Ordinal))
        {
            var paths = new List<ReachPath>();
            // a holder a verified holder capped keeps what they held, and nothing past it by this way
            if (held.TryGetValue(feed.Key, out var cap)) paths.Add(new ReachPath(cap, null));
            paths.AddRange(feed.Select(gate => LinkPath(gate, attachers, moved, readerSpaces)));
            if (FeedReach.Of(paths) is { } mine) reaches[feed.Key] = mine;
        }
        return reaches;
    }

    private static ReachPath LinkPath(
        Gate gate,
        Dictionary<(string, Guid), long> attachers,
        Dictionary<(string SpaceId, string EntityId), string> moved,
        HashSet<string> readerSpaces)
    {
        var reach = new FeedAccess.LinkReach(gate.FeedSpaceId, gate.AttachedBy, gate.Archived, gate.ArchivedAtSeq).Cap(attachers);
        var start = moved.TryGetValue((gate.SpaceId, ImportIds.AccountLinkId(gate.SpaceId, gate.FeedSpaceId)), out var date) ? date : gate.HistoryFrom;
        return new ReachPath(reach, readerSpaces.Contains(gate.SpaceId) && !string.IsNullOrEmpty(start) ? start : null);
    }

    private static async Task<HashSet<string>> WholeAsync(AppDbContext db, Guid userId, List<string> feeds, List<string> mySpaces)
    {
        var whole = new HashSet<string>(StringComparer.Ordinal);
        whole.UnionWith(await db.FeedSpaces.Where(f => feeds.Contains(f.Id) && f.OwnerUserId == userId).Select(f => f.Id).ToListAsync());
        whole.UnionWith(await db.FeedOwners.Where(o => feeds.Contains(o.FeedSpaceId) && o.UserId == userId && o.ReadCapSeq == null).Select(o => o.FeedSpaceId).ToListAsync());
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

    /// <summary>The ops of a pull page, without those of transaction rows no way of the person's reads.</summary>
    public static async Task<List<SyncOpRow>> ShownAsync(AppDbContext db, string feedSpaceId, List<SyncOpRow> ops, FeedReach reach)
    {
        var ids = ops.Where(o => o.Entity == TransactionEntity).Select(o => o.EntityId).Distinct().ToList();
        if (ids.Count == 0) return ops;
        // the row's date as it stands now: an op that carries no date (a later change of one field) goes with its row
        var dates = await db.EntityRows.AsNoTracking()
            .Where(r => r.SpaceId == feedSpaceId && r.Entity == TransactionEntity && ids.Contains(r.EntityId))
            .Select(r => new { r.EntityId, r.DataJson })
            .ToDictionaryAsync(r => r.EntityId, r => TextOf(r.DataJson, "date"), StringComparer.Ordinal);
        return [.. ops.Where(o => o.Entity != TransactionEntity || reach.Shows(o.Seq, dates.GetValueOrDefault(o.EntityId)))];
    }

    internal static bool Before(string? date, string? from) =>
        from is not null && !string.IsNullOrEmpty(date) && string.CompareOrdinal(date, from) < 0;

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
