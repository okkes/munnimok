using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Social;

namespace Munni.Api.Accounts;

/// feeds are never members' spaces: everyone but the owner derives READ through an attachment; writes stay
/// owner-only (raw bank truth has one author, every space's opinion lives in its own overlay rows).
/// A holder a verified holder capped (FeedOwner.ReadCapSeq) reads up to the cap and writes nothing, as does a space
/// that holder attached the account to
public static class FeedAccess
{
    /// <summary>uuid version 5 = deterministic feed-shaped id (normal spaces are v7 or free-form).</summary>
    public static bool IsFeedShaped(string spaceId)
    {
        if (!Guid.TryParseExact(spaceId, "D", out _)) return false;
        return spaceId.Length == 36 && spaceId[14] == '5';
    }

    /// <summary>A registered feed: its membership grants nothing by itself, its holders and attachments do.</summary>
    public static async Task<bool> IsFeedAsync(AppDbContext db, string spaceId) =>
        IsFeedShaped(spaceId) && await db.FeedSpaces.AnyAsync(f => f.Id == spaceId);

    /// #240: the first owner or any co-owner (their own consent covered the account) edits, attaches and deletes as owner;
    /// a capped co-owner is no longer one
    public static async Task<bool> IsFeedOwner(AppDbContext db, Guid userId, string feedSpaceId) =>
        await db.FeedSpaces.AnyAsync(f => f.Id == feedSpaceId && f.OwnerUserId == userId)
        || await db.FeedOwners.AnyAsync(o => o.FeedSpaceId == feedSpaceId && o.UserId == userId && o.ReadCapSeq == null);

    /// an owner takes any account or shop out of a space; a contributor only one they hold, so their own data can
    /// always be withdrawn but nobody else's; a reader none
    public static async Task<bool> MayDetachAsync(AppDbContext db, string role, Guid userId, string feedSpaceId) =>
        SpaceRoles.IsOwner(role) || (SpaceRoles.CanWrite(role) && await IsFeedOwner(db, userId, feedSpaceId));

    /// <summary>A member may write a space; in a feed only an uncapped holder may.</summary>
    public static async Task<bool> MayWriteAsync(AppDbContext db, Guid userId, string spaceId) =>
        !await IsFeedAsync(db, spaceId) || await IsFeedOwner(db, userId, spaceId);

    /// null: may not read; long.MaxValue: unlimited; else the cap (an archived attachment, a capped holder)
    public static async Task<long?> ReadCapAsync(AppDbContext db, Guid userId, string feedSpaceId)
    {
        if (await IsFeedOwner(db, userId, feedSpaceId)) return long.MaxValue;

        var mySpaceIds = db.SpaceMembers.Where(m => m.UserId == userId).Select(m => m.SpaceId);
        // a receipt feed a space of mine includes: read whole, for as long as it is included
        if (await db.SpaceStoreLinks.AnyAsync(l => l.FeedSpaceId == feedSpaceId && mySpaceIds.Contains(l.SpaceId))) return long.MaxValue;
        var held = await db.FeedOwners
            .Where(o => o.FeedSpaceId == feedSpaceId && o.UserId == userId)
            .Select(o => o.ReadCapSeq)
            .FirstOrDefaultAsync();
        var links = await db.SpaceAccountLinks
            .Where(l => l.FeedSpaceId == feedSpaceId && mySpaceIds.Contains(l.SpaceId))
            .Select(l => new LinkReach(l.FeedSpaceId, l.AttachedBy, l.Archived, l.ArchivedAtSeq))
            .ToListAsync();
        var attachers = await AttacherCapsAsync(db, links);
        return Widest(held, links.Count == 0 ? null : links.Max(l => l.Cap(attachers)));
    }

    /// #569: every reachable feed in a handful of queries, not several per feed (the sync round reads them all)
    public static async Task<Dictionary<string, long>> ReadCapsAsync(AppDbContext db, Guid userId)
    {
        var caps = new Dictionary<string, long>(StringComparer.Ordinal);
        foreach (var owned in await db.FeedSpaces.Where(f => f.OwnerUserId == userId).Select(f => f.Id).ToListAsync())
            caps[owned] = long.MaxValue;
        foreach (var held in await db.FeedOwners.Where(o => o.UserId == userId).Select(o => new { o.FeedSpaceId, o.ReadCapSeq }).ToListAsync())
            Widen(caps, held.FeedSpaceId, held.ReadCapSeq ?? long.MaxValue);

        var mySpaceIds = db.SpaceMembers.Where(m => m.UserId == userId).Select(m => m.SpaceId);
        var links = await db.SpaceAccountLinks
            .Where(l => mySpaceIds.Contains(l.SpaceId))
            .Select(l => new LinkReach(l.FeedSpaceId, l.AttachedBy, l.Archived, l.ArchivedAtSeq))
            .ToListAsync();
        var attachers = await AttacherCapsAsync(db, links);
        foreach (var link in links) Widen(caps, link.FeedSpaceId, link.Cap(attachers));
        foreach (var included in await db.SpaceStoreLinks.Where(l => mySpaceIds.Contains(l.SpaceId)).Select(l => l.FeedSpaceId).Distinct().ToListAsync())
            caps[included] = long.MaxValue;
        return caps;
    }

    public static async Task<List<string>> ReachableFeedsAsync(AppDbContext db, Guid userId)
    {
        var owned = await db.FeedSpaces.Where(f => f.OwnerUserId == userId).Select(f => f.Id).ToListAsync();
        var coOwned = await db.FeedOwners.Where(o => o.UserId == userId).Select(o => o.FeedSpaceId).ToListAsync();
        var mySpaceIds = db.SpaceMembers.Where(m => m.UserId == userId).Select(m => m.SpaceId);
        var attached = await db.SpaceAccountLinks
            .Where(l => mySpaceIds.Contains(l.SpaceId))
            .Select(l => l.FeedSpaceId)
            .Distinct()
            .ToListAsync();
        var included = await db.SpaceStoreLinks
            .Where(l => mySpaceIds.Contains(l.SpaceId))
            .Select(l => l.FeedSpaceId)
            .Distinct()
            .ToListAsync();
        return owned.Union(coOwned).Union(attached).Union(included).ToList();
    }

    internal sealed record LinkReach(string FeedSpaceId, Guid AttachedBy, bool Archived, long? ArchivedAtSeq)
    {
        // an attachment reads no further than its attacher may: archived, where its member left; capped, where they were
        public long Cap(IReadOnlyDictionary<(string, Guid), long> attachers)
        {
            var cap = Archived ? ArchivedAtSeq ?? 0 : long.MaxValue;
            return attachers.TryGetValue((FeedSpaceId, AttachedBy), out var held) ? Math.Min(cap, held) : cap;
        }
    }

    internal static async Task<Dictionary<(string, Guid), long>> AttacherCapsAsync(AppDbContext db, List<LinkReach> links)
    {
        if (links.Count == 0) return [];
        var feeds = links.Select(l => l.FeedSpaceId).Distinct().ToList();
        var capped = await db.FeedOwners
            .Where(o => feeds.Contains(o.FeedSpaceId) && o.ReadCapSeq != null)
            .Select(o => new { o.FeedSpaceId, o.UserId, o.ReadCapSeq })
            .ToListAsync();
        return capped.ToDictionary(o => (o.FeedSpaceId, o.UserId), o => o.ReadCapSeq!.Value);
    }

    private static long? Widest(long? held, long? reached) =>
        held is null ? reached : Math.Max(held.Value, reached ?? long.MinValue);

    private static void Widen(Dictionary<string, long> caps, string feedSpaceId, long cap) =>
        caps[feedSpaceId] = caps.TryGetValue(feedSpaceId, out var known) ? Math.Max(known, cap) : cap;
}
