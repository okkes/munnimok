using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;
using Munni.Api.Validation;

namespace Munni.Api.Accounts;

/// FeedSpaceId: a receipt feed's own id; for a bank account the server names the feed, and an id sent must be one it could
public sealed record RegisterFeedRequest(string? FeedSpaceId, string AccountRef);
/// <summary>The feed the caller writes the account into; Owned is always true: the named feed is theirs to write.</summary>
public sealed record RegisterFeedResponse(string FeedSpaceId, bool Owned);
/// HistoryFrom is required, never silently unlimited; Type is the space's pick, else the account row's own type
public sealed record AttachAccountRequest(string FeedSpaceId, string AccountId, string HistoryFrom, string? Type = null);
public sealed record AccountLinkDto(
    Guid Id,
    string SpaceId,
    string FeedSpaceId,
    string AccountId,
    Guid AttachedBy,
    string HistoryFrom,
    string Type,
    bool Archived,
    string? AttachedByName = null);
/// OthersHold: someone else still covers the account, so deleting it removes only the caller's own connection.
/// Brought: the feed's accounts whose source the caller brought — only they may delete a merged account's old data
public sealed record MyFeedDto(string FeedSpaceId, string AccountRef, bool OthersHold = false, IReadOnlyList<string>? Brought = null);

/// the ONLY way a feed space is born (closes deterministic-id squatting, security S1);
/// attachments derive members' read access
public static class AccountEndpoints
{
    private const string AccountLinkEntity = "accountLink";

    public static void MapAccounts(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("").RequireAuthorization().WithSafeRouteParams();

        // owning flows (bank connect / statement import) call this before
        // the first push into a feed space
        group.MapPost("/feeds", RegisterFeed).WithValidation<RegisterFeedRequest>();
        group.MapGet("/me/feeds", MyFeeds);

        group.MapGet("/spaces/{spaceId}/accounts", ListLinks);
        group.MapPost("/spaces/{spaceId}/accounts", Attach).WithValidation<AttachAccountRequest>();
        group.MapDelete("/spaces/{spaceId}/accounts/{linkId:guid}", Detach);
        // delete one financial account: my consent always, the feed itself
        // only when nobody else covers it (FeedDeletion has the ruling)
        group.MapDelete("/me/feeds/{feedSpaceId}", FeedDeletion.DeleteFeedAccount);
    }

    // a statement names an IBAN, which proves nothing: the importer writes into the IBAN's feed only when they hold it
    // uncapped or nobody does yet, otherwise into their own copy of the account. It names the feed and never refuses
    // (a 409 told anyone that someone held the IBAN); a feed nobody holds any more is not claimed by naming it
    private static async Task<IResult> RegisterFeed(RegisterFeedRequest request, AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        if (await db.Users.FindAsync(me) is not { } caller) return Results.Forbid();
        var accountRef = ImportIds.Normalize(request.AccountRef);
        var personal = ImportIds.PersonalFeedSpaceId(accountRef, caller.Sub);
        var isAccount = AccountSourceBook.IsAccountFeed(accountRef);
        var shared = isAccount ? ImportIds.FeedSpaceId(accountRef) : null;
        var named = request.FeedSpaceId;
        var namesOwnFeed = named is null ? isAccount : named == personal || named == shared;
        if (!namesOwnFeed) return Results.BadRequest(new { error = "the feed id is not one this account reference names for the caller" });

        var target = new FeedTarget(me, personal, shared, isAccount ? accountRef : request.AccountRef, isAccount ? accountRef : null);
        try
        {
            return await RegisterOnceAsync(db, target, http.RequestAborted);
        }
        catch (DbUpdateException ex) when (SyncWriter.IsUniqueViolation(ex))
        {
            // a double-tapped import raced this insert on the feed's key: the second pass decides again with the winner's rows in view
            db.ChangeTracker.Clear();
            return await RegisterOnceAsync(db, target, http.RequestAborted);
        }
    }

    /// <summary>What one registration works with; <c>AccountRef</c> is set only for a bank account's feed.</summary>
    private sealed record FeedTarget(Guid Me, string Personal, string? Shared, string StoredRef, string? AccountRef);

    private static async Task<IResult> RegisterOnceAsync(AppDbContext db, FeedTarget target, CancellationToken ct)
    {
        var feedId = target.Shared is not null && await MayImportIntoAsync(db, target.Me, target.Shared) ? target.Shared : target.Personal;
        if (await db.FeedSpaces.FindAsync(new object[] { feedId }, ct) is not null) return Results.Ok(new RegisterFeedResponse(feedId, true));

        await AddFeedAsync(db, target.Me, feedId, target.StoredRef);
        // only a statement import registers a bank account's feed, and into a feed it creates it writes the account's first row
        if (target.AccountRef is { } accountRef)
        {
            var account = feedId == target.Shared ? ImportIds.AccountId(accountRef) : ImportIds.ForkAccountId(accountRef, feedId);
            await AccountSourceBook.RecordFileAsync(db, feedId, account, target.Me, DateTimeOffset.UtcNow, ct);
        }
        await db.SaveChangesAsync(ct);
        return Results.Ok(new RegisterFeedResponse(feedId, true));
    }

    private static async Task AddFeedAsync(AppDbContext db, Guid me, string feedId, string accountRef)
    {
        db.FeedSpaces.Add(new FeedSpace { Id = feedId, OwnerUserId = me, AccountRef = accountRef });
        if (await db.Spaces.FindAsync(feedId) is null)
            db.Spaces.Add(new Space { Id = feedId });
        // owner membership lets the existing push path accept raw writes
        if (!await db.SpaceMembers.AnyAsync(m => m.SpaceId == feedId && m.UserId == me))
            db.SpaceMembers.Add(new SpaceMember { SpaceId = feedId, UserId = me, Role = SpaceRoles.Owner });
    }

    /// <summary>Nobody holds the IBAN's feed yet, or the caller does uncapped: a co-owner's import lands in the joint feed.</summary>
    private static async Task<bool> MayImportIntoAsync(AppDbContext db, Guid me, string shared) =>
        await db.FeedSpaces.FindAsync(shared) is null || await FeedAccess.IsFeedOwner(db, me, shared);

    private static async Task<IResult> MyFeeds(AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        // #240: co-owned feeds are MINE too — the client sorts everything
        // in this list under "assets", never "shared with me"; a capped holding is read-only, so it is not one of them
        var coOwnedIds = db.FeedOwners.Where(o => o.UserId == me && o.ReadCapSeq == null).Select(o => o.FeedSpaceId);
        var feeds = await db.FeedSpaces.Where(f => f.OwnerUserId == me || coOwnedIds.Contains(f.Id)).ToListAsync();
        var kept = await FeedDeletion.KeptByOthersAsync(db, feeds, me);
        var brought = await BroughtAsync(db, me);
        return Results.Ok(feeds.Select(f => new MyFeedDto(f.Id, f.AccountRef, kept.Contains(f.Id), brought.GetValueOrDefault(f.Id) ?? [])).ToList());
    }

    /// a retired source was still brought by its holder
    private static async Task<Dictionary<string, IReadOnlyList<string>>> BroughtAsync(AppDbContext db, Guid me)
    {
        var sources = await db.AccountSources.Where(s => s.UserId == me)
            .Select(s => new { s.FeedSpaceId, s.AccountEntityId })
            .ToListAsync();
        return sources
            .GroupBy(s => s.FeedSpaceId, StringComparer.Ordinal)
            .ToDictionary(
                g => g.Key,
                g => (IReadOnlyList<string>)g.Select(s => s.AccountEntityId).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList(),
                StringComparer.Ordinal);
    }

    private static async Task<IResult> ListLinks(string spaceId, AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        if (!await db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == me)) return Results.Forbid();
        var links = await db.SpaceAccountLinks.Where(l => l.SpaceId == spaceId).ToListAsync();
        var attacherIds = links.Select(l => l.AttachedBy).Distinct().ToList();
        var names = await db.Users.Where(u => attacherIds.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, u => u.DisplayName);
        return Results.Ok(links.Select(l => ToDto(l, names.GetValueOrDefault(l.AttachedBy))).ToList());
    }

    private static async Task<IResult> Attach(string spaceId, AttachAccountRequest request, AppDbContext db, Push.PushNotifier push, HttpContext http)
    {
        var me = http.GetUserId();
        var myRole = (await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == me))?.Role;
        if (myRole is null) return Results.Forbid();
        if (!SpaceRoles.CanWrite(myRole)) return SpaceRoles.ReadOnly();
        if (!await FeedAccess.IsFeedOwner(db, me, request.FeedSpaceId))
            return Results.Forbid();

        // #212: the link's type is the SPACE's fact about the account: the caller's pick, else the row's own,
        // decided once so every copy of the link carries it; #536: a type the feeding party states is nobody's to pick
        var stated = await PartyTypeRepair.StatedTypeAsync(db, request.FeedSpaceId, request.AccountId);
        var type = stated ?? request.Type ?? await AccountTypeAsync(db, request.FeedSpaceId, request.AccountId);

        var link = await db.SpaceAccountLinks.FirstOrDefaultAsync(l =>
            l.SpaceId == spaceId && l.FeedSpaceId == request.FeedSpaceId && l.AccountId == request.AccountId);
        // a space the account was never in: its other holders are told where it shows now (q8)
        var arrives = link is null && !await db.SpaceAccountLinks.AnyAsync(l => l.SpaceId == spaceId && l.FeedSpaceId == request.FeedSpaceId);
        if (link is null)
        {
            link = new SpaceAccountLink
            {
                Id = Guid.NewGuid(),
                SpaceId = spaceId,
                FeedSpaceId = request.FeedSpaceId,
                AccountId = request.AccountId,
                AttachedBy = me,
                HistoryFrom = request.HistoryFrom,
                Type = type,
            };
            db.SpaceAccountLinks.Add(link);
        }
        else
        {
            // re-attach: the owner reconnecting revives an archived link
            // and re-states its gate; the type moves only on an explicit pick
            link.Archived = false;
            link.ArchivedAtSeq = null;
            link.AttachedBy = me;
            link.HistoryFrom = request.HistoryFrom;
            if ((stated ?? request.Type) is { } wanted) link.Type = wanted;
        }
        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateException ex) when (SyncWriter.IsUniqueViolation(ex))
        {
            // two attaches raced the check-then-insert (double-tapped import, 23505): adopt the winner's row instead of a 500
            db.Entry(link).State = Microsoft.EntityFrameworkCore.EntityState.Detached;
            link = await db.SpaceAccountLinks.FirstAsync(l =>
                l.SpaceId == spaceId && l.FeedSpaceId == request.FeedSpaceId && l.AccountId == request.AccountId);
            arrives = false;
        }
        if (arrives) await HolderNotices.AttachedAsync(db, push, link, me, http.RequestAborted);
        return Results.Ok(ToDto(link));
    }

    private static AccountLinkDto ToDto(SpaceAccountLink link, string? attachedByName = null) =>
        new(link.Id, link.SpaceId, link.FeedSpaceId, link.AccountId, link.AttachedBy, link.HistoryFrom, link.Type, link.Archived, attachedByName);

    private static async Task<string> AccountTypeAsync(AppDbContext db, string feedSpaceId, string accountId)
    {
        var row = await db.EntityRows.FirstOrDefaultAsync(r =>
            r.SpaceId == feedSpaceId && r.Entity == "account" && r.EntityId == accountId && !r.Deleted);
        if (row is null) return AccountTypes.Default;
        using var data = JsonDocument.Parse(row.DataJson);
        return data.RootElement.TryGetProperty("type", out var type)
               && type.ValueKind == JsonValueKind.String
               && type.GetString() is { } known
               && AccountTypes.All.Contains(known)
            ? known
            : AccountTypes.Default;
    }

    private static async Task<IResult> Detach(string spaceId, Guid linkId, AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        var myRole = (await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == me))?.Role;
        if (myRole is null) return Results.Forbid();
        if (!SpaceRoles.CanWrite(myRole)) return SpaceRoles.ReadOnly();

        var link = await db.SpaceAccountLinks.FirstOrDefaultAsync(l => l.Id == linkId && l.SpaceId == spaceId);
        if (link is null) return Results.Ok();
        if (!await FeedAccess.MayDetachAsync(db, myRole, me, link.FeedSpaceId)) return Results.Forbid();
        db.SpaceAccountLinks.Remove(link);
        await db.SaveChangesAsync();
        return Results.Ok();
    }

    public static async Task ArchiveLinksOnLeaveAsync(AppDbContext db, string spaceId, Guid leavingUserId)
    {
        var links = await db.SpaceAccountLinks
            .Where(l => l.SpaceId == spaceId && l.AttachedBy == leavingUserId && !l.Archived)
            .ToListAsync();
        if (links.Count > 0) await ArchiveAsync(db, spaceId, links);
    }

    internal static async Task ArchiveAsync(AppDbContext db, string spaceId, List<SpaceAccountLink> links)
    {
        var feedIds = links.Select(l => l.FeedSpaceId).Distinct().ToList();
        var cursors = await db.Spaces.Where(s => feedIds.Contains(s.Id))
            .ToDictionaryAsync(s => s.Id, s => s.LastSeq);
        foreach (var link in links)
        {
            link.Archived = true;
            link.ArchivedAtSeq = cursors.GetValueOrDefault(link.FeedSpaceId);
        }
        // remaining members' devices learn the state through the synced mirror row; without this op the archived badge never renders
        await WriteMirrorOpsAsync(db, spaceId, links, archived: true);
    }

    /// <summary>Out of the space with its row there, for a detach no device of the space made itself. The caller saves.</summary>
    internal static async Task DetachAsync(AppDbContext db, SpaceAccountLink link)
    {
        db.SpaceAccountLinks.Remove(link);
        await FeedDeletion.WriteDeletionOpsAsync(db, [link.SpaceId], link.FeedSpaceId, txIds: null);
    }

    /// <summary>The space reads the account from a later day on; its row there says so to every device. The caller saves.</summary>
    internal static async Task NarrowHistoryAsync(AppDbContext db, SpaceAccountLink link, string historyFrom)
    {
        link.HistoryFrom = historyFrom;
        var rowId = ImportIds.AccountLinkId(link.SpaceId, link.FeedSpaceId);
        if (await db.Spaces.FindAsync(link.SpaceId) is not { } space
            || await db.EntityRows.FindAsync(link.SpaceId, AccountLinkEntity, rowId) is not { Deleted: false }) return;
        var fields = new Dictionary<string, JsonElement> { ["historyFrom"] = Json(historyFrom) };
        await new SyncWriter(db).ApplyAsync(space, null, [new SyncOpDto(Guid.NewGuid().ToString(), link.SpaceId, AccountLinkEntity, rowId, fields, ServerHlc.Now())]);
    }

    public static async Task ReviveLinksOnJoinAsync(AppDbContext db, string spaceId, Guid joiningUserId)
    {
        var ownedFeeds = db.FeedSpaces.Where(f => f.OwnerUserId == joiningUserId).Select(f => f.Id);
        var links = await db.SpaceAccountLinks
            .Where(l => l.SpaceId == spaceId && l.Archived && l.AttachedBy == joiningUserId && ownedFeeds.Contains(l.FeedSpaceId))
            .ToListAsync();
        if (links.Count == 0) return;
        foreach (var link in links)
        {
            link.Archived = false;
            link.ArchivedAtSeq = null;
        }
        await WriteMirrorOpsAsync(db, spaceId, links, archived: false);
    }

    /// completes the mirror with the link's gate and type when it lacks them, but never re-asserts a held fact
    /// (#305: a re-minted historyFrom out-HLC'd the real one and ratcheted the gate forward, hiding shared history)
    private static async Task WriteMirrorOpsAsync(AppDbContext db, string spaceId, List<SpaceAccountLink> links, bool archived)
    {
        var space = await db.Spaces.FindAsync(spaceId);
        if (space is null) return;
        var mirrorIds = links.Select(l => ImportIds.AccountLinkId(spaceId, l.FeedSpaceId)).ToList();
        var mirrors = await db.EntityRows
            .Where(r => r.SpaceId == spaceId && r.Entity == AccountLinkEntity && mirrorIds.Contains(r.EntityId))
            .ToDictionaryAsync(r => r.EntityId);
        var counter = 0;
        var ops = new List<SyncOpDto>();
        foreach (var link in links)
        {
            var entityId = ImportIds.AccountLinkId(spaceId, link.FeedSpaceId);
            var fields = new Dictionary<string, JsonElement>
            {
                ["feedSpaceId"] = Json(link.FeedSpaceId),
                ["accountId"] = Json(link.AccountId),
                ["archived"] = Json(archived ? 1 : 0),
            };
            var present = MirrorFields(mirrors.GetValueOrDefault(entityId));
            if (!present.Contains("historyFrom")) fields["historyFrom"] = Json(link.HistoryFrom);
            if (!present.Contains("type")) fields["type"] = Json(link.Type);
            ops.Add(new SyncOpDto(
                ImportIds.OpId($"linkstate:{spaceId}:{link.FeedSpaceId}:{archived}:{DateTime.UtcNow.Ticks}"),
                spaceId,
                AccountLinkEntity,
                entityId,
                fields,
                ServerHlc.Now(counter++)));
        }
        await new SyncWriter(db).ApplyAsync(space, null, ops);
    }

    private static HashSet<string> MirrorFields(EntityRow? mirror)
    {
        if (mirror is null || mirror.Deleted) return [];
        using var data = JsonDocument.Parse(mirror.DataJson);
        if (data.RootElement.ValueKind != JsonValueKind.Object) return [];
        return data.RootElement.EnumerateObject()
            .Where(p => p.Value.ValueKind is not JsonValueKind.Null and not JsonValueKind.Undefined)
            .Select(p => p.Name)
            .ToHashSet();
    }

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);
}
