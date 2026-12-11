using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using BankConnector.Adapters.MockBank;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Munni.Api.Connectors;
using Munni.Api.Data;

namespace Munni.Api.Tests.Connectors;

/// <summary>
/// Which account a fetched record is, and whose connection fetches it:
/// a wallet the party names across consents lands on the account an earlier
/// consent filed (#491), the relay lists per person which accounts each
/// connection reaches (#524), and the platform's stand-in parties stay out
/// of what people are offered (#526).
/// </summary>
public class ConnectorAccountIdentityTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string Consent = MockBankConsentAdapter.ProviderId;

    private static JsonObject Wallet(string id, string externalId, string? identity) => new()
    {
        ["id"] = id,
        ["external_id"] = externalId,
        ["display_name"] = "PayPal",
        ["currency"] = "EUR",
        ["type"] = "current",
        ["identity"] = identity,
    };

    private async Task<Guid> UserAsync(string sub)
    {
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        return factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
    }

    [Fact]
    public async Task A_wallet_a_new_consent_reaches_lands_on_the_account_the_earlier_consent_filed_and_waits_beside_it()
    {
        var userId = await UserAsync("identity-reconnect");
        factory.Write(db => db.ConnectorSessions.AddRange(
            new ConnectorSession { Id = "ses_id_old", UserId = userId, Provider = Consent, ConnectionId = "conn-id-old", State = "active" },
            new ConnectorSession { Id = "ses_id_new", UserId = userId, Provider = Consent, ConnectionId = "conn-id-new", State = "active" }));
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-id-old", "account", [Wallet("acc_id_old", "uid-old", "hash-paypal")], ct);
        var old = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_id_old"));
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-id-new", "account", [Wallet("acc_id_new", "uid-new", "hash-paypal")], ct);

        var fresh = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_id_new"));
        Assert.Equal(old.AccountRef, fresh.AccountRef);
        Assert.Equal(old.FeedSpaceId, fresh.FeedSpaceId);
        Assert.Equal(old.AccountEntityId, fresh.AccountEntityId);
        Assert.Equal("hash-paypal", fresh.Identity);
        // the identity proves the account is the same one: the second consent is its standby, the first stays its primary
        Assert.Equal(["ses_id_new", "ses_id_old"], factory.Read(db => db.ConnectorSessions.Where(s => s.UserId == userId).Select(s => s.Id).OrderBy(id => id).ToList()));
        var roles = factory.Read(db => db.AccountSources.Where(s => s.AccountEntityId == old.AccountEntityId).ToDictionary(s => s.ConnectionId!, s => s.Role));
        Assert.Equal((Munni.Api.Accounts.SourceRoles.Primary, Munni.Api.Accounts.SourceRoles.Standby), (roles["conn-id-old"], roles["conn-id-new"]));
    }

    [Fact]
    public async Task A_consent_read_before_identities_keeps_its_account_and_lends_it_to_the_next_consent()
    {
        var userId = await UserAsync("identity-backfill");
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;

        // filed per session, as every wallet was before the party's identity was read
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-bf-a", "account", [Wallet("acc_bf_a", "uid-a", null)], ct);
        var before = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_bf_a"));
        Assert.Equal($"CONN:{Consent}:uid-a", before.AccountRef);

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-bf-a", "account", [Wallet("acc_bf_a", "uid-a", "hash-bf")], ct);
        var stamped = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_bf_a"));
        Assert.Equal(before.AccountRef, stamped.AccountRef);
        Assert.Equal("hash-bf", stamped.Identity);

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-bf-b", "account", [Wallet("acc_bf_b", "uid-b", "hash-bf")], ct);
        Assert.Equal(before.AccountRef, factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_bf_b")).AccountRef);
    }

    /// <summary>
    /// A consent that ended before identities were read never states its wallet's. Signing the same
    /// connection in again continues the one wallet it reached; anything less certain files a new account.
    /// </summary>
    [Fact]
    public async Task A_connection_signed_in_again_continues_the_one_wallet_it_reached_before_identities_were_read()
    {
        var userId = await UserAsync("identity-relogin");
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;
        ConnectorAccountRef Ref(string id) => factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == id));

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-relogin", "account", [Wallet("acc_rl_old", "uid-old", null)], ct);
        var old = Ref("acc_rl_old");

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-relogin", "account", [Wallet("acc_rl_new", "uid-new", "hash-rl")], ct);
        var fresh = Ref("acc_rl_new");
        Assert.Equal(old.AccountRef, fresh.AccountRef);
        Assert.Equal(old.FeedSpaceId, fresh.FeedSpaceId);
        Assert.Equal(old.AccountEntityId, fresh.AccountEntityId);
        // the wallet is named now: a second wallet of a later consent does not land on it as well
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-relogin", "account", [Wallet("acc_rl_second", "uid-second", "hash-second")], ct);
        Assert.Equal($"CONN:{Consent}:hash-second", Ref("acc_rl_second").AccountRef);

        // another connection's wallet proves nothing about this one
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-rl-other", "account", [Wallet("acc_rl_other", "uid-other", null)], ct);
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-rl-third", "account", [Wallet("acc_rl_third", "uid-third", "hash-third")], ct);
        Assert.Equal($"CONN:{Consent}:hash-third", Ref("acc_rl_third").AccountRef);

        // two wallets reached before cannot be told apart
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-rl-two", "account", [Wallet("acc_rl_two_a", "uid-two-a", null), Wallet("acc_rl_two_b", "uid-two-b", null)], ct);
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-rl-two", "account", [Wallet("acc_rl_two_new", "uid-two-new", "hash-two")], ct);
        Assert.Equal($"CONN:{Consent}:hash-two", Ref("acc_rl_two_new").AccountRef);

        // nor can two wallets of the new consent
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-rl-pair", "account", [Wallet("acc_rl_pair_old", "uid-pair-old", null)], ct);
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-rl-pair", "account",
            [Wallet("acc_rl_pair_a", "uid-pair-a", "hash-pair-a"), Wallet("acc_rl_pair_b", "uid-pair-b", "hash-pair-b")], ct);
        Assert.Equal($"CONN:{Consent}:hash-pair-a", Ref("acc_rl_pair_a").AccountRef);
        Assert.Equal($"CONN:{Consent}:hash-pair-b", Ref("acc_rl_pair_b").AccountRef);
    }

    [Fact]
    public async Task A_new_wallet_with_an_identity_is_filed_under_it()
    {
        var userId = await UserAsync("identity-first");
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-first", "account", [Wallet("acc_first", "uid-first", "hash-first")], CancellationToken.None);

        Assert.Equal($"CONN:{Consent}:hash-first", factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_first")).AccountRef);
    }

    [Fact]
    public async Task The_relay_lists_per_person_which_accounts_each_connection_reaches()
    {
        var userId = await UserAsync("accounts-owner");
        var otherId = await UserAsync("accounts-stranger");
        factory.Write(db => db.ConnectorAccountRefs.AddRange(
            new ConnectorAccountRef { Id = "acc_ls_1", UserId = userId, Provider = "enablebanking", ExternalId = "x1", ConnectionId = "conn-ls-paypal", AccountRef = "CONN:enablebanking:h1", FeedSpaceId = "feed-paypal", AccountEntityId = "acct-paypal", Currency = "EUR" },
            // a second session of the same connection reaching the same account: listed once
            new ConnectorAccountRef { Id = "acc_ls_1b", UserId = userId, Provider = "enablebanking", ExternalId = "x1b", ConnectionId = "conn-ls-paypal", AccountRef = "CONN:enablebanking:h1", FeedSpaceId = "feed-paypal", AccountEntityId = "acct-paypal", Currency = "EUR" },
            new ConnectorAccountRef { Id = "acc_ls_2", UserId = userId, Provider = "enablebanking", ExternalId = "x2", ConnectionId = "conn-ls-ing", AccountRef = "NL74INGB0001029507", FeedSpaceId = "feed-ing", AccountEntityId = "acct-ing", Currency = "EUR" },
            // dropped by the person, and one without a connection: neither is fetched for them
            new ConnectorAccountRef { Id = "acc_ls_3", UserId = userId, Provider = "enablebanking", ExternalId = "x3", ConnectionId = "conn-ls-ing", AccountRef = "NL00INGB0000000003", FeedSpaceId = "feed-gone", AccountEntityId = "acct-gone", Currency = "EUR", Excluded = true },
            new ConnectorAccountRef { Id = "acc_ls_4", UserId = userId, Provider = "enablebanking", ExternalId = "x4", AccountRef = "NL00INGB0000000004", FeedSpaceId = "feed-none", AccountEntityId = "acct-none", Currency = "EUR" },
            // somebody else's connection to the same IBAN feed
            new ConnectorAccountRef { Id = "acc_ls_5", UserId = otherId, Provider = "enablebanking", ExternalId = "x5", ConnectionId = "conn-ls-theirs", AccountRef = "NL74INGB0001029507", FeedSpaceId = "feed-ing", AccountEntityId = "acct-ing", Currency = "EUR" }));

        using var client = factory.ClientFor("accounts-owner");
        var rows = await client.GetFromJsonAsync<JsonArray>("/connectors/accounts");

        var listed = rows!.Select(r => $"{r!["connectionId"]}|{r["provider"]}|{r["feedSpaceId"]}|{r["accountId"]}").ToList();
        Assert.Equal(["conn-ls-ing|enablebanking|feed-ing|acct-ing", "conn-ls-paypal|enablebanking|feed-paypal|acct-paypal"], listed);
    }

    [Fact]
    public async Task The_stand_in_parties_are_left_out_of_what_people_are_offered_and_cannot_be_signed_in_to()
    {
        // the test host offers them (it drives the protocol through them); an environment does not
        using var plain = factory.WithWebHostBuilder(builder => builder.UseSetting("Connectors:OfferFixtures", "false"));
        using var client = plain.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", "fixture-shopper");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "device-fixture");

        var catalogue = await client.GetFromJsonAsync<JsonObject>("/connectors/providers");
        var ids = catalogue!["providers"]!.AsArray().Select(p => p!["id"]!.GetValue<string>()).ToList();
        Assert.DoesNotContain(ids, id => id.StartsWith("mock-", StringComparison.Ordinal));

        using var login = await client.PostAsJsonAsync("/connectors/mock-store-simple/login", new { connectionId = "conn-fixture", inputs = new { username = "u", password = "p" } });
        Assert.Equal(HttpStatusCode.NotFound, login.StatusCode);
        Assert.Equal("unsupported_resource", (await login.Content.ReadFromJsonAsync<JsonObject>())!["error"]!["code"]!.GetValue<string>());

        using var offered = factory.ClientFor("fixture-tester");
        var all = await offered.GetFromJsonAsync<JsonObject>("/connectors/providers");
        var mock = all!["providers"]!.AsArray().Single(p => p!["id"]!.GetValue<string>() == "mock-store-simple")!;
        Assert.True(mock["fixture"]!.GetValue<bool>());
    }

    /// <summary>
    /// The app keeps the catalogue with its ETag and revalidates it: a stored list that still holds the
    /// stand-in parties must not be confirmed by an environment that leaves them out.
    /// </summary>
    [Fact]
    public async Task A_stored_catalogue_with_the_stand_in_parties_is_not_confirmed_where_they_are_left_out()
    {
        using var offered = factory.ClientFor("etag-tester");
        using var withFixtures = await offered.GetAsync("/connectors/providers");
        var held = withFixtures.Headers.ETag!.ToString();

        using var plain = factory.WithWebHostBuilder(builder => builder.UseSetting("Connectors:OfferFixtures", "false"));
        using var client = plain.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", "etag-shopper");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "device-etag");

        using var revalidate = new HttpRequestMessage(HttpMethod.Get, "/connectors/providers");
        revalidate.Headers.TryAddWithoutValidation("If-None-Match", held);
        using var answer = await client.SendAsync(revalidate);
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        var catalogue = await answer.Content.ReadFromJsonAsync<JsonObject>();
        Assert.DoesNotContain(catalogue!["providers"]!.AsArray(), p => p!["id"]!.GetValue<string>().StartsWith("mock-", StringComparison.Ordinal));

        var own = answer.Headers.ETag!.ToString();
        Assert.NotEqual(held, own);
        using var again = new HttpRequestMessage(HttpMethod.Get, "/connectors/providers");
        again.Headers.TryAddWithoutValidation("If-None-Match", own);
        using var confirmed = await client.SendAsync(again);
        Assert.Equal(HttpStatusCode.NotModified, confirmed.StatusCode);
    }

    [Fact]
    public async Task Where_stand_in_parties_are_not_offered_a_person_cannot_sync_one_and_the_overview_counts_only_what_is_offered()
    {
        const string sub = "fixture-syncer";
        using var offered = factory.ClientFor(sub);
        using var login = await offered.PostAsJsonAsync("/connectors/mock-store-simple/login", new { connectionId = "conn-fixture-sync", inputs = new { username = "u", password = "p" } });
        var bundle = (await login.Content.ReadFromJsonAsync<JsonObject>())!["bundle"]!.GetValue<string>();
        var everything = (await offered.GetFromJsonAsync<JsonObject>("/connectors/providers"))!["providers"]!.AsArray().Count;
        Assert.Equal(everything, (await offered.GetFromJsonAsync<JsonObject>("/connectors"))!["providers"]!.GetValue<int>());

        using var plain = factory.WithWebHostBuilder(builder => builder.UseSetting("Connectors:OfferFixtures", "false"));
        using var client = plain.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", $"device-{sub}");

        var real = (await client.GetFromJsonAsync<JsonObject>("/connectors/providers"))!["providers"]!.AsArray().Count;
        Assert.True(real < everything);
        Assert.Equal(real, (await client.GetFromJsonAsync<JsonObject>("/connectors"))!["providers"]!.GetValue<int>());

        var before = factory.Read(db => db.ConnectorSessions.Single(s => s.ConnectionId == "conn-fixture-sync").LastSeenAt);
        using var sync = await client.PostAsJsonAsync("/connectors/mock-store-simple/sync", new { connectionId = "conn-fixture-sync", bundle });
        Assert.Equal(HttpStatusCode.NotFound, sync.StatusCode);
        Assert.Equal("unsupported_resource", (await sync.Content.ReadFromJsonAsync<JsonObject>())!["error"]!["code"]!.GetValue<string>());
        Assert.Equal(before, factory.Read(db => db.ConnectorSessions.Single(s => s.ConnectionId == "conn-fixture-sync").LastSeenAt));
    }

    [Fact]
    public async Task A_start_counts_peoples_connections_to_stand_in_parties_and_changes_none_of_them()
    {
        await using var db = new AppDbContext(
            new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"stand-ins-{Guid.NewGuid():N}").Options);
        var someone = Guid.NewGuid();
        var another = Guid.NewGuid();
        db.ConnectorSessions.AddRange(
            new ConnectorSession { Id = "ses_si_1", UserId = someone, Provider = "mock-bank-simple", ConnectionId = "c1", State = "active" },
            new ConnectorSession { Id = "ses_si_2", UserId = someone, Provider = "mock-store-simple", ConnectionId = "c2", State = "active" },
            new ConnectorSession { Id = "ses_si_3", UserId = another, Provider = "mock-bank-sca", ConnectionId = "c3", State = "needs_reauth" },
            new ConnectorSession { Id = "ses_si_4", UserId = another, Provider = "enablebanking", ConnectionId = "c4", State = "active" });
        await db.SaveChangesAsync();
        var log = new CapturingLogger();

        var counted = await StandInConnections.CountAsync(db, offered: false, log, CancellationToken.None);

        Assert.Equal(new StandInConnectionCount(3, 2), counted);
        var line = Assert.Single(log.Lines);
        Assert.Equal(LogLevel.Warning, line.Level);
        Assert.Contains("3 connection(s) of 2 person(s)", line.Message, StringComparison.Ordinal);
        Assert.Equal(4, await db.ConnectorSessions.CountAsync());
        Assert.Equal(["active", "active", "needs_reauth", "active"], await db.ConnectorSessions.OrderBy(s => s.Id).Select(s => s.State).ToListAsync());

        log.Lines.Clear();
        await StandInConnections.CountAsync(db, offered: true, log, CancellationToken.None);
        Assert.Equal(LogLevel.Information, Assert.Single(log.Lines).Level);
    }

    private sealed class CapturingLogger : ILogger
    {
        public List<(LogLevel Level, string Message)> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add((logLevel, formatter(state, exception)));
    }
}
