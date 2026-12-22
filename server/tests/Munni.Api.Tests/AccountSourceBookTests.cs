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
    public async Task A_stronger_kind_takes_the_lead_as_it_arrives_and_counts_from_a_fortnight_before_the_old_leads_last_fetch()
    {
        using var db = Db();
        var (own, munni, bank) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

        await AccountSourceBook.RecordFetchAsync(db, Fetch(own, "mock-bank", "conn-own", AccountSourceBook.RanOnOwnMachine), Monday, default);
        await db.SaveChangesAsync();
        var first = (await SourcesAsync(db)).Single();
        Assert.Equal(SourceRoles.Primary, first.Role);
        Assert.Null(first.CountsFrom);

        await AccountSourceBook.RecordFetchAsync(db, Fetch(munni, "mock-bank", "conn-munni", AccountSourceBook.RanOnEnvironment), Monday.AddHours(1), default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(bank, "enablebanking", "conn-bank", null), Monday.AddDays(1), default);
        await db.SaveChangesAsync();

        var sources = (await SourcesAsync(db)).ToDictionary(s => s.UserId);
        Assert.Equal((SourceKinds.OwnAgent, SourceProofs.Asserted, SourceRoles.Standby), (sources[own].Kind, sources[own].Proof, sources[own].Role));
        Assert.Equal((SourceKinds.MunniAgent, SourceProofs.Verified, SourceRoles.Standby), (sources[munni].Kind, sources[munni].Proof, sources[munni].Role));
        Assert.Equal((SourceKinds.Aggregator, SourceProofs.Verified, SourceRoles.Primary), (sources[bank].Kind, sources[bank].Proof, sources[bank].Role));
        Assert.Null(sources[own].ProvenAt);
        Assert.Equal(Monday.AddHours(1), sources[munni].ProvenAt);
        Assert.Equal((SwitchReasons.Stronger, sources[munni].Id), (sources[bank].PrimaryBecause, sources[bank].TookOverFrom));
        Assert.Equal(new DateOnly(2026, 2, 16), sources[bank].CountsFrom);
        Assert.Equal(new DateOnly(2026, 3, 3), sources[munni].CountsUntil);
        Assert.Equal(new DateOnly(2026, 2, 16), sources[munni].CountsFrom);
    }

    [Fact]
    public async Task A_later_connection_of_the_same_kind_waits_as_standby_and_a_lead_chosen_by_hand_stays_when_a_stronger_one_arrives()
    {
        using var db = Db();
        var (first, second, bank) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        await AccountSourceBook.RecordFetchAsync(db, Fetch(first, "mock-bank", "conn-first", AccountSourceBook.RanOnEnvironment), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(second, "mock-bank", "conn-second", AccountSourceBook.RanOnEnvironment), Monday.AddHours(1), default);
        await db.SaveChangesAsync();
        var roles = (await SourcesAsync(db)).ToDictionary(s => s.UserId, s => s.Role);
        Assert.Equal((SourceRoles.Primary, SourceRoles.Standby), (roles[first], roles[second]));

        var standby = (await SourcesAsync(db)).Single(s => s.UserId == second);
        var (choice, _) = await AccountSourceBook.ChooseAsync(db, Feed, Account, standby.Id, Monday.AddDays(1), default);
        await db.SaveChangesAsync();
        Assert.Equal(AccountSourceBook.Choice.Chosen, choice);
        Assert.Equal((SourceRoles.Primary, SwitchReasons.Chosen), (standby.Role, standby.PrimaryBecause));

        await AccountSourceBook.RecordFetchAsync(db, Fetch(bank, "enablebanking", "conn-bank", null), Monday.AddDays(2), default);
        await db.SaveChangesAsync();
        Assert.Equal(SourceRoles.Primary, standby.Role);
        Assert.Equal(SourceRoles.Standby, (await SourcesAsync(db)).Single(s => s.UserId == bank).Role);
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

    private static ConnectorSession Session(Guid user, string provider, string connection, string state) => new()
    {
        Id = $"ses_{connection}",
        UserId = user,
        Provider = provider,
        ConnectionId = connection,
        State = state,
    };

    [Fact]
    public async Task When_the_primarys_sign_in_ends_the_strongest_standby_that_can_fetch_takes_over_and_one_that_cannot_never_leads()
    {
        using var db = Db();
        var (lead, dead, ready) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        await AccountSourceBook.RecordFetchAsync(db, Fetch(lead, "enablebanking", "conn-lead", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(dead, "gocardless", "conn-dead", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(ready, "mock-bank", "conn-ready", AccountSourceBook.RanOnEnvironment), Monday, default);
        db.ConnectorSessions.AddRange(
            Session(lead, "enablebanking", "conn-lead", "active"),
            Session(dead, "gocardless", "conn-dead", "needs_reauth"),
            Session(ready, "mock-bank", "conn-ready", "active"));
        await db.SaveChangesAsync();
        Assert.Empty(await AccountSourceBook.TakeOverAsync(db, Monday.AddDays(1), default));

        (await db.ConnectorSessions.SingleAsync(s => s.ConnectionId == "conn-lead")).State = "needs_reauth";
        await db.SaveChangesAsync();
        var switched = await AccountSourceBook.TakeOverAsync(db, Monday.AddDays(3), default);
        await db.SaveChangesAsync();

        Assert.Equal([(Feed, Account)], switched);
        var sources = (await SourcesAsync(db)).ToDictionary(s => s.UserId);
        Assert.Equal((SourceRoles.Standby, SourceRoles.Standby, SourceRoles.Primary), (sources[lead].Role, sources[dead].Role, sources[ready].Role));
        Assert.Equal((SwitchReasons.Ended, sources[lead].Id), (sources[ready].PrimaryBecause, sources[ready].TookOverFrom));
        // the old lead last fetched on Monday: the days since then and a fortnight before are the new lead's to tell
        Assert.Equal(new DateOnly(2026, 2, 16), sources[ready].CountsFrom);
        Assert.Equal(new DateOnly(2026, 3, 5), sources[lead].CountsUntil);
        Assert.Empty(await AccountSourceBook.TakeOverAsync(db, Monday.AddDays(4), default));
    }

    [Fact]
    public async Task Without_any_session_to_judge_by_nothing_is_handed_over()
    {
        using var db = Db();
        await AccountSourceBook.RecordFetchAsync(db, Fetch(Guid.NewGuid(), "enablebanking", "conn-a", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(Guid.NewGuid(), "gocardless", "conn-b", null), Monday, default);
        await db.SaveChangesAsync();

        Assert.Empty(await AccountSourceBook.TakeOverAsync(db, Monday.AddDays(1), default));
        Assert.Single(await SourcesAsync(db), s => s.Role == SourceRoles.Primary && s.ConnectionId == "conn-a");
    }

    [Fact]
    public async Task A_standby_that_cannot_fetch_or_that_nobody_verified_beside_a_verified_one_is_not_made_primary_by_hand()
    {
        using var db = Db();
        var (bank, ended, own) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        await AccountSourceBook.RecordFetchAsync(db, Fetch(bank, "enablebanking", "conn-bank", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(ended, "gocardless", "conn-ended", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(own, "mock-bank", "conn-own", AccountSourceBook.RanOnOwnMachine), Monday, default);
        db.ConnectorSessions.AddRange(
            Session(bank, "enablebanking", "conn-bank", "active"),
            Session(ended, "gocardless", "conn-ended", "needs_reauth"),
            Session(own, "mock-bank", "conn-own", "active"));
        await db.SaveChangesAsync();
        var sources = (await SourcesAsync(db)).ToDictionary(s => s.UserId);

        Assert.Equal(AccountSourceBook.Choice.NotLive, (await AccountSourceBook.ChooseAsync(db, Feed, Account, sources[ended].Id, Monday, default)).Choice);
        Assert.Equal(AccountSourceBook.Choice.Unverified, (await AccountSourceBook.ChooseAsync(db, Feed, Account, sources[own].Id, Monday, default)).Choice);
        Assert.Equal(AccountSourceBook.Choice.AlreadyPrimary, (await AccountSourceBook.ChooseAsync(db, Feed, Account, sources[bank].Id, Monday, default)).Choice);
        Assert.Equal(AccountSourceBook.Choice.Unknown, (await AccountSourceBook.ChooseAsync(db, Feed, Account, Guid.NewGuid(), Monday, default)).Choice);
        Assert.Equal(SourceRoles.Primary, sources[bank].Role);
    }

    [Fact]
    public void A_row_counts_for_the_account_only_from_its_primary_and_from_the_day_its_turn_began()
    {
        var lead = AccountSourceBook.New(Feed, Account, Guid.NewGuid(), "enablebanking", "conn-lead", (SourceKinds.Aggregator, SourceProofs.Verified));
        lead.Role = SourceRoles.Primary;
        Assert.True(AccountSourceBook.Counts(lead, "2020-01-01"));
        lead.CountsFrom = new DateOnly(2026, 3, 1);
        Assert.False(AccountSourceBook.Counts(lead, "2026-02-28"));
        Assert.True(AccountSourceBook.Counts(lead, "2026-03-01"));
        lead.Role = SourceRoles.Standby;
        Assert.False(AccountSourceBook.Counts(lead, "2026-03-02"));
        Assert.True(AccountSourceBook.Counts(null, "2026-03-02"));
    }

    [Fact]
    public async Task A_connection_stands_by_only_when_it_feeds_accounts_and_leads_none_of_them()
    {
        using var db = Db();
        var (first, second) = (Guid.NewGuid(), Guid.NewGuid());
        await AccountSourceBook.RecordFetchAsync(db, Fetch(first, "enablebanking", "conn-first", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(second, "enablebanking", "conn-second", null), Monday, default);
        await db.SaveChangesAsync();

        Assert.False(await AccountSourceBook.StandsByOnlyAsync(db, first, "enablebanking", "conn-first", default));
        Assert.True(await AccountSourceBook.StandsByOnlyAsync(db, second, "enablebanking", "conn-second", default));
        Assert.False(await AccountSourceBook.StandsByOnlyAsync(db, second, "enablebanking", "conn-unknown", default));
    }

    [Fact]
    public async Task The_account_row_tells_its_live_sources_primary_first_and_the_last_switch_and_a_view_never_makes_an_account()
    {
        using var db = Db();
        var (lead, other) = (Guid.NewGuid(), Guid.NewGuid());
        await AccountSourceBook.RecordFetchAsync(db, Fetch(lead, "enablebanking", "conn-lead", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(other, "gocardless", "conn-other", null), Monday, default);
        await AccountSourceBook.RecordFileAsync(db, Feed, Account, lead, Monday, default);
        await db.SaveChangesAsync();
        var sources = await SourcesAsync(db);

        var fields = AccountSourceView.Fields(sources);
        var listed = fields[AccountSourceView.SourcesField].EnumerateArray().ToList();
        Assert.Equal(["conn-lead", "conn-other"], listed.Select(s => s.GetProperty("connectionId").GetString()));
        Assert.Equal(["primary", "standby"], listed.Select(s => s.GetProperty("role").GetString()));
        Assert.Equal(("enablebanking", "conn-lead"), (fields["provider"].GetString(), fields["connectionId"].GetString()));
        Assert.Equal(JsonValueKind.Null, fields[AccountSourceView.SwitchField].ValueKind);

        // no account row in the feed: the view stays unwritten
        Assert.False(await AccountSourceView.WriteAsync(db, Feed, Account, sources, default));
        db.Spaces.Add(new Space { Id = Feed });
        db.EntityRows.Add(new EntityRow { SpaceId = Feed, Entity = "account", EntityId = Account, DataJson = "{}", FieldVersionsJson = "{}" });
        await db.SaveChangesAsync();

        var standby = sources.Single(s => s.UserId == other);
        await AccountSourceBook.ChooseAsync(db, Feed, Account, standby.Id, Monday.AddDays(1), default);
        Assert.True(await AccountSourceView.WriteAsync(db, Feed, Account, sources, default));
        Assert.False(await AccountSourceView.WriteAsync(db, Feed, Account, sources, default));
        await db.SaveChangesAsync();
        var row = JsonDocument.Parse((await db.EntityRows.SingleAsync(r => r.SpaceId == Feed && r.EntityId == Account)).DataJson).RootElement;
        var switched = row.GetProperty(AccountSourceView.SwitchField);
        Assert.Equal((SwitchReasons.Chosen, "conn-lead", "conn-other"), (
            switched.GetProperty("reason").GetString(),
            switched.GetProperty("from").GetProperty("connectionId").GetString(),
            switched.GetProperty("to").GetProperty("connectionId").GetString()));
        Assert.Equal("2026-02-16", switched.GetProperty("countsFrom").GetString());
        Assert.Equal("gocardless", row.GetProperty("provider").GetString());
    }

    [Fact]
    public async Task A_view_that_returns_to_an_earlier_one_is_written_again_and_an_unchanged_one_is_not()
    {
        using var db = Db();
        var (lead, other) = (Guid.NewGuid(), Guid.NewGuid());
        await AccountSourceBook.RecordFetchAsync(db, Fetch(lead, "enablebanking", "conn-lead", null), Monday, default);
        await AccountSourceBook.RecordFetchAsync(db, Fetch(other, "gocardless", "conn-other", null), Monday, default);
        await AccountSourceBook.RecordFileAsync(db, Feed, Account, lead, Monday, default);
        db.Spaces.Add(new Space { Id = Feed });
        db.EntityRows.Add(new EntityRow { SpaceId = Feed, Entity = "account", EntityId = Account, DataJson = "{}", FieldVersionsJson = "{}" });
        await db.SaveChangesAsync();
        var both = await SourcesAsync(db);
        var leadOnly = both.Where(s => s.UserId == lead).ToList();

        Assert.True(await AccountSourceView.WriteAsync(db, Feed, Account, both, default));
        await db.SaveChangesAsync();
        Assert.False(await AccountSourceView.WriteAsync(db, Feed, Account, both, default));
        await db.SaveChangesAsync();
        Assert.True(await AccountSourceView.WriteAsync(db, Feed, Account, leadOnly, default));
        await db.SaveChangesAsync();
        Assert.True(await AccountSourceView.WriteAsync(db, Feed, Account, both, default));
        await db.SaveChangesAsync();

        var row = JsonDocument.Parse((await db.EntityRows.SingleAsync(r => r.SpaceId == Feed && r.EntityId == Account)).DataJson).RootElement;
        Assert.Equal(2, row.GetProperty(AccountSourceView.SourcesField).GetArrayLength());
        Assert.Equal(3, await db.SyncOps.CountAsync(o => o.SpaceId == Feed));
    }
}
