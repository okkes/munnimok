using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;

namespace Munni.Api.Tests.Connectors;

/// <summary>A connector's money lands in minor units of its own currency: a figure that says its minor units is kept as
/// it is, one from an agent that did not yet scale by currency states hundredths and is rescaled.</summary>
public class ConnectorMinorUnitsTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string Provider = "ing-nl";

    private static JsonObject Node(string json) => JsonNode.Parse(json)!.AsObject();

    private static JsonObject Money(long value, string currency, int? minorUnits)
    {
        var money = new JsonObject { ["value"] = value, ["currency"] = currency };
        if (minorUnits is { } digits) money["minor_units"] = digits;
        return money;
    }

    private async Task<(Guid UserId, string Sub)> UserAsync(string sub)
    {
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);   // provisions the user
        return (factory.Read(db => db.Users.Single(u => u.Sub == sub).Id), sub);
    }

    private async Task IngestAsync(Guid userId, string shape, params JsonObject[] records)
    {
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        // read from text, as a fetched page arrives
        await ingest.IngestAsync(userId, Provider, "ING", $"conn-{userId:N}", shape, [.. records.Select(r => Node(r.ToJsonString()))], CancellationToken.None);
    }

    private JsonObject Row(string feedId, string entity) =>
        Node(factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.Entity == entity)).DataJson);

    private static void AssertMarker(JsonObject row, int? digits)
    {
        if (digits is { } d) Assert.Equal(d, row["minorUnits"]!.GetValue<int>());
        else Assert.False(row.ContainsKey("minorUnits"), row.ToJsonString());
    }

    private static JsonObject Account(string externalId, string currency, JsonObject? balance = null)
    {
        var account = Node($$"""{"id":"acc_{{externalId}}","external_id":"{{externalId}}","type":"current","currency":"{{currency}}"}""");
        if (balance is not null) account["balance"] = new JsonObject { ["amount"] = balance, ["as_of"] = "2026-03-02T00:00:00+00:00" };
        return account;
    }

    // stated: what the record says; minorUnits: whether the agent says it scaled by currency; stored: what lands
    [Theory]
    [InlineData("JPY", 1234L, 0, 1234L, 0)]
    [InlineData("JPY", 123400L, null, 1234L, 0)]
    [InlineData("JPY", 123450L, null, 1235L, 0)]
    [InlineData("EUR", 1234L, null, 1234L, null)]
    [InlineData("KWD", 1234L, 3, 1234L, 3)]
    [InlineData("KWD", 123L, null, 1230L, 3)]
    public async Task A_transaction_and_its_account_land_in_minor_units_of_their_currency(string currency, long stated, int? minorUnits, long stored, int? marker)
    {
        var (userId, sub) = await UserAsync($"minor-tx-{currency}-{stated}-{minorUnits}");
        var externalId = $"7000{currency}{stated}{minorUnits}";
        var account = Account(externalId, currency, Money(stated, currency, minorUnits));
        var tx = Node($$"""{"id":"txn_{{externalId}}","account_id":"acc_{{externalId}}","external_id":"t-{{externalId}}","booked_at":"2026-03-02","description":"Made-up shop"}""");
        tx["amount"] = Money(-stated, currency, minorUnits);

        await IngestAsync(userId, "transaction", account, tx);

        var feedId = ImportIds.PersonalFeedSpaceId($"CONN:{Provider}:{externalId}", sub);
        var txRow = Row(feedId, "transaction");
        Assert.Equal(-stored, txRow["amountCents"]!.GetValue<long>());
        AssertMarker(txRow, marker);
        var accountRow = Row(feedId, "account");
        Assert.Equal(stored, accountRow["balanceCents"]!.GetValue<long>());
        AssertMarker(accountRow, marker);
    }

    [Theory]
    [InlineData("JPY", "EUR")]
    [InlineData("EUR", "KWD")]
    [InlineData("KWD", "JPY")]
    public async Task A_balance_or_loan_amount_in_another_currency_than_the_account_is_left_out(string currency, string other)
    {
        var (userId, sub) = await UserAsync($"minor-other-{currency}");
        var externalId = $"7100{currency}";
        var account = Account(externalId, currency, Money(-5000, other, null));
        account["type"] = "loan";
        account["loan"] = Node("""{"interest_rate":3.5,"next_payment_due":"2026-04-24"}""");
        account["loan"]!["original_amount"] = Money(900000, other, null);
        account["loan"]!["monthly_amount"] = Money(1200, currency, null);

        await IngestAsync(userId, "account", account);

        var row = Row(ImportIds.PersonalFeedSpaceId($"CONN:{Provider}:{externalId}", sub), "account");
        Assert.False(row.ContainsKey("balanceCents"), row.ToJsonString());
        Assert.False(row.ContainsKey("originalCents"), row.ToJsonString());
        Assert.Equal(3.5m, row["interestPctYear"]!.GetValue<decimal>());
        // the instalment is in the account's own currency: an old agent's hundredths, rescaled
        Assert.Equal(currency switch { "JPY" => 12L, "KWD" => 12000L, _ => 1200L }, row["paymentCents"]!.GetValue<long>());
    }

    [Fact]
    public async Task An_account_that_already_exists_keeps_its_currency_when_the_provider_states_another()
    {
        var (userId, sub) = await UserAsync("minor-kept-currency");
        const string externalId = "7200KEPT";
        var clock = new ConnectorUnitTests.TestClock(new DateTimeOffset(2026, 3, 2, 9, 0, 0, TimeSpan.Zero));
        async Task IngestAt(JsonObject account)
        {
            using var scope = factory.Services.CreateScope();
            var ingest = new ConnectorIngest(scope.ServiceProvider.GetRequiredService<AppDbContext>(), clock, NullLogger<ConnectorIngest>.Instance);
            await ingest.IngestAsync(userId, Provider, "ING", $"conn-{userId:N}", "account", [Node(account.ToJsonString())], CancellationToken.None);
        }

        await IngestAt(Account(externalId, "EUR", Money(50_000, "EUR", 2)));
        clock.Advance(TimeSpan.FromHours(1));
        await IngestAt(Account(externalId, "USD", Money(70_000, "USD", 2)));

        var row = Row(ImportIds.PersonalFeedSpaceId($"CONN:{Provider}:{externalId}", sub), "account");
        Assert.Equal("EUR", row["currency"]!.GetValue<string>());
        // a balance stated in the other currency is no balance of an account kept in euro
        Assert.Equal(50_000L, row["balanceCents"]!.GetValue<long>());
    }

    // a bank states "XXX", the code for no currency, for a wallet that has none of its own. An account has one currency
    // for good: the one its bank states for it, else the one its bank states its balance in, else the one the person names
    private sealed class Wallet(ConnectorApiFactory factory, Guid userId, string sub, string externalId)
    {
        private readonly ConnectorUnitTests.TestClock _clock = new(new DateTimeOffset(2026, 3, 2, 9, 0, 0, TimeSpan.Zero));

        public string FeedId { get; } = ImportIds.PersonalFeedSpaceId($"CONN:{Provider}:{externalId}", sub);

        public async Task IngestAsync(string shape, params JsonObject[] records)
        {
            _clock.Advance(TimeSpan.FromHours(1));
            using var scope = factory.Services.CreateScope();
            var ingest = new ConnectorIngest(scope.ServiceProvider.GetRequiredService<AppDbContext>(), _clock, NullLogger<ConnectorIngest>.Instance);
            await ingest.IngestAsync(userId, Provider, "ING", $"conn-{userId:N}", shape, [.. records.Select(r => Node(r.ToJsonString()))], CancellationToken.None);
        }

        public Task FetchAsync(JsonObject balance) => IngestAsync("account", Account(externalId, "XXX", balance));

        private EntityRow Stored(string entity) => factory.Read(db => db.EntityRows.Single(r => r.SpaceId == FeedId && r.Entity == entity));

        public JsonObject Row(string entity = "account") => Node(Stored(entity).DataJson);

        public string StampOf(string field) => Node(Stored("account").FieldVersionsJson)[field]!.GetValue<string>();

        /// what the app writes when the person names the account's currency on its page
        public string Name(string currency, string stamp)
        {
            var accountId = Stored("account").EntityId;
            factory.Write(db =>
            {
                var op = new Munni.Api.Sync.SyncOpDto(Guid.NewGuid().ToString("N"), FeedId, "account", accountId,
                    new() { ["currency"] = System.Text.Json.JsonSerializer.SerializeToElement(currency) }, stamp);
                new Munni.Api.Sync.SyncWriter(db).ApplyAsync(db.Spaces.Single(s => s.Id == FeedId), null, [op]).GetAwaiter().GetResult();
            });
            return stamp;
        }

        public static string PhoneStamp() => Munni.Api.Sync.ServerHlc.Now().Replace("-server", "-phone", StringComparison.Ordinal);
    }

    private async Task<Wallet> WalletAsync(string name, string externalId)
    {
        var (userId, sub) = await UserAsync(name);
        return new Wallet(factory, userId, sub, externalId);
    }

    [Fact]
    public async Task An_account_whose_bank_names_no_currency_takes_the_one_its_balance_is_stated_in()
    {
        var wallet = await WalletAsync("minor-no-currency", "7300NONE");

        await wallet.FetchAsync(Money(50_000, "EUR", 2));
        Assert.Equal("EUR", wallet.Row()["currency"]!.GetValue<string>());
        Assert.Equal(50_000L, wallet.Row()["balanceCents"]!.GetValue<long>());

        await wallet.FetchAsync(Money(70_000, "EUR", 2));
        Assert.Equal(70_000L, wallet.Row()["balanceCents"]!.GetValue<long>());

        // from then on it is an account kept in euro: a balance stated in another currency is none of its own
        await wallet.FetchAsync(Money(1_234, "JPY", 0));
        Assert.Equal("EUR", wallet.Row()["currency"]!.GetValue<string>());
        Assert.Equal(70_000L, wallet.Row()["balanceCents"]!.GetValue<long>());
        AssertMarker(wallet.Row(), null);
    }

    [Fact]
    public async Task An_account_no_figure_names_a_currency_for_keeps_none_and_takes_each_figure_as_it_stands()
    {
        var wallet = await WalletAsync("minor-never-named", "7310NONE");

        await wallet.FetchAsync(Money(50_000, "XXX", 2));
        Assert.Equal("XXX", wallet.Row()["currency"]!.GetValue<string>());
        Assert.Equal(50_000L, wallet.Row()["balanceCents"]!.GetValue<long>());

        var tx = Node("""{"id":"txn_7310","account_id":"acc_7310NONE","external_id":"t-7310","booked_at":"2026-03-02","description":"Made-up shop"}""");
        tx["amount"] = Money(-1_250, "XXX", 2);
        await wallet.IngestAsync("transaction", Account("7310NONE", "XXX", Money(48_750, "XXX", 2)), tx);
        Assert.Equal("XXX", wallet.Row("transaction")["currency"]!.GetValue<string>());
        Assert.Equal(-1_250L, wallet.Row("transaction")["amountCents"]!.GetValue<long>());
        Assert.Equal(48_750L, wallet.Row()["balanceCents"]!.GetValue<long>());
        AssertMarker(wallet.Row(), null);
    }

    [Fact]
    public async Task The_currency_a_person_named_for_such_an_account_stays_and_its_banks_figures_are_read_in_it()
    {
        var wallet = await WalletAsync("minor-person-named", "7320NONE");
        await wallet.FetchAsync(Money(50_000, "XXX", 2));
        var named = wallet.Name("EUR", Wallet.PhoneStamp());

        var tx = Node("""{"id":"txn_7320","account_id":"acc_7320NONE","external_id":"t-7320","booked_at":"2026-03-02","description":"Made-up shop"}""");
        tx["amount"] = Money(-1_250, "XXX", 2);
        await wallet.IngestAsync("transaction", Account("7320NONE", "XXX", Money(48_750, "XXX", 2)), tx);

        Assert.Equal("EUR", wallet.Row()["currency"]!.GetValue<string>());
        // the bank goes on stating none: nothing it sends writes the currency again, so the person's word is the last
        Assert.Equal(named, wallet.StampOf("currency"));
        Assert.Equal(48_750L, wallet.Row()["balanceCents"]!.GetValue<long>());
        Assert.Equal("EUR", wallet.Row("transaction")["currency"]!.GetValue<string>());
        Assert.Equal(-1_250L, wallet.Row("transaction")["amountCents"]!.GetValue<long>());

        // a balance the bank states in another currency than the person's is none of the account's
        await wallet.FetchAsync(Money(90_000, "USD", 2));
        Assert.Equal("EUR", wallet.Row()["currency"]!.GetValue<string>());
        Assert.Equal(48_750L, wallet.Row()["balanceCents"]!.GetValue<long>());
    }

    [Fact]
    public async Task A_currency_the_bank_states_later_lands_right_behind_the_old_value_so_a_persons_word_from_meanwhile_wins()
    {
        var wallet = await WalletAsync("minor-named-later", "7330NONE");
        await wallet.FetchAsync(Money(50_000, "XXX", 2));
        var before = wallet.StampOf("currency");
        // named on a phone that had no connection yet
        var phone = Wallet.PhoneStamp();

        await wallet.FetchAsync(Money(60_000, "EUR", 2));
        Assert.Equal("EUR", wallet.Row()["currency"]!.GetValue<string>());
        Assert.Equal(before + "~", wallet.StampOf("currency"));
        Assert.Equal(60_000L, wallet.Row()["balanceCents"]!.GetValue<long>());

        wallet.Name("USD", phone);
        Assert.Equal("USD", wallet.Row()["currency"]!.GetValue<string>());
    }

    [Theory]
    [InlineData("JPY", 0)]
    [InlineData("EUR", null)]
    [InlineData("KWD", 3)]
    public async Task A_receipt_and_its_lines_land_in_minor_units_of_their_currency(string currency, int? marker)
    {
        var (userId, sub) = await UserAsync($"minor-receipt-{currency}");
        var receipt = Node($$"""{"id":"rcp_{{currency}}","external_id":"order-{{currency}}","purchased_at":"2026-03-02T10:00:00+00:00"}""");
        receipt["merchant"] = new JsonObject { ["name"] = "Made-up shop" };
        // the total says it scaled by currency, the lines are an older agent's hundredths
        receipt["total"] = Money(2468, currency, marker);
        var line = Node("""{"name":"Made-up tea","quantity":2}""");
        line["unit_price"] = Money(123400, currency, null);
        line["total"] = Money(246800, currency, null);
        receipt["items"] = new JsonArray(line);

        await IngestAsync(userId, "receipt", receipt);

        var row = Row(ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef($"conn-{userId:N}"), sub), "receipt");
        Assert.Equal(2468, row["totalCents"]!.GetValue<long>());
        var item = row["items"]![0]!;
        Assert.Equal(currency switch { "JPY" => 1234L, "KWD" => 1234000L, _ => 123400L }, item["unitCents"]!.GetValue<long>());
        Assert.Equal(currency switch { "JPY" => 2468L, "KWD" => 2468000L, _ => 246800L }, item["totalCents"]!.GetValue<long>());
        AssertMarker(row, marker);
    }

    [Theory]
    [InlineData("JPY", 1234L, 0)]
    [InlineData("EUR", 123400L, null)]
    [InlineData("KWD", 1234000L, 3)]
    public async Task A_registered_credit_lands_in_minor_units_of_its_currency(string currency, long stored, int? marker)
    {
        var (userId, sub) = await UserAsync($"minor-credit-{currency}");
        var credit = Node($$"""{"id":"crd_{{currency}}","external_id":"credit-{{currency}}","creditor":"Made-up lender","kind":"loan","status":"active"}""");
        credit["amount"] = Money(123400, currency, null);
        credit["monthly_amount"] = Money(5000, "USD", null);

        await IngestAsync(userId, "credit_registration", credit);

        var row = Row(ImportIds.PersonalFeedSpaceId(ConnectorIngest.RegistryFeedRef, sub), "account");
        Assert.Equal(stored, row["originalCents"]!.GetValue<long>());
        Assert.Equal(-stored, row["balanceCents"]!.GetValue<long>());
        Assert.False(row.ContainsKey("paymentCents"), row.ToJsonString());
        AssertMarker(row, marker);
    }
}
