using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Accounts;

/// <summary>Where each asked session's runs ran (<c>environment</c>, <c>own_machine</c>); absent or null where untold.</summary>
public delegate Task<IReadOnlyDictionary<string, string?>> RunPlaces(IReadOnlyCollection<string> sessionIds, CancellationToken ct);

/// counts only, so the log line names no person, feed or account
public sealed record AccountSourceCensus(int Recorded, IReadOnlyDictionary<string, int> ByKindAndProof, int SharedFeeds, int Untold);

/// the holders the feeds already had get their sources once per database: a connection's account reference first, a
/// statement import's rows next, then the connection stamped on the account row, else legacy. Writes AccountSources only
public static class AccountSourceFold
{
    public const string SettingKey = "fold:account-sources:2026-12-10";

    private const string AccountEntity = "account";

    public static async Task<AccountSourceCensus?> RunOnceAsync(AppDbContext db, RunPlaces? places, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return null;
        var census = await FoldAsync(db, places, logger, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{census.Recorded} sources at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "account sources: {Recorded} recorded by the fold; by kind and proof {Counts}; {Shared} feed(s) held by more than one person; {Untold} connection source(s) whose machine could not be told",
                census.Recorded, string.Join(", ", census.ByKindAndProof.Select(c => $"{c.Key}={c.Value}")), census.SharedFeeds, census.Untold);
        }
        return census;
    }

    public static async Task<AccountSourceCensus> FoldAsync(AppDbContext db, RunPlaces? places, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        var context = await FoldContext.LoadAsync(db, ct);
        await context.AskPlacesAsync(places, logger, ct);

        var refs = await db.ConnectorAccountRefs.AsNoTracking()
            .Where(a => !a.Excluded && context.FeedIds.Contains(a.FeedSpaceId))
            .ToListAsync(ct);
        var found = FromReferences(context, refs);
        found.AddRange(await FromImportsAsync(db, context, ct));
        var told = found.Select(s => (s.FeedSpaceId, s.UserId)).ToHashSet();
        found.AddRange(await FromAccountRowsAsync(db, context, told, ct));

        var recorded = await RecordAsync(db, found, ct);
        return await CensusAsync(db, recorded, context.Holders.Count(h => h.Value.Count > 1), ct);
    }

    private static List<AccountSource> FromReferences(FoldContext context, List<ConnectorAccountRef> refs) =>
        refs
            .Where(r => context.Holds(r.FeedSpaceId, r.UserId))
            .Select(r => Stamped(
                AccountSourceBook.New(r.FeedSpaceId, r.AccountEntityId, r.UserId, r.Provider, r.ConnectionId,
                    AccountSourceBook.Classify(r.Provider, r.ConnectionId is { } connection ? context.PlaceOf(r.UserId, connection) : null)),
                r.SeenAt))
            .ToList();

    // a server-written import (the watch folder) is the feed owner's
    private static async Task<List<AccountSource>> FromImportsAsync(AppDbContext db, FoldContext context, CancellationToken ct)
    {
        var ops = await db.SyncOps.AsNoTracking()
            .Where(o => context.FeedIds.Contains(o.SpaceId) && !o.Deleted
                        && ((o.Entity == AccountEntity && o.PayloadJson.Contains(AccountSourceBook.FileProvider))
                            || (o.Entity == "transaction" && o.PayloadJson.Contains("importBatchId"))))
            .Select(o => new { o.SpaceId, o.UserId, o.Entity, o.EntityId, o.PayloadJson, o.ReceivedAt })
            .ToListAsync(ct);
        var found = new List<AccountSource>();
        foreach (var op in ops)
        {
            var fields = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(op.PayloadJson) ?? [];
            var account = AccountSourceBook.ImportedAccount(op.Entity, op.EntityId, fields);
            var user = op.UserId ?? context.OwnerOf(op.SpaceId);
            if (account is null || user is not { } holder || !context.Holds(op.SpaceId, holder)) continue;
            found.Add(Stamped(
                AccountSourceBook.New(op.SpaceId, account, holder, AccountSourceBook.FileProvider, null, (SourceKinds.File, SourceProofs.Asserted)),
                op.ReceivedAt));
        }
        return found;
    }

    private static async Task<List<AccountSource>> FromAccountRowsAsync(
        AppDbContext db, FoldContext context, HashSet<(string FeedSpaceId, Guid UserId)> told, CancellationToken ct)
    {
        var rows = await db.EntityRows.AsNoTracking()
            .Where(r => context.FeedIds.Contains(r.SpaceId) && r.Entity == AccountEntity && !r.Deleted)
            .Select(r => new { r.SpaceId, r.EntityId, r.DataJson })
            .ToListAsync(ct);
        var held = rows
            .SelectMany(r => context.HoldersOf(r.SpaceId)
                .Where(holder => !told.Contains((r.SpaceId, holder)))
                .Select(holder => new HeldRow(r.SpaceId, r.EntityId, holder, RowStamp.Of(r.DataJson))))
            .ToList();
        if (held.Count == 0) return [];

        var listed = await ListedConnectionsAsync(db, context, held.Select(h => h.Stamp.ConnectionId).OfType<string>().Distinct().ToList(), ct);
        return held
            .Select(h => FromStamp(context, listed, h)
                         ?? AccountSourceBook.New(h.FeedSpaceId, h.AccountEntityId, h.Holder, AccountSourceBook.UnknownProvider, null,
                             (SourceKinds.Legacy, SourceProofs.Asserted)))
            .ToList();
    }

    // the stamp names the connection that last fetched the row: it is the holder's when they hold its binding or list it
    // among their connections; with no binding left it feeds nothing, retired as a forgotten connection's source is
    private static AccountSource? FromStamp(FoldContext context, HashSet<(Guid, string)> listed, HeldRow held)
    {
        if (held.Stamp is not { Provider: { } provider, ConnectionId: { } connection } stamp) return null;
        var bound = context.HasSession(held.Holder, connection);
        if (!bound && !listed.Contains((held.Holder, connection))) return null;

        var place = bound ? context.PlaceOf(held.Holder, connection) : null;
        var source = Stamped(
            AccountSourceBook.New(held.FeedSpaceId, held.AccountEntityId, held.Holder, provider, connection, AccountSourceBook.Classify(provider, place)),
            stamp.LastSyncedAt);
        if (!bound)
        {
            source.Role = SourceRoles.Retired;
            source.CountsUntil = stamp.LastSyncedAt is { } synced ? DateOnly.FromDateTime(synced.UtcDateTime) : null;
        }
        return source;
    }

    /// <summary>The (owner, connection) pairs a person's own connection list names, removed ones included.</summary>
    private static async Task<HashSet<(Guid, string)>> ListedConnectionsAsync(AppDbContext db, FoldContext context, List<string> connectionIds, CancellationToken ct)
    {
        if (connectionIds.Count == 0) return [];
        var listed = await db.EntityRows.AsNoTracking()
            .Where(r => r.Entity == ReceiptFeeds.StoreConnEntity && connectionIds.Contains(r.EntityId))
            .Select(r => new { r.SpaceId, r.EntityId })
            .ToListAsync(ct);
        return listed
            .Where(r => context.OwnerOf(r.SpaceId) is not null)
            .Select(r => (context.OwnerOf(r.SpaceId)!.Value, r.EntityId))
            .ToHashSet();
    }

    private static async Task<int> RecordAsync(AppDbContext db, List<AccountSource> found, CancellationToken ct)
    {
        var existing = await db.AccountSources.ToListAsync(ct);
        var known = existing.Select(KeyOf).ToHashSet();
        var fresh = found.GroupBy(KeyOf).Select(Merged).Where(s => !known.Contains(KeyOf(s))).ToList();
        if (fresh.Count == 0) return 0;

        db.AccountSources.AddRange(fresh);
        var byAccount = existing.ToLookup(s => (s.FeedSpaceId, s.AccountEntityId));
        foreach (var account in fresh.GroupBy(s => (s.FeedSpaceId, s.AccountEntityId)))
        {
            AccountSourceBook.Settle([.. byAccount[account.Key], .. account]);
        }
        await db.SaveChangesAsync(ct);
        return fresh.Count;
    }

    // several references of one connection to one account are one source: the strongest, fed last, proven first
    private static AccountSource Merged(IGrouping<(string, string, Guid, string, string?), AccountSource> same)
    {
        var kept = same
            .OrderBy(s => s.Role == SourceRoles.Retired)
            .ThenByDescending(s => AccountSourceBook.Rank(s.Kind))
            .First();
        kept.LastFetchAt = same.Max(s => s.LastFetchAt);
        if (kept.Proof == SourceProofs.Verified) kept.ProvenAt = same.Min(s => s.ProvenAt);
        return kept;
    }

    private static async Task<AccountSourceCensus> CensusAsync(AppDbContext db, int recorded, int sharedFeeds, CancellationToken ct)
    {
        var counts = await db.AccountSources.AsNoTracking()
            .GroupBy(s => new { s.Kind, s.Proof })
            .Select(g => new { g.Key.Kind, g.Key.Proof, Count = g.Count() })
            .ToListAsync(ct);
        var untold = await db.AccountSources.CountAsync(s => s.Kind == SourceKinds.Legacy && s.ConnectionId != null, ct);
        var byKind = counts
            .OrderBy(c => c.Kind, StringComparer.Ordinal)
            .ThenBy(c => c.Proof, StringComparer.Ordinal)
            .ToDictionary(c => $"{c.Kind}/{c.Proof}", c => c.Count, StringComparer.Ordinal);
        return new AccountSourceCensus(recorded, byKind, sharedFeeds, untold);
    }

    private static AccountSource Stamped(AccountSource source, DateTimeOffset? at)
    {
        source.LastFetchAt = at;
        if (source.Proof == SourceProofs.Verified) source.ProvenAt = at;
        return source;
    }

    private static (string, string, Guid, string, string?) KeyOf(AccountSource s) =>
        (s.FeedSpaceId, s.AccountEntityId, s.UserId, s.Provider, s.ConnectionId);

    private sealed record HeldRow(string FeedSpaceId, string AccountEntityId, Guid Holder, RowStamp Stamp);

    private sealed record RowStamp(string? Provider, string? ConnectionId, DateTimeOffset? LastSyncedAt)
    {
        public static RowStamp Of(string dataJson)
        {
            using var data = JsonDocument.Parse(dataJson);
            var root = data.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return new RowStamp(null, null, null);
            var synced = Text(root, "lastSyncedAt") is { } at
                         && DateTimeOffset.TryParse(at, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var moment)
                ? moment
                : (DateTimeOffset?)null;
            return new RowStamp(Text(root, "provider"), Text(root, "connectionId"), synced);
        }

        private static string? Text(JsonElement root, string name) =>
            root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
    }

    private sealed class FoldContext
    {
        private Dictionary<string, Guid> _owners = [];
        private Dictionary<(Guid, string), (string Id, string Provider)> _sessions = [];
        private IReadOnlyDictionary<string, string?> _places = new Dictionary<string, string?>(StringComparer.Ordinal);

        /// <summary>The bank-account feeds, each with every person who holds it.</summary>
        public Dictionary<string, HashSet<Guid>> Holders { get; private set; } = [];

        public List<string> FeedIds { get; private set; } = [];

        public static async Task<FoldContext> LoadAsync(AppDbContext db, CancellationToken ct)
        {
            var feeds = await db.FeedSpaces.AsNoTracking().Select(f => new { f.Id, f.OwnerUserId, f.AccountRef }).ToListAsync(ct);
            var holders = feeds
                .Where(f => AccountSourceBook.IsAccountFeed(f.AccountRef))
                .ToDictionary(f => f.Id, f => new HashSet<Guid> { f.OwnerUserId }, StringComparer.Ordinal);
            foreach (var owner in await db.FeedOwners.AsNoTracking().ToListAsync(ct))
            {
                if (holders.TryGetValue(owner.FeedSpaceId, out var held)) held.Add(owner.UserId);
            }
            var sessions = await db.ConnectorSessions.AsNoTracking().Select(s => new { s.Id, s.UserId, s.Provider, s.ConnectionId }).ToListAsync(ct);
            return new FoldContext
            {
                _owners = feeds.ToDictionary(f => f.Id, f => f.OwnerUserId, StringComparer.Ordinal),
                _sessions = sessions.GroupBy(s => (s.UserId, s.ConnectionId)).ToDictionary(g => g.Key, g => (g.First().Id, g.First().Provider)),
                Holders = holders,
                FeedIds = [.. holders.Keys],
            };
        }

        // an aggregator's consent is proof enough, so only the other parties' sessions are asked about
        public async Task AskPlacesAsync(RunPlaces? places, ILogger logger, CancellationToken ct)
        {
            var asked = _sessions.Values
                .Where(s => !ConnectorIngest.OpenBankingProviders.Contains(s.Provider))
                .Select(s => s.Id)
                .Distinct(StringComparer.Ordinal)
                .ToList();
            if (places is null || asked.Count == 0) return;
            try
            {
                _places = await places(asked, ct);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                // a later fetch tells the place and lifts the source out of legacy
                logger.LogWarning(ex, "account sources: the control plane could not place {Count} session(s); their sources are recorded as legacy", asked.Count);
            }
        }

        public bool Holds(string feedSpaceId, Guid userId) => Holders.TryGetValue(feedSpaceId, out var held) && held.Contains(userId);

        public IEnumerable<Guid> HoldersOf(string feedSpaceId) => Holders.TryGetValue(feedSpaceId, out var held) ? held : [];

        public Guid? OwnerOf(string feedSpaceId) => _owners.TryGetValue(feedSpaceId, out var owner) ? owner : null;

        public bool HasSession(Guid userId, string connectionId) => _sessions.ContainsKey((userId, connectionId));

        public string? PlaceOf(Guid userId, string connectionId) =>
            _sessions.TryGetValue((userId, connectionId), out var session) ? _places.GetValueOrDefault(session.Id) : null;
    }
}
