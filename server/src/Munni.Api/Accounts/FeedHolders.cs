using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Accounts;

/// who holds an IBAN's feed. An IBAN names an account but proves nothing: only a verified source (an aggregator's
/// consent, a sign-in on this environment's own machines) joins a feed someone else holds, and its arrival caps every
/// holder who only vouched for the account themselves at what the feed held until then. Callers save
public static class FeedHolders
{
    public enum Holding
    {
        None,
        Capped,
        Uncapped,
    }

    public static async Task<Holding> HoldingOfAsync(AppDbContext db, FeedSpace feed, Guid userId, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(feed);
        if (feed.OwnerUserId == userId) return Holding.Uncapped;
        var row = await db.FeedOwners.FirstOrDefaultAsync(o => o.FeedSpaceId == feed.Id && o.UserId == userId, ct);
        if (row is null) return Holding.None;
        return row.ReadCapSeq is null ? Holding.Uncapped : Holding.Capped;
    }

    /// a verified source makes the person an uncapped holder: joined, or a cap lifted; a feed whose owner no longer
    /// exists is theirs to own. The holders nobody verified are capped at the feed as it stands
    public static async Task<int> AdmitVerifiedAsync(AppDbContext db, FeedSpace feed, Guid userId, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(feed);
        var holding = await HoldingOfAsync(db, feed, userId, ct);
        if (holding == Holding.Uncapped && await IsVerifiedAsync(db, feed.Id, userId, ct)) return 0;

        var row = await db.FeedOwners.FirstOrDefaultAsync(o => o.FeedSpaceId == feed.Id && o.UserId == userId, ct);
        if (row is not null) row.ReadCapSeq = null;
        if (!await db.Users.AnyAsync(u => u.Id == feed.OwnerUserId, ct))
        {
            feed.OwnerUserId = userId;
            if (row is not null) db.FeedOwners.Remove(row);
        }
        else if (holding == Holding.None)
        {
            db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feed.Id, UserId = userId });
        }

        var seq = await db.Spaces.Where(s => s.Id == feed.Id).Select(s => s.LastSeq).FirstOrDefaultAsync(ct);
        return await CapAssertedAsync(db, feed, userId, seq, ct);
    }

    /// <summary>
    /// Caps every uncapped holder without a verified source at <paramref name="seq"/>; an owner among them hands the
    /// feed to <paramref name="verifiedHolder"/> and keeps a capped holding.
    /// </summary>
    public static async Task<int> CapAssertedAsync(AppDbContext db, FeedSpace feed, Guid verifiedHolder, long seq, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(feed);
        var verified = (await db.AccountSources
                .Where(s => s.FeedSpaceId == feed.Id && s.Proof == SourceProofs.Verified)
                .Select(s => s.UserId)
                .ToListAsync(ct))
            .Append(verifiedHolder)
            .ToHashSet();
        var capped = 0;
        foreach (var row in await db.FeedOwners.Where(o => o.FeedSpaceId == feed.Id && o.ReadCapSeq == null).ToListAsync(ct))
        {
            if (verified.Contains(row.UserId)) continue;
            row.ReadCapSeq = seq;
            capped++;
        }
        if (verified.Contains(feed.OwnerUserId) || feed.OwnerUserId == verifiedHolder) return capped;

        // the cap lives on a co-owner's row, so the owner nobody verified becomes one and the verified holder the owner
        var previous = feed.OwnerUserId;
        feed.OwnerUserId = verifiedHolder;
        if (await RowOfAsync(db, feed.Id, verifiedHolder, ct) is { } successor) db.FeedOwners.Remove(successor);
        if (!await db.Users.AnyAsync(u => u.Id == previous, ct)) return capped;
        if (await RowOfAsync(db, feed.Id, previous, ct) is { } kept) kept.ReadCapSeq = seq;
        else db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feed.Id, UserId = previous, ReadCapSeq = seq });
        return capped + 1;
    }

    // one this unit of work added is not in the database yet
    private static async Task<FeedOwner?> RowOfAsync(AppDbContext db, string feedSpaceId, Guid userId, CancellationToken ct) =>
        db.FeedOwners.Local.FirstOrDefault(o => o.FeedSpaceId == feedSpaceId && o.UserId == userId && db.Entry(o).State != EntityState.Deleted)
        ?? await db.FeedOwners.FirstOrDefaultAsync(o => o.FeedSpaceId == feedSpaceId && o.UserId == userId, ct);

    private static Task<bool> IsVerifiedAsync(AppDbContext db, string feedSpaceId, Guid userId, CancellationToken ct) =>
        db.AccountSources.AnyAsync(s => s.FeedSpaceId == feedSpaceId && s.UserId == userId && s.Proof == SourceProofs.Verified, ct);
}
