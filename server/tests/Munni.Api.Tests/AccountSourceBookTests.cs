using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.ImportWatch;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

// the record of which source each holder brought to an account, who vouches for it and the role it was handed
public class AccountSourceBookTests
{
    private const string Iban = "NL00TEST0123456789";
    private static readonly string Feed = ImportIds.FeedSpaceId(Iban);
    private static readonly string Account = ImportIds.AccountId(Iban);
    private static readonly DateTimeOffset Monday = new(2026, 3, 2, 8, 0, 0, TimeSpan.Zero);

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"account-sources-{Guid.NewGuid():N}").Options);

    private static AccountSourceBook.Fetch Fetch(Guid user, string provider, string connection, string? ranOn) =>
        new(Feed, Account, user, provider, connection, ranOn);

    private static async Task<List<AccountSource>> SourcesAsync(AppDbContext db, string? account = null) =>
        await db.AccountSources.Where(s => s.FeedSpaceId == Feed && s.AccountEntityId == (account ?? Account)).ToListAsync();

    private static ConnectorAccountRef Ref(string id, Guid user, string provider, string connection) => new()
    {
        Id = id,
        UserId = user,
        Provider = provider,
        ExternalId = id,
        AccountRef = Iban,
        FeedSpaceId = Feed,
        AccountEntityId = Account,
        Currency = "EUR",
        ConnectionId = connection,
    };

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);

    [Theory]
    [InlineData("enablebanking", null, SourceKinds.Aggregator, SourceProofs.Verified)]
    [InlineData("gocardless", AccountSourceBook.RanOnOwnMachine, SourceKinds.Aggregator, SourceProofs.Verified)]
    [InlineData("mock-bank", AccountSourceBook.RanOnEnvironment, SourceKinds.MunniAgent, SourceProofs.Verified)]
    [InlineData("mock-bank", AccountSourceBook.RanOnOwnMachine, SourceKinds.OwnAgent, SourceProofs.Asserted)]
    [InlineData("mock-bank", null, SourceKinds.Legacy, SourceProofs.Asserted)]
    [InlineData("mock-bank", "somewhere", SourceKinds.Legacy, SourceProofs.Asserted)]
    public void Who_vouches_for_a_source_follows_the_party_and_where_its_run_ran(string provider, string? ranOn, string kind, string proof)
    {
        Assert.Equal((kind, proof), AccountSourceBook.Classify(provider, ranOn));
    }

    [Theory]
    [InlineData(Iban, true)]
    [InlineData("CONN:mock-bank:card-1", true)]
    [InlineData(ImportIds.ConnectionsFeedRef, false)]
    [InlineData(ImportIds.ScansFeedRef, false)]
    [InlineData(ConnectorIngest.RegistryFeedRef, false)]
    [InlineData("STORE:conn-shop", false)]
    public void Only_a_feed_that_holds_a_bank_account_has_sources(string accountRef, bool holdsAnAccount)
    {
        Assert.Equal(holdsAnAccount, AccountSourceBook.IsAccountFeed(accountRef));
    }

    [Fact]
    public async Task The_first_verified_source_leads_a_later_one_waits_and_an_asserted_lead_gives_way()
    {
        using var db = Db();
        var (own, munni, bank) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

        await AccountSourceBook.RecordFetchAsync(db, Fetch(own, "mock-bank", "conn-own", AccountSourceBook.RanOnOwnMachine), Monday, default);
        await db.SaveChangesAsync();
        Assert.Equal(SourceRoles.Primary, (await SourcesAsync(db)).Single().Role);

        await AccountSourceBook.RecordFetchAsync(db, Fetch(munni, "mock-bank", "conn-munni", AccountSourceBook.RanOnEnvironment), Monday.AddHours(1), default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(bank, "enablebanking", "conn-bank", null), Monday.AddHours(2), default);
        await db.SaveChangesAsync();

        var sources = (await SourcesAsync(db)).ToDictionary(s => s.UserId);
        Assert.Equal((SourceKinds.OwnAgent, SourceProofs.Asserted, SourceRoles.Standby), (sources[own].Kind, sources[own].Proof, sources[own].Role));
        Assert.Equal((SourceKinds.MunniAgent, SourceProofs.Verified, SourceRoles.Primary), (sources[munni].Kind, sources[munni].Proof, sources[munni].Role));
        Assert.Equal((SourceKinds.Aggregator, SourceProofs.Verified, SourceRoles.Standby), (sources[bank].Kind, sources[bank].Proof, sources[bank].Role));
        Assert.Null(sources[own].ProvenAt);
        Assert.Equal(Monday.AddHours(1), sources[munni].ProvenAt);
        Assert.Equal(Monday.AddHours(2), sources[bank].LastFetchAt);
        Assert.All(sources.Values, s => Assert.Null(s.CountsFrom));
    }

    [Fact]
    public async Task An_asserted_lead_keeps_its_place_beside_another_asserted_source_and_a_file_is_history()
    {
        using var db = Db();
        var (untold, own) = (Guid.NewGuid(), Guid.NewGuid());

        await AccountSourceBook.RecordFetchAsync(db, Fetch(untold, "mock-bank", "conn-untold", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(own, "mock-bank", "conn-own", AccountSourceBook.RanOnOwnMachine), Monday, default);
        await AccountSourceBook.RecordFileAsync(db, Feed, Account, Guid.NewGuid(), Monday, default);
        await db.SaveChangesAsync();

        var roles = (await SourcesAsync(db)).ToDictionary(s => s.Kind, s => s.Role);
        Assert.Equal(SourceRoles.Primary, roles[SourceKinds.Legacy]);
        Assert.Equal(SourceRoles.Standby, roles[SourceKinds.OwnAgent]);
        Assert.Equal(SourceRoles.History, roles[SourceKinds.File]);
    }

    [Fact]
    public async Task A_later_run_elsewhere_does_not_unprove_a_source_and_a_retired_one_returns_on_its_next_fetch()
    {
        using var db = Db();
        var user = Guid.NewGuid();
        var reference = Ref("acc_one", user, "mock-bank", "conn-one");
        db.ConnectorAccountRefs.Add(reference);

        await AccountSourceBook.RecordFetchAsync(db, Fetch(user, "mock-bank", "conn-one", AccountSourceBook.RanOnEnvironment), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(user, "mock-bank", "conn-one", AccountSourceBook.RanOnOwnMachine), Monday.AddDays(1), default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(user, "mock-bank", "conn-one", null), Monday.AddDays(2), default);
        await db.SaveChangesAsync();

        var source = (await SourcesAsync(db)).Single();
        Assert.Equal((SourceKinds.MunniAgent, SourceProofs.Verified), (source.Kind, source.Proof));
        Assert.Equal(Monday, source.ProvenAt);
        Assert.Equal(Monday.AddDays(2), source.LastFetchAt);

        await AccountSourceBook.RetireAsync(db, [reference], Monday.AddDays(3), default);
        await db.SaveChangesAsync();
        Assert.Equal((SourceRoles.Retired, new DateOnly(2026, 3, 5)), (source.Role, source.CountsUntil));

        await AccountSourceBook.RecordFetchAsync(db, Fetch(user, "mock-bank", "conn-one", AccountSourceBook.RanOnEnvironment), Monday.AddDays(4), default);
        await db.SaveChangesAsync();
        Assert.Equal(SourceRoles.Primary, source.Role);
        Assert.Null(source.CountsUntil);
    }

    [Fact]
    public async Task A_removed_reference_retires_its_source_only_once_no_other_reference_of_it_is_left_and_the_next_one_leads()
    {
        using var db = Db();
        var (first, second) = (Guid.NewGuid(), Guid.NewGuid());
        var current = Ref("acc_current", first, "mock-bank", "conn-first");
        var listedTwice = Ref("acc_twice", first, "mock-bank", "conn-first");
        db.ConnectorAccountRefs.AddRange(current, listedTwice, Ref("acc_second", second, "mock-bank", "conn-second"));
        await AccountSourceBook.RecordFetchAsync(db, Fetch(first, "mock-bank", "conn-first", AccountSourceBook.RanOnEnvironment), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(second, "mock-bank", "conn-second", AccountSourceBook.RanOnEnvironment), Monday.AddHours(1), default);
        await db.SaveChangesAsync();

        await AccountSourceBook.RetireAsync(db, [current], Monday.AddDays(1), default);
        await db.SaveChangesAsync();
        Assert.DoesNotContain(await SourcesAsync(db), s => s.Role == SourceRoles.Retired);

        await AccountSourceBook.RetireAsync(db, [current, listedTwice], Monday.AddDays(1), default);
        await db.SaveChangesAsync();

        var roles = (await SourcesAsync(db)).ToDictionary(s => s.UserId, s => s.Role);
        Assert.Equal(SourceRoles.Retired, roles[first]);
        Assert.Equal(SourceRoles.Primary, roles[second]);
    }

    [Fact]
    public async Task A_statement_import_pushed_into_a_bank_feed_is_its_pushers_file_source_and_no_other_push_is()
    {
        using var db = Db();
        var user = Guid.NewGuid();
        db.FeedSpaces.Add(new FeedSpace { Id = Feed, OwnerUserId = user, AccountRef = Iban });
        var receipts = ImportIds.PersonalFeedSpaceId(ImportIds.ScansFeedRef, "someone");
        db.FeedSpaces.Add(new FeedSpace { Id = receipts, OwnerUserId = user, AccountRef = ImportIds.ScansFeedRef });
        await db.SaveChangesAsync();
        var forked = ImportIds.ImportAccountId(Iban);
        List<SyncOpDto> ops =
        [
            new("op-1", Feed, "account", Account, new() { ["source"] = Json(AccountSourceBook.FileProvider) }, ServerHlc.Now(0)),
            new("op-2", Feed, "transaction", "tx-1", new() { ["accountId"] = Json("batch-account"), ["importBatchId"] = Json("batch-1") }, ServerHlc.Now(1)),
            new("op-3", Feed, "account", forked, new() { ["lastSyncedAt"] = Json("2026-01-05T10:00:00Z") }, ServerHlc.Now(2)),
            new("op-4", Feed, "transaction", "tx-2", new() { ["accountId"] = Json("typed-by-hand") }, ServerHlc.Now(3)),
            new("op-5", Feed, "account", "gone", new() { ["source"] = Json(AccountSourceBook.FileProvider) }, ServerHlc.Now(4), Deleted: true),
        ];

        await AccountSourceBook.RecordImportsAsync(db, Feed, user, ops, Monday, default);
        await AccountSourceBook.RecordImportsAsync(db, receipts, user, ops, Monday, default);
        await AccountSourceBook.RecordImportsAsync(db, Guid.NewGuid().ToString(), user, ops, Monday, default);
        await db.SaveChangesAsync();

        var sources = await db.AccountSources.ToListAsync();
        Assert.Equal(
            new[] { Account, "batch-account", forked }.Order(StringComparer.Ordinal),
            sources.Select(s => s.AccountEntityId).Order(StringComparer.Ordinal));
        Assert.All(sources, s =>
        {
            Assert.Equal((Feed, user, AccountSourceBook.FileProvider), (s.FeedSpaceId, s.UserId, s.Provider));
            Assert.Equal((SourceKinds.File, SourceProofs.Asserted, SourceRoles.History), (s.Kind, s.Proof, s.Role));
            Assert.Null(s.ConnectionId);
            Assert.Equal(Monday, s.LastFetchAt);
        });
    }

    [Fact]
    public async Task A_rename_or_a_merge_of_a_files_account_brings_its_pusher_no_file_source()
    {
        using var db = Db();
        var user = Guid.NewGuid();
        db.FeedSpaces.Add(new FeedSpace { Id = Feed, OwnerUserId = user, AccountRef = Iban });
        await db.SaveChangesAsync();
        var forked = ImportIds.ImportAccountId(Iban);

        await AccountSourceBook.RecordImportsAsync(db, Feed, user,
        [
            new("op-1", Feed, "account", forked, new() { ["name"] = Json("Renamed") }, ServerHlc.Now(0)),
            new("op-2", Feed, "account", forked, new() { ["mergedInto"] = Json(Account) }, ServerHlc.Now(1)),
            new("op-3", Feed, "transaction", "tx-1", new() { ["accountId"] = Json(Account), ["replacedBy"] = Json("tx-2") }, ServerHlc.Now(2)),
        ], Monday, default);
        await db.SaveChangesAsync();

        Assert.Empty(await db.AccountSources.ToListAsync());
    }

    [Fact]
    public async Task A_files_older_history_beside_a_live_source_counts_until_its_newest_row_and_a_file_on_its_own_has_no_end()
    {
        using var db = Db();
        var user = Guid.NewGuid();
        db.FeedSpaces.Add(new FeedSpace { Id = Feed, OwnerUserId = user, AccountRef = Iban });
        await AccountSourceBook.RecordFetchAsync(db, Fetch(user, "enablebanking", "conn-bank", null), Monday, default);
        await db.SaveChangesAsync();
        var apart = ImportIds.ImportAccountId(Iban);
        Dictionary<string, JsonElement> Row(string account, string date) =>
            new() { ["accountId"] = Json(account), ["date"] = Json(date), ["importBatchId"] = Json("batch-1") };

        await AccountSourceBook.RecordImportsAsync(db, Feed, user,
        [
            new("op-1", Feed, "transaction", "tx-1", Row(Account, "2025-11-03"), ServerHlc.Now(0)),
            new("op-2", Feed, "transaction", "tx-2", Row(Account, "2025-12-30"), ServerHlc.Now(1)),
            new("op-3", Feed, "transaction", "tx-3", Row(apart, "2026-02-01"), ServerHlc.Now(2)),
            new("op-4", Feed, "account", Account, new() { ["fileChoice"] = Json("older") }, ServerHlc.Now(3)),
        ], Monday, default);
        await db.SaveChangesAsync();
        await AccountSourceBook.RecordImportsAsync(db, Feed, user, [new("op-5", Feed, "transaction", "tx-5", Row(Account, "2025-10-01"), ServerHlc.Now(4))], Monday, default);
        await db.SaveChangesAsync();

        var sources = await SourcesAsync(db);
        var file = sources.Single(s => s.Kind == SourceKinds.File);
        Assert.Equal((SourceRoles.History, (DateOnly?)null, new DateOnly(2025, 12, 30)), (file.Role, file.CountsFrom, file.CountsUntil));
        var bank = sources.Single(s => s.Kind == SourceKinds.Aggregator);
        Assert.Equal((SourceRoles.Primary, (DateOnly?)null, (DateOnly?)null), (bank.Role, bank.CountsFrom, bank.CountsUntil));
        Assert.Null((await SourcesAsync(db, apart)).Single().CountsUntil);
    }

    [Fact]
    public async Task Leaving_a_feed_retires_the_holders_sources_erasing_it_forgets_them_and_a_deleted_person_takes_theirs_along()
    {
        using var db = Db();
        var (leaving, staying) = (Guid.NewGuid(), Guid.NewGuid());
        await AccountSourceBook.RecordFetchAsync(db, Fetch(leaving, "mock-bank", "conn-leaving", AccountSourceBook.RanOnEnvironment), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(staying, "mock-bank", "conn-staying", AccountSourceBook.RanOnEnvironment), Monday.AddHours(1), default);
        await AccountSourceBook.RecordFileAsync(db, Feed, Account, leaving, Monday, default);
        await AccountSourceBook.RecordFileAsync(db, "another-feed", "another-account", staying, Monday, default);
        await db.SaveChangesAsync();

        await AccountSourceBook.RetireHolderAsync(db, Feed, leaving, Monday.AddDays(1), default);
        await db.SaveChangesAsync();
        var mine = (await SourcesAsync(db)).Where(s => s.UserId == leaving).ToList();
        Assert.Equal(2, mine.Count);
        Assert.All(mine, s => Assert.Equal((SourceRoles.Retired, new DateOnly(2026, 3, 3)), (s.Role, s.CountsUntil)));
        Assert.Equal(SourceRoles.Primary, (await SourcesAsync(db)).Single(s => s.UserId == staying).Role);

        await AccountSourceBook.ForgetFeedAsync(db, Feed, default);
        await db.SaveChangesAsync();
        Assert.Empty(await SourcesAsync(db));

        await AccountSourceBook.ForgetHolderAsync(db, staying, default);
        await db.SaveChangesAsync();
        Assert.Empty(await db.AccountSources.ToListAsync());
    }

    [Fact]
    public async Task A_dropped_statement_file_is_the_feed_owners_file_source()
    {
        using var db = Db();
        var xml = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "camt053-sample.xml"));

        await WatchFolderService.IngestFileAsync(db, "watch-owner", xml);

        var owner = await db.Users.SingleAsync(u => u.Sub == "watch-owner");
        var source = await db.AccountSources.SingleAsync(s => s.FeedSpaceId == ImportIds.FeedSpaceId("NL00DEMO0000000100"));
        Assert.Equal((ImportIds.AccountId("NL00DEMO0000000100"), owner.Id), (source.AccountEntityId, source.UserId));
        Assert.Equal((SourceKinds.File, SourceRoles.History), (source.Kind, source.Role));
    }
}
