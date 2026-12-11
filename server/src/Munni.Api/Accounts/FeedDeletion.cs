using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Accounts;

public sealed record FeedDeletionResult(bool Erased);

/// ruling: revoke MINE only. My bank consent always goes; the raw feed and every space's overlays are erased
/// only when no one else covers the account (family accounts share one feed).
/// Consent first, so a scheduled fetch cannot resurrect rows mid-delete.
public static class FeedDeletion
{
    public static async Task<IResult> DeleteFeedAccount(string feedSpaceId, AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        var feed = await db.FeedSpaces.FindAsync(feedSpaceId);

        // deleting is for accounts you brought in: your feed or your co-ownership (#240); anyone else's answers as one
        // that does not exist, since a feed id derives from an IBAN and a 403 would confirm the IBAN is known
        if (feed is null || (feed.OwnerUserId != me && !await db.FeedOwners.AnyAsync(o => o.FeedSpaceId == feedSpaceId && o.UserId == me)))
        {
            return Results.NotFound();
        }

        // #240: attachments whose mirror the space tombstoned are dead: dropped BEFORE judging who else uses it,
        // or a mis-stamped AttachedBy keeps an orphan undeletable
        await FeedJanitor.RemoveDeadAttachmentsAsync(db, feedSpaceId);

        // 1: my consent first, so fetches stop and nothing resurrects; the session ends at the party with its last account (§15)
        if (http.RequestServices.GetService<Connectors.ConnectorDisconnector>() is { } connectors)
        {
            await connectors.DisconnectFeedAsync(me, feedSpaceId, http.RequestAborted);
        }

        if ((await KeptByOthersAsync(db, [feed], me)).Contains(feedSpaceId))
        {
            await RemoveMyViewAsync(db, feed, me);
            await db.SaveChangesAsync();
            return Results.Ok(new FeedDeletionResult(false));
        }

        // 3: full erasure; a recorded owner with no living presence (a deleted test identity) no longer blocks it (#240)
        await EraseFeedAsync(db, feed);
        await db.SaveChangesAsync();
        return Results.Ok(new FeedDeletionResult(true));
    }

    /// <summary>
    /// The feeds of these whose account someone besides <paramref name="me"/> still covers — another holder, someone
    /// else's attachment, an owner still with us: deleting such an account removes only the caller's own connection.
    /// </summary>
    public static async Task<HashSet<string>> KeptByOthersAsync(AppDbContext db, IReadOnlyCollection<FeedSpace> feeds, Guid me)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(feeds);
        var ids = feeds.Select(f => f.Id).ToList();
        var kept = (await db.FeedOwners.Where(o => ids.Contains(o.FeedSpaceId) && o.UserId != me).Select(o => o.FeedSpaceId).ToListAsync())
            .Concat(await db.SpaceAccountLinks.Where(l => ids.Contains(l.FeedSpaceId) && l.AttachedBy != me).Select(l => l.FeedSpaceId).ToListAsync())
            .ToHashSet(StringComparer.Ordinal);
        var owners = feeds.Where(f => f.OwnerUserId != me).Select(f => f.OwnerUserId).Distinct().ToList();
        var present = (await db.SpaceMembers.Where(m => owners.Contains(m.UserId)).Select(m => m.UserId).Distinct().ToListAsync()).ToHashSet();
        kept.UnionWith(feeds.Where(f => present.Contains(f.OwnerUserId)).Select(f => f.Id));
        return kept;
    }

    /// ownership follows a remaining coverer so they can attach; the spaces it is in keep showing it, what the leaving
    /// holder attached being the owner's from here on
    private static async Task RemoveMyViewAsync(AppDbContext db, FeedSpace feed, Guid me)
    {
        db.FeedOwners.RemoveRange(await db.FeedOwners.Where(o => o.FeedSpaceId == feed.Id && o.UserId == me).ToListAsync());
        await AccountSourceBook.RetireHolderAsync(db, feed.Id, me, DateTimeOffset.UtcNow, CancellationToken.None);
        await HandOverOwnershipAsync(db, feed, me);
        if (feed.OwnerUserId == me) return;
        foreach (var link in await db.SpaceAccountLinks.Where(l => l.FeedSpaceId == feed.Id && l.AttachedBy == me).ToListAsync())
        {
            link.AttachedBy = feed.OwnerUserId;
        }
    }

    // a co-owner is the natural successor; attachers keep their old place in line. A capped holder is neither:
    // owning the feed would lift the cap no verified source of theirs lifted
    private static async Task HandOverOwnershipAsync(AppDbContext db, FeedSpace feed, Guid me)
    {
        if (feed.OwnerUserId != me) return;
        var capped = db.FeedOwners.Where(o => o.FeedSpaceId == feed.Id && o.ReadCapSeq != null).Select(o => o.UserId);
        var successor = (await db.FeedOwners.FirstOrDefaultAsync(o => o.FeedSpaceId == feed.Id && o.UserId != me && o.ReadCapSeq == null))?.UserId
            ?? (await db.SpaceAccountLinks.FirstOrDefaultAsync(l => l.FeedSpaceId == feed.Id && l.AttachedBy != me && !capped.Contains(l.AttachedBy)))?.AttachedBy;
        if (successor is not Guid next) return;
        feed.OwnerUserId = next;
        db.FeedOwners.RemoveRange(await db.FeedOwners.Where(o => o.FeedSpaceId == feed.Id && o.UserId == next).ToListAsync());
    }

    /// the per-space overlays are NOT in the feed space and no other path cleans them: erased first
    private static async Task EraseFeedAsync(AppDbContext db, FeedSpace feed)
    {
        var feedSpaceId = feed.Id;
        var txIds = await db.EntityRows
            .Where(r => r.SpaceId == feedSpaceId && r.Entity == "transaction")
            .Select(r => r.EntityId)
            .ToListAsync();
        var viewingSpaceIds = await db.SpaceAccountLinks
            .Where(l => l.FeedSpaceId == feedSpaceId)
            .Select(l => l.SpaceId)
            .Distinct()
            .ToListAsync();
        await WriteDeletionOpsAsync(db, viewingSpaceIds, feedSpaceId, txIds);
        db.SpaceAccountLinks.RemoveRange(await db.SpaceAccountLinks.Where(l => l.FeedSpaceId == feedSpaceId).ToListAsync());
        await StoreLinkEndpoints.RemoveForFeedAsync(db, feedSpaceId);
        db.FeedOwners.RemoveRange(await db.FeedOwners.Where(o => o.FeedSpaceId == feedSpaceId).ToListAsync());
        await AccountSourceBook.ForgetFeedAsync(db, feedSpaceId, CancellationToken.None);

        db.EntityRows.RemoveRange(await db.EntityRows.Where(r => r.SpaceId == feedSpaceId).ToListAsync());
        db.SyncOps.RemoveRange(await db.SyncOps.Where(o => o.SpaceId == feedSpaceId).ToListAsync());
        db.SpaceMembers.RemoveRange(await db.SpaceMembers.Where(m => m.SpaceId == feedSpaceId).ToListAsync());
        var space = await db.Spaces.FindAsync(feedSpaceId);
        if (space is not null) db.Spaces.Remove(space);
        db.FeedSpaces.Remove(feed);
    }

    /// deletes must travel the oplog, or other devices revive the rows
    private static async Task WriteDeletionOpsAsync(AppDbContext db, List<string> spaceIds, string feedSpaceId, List<string>? txIds)
    {
        var writer = new SyncWriter(db);
        foreach (var spaceId in spaceIds)
        {
            var space = await db.Spaces.FindAsync(spaceId);
            if (space is null) continue;
            var counter = 0;
            var ops = new List<SyncOpDto>
            {
                DeleteOp(spaceId, "accountLink", ImportIds.AccountLinkId(spaceId, feedSpaceId), counter++),
            };
            foreach (var txId in txIds ?? [])
                ops.Add(DeleteOp(spaceId, "txMeta", ImportIds.TxMetaId(spaceId, txId), counter++));
            await writer.ApplyAsync(space, null, ops);
        }
    }

    private static SyncOpDto DeleteOp(string spaceId, string entity, string entityId, int counter) => new(
        ImportIds.OpId($"feeddel:{spaceId}:{entityId}"),
        spaceId,
        entity,
        entityId,
        new Dictionary<string, JsonElement>(),
        ServerHlc.Now(counter),
        Deleted: true);
}
