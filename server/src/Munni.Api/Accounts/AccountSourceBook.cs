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

    private const string AccountEntity = "account";
    private const string TransactionEntity = "transaction";
    private const string DayFormat = "yyyy-MM-dd";

    public sealed record Fetch(string FeedSpaceId, string AccountEntityId, Guid UserId, string Provider, string? ConnectionId, string? RanOn);

    private sealed record Key(string FeedSpaceId, string AccountEntityId, Guid UserId, string Provider, string? ConnectionId);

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

    public static async Task RecordFetchAsync(AppDbContext db, Fetch fetch, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(fetch);
        var (kind, proof) = Classify(fetch.Provider, fetch.RanOn);
        var sources = await AccountSourcesAsync(db, fetch.FeedSpaceId, fetch.AccountEntityId, ct);
        var mine = sources.Find(s => s.UserId == fetch.UserId && s.Provider == fetch.Provider && s.ConnectionId == fetch.ConnectionId);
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
        Settle(sources);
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
        foreach (var op in ops.Where(o => o.Entity == TransactionEntity && o.Fields.ContainsKey("importBatchId")))
        {
            if (Text(op.Fields, "accountId") is not { } account
                || !DateOnly.TryParseExact(Text(op.Fields, "date"), DayFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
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
            Retire(sources, s => gone.Contains(KeyOf(s)), now);
        }
    }

    /// <summary>The holder left the feed: every source they brought to it is retired.</summary>
    public static async Task RetireHolderAsync(AppDbContext db, string feedSpaceId, Guid userId, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var sources = await db.AccountSources.Where(s => s.FeedSpaceId == feedSpaceId).ToListAsync(ct);
        foreach (var account in sources.GroupBy(s => s.AccountEntityId))
        {
            Retire([.. account], s => s.UserId == userId, now);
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

    // roles are handed out once: the first verified source leads, a later one waits beside it, a file and a source that
    // feeds nothing any more are history; an asserted lead gives way to the first verified source only
    internal static void Settle(IReadOnlyCollection<AccountSource> sources)
    {
        foreach (var source in sources.Where(s => s.Role != SourceRoles.Retired && !IsLive(s))) source.Role = SourceRoles.History;
        var live = sources.Where(s => s.Role != SourceRoles.Retired && IsLive(s)).ToList();
        if (live.Count == 0) return;

        var best = live
            .OrderByDescending(s => Rank(s.Kind))
            .ThenBy(s => s.ProvenAt ?? DateTimeOffset.MaxValue)
            .ThenBy(s => s.LastFetchAt ?? DateTimeOffset.MaxValue)
            .ThenBy(s => s.Id)
            .First();
        var primary = live.Find(s => s.Role == SourceRoles.Primary);
        if (primary is null || (primary.Proof == SourceProofs.Asserted && best.Proof == SourceProofs.Verified)) primary = best;
        foreach (var source in live) source.Role = ReferenceEquals(source, primary) ? SourceRoles.Primary : SourceRoles.Standby;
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

    private static void Retire(List<AccountSource> sources, Func<AccountSource, bool> leaving, DateTimeOffset now)
    {
        var retired = sources.Where(s => s.Role != SourceRoles.Retired && leaving(s)).ToList();
        if (retired.Count == 0) return;
        foreach (var source in retired)
        {
            source.Role = SourceRoles.Retired;
            source.CountsUntil = DateOnly.FromDateTime(now.UtcDateTime);
        }
        Settle(sources);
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
