using System.Text.Json;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Events;
using Munni.Api.Validation;

namespace Munni.Api.Sync;

public sealed record PushRequest(string ClientId, List<SyncOpDto> Ops);
public sealed record PushResponse(long LastSeq, int Accepted, int Duplicates);
// NextSince (#305): the last RETURNED op's seq, the honest page cursor; advancing to LatestSeq (the space head)
// after a capped 1000-op page skipped everything in between for good
/// ReadableFrom: the first day of the feed's transactions this answer carries (null: all of them)
public sealed record PullResponse(List<SyncOpDto> Ops, long LatestSeq, long NextSince, string? ReadableFrom = null);
public sealed record BootstrapRow(string Entity, string EntityId, bool Deleted, JsonElement Data, Dictionary<string, string> FieldVersions);
/// one page of a space's rows as they stand (#606): what a device without the space takes instead of replaying history
/// LatestSeq is read before the page's rows: whatever is written meanwhile lies after the FIRST page's value,
/// and the device pulls from there
public sealed record BootstrapResponse(List<BootstrapRow> Rows, long LatestSeq, string? Next = null, string? ReadableFrom = null);
/// where one space stands: its head as the caller may pull it (capped for an archived feed) and the caller's role
/// (#505: a device refuses its own writes where it may only read); a feed reached only through an attachment reads "reader".
/// ReadableFrom: a date moves in another space than the feed, so the feed's head never tells a device it moved.
/// Attention: a feed's accounts no connection fetches any more (empty: all fetched); null for a space that is no feed.
/// HeldConnections: the caller's own connections waiting for their word after a restore, said on one head of the answer
/// (empty: none waits); null on every other head
public sealed record SpaceHead(
    string SpaceId, long LatestSeq, string Role, string? ReadableFrom = null, bool ReadsOlder = false,
    IReadOnlyList<Accounts.AccountAttention>? Attention = null, IReadOnlyList<string>? HeldConnections = null);

public static class SyncEndpoints
{
    public static void MapSync(this IEndpointRouteBuilder app)
    {
        // feeds reachable through attachments/ownership are part of the answer,
        // so real-time sync of shared accounts needs no extra wiring
        app.MapGet("/me/spaces", async (AppDbContext db, HttpContext http) =>
        {
            var userId = http.GetUserId();
            var spaceIds = await db.SpaceMembers.Where(m => m.UserId == userId).Select(m => m.SpaceId).ToListAsync();
            var feeds = await Accounts.FeedAccess.ReachableFeedsAsync(db, userId);
            var scopes = await EventScopes.RolesAsync(db, userId);
            return Results.Ok(spaceIds.Union(feeds).Union(scopes.Keys).ToList());
        }).RequireAuthorization().AddEndpointFilter<ClientProtocolFilter>();

        // #569: every reached space with its head in one call: a round over ~25 spaces was ~25 requests,
        // and a burst of writes ran the rate limiter dry
        app.MapGet("/sync/heads", Heads).RequireAuthorization().AddEndpointFilter<ClientProtocolFilter>();

        app.MapGet("/sync/events", StreamEvents).RequireAuthorization().AddEndpointFilter<ClientProtocolFilter>();

        // asked only by a device whose answers name another database than it holds: which restores lie between them
        // decides whether it sends back what it still has
        app.MapGet("/sync/generation", async (AppDbContext db, HttpContext http) =>
        {
            var restores = await RestoreGenerations.ListAsync(db, http.RequestAborted);
            return Results.Ok(new RestoreGenerationResponse(restores.Count > 0 ? restores[^1].Id : RestoreGenerations.None, restores));
        }).RequireAuthorization().AddEndpointFilter<ClientProtocolFilter>();

        var group = app.MapGroup("/sync/{spaceId}").RequireAuthorization().WithSafeRouteParams().AddEndpointFilter<ClientProtocolFilter>();
        group.MapPost("/push", Push).WithValidation<PushRequest>().WithMetadata(new PushBodyLimit());
        group.MapGet("/pull", Pull);
        group.MapGet("/bootstrap", Bootstrap);
    }

    /// the head each pull would report: the space's last seq, capped where only an archived attachment reaches a feed
    private static async Task<IResult> Heads(AppDbContext db, HttpContext http)
    {
        var userId = http.GetUserId();
        var roles = await db.SpaceMembers.Where(m => m.UserId == userId).ToDictionaryAsync(m => m.SpaceId, m => m.Role, StringComparer.Ordinal);
        var feedCaps = await Accounts.FeedAccess.ReadCapsAsync(db, userId);
        var reaches = await Accounts.ReadableFrom.AllAsync(db, userId);
        var memberIds = roles.Keys.ToList();
        var feeds = (await db.FeedSpaces.Where(f => memberIds.Contains(f.Id)).Select(f => f.Id).ToListAsync()).ToHashSet(StringComparer.Ordinal);
        var scopes = await EventScopes.RolesAsync(db, userId);
        // a feed's membership grants nothing by itself: what its holders and attachments read is what it shows
        var ids = roles.Keys.Where(id => !feeds.Contains(id)).Union(feedCaps.Keys).Union(scopes.Keys).ToList();
        var lastSeqs = await db.Spaces.Where(s => ids.Contains(s.Id)).Select(s => new { s.Id, s.LastSeq }).ToDictionaryAsync(s => s.Id, s => s.LastSeq);
        var attention = await Accounts.FeedAttention.OfAsync(db, feedCaps.Keys, http.RequestAborted);
        var heads = ids.Select(id =>
        {
            // an event's scope is read whole by everyone it reaches
            if (scopes.TryGetValue(id, out var scopeRole)) return new SpaceHead(id, lastSeqs.GetValueOrDefault(id), scopeRole);
            var reach = feedCaps.TryGetValue(id, out var feedCap) ? feedCap : long.MaxValue;
            var member = roles.TryGetValue(id, out var role) && reach == long.MaxValue;
            // a feed read whole carries no date, so the date only ever reaches someone who reads through a space
            var dated = reaches.GetValueOrDefault(id);
            return new SpaceHead(
                id, Math.Min(lastSeqs.GetValueOrDefault(id), reach), member ? role! : Social.SpaceRoles.Reader,
                dated?.From, dated?.ReadsOlder ?? false, attention.GetValueOrDefault(id));
        }).ToList();
        // #890: it is the person's and no space's, and rides here so that Home needs no request of its own to know it
        if (heads.Count > 0)
            heads[0] = heads[0] with { HeldConnections = await Connectors.ConnectorRelayEndpoints.HeldConnectionsAsync(db, userId, http.RequestAborted) };
        return Results.Ok(heads);
    }

    // the app sends changes in pushes of about 2 MB, a heavier one alone: room for the heaviest change a push may carry
    private sealed class PushBodyLimit : IRequestSizeLimitMetadata
    {
        public long? MaxRequestBodySize => SyncOpDtoValidator.MaxFieldBytes + (4L * 1024 * 1024);
    }

    private static async Task<IResult> Push(string spaceId, PushRequest request, AppDbContext db, SpaceEventBroadcaster events, SyncUsage usage, HttpContext http)
    {
        var userId = http.GetUserId();
        if (usage.PushRefusal(userId) is { } spent) return spent;
        // a space's birth counts against its creator's spaces: two births at once must not both pass the count
        using var birth = await db.Spaces.AnyAsync(s => s.Id == spaceId, http.RequestAborted)
            ? null
            : await KeyedLock.AcquireAsync("space-birth:" + userId, http.RequestAborted);
        var hands = new PushHands(
            events, usage, http.RequestServices.GetService<Connectors.ConnectorDisconnector>(), http.RequestServices.GetService<Munni.Api.Push.PushNotifier>());
        // #281: concurrent pushes (or a push racing the bank ingest) miss the row read and collide on a PK at save; a retry
        // re-reads what the winner committed and the LWW merge converges; without it the client saw 500s and hit the rate limiter
        var attempt = 0;
        while (true)
        {
            attempt++;
            try
            {
                return await PushOnce(spaceId, request, db, userId, hands);
            }
            catch (DbUpdateException ex) when (attempt < 3 && SyncWriter.IsUniqueViolation(ex))
            {
                db.ChangeTracker.Clear();
            }
        }
    }

    /// <summary>What a push hands on besides the database: who is told, what is counted, what ends with a removed connection.</summary>
    private sealed record PushHands(SpaceEventBroadcaster Events, SyncUsage Usage, Connectors.ConnectorDisconnector? Connectors, Munni.Api.Push.PushNotifier? Notifier);

    private static async Task<IResult> PushOnce(string spaceId, PushRequest request, AppDbContext db, Guid userId, PushHands hands)
    {
        var (events, usage, connectors, _) = hands;
        var space = await db.Spaces.FindAsync(spaceId);
        if (await EventScopes.TakesPushAsync(db, spaceId, space)) return await PushScopeAsync(spaceId, request, db, userId, space, hands);
        var owner = true;
        var born = space is null;
        if (space is null)
        {
            if (await BirthRefusalAsync(db, usage, spaceId, userId) is { } unborn) return unborn;
            // first push creates the space with the pusher as owner (a lost create race lands in the member check on the retry)
            space = new Space { Id = spaceId };
            db.Spaces.Add(space);
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = userId, Role = Social.SpaceRoles.Owner });
        }
        else
        {
            var (refused, isOwner) = await WriterAsync(db, spaceId, userId);
            if (refused is not null) return refused;
            // a feed goes through its own delete, which keeps it for whoever else holds the account
            owner = isOwner && !await Accounts.FeedAccess.IsFeedAsync(db, spaceId);
        }

        var ops = ClientHlc.Admit(SpaceErasure.Admitted(EventScopes.OutsideScopes(request.Ops), spaceId, owner), DateTimeOffset.UtcNow);
        var writer = new SyncWriter(db);
        var (lastSeq, accepted) = await writer.ApplyAsync(space, userId, ops);
        var stored = StoredBytes(db);
        await Accounts.AccountSourceBook.RecordImportsAsync(db, spaceId, userId, ops, DateTimeOffset.UtcNow, CancellationToken.None);
        // #648: a removed photo takes what it held out of the log too
        await ReceiptFilePurge.DropContentAsync(db, spaceId, ops);
        // #615: out of reach in the same save as the delete itself; the rows go right after it
        List<string> erased = await SpaceErasure.DeletedByAsync(db, spaceId, ops) ? [spaceId, .. await SpaceErasure.SealAsync(db, spaceId)] : [];
        await db.SaveChangesAsync();
        usage.NotePush(userId, stored, accepted);
        if (born) usage.NoteSpace(userId);
        foreach (var gone in erased) await SpaceErasure.EraseRowsAsync(db, gone);
        await EndRemovedConnectionsAsync(db, connectors, ops);
        if (accepted > 0) events.Publish(spaceId);
        return Results.Ok(new PushResponse(lastSeq, accepted, request.Ops.Count - accepted));
    }

    /// an event's scope takes from a push what its rules admit; a link to a space the server has not seen yet holds the
    /// whole push back, and nothing of it is kept
    private static async Task<IResult> PushScopeAsync(string scopeId, PushRequest request, AppDbContext db, Guid userId, Space? space, PushHands hands)
    {
        var (events, usage, _, notifier) = hands;
        var ops = ClientHlc.Admit(request.Ops, DateTimeOffset.UtcNow);
        var (opened, refused) = await EventScopes.OpenAsync(db, scopeId, userId, space, ops);
        if (opened is null) return refused!;
        var admission = await EventScopes.AdmitAsync(db, opened.Scope, userId, ops);
        if (admission.SpaceUnborn) return EventScopes.Unborn();
        var (lastSeq, accepted) = await new SyncWriter(db).ApplyAsync(opened.Space, userId, admission.Admitted);
        var stored = StoredBytes(db);
        var sharedWith = await EventScopes.SharedWithAsync(db, scopeId, admission.Admitted);
        var erased = await EventScopes.AfterApplyAsync(db, scopeId, userId, admission.Admitted);
        // what a payment that left the event held goes in the same save as its leaving
        if (!erased) await EventContentPurge.DropAsync(db, opened.Space, admission.Admitted);
        await db.SaveChangesAsync();
        usage.NotePush(userId, stored, accepted);
        if (erased) await SpaceErasure.EraseRowsAsync(db, scopeId);
        if (accepted > 0) events.Publish(scopeId);
        if (!erased && notifier is not null)
        {
            foreach (var spaceId in sharedWith) await notifier.NotifyEventSharedAsync(scopeId, opened.Scope.EventId, spaceId, userId, CancellationToken.None);
        }
        return Results.Ok(new PushResponse(lastSeq, accepted, request.Ops.Count - accepted));
    }

    /// <summary>What the changes a push added to the log weigh: a change already kept adds nothing.</summary>
    private static long StoredBytes(AppDbContext db) =>
        db.ChangeTracker.Entries<SyncOpRow>()
            .Where(e => e.State == Microsoft.EntityFrameworkCore.EntityState.Added)
            .Sum(e => (long)System.Text.Encoding.UTF8.GetByteCount(e.Entity.PayloadJson));

    /// <summary>Whether a push may create the space it names; a space a person creates counts against the spaces they
    /// own, feeds and erased spaces aside.</summary>
    private static async Task<IResult?> BirthRefusalAsync(AppDbContext db, SyncUsage usage, string spaceId, Guid userId)
    {
        // feed ids are deterministic (uuidv5), so guessable from an IBAN: feeds are born only via POST /feeds (security review S1)
        if (Accounts.FeedAccess.IsFeedShaped(spaceId)) return Results.Forbid();
        // #615: a space that was erased is never born again from a device that still held it
        if (await SpaceErasure.IsErasedAsync(db, spaceId)) return SpaceErasure.Gone();
        // #829: a space a restore lost is its owner's to make again, whoever else still holds a copy of it
        if (!await RestoreGenerations.MayMakeAsync(db, spaceId, userId)) return Results.Forbid();
        if (usage.SpaceRefusal(userId) is { } today) return today;
        var owned = await db.SpaceMembers.CountAsync(m =>
            m.UserId == userId && m.Role == Social.SpaceRoles.Owner && !db.FeedSpaces.Any(f => f.Id == m.SpaceId));
        var max = usage.Limits.SpacesTotal;
        return owned >= max ? usage.Never(userId, SyncLimits.CodeSpacesTotal, max, owned) : null;
    }

    private static async Task<(IResult? Refused, bool Owner)> WriterAsync(AppDbContext db, string spaceId, Guid userId)
    {
        var membership = await db.SpaceMembers.FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == userId);
        if (membership is null) return (Results.Forbid(), false);
        if (!Social.SpaceRoles.CanWrite(membership.Role)) return (Social.SpaceRoles.ReadOnly(), false);
        if (!await Accounts.FeedAccess.MayWriteAsync(db, userId, spaceId)) return (Social.SpaceRoles.ReadOnly(), false);
        return (null, Social.SpaceRoles.IsOwner(membership.Role));
    }

    // a removal the relay never heard of (the server was out of reach) arrives as the person's tombstoned connection row
    private static async Task EndRemovedConnectionsAsync(AppDbContext db, Connectors.ConnectorDisconnector? connectors, List<SyncOpDto> ops)
    {
        var removed = ops.Where(o => o.Deleted && o.Entity == ReceiptFeeds.StoreConnEntity).Select(o => o.EntityId).ToList();
        if (connectors is null || removed.Count == 0) return;
        await Connectors.RemovedConnectionSweep.EndRemovedAsync(
            db, removed, async (sessionId, ct) => await connectors.DisconnectSessionAsync(sessionId, ct) is not null, CancellationToken.None);
    }

    private static async Task<IResult> Pull(string spaceId, long since, AppDbContext db, HttpContext http)
    {
        if (await ReadCapAsync(spaceId, db, http.GetUserId()) is not { } cap) return await DeniedAsync(spaceId, db, Results.Forbid());
        var reach = await ReachAsync(spaceId, db, http.GetUserId());

        var space = await db.Spaces.FindAsync(spaceId);
        var (ops, nextSince) = await PageAsync(db, spaceId, since, cap, reach);
        var dtos = ops.Select(o => new SyncOpDto(
            o.OpId, o.SpaceId, o.Entity, o.EntityId,
            JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(o.PayloadJson) ?? new(),
            o.Hlc, o.Deleted)).ToList();
        // archived readers must not chase a cursor beyond their cap
        return Results.Ok(new PullResponse(dtos, Math.Min(space?.LastSeq ?? 0, cap), Math.Min(nextSince, cap), reach?.From));
    }

    // the sizes first (#630): a photo or an invoice is one op, and a page of a thousand of them is no download —
    // so the database hands over no more than the page that is sent. A page whose rows are all before the reader's date
    // is read past: an empty answer tells a device it has reached the head
    private static async Task<(List<SyncOpRow> Ops, long NextSince)> PageAsync(AppDbContext db, string spaceId, long since, long cap, Accounts.FeedReach? reach)
    {
        var from = since;
        while (true)
        {
            var sizes = await PullSizes(db, spaceId, from, cap).ToListAsync();
            var fitting = Fitting(sizes.Select(s => s.Bytes), PullPageChars);
            if (fitting == 0) return ([], from);
            var ops = await db.SyncOps
                .Where(o => o.SpaceId == spaceId && o.Seq > from && o.Seq <= sizes[fitting - 1].Seq)
                .OrderBy(o => o.Seq)
                .ToListAsync();
            if (ops.Count == 0) return ([], from);
            var shown = reach is null ? ops : await Accounts.ReadableFrom.ShownAsync(db, spaceId, ops, reach);
            if (shown.Count > 0) return (shown, ops[^1].Seq);
            from = ops[^1].Seq;
        }
    }

    internal const int PullPageOps = 1000;

    /// <summary>A pull's page ends where a snapshot's does.</summary>
    internal const int PullPageChars = SnapshotPageChars;

    internal sealed record OpSize(long Seq, int Bytes);

    internal static IQueryable<OpSize> PullSizes(AppDbContext db, string spaceId, long since, long cap) =>
        db.SyncOps.AsNoTracking()
            .Where(o => o.SpaceId == spaceId && o.Seq > since && o.Seq <= cap)
            .OrderBy(o => o.Seq)
            .Take(PullPageOps)
            .Select(o => new OpSize(o.Seq, DbText.OctetLength(o.PayloadJson)));

    /// <summary>How many of the first sizes fit a page: at least the first, however large it is.</summary>
    internal static int Fitting(IEnumerable<int> sizes, int limit)
    {
        var count = 0;
        long total = 0;
        foreach (var size in sizes)
        {
            if (count > 0 && total + size > limit) break;
            total += size;
            count++;
        }
        return count;
    }

    internal const int SnapshotPageRows = 2000;

    /// a page also ends once its rows' data passes this size (a picture is tens of thousands of characters),
    /// so one request stays a download a phone finishes within the app's per-request limit
    internal const int SnapshotPageChars = 2_000_000;

    internal static IQueryable<int> SnapshotSizes(IQueryable<EntityRow> rows) => rows.Select(r => DbText.OctetLength(r.DataJson));

    /// <summary>The longest <c>after</c> a page can have named: an entity's name, the colon, an entity id.</summary>
    private const int SnapshotCursorMaximum = 64 + 1 + 128;

    /// ordered by primary key, so the database walks one index from where the page before ended
    internal static IQueryable<EntityRow> SnapshotRowsAfter(AppDbContext db, string spaceId, (string Entity, string EntityId)? last)
    {
        var rows = db.EntityRows.AsNoTracking().Where(r => r.SpaceId == spaceId);
        if (last is var (entity, entityId))
        {
            rows = rows.Where(r => string.Compare(r.Entity, entity) > 0 || (r.Entity == entity && string.Compare(r.EntityId, entityId) > 0));
        }
        return rows.OrderBy(r => r.Entity).ThenBy(r => r.EntityId);
    }

    private static async Task<IResult> Bootstrap(string spaceId, string? after, AppDbContext db, HttpContext http)
    {
        var cap = await ReadCapAsync(spaceId, db, http.GetUserId());
        if (cap is null) return await DeniedAsync(spaceId, db, Results.Forbid());
        // rows as they stand cannot be cut off at the point a capped reader reads up to: that reader is told there is
        // no snapshot for them, and pulls the capped history from its start
        if (cap != long.MaxValue) return Results.NoContent();
        var reach = await ReachAsync(spaceId, db, http.GetUserId());
        // the same where no one way of theirs reads everything the others do: which way reads a row hangs on where it sits in the log
        if (reach is { Mixed: true }) return Results.NoContent();
        var readableFrom = reach?.From;

        (string Entity, string EntityId)? last = null;
        if (!string.IsNullOrEmpty(after))
        {
            var colon = after.IndexOf(':');
            if (colon <= 0 || colon == after.Length - 1 || after.Length > SnapshotCursorMaximum) return Results.BadRequest(new { error = "after is not a page this endpoint named" });
            last = (after[..colon], after[(colon + 1)..]);
        }

        // the head BEFORE the rows: every change up to it is in the rows read after it
        var head = await db.Spaces.Where(s => s.Id == spaceId).Select(s => s.LastSeq).FirstOrDefaultAsync();
        // the sizes first (#630): a feed of invoices was read whole for every page of it that was sent
        var sizes = await SnapshotSizes(SnapshotRowsAfter(db, spaceId, last).Take(SnapshotPageRows + 1)).ToListAsync();
        var fitting = Fitting(sizes.Take(SnapshotPageRows), SnapshotPageChars);
        var rows = fitting == 0 ? [] : await SnapshotRowsAfter(db, spaceId, last).Take(fitting).ToListAsync();

        var page = rows
            .Where(row => !Accounts.ReadableFrom.Hides(readableFrom, row.Entity, row.DataJson))
            .Select(row => new BootstrapRow(
                row.Entity, row.EntityId, row.Deleted,
                JsonSerializer.Deserialize<JsonElement>(row.DataJson),
                JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? new()))
            .ToList();
        // the cursor names the last row READ, so a page whose rows were all held back still leads on
        var next = rows.Count > 0 && fitting < sizes.Count ? $"{rows[^1].Entity}:{rows[^1].EntityId}" : null;
        return Results.Ok(new BootstrapResponse(page, head, next, readableFrom));
    }

    /// #615: an erased space answers 403 space-deleted; a device then drops its copy without a word of "removed"
    private static async Task<IResult> DeniedAsync(string spaceId, AppDbContext db, IResult denied) =>
        await SpaceErasure.IsErasedAsync(db, spaceId) ? SpaceErasure.Gone() : denied;

    /// how far the caller reads a space, the one gate pull and bootstrap share: a member reads their space whole; a
    /// feed's membership grants nothing by itself, its holders and attachments read what FeedAccess says. null: nothing
    private static async Task<long?> ReadCapAsync(string spaceId, AppDbContext db, Guid userId)
    {
        // nothing of a scope is read through a membership of it: its links decide, and a scope has no members
        if (await EventScopes.IsScopeAsync(db, spaceId)) return await EventScopes.RoleAsync(db, userId, spaceId) is null ? null : long.MaxValue;
        var member = await db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == userId);
        if (member && !await Accounts.FeedAccess.IsFeedAsync(db, spaceId)) return long.MaxValue;
        return await Accounts.FeedAccess.ReadCapAsync(db, userId, spaceId);
    }

    // only a feed is read from a date, and only by someone who reaches it through spaces they merely read
    private static async Task<Accounts.FeedReach?> ReachAsync(string spaceId, AppDbContext db, Guid userId) =>
        await Accounts.FeedAccess.IsFeedAsync(db, spaceId) ? await Accounts.ReadableFrom.OfAsync(db, userId, spaceId) : null;

    private static async Task StreamEvents(AppDbContext db, SpaceEventBroadcaster events, HttpContext http)
    {
        var userId = http.GetUserId();
        // membership snapshot at connect; new invites are picked up on reconnect (the 10s poll covers the gap)
        var mySpaces = (await db.SpaceMembers.Where(m => m.UserId == userId).Select(m => m.SpaceId).ToListAsync())
            .Union(await Accounts.FeedAccess.ReachableFeedsAsync(db, userId))
            .Union((await EventScopes.RolesAsync(db, userId)).Keys)
            .ToHashSet();

        http.Response.Headers.ContentType = "text/event-stream";
        http.Response.Headers.CacheControl = "no-cache";
        http.Response.Headers["X-Accel-Buffering"] = "no"; // reverse proxies must not buffer the stream

        var life = System.Diagnostics.Stopwatch.StartNew();
        var lifetime = StreamLifetime(http.RequestServices.GetRequiredService<IConfiguration>());
        var (id, reader) = events.Subscribe();
        try
        {
            // suspended between the door and here: the word that ends a stream went out before this one listened
            if (await db.Users.AsNoTracking().AnyAsync(u => u.Id == userId && u.SuspendedAt != null, http.RequestAborted)) return;
            await http.Response.WriteAsync(": connected\n\n", http.RequestAborted);
            await http.Response.Body.FlushAsync(http.RequestAborted);
            while (!http.RequestAborted.IsCancellationRequested && life.Elapsed < lifetime)
            {
                using var keepalive = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
                var left = lifetime - life.Elapsed;
                keepalive.CancelAfter(left < Keepalive ? left : Keepalive);
                SyncEvent? evt = null;
                try
                {
                    evt = await reader.ReadAsync(keepalive.Token);
                }
                catch (OperationCanceledException) when (!http.RequestAborted.IsCancellationRequested)
                {
                    // no events for a while: the keepalive comment holds proxies open
                }

                if (evt is { UserId: { } ended, Json: null } && ended == userId) return;
                var frame = FrameFor(evt, userId, mySpaces);
                if (frame is null) continue;
                await http.Response.WriteAsync(frame, http.RequestAborted);
                await http.Response.Body.FlushAsync(http.RequestAborted);
            }
        }
        catch (OperationCanceledException)
        {
            // client went away: normal for a long-lived stream
        }
        finally
        {
            events.Unsubscribe(id);
        }
    }

    private static readonly TimeSpan Keepalive = TimeSpan.FromSeconds(25);

    /// <summary>A stream is admitted once, when it opens, and its spaces are a snapshot of that moment. It ends by
    /// itself so a device that was disconnected, a token that ran out or a member who was removed is asked again; the
    /// app comes straight back.</summary>
    internal static TimeSpan StreamLifetime(IConfiguration config) =>
        TimeSpan.FromSeconds(Math.Max(1, config.GetValue("Sync:EventStreamSeconds", 900)));

    internal static string? FrameFor(SyncEvent? evt, Guid userId, HashSet<string> mySpaces)
    {
        if (evt is null) return ": keepalive\n\n";
        if (evt.UserId is { } target) return target == userId && evt.Json is not null ? $"data: {evt.Json}\n\n" : null;
        if (evt.SpaceId is null || !mySpaces.Contains(evt.SpaceId)) return null;
        return $"data: {JsonSerializer.Serialize(new { spaceId = evt.SpaceId })}\n\n";
    }
}
