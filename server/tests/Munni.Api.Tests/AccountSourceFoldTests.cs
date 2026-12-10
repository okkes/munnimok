using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

// the holders feeds had before sources were recorded get theirs once: from their connection, their import, the
// connection stamped on the account row, else legacy
public class AccountSourceFoldTests
{
    private static readonly string[] AskedSessions = ["ses-conn-munni", "ses-conn-own", "ses-conn-untold"];
    private const string Shared = "NL00TEST0000000001";
    private const string Imported = "NL00TEST0000000002";
    private const string Dropped = "NL00TEST0000000003";
    private const string Removed = "NL00TEST0000000004";
    private const string Stamped = "NL00TEST0000000005";
    private static readonly DateTimeOffset Seen = new(2026, 2, 1, 6, 0, 0, TimeSpan.Zero);

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"source-fold-{Guid.NewGuid():N}").Options);

    private sealed record People(Guid Bank, Guid Munni, Guid Own, Guid Untold, Guid Reader, Guid Importer, Guid Watcher, Guid Leaver, Guid Stamper);

    private static People NewPeople() => new(
        Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
        Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

    private static void Feed(AppDbContext db, string accountRef, Guid owner, string? id = null, params Guid[] coOwners)
    {
        var feedId = id ?? ImportIds.FeedSpaceId(accountRef);
        db.FeedSpaces.Add(new FeedSpace { Id = feedId, OwnerUserId = owner, AccountRef = accountRef });
        foreach (var coOwner in coOwners) db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feedId, UserId = coOwner });
    }

    private static void Row(AppDbContext db, string spaceId, string entity, string entityId, string data, bool deleted = false) =>
        db.EntityRows.Add(new EntityRow { SpaceId = spaceId, Entity = entity, EntityId = entityId, DataJson = data, FieldVersionsJson = "{}", Deleted = deleted });

    private static void Op(AppDbContext db, string spaceId, Guid? user, string entity, string entityId, string payload, long seq) =>
        db.SyncOps.Add(new SyncOpRow
        {
            SpaceId = spaceId,
            Seq = seq,
            OpId = Guid.NewGuid().ToString("N"),
            UserId = user,
            Entity = entity,
            EntityId = entityId,
            Hlc = ServerHlc.Now((int)seq),
            PayloadJson = payload,
            ReceivedAt = Seen.AddDays(seq),
        });

    private static void Ref(AppDbContext db, Guid user, string provider, string connection) =>
        db.ConnectorAccountRefs.Add(new ConnectorAccountRef
        {
            Id = $"acc_{connection}",
            UserId = user,
            Provider = provider,
            ExternalId = connection,
            AccountRef = Shared,
            FeedSpaceId = ImportIds.FeedSpaceId(Shared),
            AccountEntityId = ImportIds.AccountId(Shared),
            Currency = "EUR",
            SeenAt = Seen,
            ConnectionId = connection,
        });

    private static void Session(AppDbContext db, Guid user, string provider, string connection) =>
        db.ConnectorSessions.Add(new ConnectorSession { Id = $"ses-{connection}", UserId = user, Provider = provider, ConnectionId = connection, State = "active" });

    // every rule the fold knows, and a person each rule is the only answer for
    private static async Task<People> SeedAsync(AppDbContext db)
    {
        var p = NewPeople();
        Feed(db, Shared, p.Bank, null, p.Munni, p.Own, p.Untold, p.Reader);
        Row(db, ImportIds.FeedSpaceId(Shared), "account", ImportIds.AccountId(Shared), """{"provider":"enablebanking","connectionId":"conn-bank"}""");
        Ref(db, p.Bank, "enablebanking", "conn-bank");
        Ref(db, p.Munni, "mock-bank", "conn-munni");
        Ref(db, p.Own, "mock-bank", "conn-own");
        Ref(db, p.Untold, "mock-bank", "conn-untold");
        Session(db, p.Bank, "enablebanking", "conn-bank");
        Session(db, p.Munni, "mock-bank", "conn-munni");
        Session(db, p.Own, "mock-bank", "conn-own");
        Session(db, p.Untold, "mock-bank", "conn-untold");

        Feed(db, Imported, p.Importer);
        Op(db, ImportIds.FeedSpaceId(Imported), p.Importer, "account", ImportIds.AccountId(Imported), """{"source":"camt053"}""", 1);
        Op(db, ImportIds.FeedSpaceId(Imported), p.Importer, "transaction", "tx-1", """{"accountId":"imported-account","importBatchId":"batch-1"}""", 2);

        Feed(db, Dropped, p.Watcher);
        Op(db, ImportIds.FeedSpaceId(Dropped), null, "account", ImportIds.AccountId(Dropped), """{"source":"camt053"}""", 3);

        Feed(db, Removed, p.Leaver);
        Row(db, ImportIds.FeedSpaceId(Removed), "account", ImportIds.AccountId(Removed),
            """{"provider":"mock-bank","connectionId":"conn-left","lastSyncedAt":"2026-02-10T08:00:00Z"}""");
        var connections = ImportIds.PersonalFeedSpaceId(ImportIds.ConnectionsFeedRef, "leaver");
        Feed(db, ImportIds.ConnectionsFeedRef, p.Leaver, connections);
        Row(db, connections, ReceiptFeeds.StoreConnEntity, "conn-left", "{}", deleted: true);

        Feed(db, Stamped, p.Stamper);
        Row(db, ImportIds.FeedSpaceId(Stamped), "account", ImportIds.AccountId(Stamped), """{"provider":"gocardless","connectionId":"conn-stamp"}""");
        Session(db, p.Stamper, "gocardless", "conn-stamp");

        await db.SaveChangesAsync();
        return p;
    }

    private static RunPlaces Places(List<string> asked) => (ids, _) =>
    {
        asked.AddRange(ids);
        return Task.FromResult<IReadOnlyDictionary<string, string?>>(new Dictionary<string, string?>
        {
            ["ses-conn-munni"] = AccountSourceBook.RanOnEnvironment,
            ["ses-conn-own"] = AccountSourceBook.RanOnOwnMachine,
        });
    };

    private static AccountSource Of(List<AccountSource> sources, Guid user) => sources.Single(s => s.UserId == user);

    [Fact]
    public async Task Each_holder_is_classified_by_the_strongest_evidence_and_an_earlier_lead_keeps_its_place()
    {
        using var db = Db();
        var p = await SeedAsync(db);
        // a fetch since the deploy already recorded this one, and made it the lead
        await AccountSourceBook.RecordFetchAsync(db, new AccountSourceBook.Fetch(
            ImportIds.FeedSpaceId(Shared), ImportIds.AccountId(Shared), p.Munni, "mock-bank", "conn-munni", AccountSourceBook.RanOnEnvironment), Seen, default);
        await db.SaveChangesAsync();
        var asked = new List<string>();

        var census = await AccountSourceFold.FoldAsync(db, Places(asked), NullLogger.Instance, default);

        // an open-banking consent needs no machine to vouch for it
        Assert.Equal(AskedSessions, asked.Order(StringComparer.Ordinal));
        var sources = await db.AccountSources.ToListAsync();
        Assert.Equal(10, sources.Count);
        Assert.Equal(9, census.Recorded);

        var bank = Of(sources, p.Bank);
        Assert.Equal((SourceKinds.Aggregator, SourceProofs.Verified, SourceRoles.Standby), (bank.Kind, bank.Proof, bank.Role));
        Assert.Equal((Seen, Seen), (bank.ProvenAt, bank.LastFetchAt));
        Assert.Equal((SourceKinds.MunniAgent, SourceRoles.Primary), (Of(sources, p.Munni).Kind, Of(sources, p.Munni).Role));
        Assert.Equal((SourceKinds.OwnAgent, SourceProofs.Asserted, SourceRoles.Standby), (Of(sources, p.Own).Kind, Of(sources, p.Own).Proof, Of(sources, p.Own).Role));
        Assert.Equal((SourceKinds.Legacy, "conn-untold", SourceRoles.Standby), (Of(sources, p.Untold).Kind, Of(sources, p.Untold).ConnectionId, Of(sources, p.Untold).Role));

        var reader = Of(sources, p.Reader);
        Assert.Equal((SourceKinds.Legacy, AccountSourceBook.UnknownProvider, SourceRoles.History), (reader.Kind, reader.Provider, reader.Role));
        Assert.Null(reader.ConnectionId);

        var imported = sources.Where(s => s.UserId == p.Importer).ToList();
        Assert.Equal(
            new[] { ImportIds.AccountId(Imported), "imported-account" }.Order(StringComparer.Ordinal),
            imported.Select(s => s.AccountEntityId).Order(StringComparer.Ordinal));
        Assert.All(imported, s => Assert.Equal((SourceKinds.File, SourceRoles.History), (s.Kind, s.Role)));
        Assert.Equal((SourceKinds.File, ImportIds.AccountId(Dropped)), (Of(sources, p.Watcher).Kind, Of(sources, p.Watcher).AccountEntityId));

        var leaver = Of(sources, p.Leaver);
        Assert.Equal(("mock-bank", "conn-left", SourceRoles.Retired), (leaver.Provider, leaver.ConnectionId, leaver.Role));
        Assert.Equal(new DateOnly(2026, 2, 10), leaver.CountsUntil);
        var stamper = Of(sources, p.Stamper);
        Assert.Equal((SourceKinds.Aggregator, SourceRoles.Primary), (stamper.Kind, stamper.Role));

        Assert.Equal(1, census.SharedFeeds);
        Assert.Equal(2, census.Untold);
        Assert.Equal(new Dictionary<string, int>
        {
            ["aggregator/verified"] = 2,
            ["file/asserted"] = 3,
            ["legacy/asserted"] = 3,
            ["munni_agent/verified"] = 1,
            ["own_agent/asserted"] = 1,
        }, census.ByKindAndProof.ToDictionary());
    }

    [Fact]
    public async Task The_fold_runs_once_and_a_second_pass_changes_nothing()
    {
        using var db = Db();
        await SeedAsync(db);

        Assert.NotNull(await AccountSourceFold.RunOnceAsync(db, Places([]), NullLogger.Instance, default));
        var first = (await db.AccountSources.AsNoTracking().ToListAsync()).Select(s => (s.Id, s.Kind, s.Role)).OrderBy(s => s.Id).ToList();

        Assert.Null(await AccountSourceFold.RunOnceAsync(db, Places([]), NullLogger.Instance, default));
        Assert.Equal(0, (await AccountSourceFold.FoldAsync(db, Places([]), NullLogger.Instance, default)).Recorded);
        Assert.Equal(first, (await db.AccountSources.AsNoTracking().ToListAsync()).Select(s => (s.Id, s.Kind, s.Role)).OrderBy(s => s.Id).ToList());
        Assert.NotNull(await db.AppSettings.FindAsync(AccountSourceFold.SettingKey));
    }

    [Fact]
    public async Task A_session_the_control_plane_cannot_place_is_legacy_until_a_fetch_says_where_it_ran()
    {
        using var db = Db();
        var p = await SeedAsync(db);
        RunPlaces away = (_, _) => throw new HttpRequestException("control plane away");

        await AccountSourceFold.FoldAsync(db, away, NullLogger.Instance, default);
        Assert.Equal(SourceKinds.Legacy, (await db.AccountSources.SingleAsync(s => s.UserId == p.Munni)).Kind);

        await AccountSourceBook.RecordFetchAsync(db, new AccountSourceBook.Fetch(
            ImportIds.FeedSpaceId(Shared), ImportIds.AccountId(Shared), p.Munni, "mock-bank", "conn-munni", AccountSourceBook.RanOnEnvironment), Seen.AddDays(1), default);
        await db.SaveChangesAsync();
        var lifted = await db.AccountSources.SingleAsync(s => s.UserId == p.Munni);
        Assert.Equal((SourceKinds.MunniAgent, SourceProofs.Verified), (lifted.Kind, lifted.Proof));
    }
}
