using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.ImportWatch;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

public class CamtParserTests
{
    private static string Fixture => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "camt053-sample.xml"));

    [Fact]
    public void Parses_statements_entries_and_closing_balances()
    {
        var statements = CamtParser.Parse(Fixture);
        Assert.Equal(2, statements.Count);

        var main = statements[0];
        Assert.Equal("NL00DEMO0000000100", main.Iban);
        Assert.Equal(339055, main.ClosingBalanceCents);
        Assert.Equal(2, main.Entries.Count);

        var jumbo = main.Entries[0];
        Assert.Equal(-3000, jumbo.AmountCents);
        Assert.Equal("2026-07-04", jumbo.Date);
        Assert.Equal("Jumbo Amsterdam", jumbo.CounterpartyName);
        Assert.Equal("NL00JUMB0000000001", jumbo.CounterpartyIban);
        Assert.Equal("GALLERY-REF-001", jumbo.Ref);
        Assert.Equal("JUMBO 512 AMSTERDAM Betaalautomaat", jumbo.Description);

        var salary = statements[1].Entries[0];
        Assert.Equal(220000, salary.AmountCents); // CRDT stays positive
        Assert.Equal("Werkgever BV", salary.CounterpartyName);
    }

    [Fact]
    public void Refuses_non_camt_documents()
    {
        Assert.ThrowsAny<Exception>(() => CamtParser.Parse("<html>nope</html>"));
        Assert.ThrowsAny<Exception>(() => CamtParser.Parse("not xml at all"));
    }

    [Theory]
    [InlineData("JPY", "1234", 1234)]
    [InlineData("JPY", "12.5", 13)]
    [InlineData("EUR", "12.34", 1234)]
    [InlineData("EUR", "0.125", 13)]
    [InlineData("KWD", "1.234", 1234)]
    [InlineData("KWD", "0.0005", 1)]
    public void An_amount_is_read_in_minor_units_of_its_own_currency(string currency, string amount, long minor)
    {
        var statement = Assert.Single(CamtParser.Parse(CamtXml.Statement(currency, amount, amount)));

        Assert.Equal(-minor, Assert.Single(statement.Entries).AmountCents);
        Assert.Equal(minor, (long?)statement.ClosingBalanceCents);
    }

    [Fact]
    public void An_entry_in_another_currency_than_its_account_is_scaled_by_its_own()
    {
        var statement = Assert.Single(CamtParser.Parse(CamtXml.Statement("EUR", "1234", "10.00", entryCurrency: "JPY")));

        var entry = Assert.Single(statement.Entries);
        Assert.Equal("JPY", entry.Currency);
        Assert.Equal(-1234, entry.AmountCents);
    }

    // references as earlier builds made them: a statement read again must find its own rows
    [Theory]
    [InlineData("JPY", "1234", "2026-03-02:123400::Made-up shop")]
    [InlineData("EUR", "12.34", "2026-03-02:1234::Made-up shop")]
    [InlineData("KWD", "1.234", "2026-03-02:123::Made-up shop")]
    public void A_fallback_reference_keeps_the_hundredths_it_was_made_from(string currency, string amount, string reference)
    {
        var statement = Assert.Single(CamtParser.Parse(CamtXml.Statement(currency, amount, amount)));

        Assert.Equal(reference, Assert.Single(statement.Entries).Ref);
    }
}

internal static class CamtXml
{
    public static string Statement(string currency, string entryAmount, string closingAmount, string? entryCurrency = null) =>
        $"""
        <?xml version="1.0" encoding="UTF-8"?>
        <Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
          <BkToCstmrStmt>
            <Stmt>
              <Acct><Id><IBAN>NL00TEST0000000{currency}</IBAN></Id><Ccy>{currency}</Ccy></Acct>
              <Bal>
                <Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp>
                <Amt Ccy="{currency}">{closingAmount}</Amt><CdtDbtInd>CRDT</CdtDbtInd>
                <Dt><Dt>2026-03-02</Dt></Dt>
              </Bal>
              <Ntry>
                <Amt Ccy="{entryCurrency ?? currency}">{entryAmount}</Amt>
                <CdtDbtInd>DBIT</CdtDbtInd>
                <BookgDt><Dt>2026-03-02</Dt></BookgDt>
                <AddtlNtryInf>Made-up shop</AddtlNtryInf>
              </Ntry>
            </Stmt>
          </BkToCstmrStmt>
        </Document>
        """;
}

// the reading all three CAMT.053 readers are held to: docs/connectors/camt053.md
public class CamtSharedFixtureTests
{
    private static string Shared(string name) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Camt053Fixtures", name));

    [Fact]
    public void Every_entry_reads_as_the_specification_says_kept_exceptions_included()
    {
        using var expected = System.Text.Json.JsonDocument.Parse(Shared("entries.expected.json"));
        var root = expected.RootElement;
        var statement = Assert.Single(CamtParser.Parse(Shared("entries.xml")));

        Assert.Equal(root.GetProperty("iban").GetString(), statement.Iban);
        Assert.Equal(root.GetProperty("closingBalanceCents").GetInt32(), statement.ClosingBalanceCents);
        var wanted = root.GetProperty("entries").EnumerateArray().ToList();
        Assert.Equal(wanted.Count, statement.Entries.Count);
        foreach (var (want, entry) in wanted.Zip(statement.Entries))
        {
            Assert.Equal(want.GetProperty("amountCents").GetInt32(), entry.AmountCents);
            Assert.Equal(want.GetProperty("currency").GetString(), entry.Currency);
            Assert.Equal(want.GetProperty("date").GetString(), entry.Date);
            Assert.Equal(want.GetProperty("counterpartyName").GetString(), entry.CounterpartyName);
            Assert.Equal(want.GetProperty("counterpartyIban").GetString(), entry.CounterpartyIban);
            Assert.Equal(want.GetProperty("description").GetString(), entry.Description);
            var reference = want.GetProperty("ref");
            Assert.Equal(reference.GetProperty("file").GetString(), entry.Ref);
            Assert.Equal(reference.GetProperty("derived").GetBoolean(), entry.RefIsDerived);
            Assert.Equal(reference.GetProperty("bank").EnumerateArray().Select(r => r.GetString()!), entry.BankRefs);
        }
    }

    [Fact]
    public void Identical_built_references_are_numbered_in_the_order_of_the_file_and_the_first_stays_bare()
    {
        var xml = Shared("entries.xml");
        var kiosk = xml.Split("<Ntry>").First(part => part.Contains("Test Kiosk", StringComparison.Ordinal)).Split("</Ntry>")[0];
        var statement = Assert.Single(CamtParser.Parse(xml.Replace("</Stmt>", $"<Ntry>{kiosk}</Ntry></Stmt>", StringComparison.Ordinal)));

        Assert.Equal(
            ["2026-01-08:150:Test Kiosk:Test coffee", "2026-01-08:150:Test Kiosk:Test coffee#2", "2026-01-08:150:Test Kiosk:Test coffee#3"],
            statement.Entries.Where(e => e.CounterpartyName == "Test Kiosk").Select(e => e.Ref));
    }
}

public class WatchFolderServiceTests
{
    private static string Fixture => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "camt053-sample.xml"));

    private static AppDbContext Db(string name)
    {
        var options = new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(name).Options;
        return new AppDbContext(options);
    }

    [Fact]
    public async Task Ingests_a_file_as_owned_feeds_with_client_identical_ids()
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        var (accepted, feedIds) = await WatchFolderService.IngestFileAsync(db, "watch-owner", Fixture);
        Assert.Equal(3, accepted);
        Assert.Equal(2, feedIds.Count);

        var owner = await db.Users.SingleAsync(u => u.Sub == "watch-owner");
        var feedId = ImportIds.FeedSpaceId("NL00DEMO0000000100");
        Assert.Equal(owner.Id, (await db.FeedSpaces.FindAsync(feedId))!.OwnerUserId);
        Assert.True(await db.SpaceMembers.AnyAsync(m => m.SpaceId == feedId && m.UserId == owner.Id));

        var txId = ImportIds.TransactionId("NL00DEMO0000000100", "GALLERY-REF-001");
        var row = await db.EntityRows.FindAsync(feedId, "transaction", txId);
        Assert.NotNull(row);
        Assert.Contains("\"counterIban\":\"NL00JUMB0000000001\"", row!.DataJson);
        var acct = await db.EntityRows.FindAsync(feedId, "account", ImportIds.AccountId("NL00DEMO0000000100"));
        Assert.Contains("\"balanceCents\":339055", acct!.DataJson);

        var (again, _) = await WatchFolderService.IngestFileAsync(db, "watch-owner", Fixture);
        Assert.Equal(0, again);
    }

    [Theory]
    [InlineData("JPY", "1234", 1234, 0)]
    [InlineData("EUR", "12.34", 1234, null)]
    [InlineData("KWD", "1.234", 1234, 3)]
    public async Task Rows_say_their_minor_units_when_their_currency_has_other_than_two_decimals(string currency, string amount, long minor, int? digits)
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        await WatchFolderService.IngestFileAsync(db, "watch-owner", CamtXml.Statement(currency, amount, amount));

        var iban = $"NL00TEST0000000{currency}";
        var feedId = ImportIds.FeedSpaceId(iban);
        var tx = await db.EntityRows.SingleAsync(r => r.SpaceId == feedId && r.Entity == "transaction");
        var account = await db.EntityRows.FindAsync(feedId, "account", ImportIds.AccountId(iban));
        Assert.Contains($"\"amountCents\":{-minor}", tx.DataJson);
        Assert.Contains($"\"balanceCents\":{minor}", account!.DataJson);
        foreach (var row in new[] { tx.DataJson, account.DataJson })
        {
            if (digits is { } d) Assert.Contains($"\"minorUnits\":{d}", row);
            else Assert.DoesNotContain("minorUnits", row);
        }
    }

    [Fact]
    public async Task Never_writes_into_a_feed_owned_by_someone_else()
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        var stranger = new User { Id = Guid.NewGuid(), Sub = "stranger" };
        db.Users.Add(stranger);
        db.FeedSpaces.Add(new FeedSpace
        {
            Id = ImportIds.FeedSpaceId("NL00DEMO0000000100"),
            OwnerUserId = stranger.Id,
            AccountRef = "NL00DEMO0000000100",
        });
        await db.SaveChangesAsync();

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            WatchFolderService.IngestFileAsync(db, "watch-owner", Fixture));
    }

    private const string SharedIban = "NL00TEST0000000001";

    private static string Shared(string name) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Camt053Fixtures", name));

    private static readonly string SharedFeed = ImportIds.FeedSpaceId(SharedIban);

    // a row the account holds already: the bank connection's under its own reference, or an earlier drop's under the op it wrote
    private static async Task HoldAsync(AppDbContext db, string opPrefix, string reference, string date, long cents, string merchant, string description)
    {
        var space = await db.Spaces.FindAsync(SharedFeed) ?? db.Spaces.Add(new Space { Id = SharedFeed }).Entity;
        var entityId = ImportIds.TransactionId(SharedIban, reference);
        var fields = new Dictionary<string, JsonElement>
        {
            ["accountId"] = JsonSerializer.SerializeToElement(ImportIds.AccountId(SharedIban)),
            ["date"] = JsonSerializer.SerializeToElement(date),
            ["amountCents"] = JsonSerializer.SerializeToElement(cents),
            ["currency"] = JsonSerializer.SerializeToElement("EUR"),
            ["merchant"] = JsonSerializer.SerializeToElement(merchant),
            ["description"] = JsonSerializer.SerializeToElement(description),
            ["importRef"] = JsonSerializer.SerializeToElement(reference),
        };
        await new SyncWriter(db).ApplyAsync(space, null, [new SyncOpDto(ImportIds.OpId($"{opPrefix}:{entityId}"), SharedFeed, "transaction", entityId, fields, ServerHlc.Now(0))]);
        await db.SaveChangesAsync();
    }

    private static Task<List<EntityRow>> SharedRowsAsync(AppDbContext db) =>
        db.EntityRows.Where(r => r.SpaceId == SharedFeed && r.Entity == "transaction" && !r.Deleted).ToListAsync();

    [Fact]
    public async Task A_dropped_file_adds_only_what_the_bank_connection_has_not_fetched_and_its_rows_keep_their_ids()
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        await HoldAsync(db, "conn", "TEST-NTRY-0002", "2026-01-06", 250_000, "Test Employer", "Test salary January");
        await HoldAsync(db, "conn", "syn-0000000000000001", "2026-01-07", -500, "Test Bakery", "Test bread");
        await HoldAsync(db, "conn", "syn-0000000000000002", "2026-01-08", -150, "Test Kiosk", "Test coffee");
        await HoldAsync(db, "conn", "syn-0000000000000003", "2026-01-08", -150, "Test Kiosk", "Test coffee");

        var (accepted, _) = await WatchFolderService.IngestFileAsync(db, "watch-owner", Shared("entries.xml"));

        Assert.Equal(3, accepted);
        var rows = await SharedRowsAsync(db);
        Assert.Equal(7, rows.Count);
        Assert.DoesNotContain(rows, r => r.DataJson.Contains("\"importRef\":\"TEST-E2E-0002\"", StringComparison.Ordinal));
        var salary = await db.EntityRows.FindAsync(SharedFeed, "transaction", ImportIds.TransactionId(SharedIban, "TEST-NTRY-0002"));
        Assert.Contains("\"counterIban\":\"NL00TEST0000000003\"", salary!.DataJson);
        Assert.Contains("\"importRef\":\"TEST-NTRY-0002\"", salary.DataJson);
    }

    // a connection's account taken over by a dropped file would send the next fetch into an account of its own
    [Fact]
    public async Task A_dropped_file_leaves_the_name_kind_and_source_of_an_account_a_bank_connection_keeps()
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        var space = db.Spaces.Add(new Space { Id = SharedFeed }).Entity;
        var fields = new Dictionary<string, JsonElement>
        {
            ["name"] = JsonSerializer.SerializeToElement("Everyday"),
            ["type"] = JsonSerializer.SerializeToElement("savings"),
            ["source"] = JsonSerializer.SerializeToElement("connector"),
            ["currency"] = JsonSerializer.SerializeToElement("EUR"),
            ["iban"] = JsonSerializer.SerializeToElement(SharedIban),
        };
        await new SyncWriter(db).ApplyAsync(space, null, [new SyncOpDto(ImportIds.OpId("conn:account"), SharedFeed, "account", ImportIds.AccountId(SharedIban), fields, ServerHlc.Now(0))]);
        await db.SaveChangesAsync();

        await WatchFolderService.IngestFileAsync(db, "watch-owner", Shared("entries.xml"));

        var account = (await db.EntityRows.FindAsync(SharedFeed, "account", ImportIds.AccountId(SharedIban)))!.DataJson;
        Assert.Contains("\"source\":\"connector\"", account);
        Assert.Contains("\"name\":\"Everyday\"", account);
        Assert.Contains("\"type\":\"savings\"", account);
        Assert.Contains("\"balanceCents\":344896", account);
    }

    private const string SharedClosing = "<Amt Ccy=\"EUR\">3448.96</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-08</Dt></Dt>";

    private static string SharedClosingAt(string amount, string day) =>
        Shared("entries.xml").Replace(
            SharedClosing, $"<Amt Ccy=\"EUR\">{amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>{day}</Dt></Dt>", StringComparison.Ordinal);

    private static async Task<string> SharedAccountAsync(AppDbContext db) =>
        (await db.EntityRows.FindAsync(SharedFeed, "account", ImportIds.AccountId(SharedIban)))!.DataJson;

    [Fact]
    public async Task An_older_statement_dropped_after_a_newer_one_leaves_the_newer_balance()
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        await WatchFolderService.IngestFileAsync(db, "watch-owner", Shared("entries.xml"));

        await WatchFolderService.IngestFileAsync(db, "watch-owner", SharedClosingAt("1200.00", "2025-12-31"));

        var account = await SharedAccountAsync(db);
        Assert.Contains("\"balanceCents\":344896", account);
        Assert.Contains("\"balanceAsOf\":\"2026-01-08\"", account);
    }

    [Fact]
    public async Task A_newer_statement_brings_its_balance()
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        await WatchFolderService.IngestFileAsync(db, "watch-owner", Shared("entries.xml"));

        await WatchFolderService.IngestFileAsync(db, "watch-owner", SharedClosingAt("3600.00", "2026-01-15"));

        var account = await SharedAccountAsync(db);
        Assert.Contains("\"balanceCents\":360000", account);
        Assert.Contains("\"balanceAsOf\":\"2026-01-15\"", account);
    }

    [Fact]
    public async Task Two_payments_that_only_look_alike_stay_two_rows()
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        await HoldAsync(db, "conn", "syn-0000000000000002", "2026-01-08", -150, "Test Kiosk", "Test coffee");
        await HoldAsync(db, "conn", "OTHER-BANK-REF", "2026-01-05", -1234, "Test Utility Company", "Test invoice 0001");
        await HoldAsync(db, "camt", "2026-01-07:500:Test Bakery:Test cake", "2026-01-07", -500, "Test Bakery", "Test cake");

        var (accepted, _) = await WatchFolderService.IngestFileAsync(db, "watch-owner", Shared("entries.xml"));

        Assert.Equal(6, accepted);
        Assert.Equal(9, (await SharedRowsAsync(db)).Count);
    }

    [Fact]
    public async Task A_file_dropped_again_brings_back_exactly_the_rows_an_earlier_drop_collapsed()
    {
        using var db = Db($"watch-{Guid.NewGuid():N}");
        await HoldAsync(db, "camt", "TEST-ACCT-0001", "2026-01-05", -1234, "Test Utility Company", "Test invoice 0001");
        await HoldAsync(db, "camt", "TEST-E2E-0002", "2026-01-06", 250_000, "Test Employer", "Test salary January");
        await HoldAsync(db, "camt", "TEST-NTRY-0003", "2026-01-06", -2345, "Test Grocery 0042", "Test Grocery 0042 >TESTCITY 06.01.26 12:00");
        await HoldAsync(db, "camt", "NOTPROVIDED", "2026-01-07", -500, "Test Bakery", "Test bread");
        await HoldAsync(db, "camt", "2026-01-08:150:Test Kiosk:Test coffee", "2026-01-08", -150, "Test Kiosk", "Test coffee");

        var (accepted, _) = await WatchFolderService.IngestFileAsync(db, "watch-owner", Shared("entries.xml"));

        Assert.Equal(2, accepted);
        var rows = await SharedRowsAsync(db);
        Assert.Equal(7, rows.Count);
        Assert.Contains(rows, r => r.EntityId == ImportIds.TransactionId(SharedIban, "NOTPROVIDED"));
        Assert.Contains(rows, r => r.EntityId == ImportIds.TransactionId(SharedIban, "2026-01-07:725:Test Florist:Test flowers"));
        Assert.Contains(rows, r => r.EntityId == ImportIds.TransactionId(SharedIban, "2026-01-08:150:Test Kiosk:Test coffee#2"));
        Assert.Equal(0, (await WatchFolderService.IngestFileAsync(db, "watch-owner", Shared("entries.xml"))).Accepted);
    }

    [Fact]
    public async Task Processes_the_folder_moving_files_to_processed_or_failed()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"munni-watch-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            await File.WriteAllTextAsync(Path.Combine(dir, "statement.xml"), Fixture);
            await File.WriteAllTextAsync(Path.Combine(dir, "broken.xml"), "<html>nope</html>");

            var dbName = $"watch-{Guid.NewGuid():N}";
            var services = new ServiceCollection();
            services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(dbName));
            services.AddSingleton<SpaceEventBroadcaster>();
            var provider = services.BuildServiceProvider();

            var config = new ConfigurationBuilder().Build();
            var service = new WatchFolderService(
                provider.GetRequiredService<IServiceScopeFactory>(), config, TestOutage.Quiet(), NullLogger<WatchFolderService>.Instance);
            await service.ProcessOnceAsync(dir, "watch-owner", CancellationToken.None);

            Assert.True(File.Exists(Path.Combine(dir, "processed", "statement.xml")));
            Assert.True(File.Exists(Path.Combine(dir, "failed", "broken.xml")));
            Assert.Empty(Directory.EnumerateFiles(dir, "*.xml", SearchOption.TopDirectoryOnly));

            using var db = Db(dbName);
            Assert.True(await db.EntityRows.AnyAsync(r => r.Entity == "transaction"));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task A_file_waits_in_the_folder_while_the_database_is_out_of_reach()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"munni-watch-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            await File.WriteAllTextAsync(Path.Combine(dir, "statement.xml"), Fixture);
            await using var provider = new ServiceCollection().AddAwayDatabase().BuildServiceProvider();
            var service = new WatchFolderService(
                provider.GetRequiredService<IServiceScopeFactory>(), new ConfigurationBuilder().Build(), TestOutage.Quiet(), NullLogger<WatchFolderService>.Instance);

            var ex = await Assert.ThrowsAnyAsync<Exception>(() => service.ProcessOnceAsync(dir, "watch-owner", CancellationToken.None));

            Assert.Equal(DatabaseOutage.Connect, DatabaseOutage.KindOf(ex));
            Assert.True(File.Exists(Path.Combine(dir, "statement.xml")));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Theory]
    [InlineData(false, "statement.xml")]
    [InlineData(true, "failed/statement.xml")]
    public async Task A_save_left_unanswered_keeps_the_file_waiting_only_beside_a_server_gone_silent(bool serverAnswers, string found)
    {
        var dir = Path.Combine(Path.GetTempPath(), $"munni-watch-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            await File.WriteAllTextAsync(Path.Combine(dir, "statement.xml"), Fixture);
            var name = $"watch-{Guid.NewGuid():N}";
            await using var provider = new ServiceCollection()
                .AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(name).AddInterceptors(new TestOutage.NoAnswer()))
                .AddSingleton<SpaceEventBroadcaster>()
                .BuildServiceProvider();
            var service = new WatchFolderService(
                provider.GetRequiredService<IServiceScopeFactory>(), new ConfigurationBuilder().Build(), TestOutage.Asking(serverAnswers), NullLogger<WatchFolderService>.Instance);

            var left = await Record.ExceptionAsync(() => service.ProcessOnceAsync(dir, "watch-owner", CancellationToken.None));

            // a slow statement is the file's failure as before; a silent server ends the cycle and the file is tried again
            Assert.Equal(serverAnswers, left is null);
            Assert.True(File.Exists(Path.Combine(dir, found)));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
