using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Accounts;

/// keeps AccountSources: which source each holder brought to an account and who vouches for it. Callers save
public static class AccountSourceBook
{
    public const string FileProvider = "camt053";

    public const string UnknownProvider = "unknown";

    /// <summary>A fetch's place as the control plane tells it: its own machines, or one the person enrolled.</summary>
    public const string RanOnEnvironment = "environment";

    public const string RanOnOwnMachine = "own_machine";

    /// <summary>
    /// How far before the old primary's last fetch a new primary's rows count: a card payment is booked up to two weeks
    /// after its day, and the app pairs the two sources' rows of those days by the one matcher.
    /// </summary>
    public const int OverlapDays = 14;

    private const string AccountEntity = "account";
    private const string TransactionEntity = "transaction";
    private const string DayFormat = "yyyy-MM-dd";

    public sealed record Fetch(string FeedSpaceId, string AccountEntityId, Guid UserId, string Provider, string? ConnectionId, string? RanOn);

    /// <summary>The source a fetch is, and every source of its account as it stands after the fetch.</summary>
    public sealed record Recorded(AccountSource Mine, IReadOnlyList<AccountSource> Sources);

    private sealed record Key(string FeedSpaceId, string AccountEntityId, Guid UserId, string Provider, string? ConnectionId);

    /// <summary>A connection as the relay binds it: whose, which party, which connection.</summary>
    public sealed record ConnectionKey(Guid UserId, string Provider, string ConnectionId);

    /// <summary>
    /// Which connections have a session at all, and which of those can still fetch. A source no session speaks for is
    /// judged only when another source of the same account has one: without any, nothing is known and all may lead.
    /// </summary>
    public sealed record Health(IReadOnlySet<ConnectionKey> Bound, IReadOnlySet<ConnectionKey> Able)
    {
        public static Health Unknown { get; } = new(new HashSet<ConnectionKey>(), new HashSet<ConnectionKey>());

        public bool Knows(IEnumerable<AccountSource> sources) => sources.Any(s => KeyOfConnection(s) is { } key && Bound.Contains(key));

        public bool CanFetch(AccountSource source) => KeyOfConnection(source) is { } key && Able.Contains(key);

        private static ConnectionKey? KeyOfConnection(AccountSource source) =>
            source.ConnectionId is { } connection ? new ConnectionKey(source.UserId, source.Provider, connection) : null;
    }

    /// <summary>Session states after which a connection fetches nothing until its person signs in again.</summary>
    private static readonly HashSet<string> EndedStates = new(StringComparer.Ordinal) { "needs_reauth", "blocked", "failed", "expired", "disabled" };

    // the place is the control plane's word from the machine's enrolment, never the class an agent declares
    public static (string Kind, string Proof) Classify(string provider, string? ranOn)
    {
        if (ConnectorIngest.OpenBankingProviders.Contains(provider)) return (SourceKinds.Aggregator, SourceProofs.Verified);
        return ranOn switch
        {
            RanOnEnvironment => (SourceKinds.MunniAgent, SourceProofs.Verified),
            RanOnOwnMachine => (SourceKinds.OwnAgent, SourceProofs.Asserted),
            _ => (SourceKinds.Legacy, SourceProofs.Asserted),
        };
    }

    // a receipt feed or the registry holds no bank account
    public static bool IsAccountFeed(string accountRef)
    {
        var reference = ImportIds.Normalize(accountRef);
        return reference is not (ImportIds.ConnectionsFeedRef or ImportIds.ScansFeedRef or ConnectorIngest.RegistryFeedRef)
               && !reference.StartsWith(ImportIds.Normalize(ImportIds.ReceiptFeedRef(string.Empty)), StringComparison.Ordinal);
    }

    public static async Task<Recorded> RecordFetchAsync(AppDbContext db, Fetch fetch, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(fetch);
        var (kind, proof) = Classify(fetch.Provider, fetch.RanOn);
        var sources = await AccountSourcesAsync(db, fetch.FeedSpaceId, fetch.AccountEntityId, ct);
        var mine = sources.Find(s => s.UserId == fetch.UserId && s.Provider == fetch.Provider && s.ConnectionId == fetch.ConnectionId);
        var arriving = mine is null || mine.Role == SourceRoles.Retired;
        if (mine is null)
        {
            mine = New(new Key(fetch.FeedSpaceId, fetch.AccountEntityId, fetch.UserId, fetch.Provider, fetch.ConnectionId), kind, proof);
            db.AccountSources.Add(mine);
            sources.Add(mine);
        }
        else if (Rank(kind) > Rank(mine.Kind))
        {
            // one run on this environment's machines proved the sign-in; a later run elsewhere does not unprove it
            mine.Kind = kind;
            mine.Proof = proof;
        }
        Revive(mine, SourceRoles.Standby);
        if (mine.Proof == SourceProofs.Verified) mine.ProvenAt ??= now;
        mine.LastFetchAt = now;
        var lead = sources.Find(s => s.Role == SourceRoles.Primary);
        Settle(sources, new Settling(now, await HealthAsync(db, sources, ct), Arriving: arriving ? mine : null));
        await HandOverReservedAsync(db, lead, ct);
        return new Recorded(mine, sources);
    }

    public static Task RecordFileAsync(AppDbContext db, string feedSpaceId, string accountEntityId, Guid userId, DateTimeOffset now, CancellationToken ct) =>
        RecordFileAsync(db, feedSpaceId, accountEntityId, userId, now, null, ct);

    // a file beside a live source brought the account's older history: its rows count up to its newest one and the live
    // source's from its own first, so the record never reads the two as telling the same days
    private static async Task RecordFileAsync(
        AppDbContext db, string feedSpaceId, string accountEntityId, Guid userId, DateTimeOffset now, DateOnly? newestRow, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var sources = await AccountSourcesAsync(db, feedSpaceId, accountEntityId, ct);
        var mine = sources.Find(s => s.UserId == userId && s.Provider == FileProvider && s.ConnectionId == null);
        if (mine is null)
        {
            mine = New(new Key(feedSpaceId, accountEntityId, userId, FileProvider, null), SourceKinds.File, SourceProofs.Asserted);
            db.AccountSources.Add(mine);
            sources.Add(mine);
        }
        Revive(mine, SourceRoles.History);
        mine.LastFetchAt = now;
        Settle(sources);
        if (newestRow is { } day && sources.Exists(s => s.Role is SourceRoles.Primary or SourceRoles.Standby))
        {
            mine.CountsUntil = mine.CountsUntil is { } known && known > day ? known : day;
        }
    }

    // a device's push into a bank feed that carries a statement import's rows
    public static async Task RecordImportsAsync(
        AppDbContext db, string spaceId, Guid userId, IReadOnlyCollection<SyncOpDto> ops, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(ops);
        if (!FeedAccess.IsFeedShaped(spaceId) || !ops.Any(o => o.Entity is AccountEntity or TransactionEntity)) return;
        var feed = await db.FeedSpaces.FindAsync([spaceId], ct);
        if (feed is null || !IsAccountFeed(feed.AccountRef)) return;

        var importAccountId = ImportIds.ImportAccountId(feed.AccountRef);
        var landed = ops.Where(o => !o.Deleted).ToList();
        var accounts = landed
            .Select(o => IsImportStamp(o, importAccountId) ? importAccountId : ImportedAccount(o.Entity, o.EntityId, o.Fields))
            .OfType<string>()
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var newest = NewestImportedDays(landed);
        foreach (var account in accounts)
        {
            await RecordFileAsync(db, spaceId, account, userId, now, newest.TryGetValue(account, out var day) ? day : null, ct);
        }
    }

    // only an import stamps the row: a rename or a merge by another holder brings no file
    private static bool IsImportStamp(SyncOpDto op, string importAccountId) =>
        op.Entity == AccountEntity && op.EntityId == importAccountId && op.Fields.ContainsKey("lastSyncedAt");

    /// <summary>The newest day an import's rows in the ops reach, per account they land in.</summary>
    internal static Dictionary<string, DateOnly> NewestImportedDays(IEnumerable<SyncOpDto> ops)
    {
        var newest = new Dictionary<string, DateOnly>(StringComparer.Ordinal);
        foreach (var fields in ops.Where(o => o.Entity == TransactionEntity && o.Fields.ContainsKey("importBatchId")).Select(o => o.Fields))
        {
            if (Text(fields, "accountId") is not { } account
                || !DateOnly.TryParseExact(Text(fields, "date"), DayFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
            {
                continue;
            }
            if (!newest.TryGetValue(account, out var known) || day > known) newest[account] = day;
        }
        return newest;
    }

    /// <summary>The account an import's op writes to, or null for an op that is not an import's.</summary>
    internal static string? ImportedAccount(string entity, string entityId, IReadOnlyDictionary<string, JsonElement> fields) => entity switch
    {
        AccountEntity when Text(fields, "source") == FileProvider => entityId,
        TransactionEntity when fields.ContainsKey("importBatchId") => Text(fields, "accountId"),
        _ => null,
    };

    // a source another live reference of the same connection still feeds is not leaving
    public static async Task RetireAsync(AppDbContext db, IReadOnlyCollection<ConnectorAccountRef> leaving, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(leaving);
        if (leaving.Count == 0) return;
        var leavingIds = leaving.Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
        var users = leaving.Select(r => r.UserId).Distinct().ToList();
        var feeds = leaving.Select(r => r.FeedSpaceId).Distinct().ToList();
        var staying = (await db.ConnectorAccountRefs
                .Where(a => users.Contains(a.UserId) && feeds.Contains(a.FeedSpaceId) && !a.Excluded)
                .ToListAsync(ct))
            .Where(a => !leavingIds.Contains(a.Id))
            .Select(KeyOf)
            .ToHashSet();

        foreach (var account in leaving.GroupBy(r => (r.FeedSpaceId, r.AccountEntityId)))
        {
            var gone = account.Select(KeyOf).Where(k => !staying.Contains(k)).ToHashSet();
            var sources = await AccountSourcesAsync(db, account.Key.FeedSpaceId, account.Key.AccountEntityId, ct);
            if (await RetireAsync(db, sources, s => gone.Contains(KeyOf(s)), now, ct))
            {
                await AccountSourceView.WriteAsync(db, account.Key.FeedSpaceId, account.Key.AccountEntityId, sources, ct);
            }
        }
    }

    /// <summary>The holder left the feed: every source they brought to it is retired.</summary>
    public static async Task RetireHolderAsync(AppDbContext db, string feedSpaceId, Guid userId, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var sources = await db.AccountSources.Where(s => s.FeedSpaceId == feedSpaceId).ToListAsync(ct);
        foreach (var account in sources.GroupBy(s => s.AccountEntityId))
        {
            List<AccountSource> listed = [.. account];
            if (await RetireAsync(db, listed, s => s.UserId == userId, now, ct))
            {
                await AccountSourceView.WriteAsync(db, feedSpaceId, account.Key, listed, ct);
            }
        }
    }

    /// <summary>The feed itself is erased: nothing is left for a source to have fed.</summary>
    public static async Task ForgetFeedAsync(AppDbContext db, string feedSpaceId, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        db.AccountSources.RemoveRange(await db.AccountSources.Where(s => s.FeedSpaceId == feedSpaceId).ToListAsync(ct));
    }

    /// <summary>The person's own account is deleted: the sources they brought go with them.</summary>
    public static async Task ForgetHolderAsync(AppDbContext db, Guid userId, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        db.AccountSources.RemoveRange(await db.AccountSources.Where(s => s.UserId == userId).ToListAsync(ct));
    }

    public enum Choice
    {
        Chosen,
        AlreadyPrimary,
        Unknown,
        NotLive,
        Unverified,
    }

    /// <summary>A holder makes a standby the primary by hand; a source that cannot fetch, or one nobody verified beside a
    /// verified one that can, is refused, since the next fetch would hand the lead straight back.</summary>
    public static async Task<(Choice Choice, IReadOnlyList<AccountSource> Sources)> ChooseAsync(
        AppDbContext db, string feedSpaceId, string accountEntityId, Guid sourceId, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var sources = await AccountSourcesAsync(db, feedSpaceId, accountEntityId, ct);
        var chosen = sources.Find(s => s.Id == sourceId);
        if (chosen is null || chosen.Role is not (SourceRoles.Primary or SourceRoles.Standby)) return (Choice.Unknown, sources);
        if (chosen.Role == SourceRoles.Primary) return (Choice.AlreadyPrimary, sources);
        var health = await HealthAsync(db, sources, ct);
        var able = AbleOf(Live(sources), health);
        if (!able.Contains(chosen)) return (Choice.NotLive, sources);
        if (chosen.Proof == SourceProofs.Asserted && able.Exists(s => s.Proof == SourceProofs.Verified)) return (Choice.Unverified, sources);

        var primary = sources.Find(s => s.Role == SourceRoles.Primary);
        if (primary is null) Lead(chosen, SwitchReasons.Chosen, now);
        else Switch(primary, chosen, SwitchReasons.Chosen, now);
        foreach (var source in Live(sources)) source.Role = ReferenceEquals(source, chosen) ? SourceRoles.Primary : SourceRoles.Standby;
        await HandOverReservedAsync(db, primary, ct);
        return (Choice.Chosen, sources);
    }

    /// <summary>
    /// Every account whose primary can no longer fetch while a standby can: the strongest such standby takes over from
    /// the day the old one stopped. Answers the accounts that switched, their views written.
    /// </summary>
    public static async Task<IReadOnlyList<(string FeedSpaceId, string AccountEntityId)>> TakeOverAsync(AppDbContext db, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var health = await HealthAsync(db, null, ct);
        var stuck = (await db.AccountSources.Where(s => s.Role == SourceRoles.Primary && s.ConnectionId != null).ToListAsync(ct))
            .Where(p => !health.CanFetch(p))
            .ToList();
        if (stuck.Count == 0) return [];
        var ready = (await db.AccountSources.Where(s => s.Role == SourceRoles.Standby && s.ConnectionId != null).ToListAsync(ct))
            .Where(health.CanFetch)
            .Select(s => (s.FeedSpaceId, s.AccountEntityId))
            .ToHashSet();
        var switched = new List<(string, string)>();
        foreach (var primary in stuck.Where(p => ready.Contains((p.FeedSpaceId, p.AccountEntityId))))
        {
            var sources = await AccountSourcesAsync(db, primary.FeedSpaceId, primary.AccountEntityId, ct);
            Settle(sources, new Settling(now, health));
            if (primary.Role == SourceRoles.Primary) continue;
            await HandOverReservedAsync(db, primary, ct);
            await AccountSourceView.WriteAsync(db, primary.FeedSpaceId, primary.AccountEntityId, sources, ct);
            switched.Add((primary.FeedSpaceId, primary.AccountEntityId));
        }
        return switched;
    }

    /// <summary>The sources a connection's fetch writes through, by feed and account: what its rows count for.</summary>
    public static async Task<Dictionary<(string FeedSpaceId, string AccountEntityId, string ConnectionId), AccountSource>> OfConnectionsAsync(
        AppDbContext db, Guid userId, string provider, IReadOnlyCollection<string> connectionIds, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var rows = await db.AccountSources
            .Where(s => s.UserId == userId && s.Provider == provider && s.ConnectionId != null && connectionIds.Contains(s.ConnectionId))
            .ToListAsync(ct);
        var added = db.AccountSources.Local.Where(s =>
            s.UserId == userId && s.Provider == provider && s.ConnectionId != null && connectionIds.Contains(s.ConnectionId)
            && db.Entry(s).State == Microsoft.EntityFrameworkCore.EntityState.Added);
        return rows.Concat(added.Except(rows)).ToDictionary(s => (s.FeedSpaceId, s.AccountEntityId, s.ConnectionId!));
    }

    /// <summary>A row of the source counts for its account: the primary's, from the day its turn began.</summary>
    public static bool Counts(AccountSource? source, string bookedAt)
    {
        if (source is null) return true;
        if (source.Role != SourceRoles.Primary) return false;
        return source.CountsFrom is not { } from
               || !DateOnly.TryParseExact(bookedAt, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var day)
               || day >= from;
    }

    /// <summary>A connection that only waits beside others: it has sources, none of them the primary.</summary>
    public static async Task<bool> StandsByOnlyAsync(AppDbContext db, Guid userId, string provider, string connectionId, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var roles = await db.AccountSources
            .Where(s => s.UserId == userId && s.Provider == provider && s.ConnectionId == connectionId && s.Role != SourceRoles.Retired)
            .Select(s => s.Role)
            .ToListAsync(ct);
        return roles.Count > 0 && !roles.Contains(SourceRoles.Primary);
    }

    /// <summary>What one settling knows: when, which connections can fetch, and the source that just arrived or left.</summary>
    internal sealed record Settling(DateTimeOffset? Now = null, Health? Health = null, AccountSource? Arriving = null, AccountSource? Leaving = null);

    // a file and a source that feeds nothing any more are history; the lead goes to the strongest source that can fetch,
    // and only moves when the primary cannot fetch, leaves, is asserted beside a verified one, or a stronger kind arrives
    // where nobody chose the lead by hand
    internal static void Settle(IReadOnlyCollection<AccountSource> sources, Settling? settling = null)
    {
        settling ??= new Settling();
        foreach (var source in sources.Where(s => s.Role != SourceRoles.Retired && !IsLive(s))) source.Role = SourceRoles.History;
        var live = Live(sources);
        if (live.Count == 0) return;

        var primary = live.Find(s => s.Role == SourceRoles.Primary);
        var (next, reason) = NextPrimary(live, AbleOf(live, settling.Health), primary, settling.Arriving);
        var before = primary ?? settling.Leaving;
        if (!ReferenceEquals(next, primary) && before is not null && settling.Now is { } now) Switch(before, next, reason, now);
        foreach (var source in live) source.Role = ReferenceEquals(source, next) ? SourceRoles.Primary : SourceRoles.Standby;
    }

    private static (AccountSource Next, string Reason) NextPrimary(List<AccountSource> live, List<AccountSource> able, AccountSource? primary, AccountSource? arriving)
    {
        var best = Strongest(able) ?? Strongest(live)!;
        if (primary is null) return (best, SwitchReasons.Removed);
        if (!able.Contains(primary) && able.Count > 0) return (best, SwitchReasons.Ended);
        if (primary.Proof == SourceProofs.Asserted && best.Proof == SourceProofs.Verified) return (best, SwitchReasons.Stronger);
        var stronger = arriving is not null && able.Contains(arriving) && arriving.Proof == SourceProofs.Verified
                       && Rank(arriving.Kind) > Rank(primary.Kind) && primary.PrimaryBecause != SwitchReasons.Chosen;
        return stronger ? (arriving!, SwitchReasons.Stronger) : (primary, string.Empty);
    }

    private static AccountSource? Strongest(IEnumerable<AccountSource> sources) => sources
        .OrderByDescending(s => Rank(s.Kind))
        .ThenBy(s => s.ProvenAt ?? DateTimeOffset.MaxValue)
        .ThenBy(s => s.LastFetchAt ?? DateTimeOffset.MaxValue)
        .ThenBy(s => s.Id)
        .FirstOrDefault();

    private static List<AccountSource> Live(IEnumerable<AccountSource> sources) =>
        [.. sources.Where(s => s.Role != SourceRoles.Retired && IsLive(s))];

    private static List<AccountSource> AbleOf(List<AccountSource> live, Health? health) =>
        health is null || !health.Knows(live) ? live : [.. live.Where(health.CanFetch)];

    // the new primary's rows count from a little before the old one's last fetch, so a payment booked late is not lost
    private static void Switch(AccountSource from, AccountSource to, string reason, DateTimeOffset now)
    {
        var day = DateOnly.FromDateTime(now.UtcDateTime);
        var seen = from.LastFetchAt is { } at ? DateOnly.FromDateTime(at.UtcDateTime) : day;
        Lead(to, reason, now);
        to.CountsFrom = (seen < day ? seen : day).AddDays(-OverlapDays);
        to.TookOverFrom = from.Id;
        if (from.Role != SourceRoles.Retired) from.CountsUntil = day;
    }

    // whole seconds in UTC: the moment names the switch to every device, and must read the same after the database kept it
    private static void Lead(AccountSource source, string reason, DateTimeOffset now)
    {
        var utc = now.ToUniversalTime();
        source.CountsUntil = null;
        source.PrimarySince = new DateTimeOffset(utc.Ticks - (utc.Ticks % TimeSpan.TicksPerSecond), TimeSpan.Zero);
        source.PrimaryBecause = reason;
    }

    /// <summary>Aggregator over this environment's machines over the person's own machine over an untold run over a file.</summary>
    internal static int Rank(string kind) => kind switch
    {
        SourceKinds.Aggregator => 4,
        SourceKinds.MunniAgent => 3,
        SourceKinds.OwnAgent => 2,
        SourceKinds.Legacy => 1,
        _ => 0,
    };

    internal static AccountSource New(string feedSpaceId, string accountEntityId, Guid userId, string provider, string? connectionId, (string Kind, string Proof) proof) =>
        New(new Key(feedSpaceId, accountEntityId, userId, provider, connectionId), proof.Kind, proof.Proof);

    private static AccountSource New(Key key, string kind, string proof) => new()
    {
        Id = Guid.NewGuid(),
        FeedSpaceId = key.FeedSpaceId,
        AccountEntityId = key.AccountEntityId,
        UserId = key.UserId,
        Provider = key.Provider,
        ConnectionId = key.ConnectionId,
        Kind = kind,
        Proof = proof,
        Role = SourceRoles.Standby,
    };

    private static bool IsLive(AccountSource source) => source.Kind != SourceKinds.File && source.ConnectionId is not null;

    private static void Revive(AccountSource source, string role)
    {
        if (source.Role != SourceRoles.Retired) return;
        source.Role = role;
        source.CountsUntil = null;
    }

    private static async Task<bool> RetireAsync(AppDbContext db, List<AccountSource> sources, Func<AccountSource, bool> leaving, DateTimeOffset now, CancellationToken ct)
    {
        var retired = sources.Where(s => s.Role != SourceRoles.Retired && leaving(s)).ToList();
        if (retired.Count == 0) return false;
        var wasPrimary = retired.Find(s => s.Role == SourceRoles.Primary);
        foreach (var source in retired)
        {
            source.Role = SourceRoles.Retired;
            source.CountsUntil = DateOnly.FromDateTime(now.UtcDateTime);
        }
        Settle(sources, new Settling(now, await HealthAsync(db, sources, ct), Leaving: wasPrimary));
        return true;
    }

    // a reserved row is settled only by the connection that tracks it: the old lead fetches no more, so the account's
    // other references take its reserved rows over, and the new lead's next complete pass settles them (§15)
    private static async Task HandOverReservedAsync(AppDbContext db, AccountSource? before, CancellationToken ct)
    {
        if (before is not { Role: not SourceRoles.Primary, ConnectionId: { } connection }) return;
        var refs = await db.ConnectorAccountRefs
            .Where(a => a.UserId == before.UserId && a.Provider == before.Provider && a.ConnectionId == connection
                        && a.FeedSpaceId == before.FeedSpaceId && a.AccountEntityId == before.AccountEntityId)
            .ToListAsync(ct);
        await PendingHandover.HandOverAsync(db, refs, ct);
    }

    /// <summary>The sessions behind the given sources, or behind every connection when none are given.</summary>
    internal static async Task<Health> HealthAsync(AppDbContext db, IReadOnlyCollection<AccountSource>? sources, CancellationToken ct)
    {
        var query = db.ConnectorSessions.AsQueryable();
        if (sources is not null)
        {
            var users = sources.Select(s => s.UserId).Distinct().ToList();
            var connections = sources.Select(s => s.ConnectionId).OfType<string>().Distinct().ToList();
            if (connections.Count == 0) return Health.Unknown;
            query = query.Where(s => users.Contains(s.UserId) && connections.Contains(s.ConnectionId));
        }
        var sessions = await query.Select(s => new { s.UserId, s.Provider, s.ConnectionId, s.State }).ToListAsync(ct);
        var bound = sessions.Select(s => new ConnectionKey(s.UserId, s.Provider, s.ConnectionId)).ToHashSet();
        var able = sessions.Where(s => !EndedStates.Contains(s.State)).Select(s => new ConnectionKey(s.UserId, s.Provider, s.ConnectionId)).ToHashSet();
        return new Health(bound, able);
    }

    private static Key KeyOf(ConnectorAccountRef reference) =>
        new(reference.FeedSpaceId, reference.AccountEntityId, reference.UserId, reference.Provider, reference.ConnectionId);

    private static Key KeyOf(AccountSource source) =>
        new(source.FeedSpaceId, source.AccountEntityId, source.UserId, source.Provider, source.ConnectionId);

    // the stored rows and the ones this unit of work added but has not saved yet
    private static async Task<List<AccountSource>> AccountSourcesAsync(AppDbContext db, string feedSpaceId, string accountEntityId, CancellationToken ct)
    {
        var stored = await db.AccountSources
            .Where(s => s.FeedSpaceId == feedSpaceId && s.AccountEntityId == accountEntityId)
            .ToListAsync(ct);
        var added = db.AccountSources.Local
            .Where(s => s.FeedSpaceId == feedSpaceId && s.AccountEntityId == accountEntityId
                        && db.Entry(s).State == Microsoft.EntityFrameworkCore.EntityState.Added);
        return [.. stored, .. added.Except(stored)];
    }

    private static string? Text(IReadOnlyDictionary<string, JsonElement> fields, string name) =>
        fields.TryGetValue(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
