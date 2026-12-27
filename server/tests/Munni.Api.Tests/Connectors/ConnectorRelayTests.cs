using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Accounts;
using Munni.Api.Shopping;

namespace Munni.Api.Tests.Connectors;

public class ConnectorRelayTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string MockStore = "mock-store-simple";
    private const string MockBank = "mock-bank-simple";
    private const string MockRegistry = "mock-registry-simple";

    private static readonly Dictionary<string, string> Credentials = new()
    {
        ["username"] = "shopper",
        ["password"] = "hunter2",
    };

    /// <summary>D9: a registry position is one of the liability types the app knows.</summary>
    private static readonly string[] LiabilityTypes = ["loan", "credit", "mortgage"];

    [Fact]
    public async Task Health_says_the_environment_runs_connectors()
    {
        using var client = factory.CreateClient();
        var health = await client.GetFromJsonAsync<JsonObject>("/health");
        Assert.True(health!["capabilities"]!["connectors"]!.GetValue<bool>());
    }

    [Fact]
    public async Task The_relay_needs_a_signed_in_user()
    {
        using var anonymous = factory.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync("/connectors/providers")).StatusCode);
    }

    [Fact]
    public async Task The_catalogue_arrives_in_the_apps_casing_and_revalidates()
    {
        using var client = factory.ClientFor("catalogue-reader");

        using var first = await client.GetAsync("/connectors/providers");
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        var etag = first.Headers.ETag?.ToString();
        Assert.False(string.IsNullOrEmpty(etag));

        var catalogue = await first.Content.ReadFromJsonAsync<JsonObject>();
        var providers = catalogue!["providers"]!.AsArray();
        var store = providers.Single(p => p!["id"]!.GetValue<string>() == MockStore)!.AsObject();
        Assert.Equal("store", store["kind"]!.GetValue<string>());
        Assert.NotNull(store["manifestVersion"]);
        Assert.NotNull(store["auth"]!["flow"]);
        Assert.Contains(providers, p => p!["kind"]!.GetValue<string>() == "bank");
        Assert.Contains(providers, p => p!["kind"]!.GetValue<string>() == "registry");
        Assert.DoesNotContain("manifest_version", catalogue.ToJsonString(), StringComparison.Ordinal);
        Assert.Contains("kinds", catalogue["service"]!.ToJsonString(), StringComparison.Ordinal);

        using var again = new HttpRequestMessage(HttpMethod.Get, "/connectors/providers");
        again.Headers.TryAddWithoutValidation("If-None-Match", etag);
        using var second = await client.SendAsync(again);
        Assert.Equal(HttpStatusCode.NotModified, second.StatusCode);

        var overview = await client.GetFromJsonAsync<JsonObject>("/connectors");
        Assert.True(overview!["householdAgents"]!.GetValue<bool>());
        Assert.True(overview["providers"]!.GetValue<int>() >= 3);
    }

    [Fact]
    public async Task A_login_binds_the_session_to_its_user_and_hands_the_bundle_through()
    {
        using var client = factory.ClientFor("login-owner");

        var (status, view) = await LoginAsync(client, MockStore, "conn-1");
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal("active", view["state"]!.GetValue<string>());
        var sessionId = view["sessionId"]!.GetValue<string>();
        var bundle = view["bundle"]!.GetValue<string>();
        Assert.StartsWith("sb_v1.", bundle, StringComparison.Ordinal);
        Assert.Equal("Shop of mine", view["label"]!.GetValue<string>());
        Assert.NotNull(view["providerAccount"]!["displayName"]);
        Assert.Null(view["session_id"]);

        var row = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
        Assert.Equal("conn-1", row.ConnectionId);
        Assert.Equal(MockStore, row.Provider);
        Assert.Equal("active", row.State);
        Assert.Equal("Shop of mine", row.Label);
        AssertNothingStoredResembles(bundle);

        var mine = await client.GetFromJsonAsync<JsonArray>("/connectors/sessions");
        Assert.Contains(mine!, s => s!["sessionId"]!.GetValue<string>() == sessionId);
        using var read = await client.GetAsync($"/connectors/{MockStore}/login/{sessionId}");
        Assert.Equal(HttpStatusCode.OK, read.StatusCode);

        var (_, second) = await LoginAsync(client, MockStore, "conn-1");
        var secondId = second["sessionId"]!.GetValue<string>();
        Assert.NotEqual(sessionId, secondId);
        var rows = factory.Read(db => db.ConnectorSessions.Where(s => s.ConnectionId == "conn-1").Select(s => s.Id).ToList());
        Assert.Equal([secondId], rows);
    }

    [Fact]
    public async Task Somebody_elses_session_is_unknown_and_so_is_a_made_up_one()
    {
        using var owner = factory.ClientFor("session-owner");
        using var stranger = factory.ClientFor("session-stranger");
        var (_, view) = await LoginAsync(owner, MockStore, "conn-owned");
        var sessionId = view["sessionId"]!.GetValue<string>();

        foreach (var path in new[]
                 {
                     $"/connectors/{MockStore}/login/{sessionId}",
                     $"/connectors/{MockStore}/login/{sessionId}/challenges/chl_x/image",
                     $"/connectors/{MockStore}/login/{sessionId}/challenges/chl_x/live/frame?after=0",
                 })
        {
            using var response = await stranger.GetAsync(path);
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            var error = (await response.Content.ReadFromJsonAsync<JsonObject>())!["error"]!;
            Assert.Equal("unsupported_resource", error["code"]!.GetValue<string>());
            Assert.Equal("connect.error.unsupported_resource", error["messageKey"]!.GetValue<string>());
        }

        using var answer = await stranger.PostAsJsonAsync($"/connectors/{MockStore}/login/{sessionId}/answer", new { challengeId = "chl_x", value = "1" });
        Assert.Equal(HttpStatusCode.NotFound, answer.StatusCode);
        using var cancel = await stranger.PostAsync($"/connectors/{MockStore}/login/{sessionId}/cancel", null);
        Assert.Equal(HttpStatusCode.NotFound, cancel.StatusCode);
        using var madeUp = await owner.GetAsync($"/connectors/{MockStore}/login/ses_00000000000000000000000000");
        Assert.Equal(HttpStatusCode.NotFound, madeUp.StatusCode);
    }

    [Fact]
    public async Task A_sync_lands_the_receipts_in_the_store_feed_and_returns_no_bundle_it_did_not_rotate()
    {
        const string sub = "receipt-syncer";
        using var client = factory.ClientFor(sub);
        var (_, view) = await LoginAsync(client, MockStore, "conn-receipts");
        var bundle = view["bundle"]!.GetValue<string>();

        var body = await SyncToTheEndAsync(client, MockStore, "conn-receipts", bundle, "2026-06-01");
        var ingested = body["ingested"]!;
        Assert.True(ingested["receipts"]!.GetValue<int>() > 0, body.ToJsonString());
        Assert.Equal(ingested["receipts"]!.GetValue<int>(), ingested["records"]!.GetValue<int>());
        Assert.Equal(0, ingested["dropped"]!.GetValue<int>());
        // a provider that does not rotate re-issues nothing
        Assert.Null(body["session"]);

        var feedId = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef("conn-receipts"), sub);
        var user = factory.Read(db => db.Users.Single(u => u.Sub == sub));
        var feed = factory.Read(db => db.FeedSpaces.Single(f => f.Id == feedId));
        Assert.Equal(user.Id, feed.OwnerUserId);
        Assert.True(factory.Read(db => db.SpaceMembers.Any(m => m.SpaceId == feedId && m.UserId == user.Id)));

        var receipts = factory.Read(db => db.EntityRows.Where(r => r.SpaceId == feedId && r.Entity == "receipt").ToList());
        Assert.Equal(ingested["receipts"]!.GetValue<int>(), receipts.Count);
        var first = JsonDocument.Parse(receipts[0].DataJson).RootElement;
        Assert.StartsWith($"rcp2:{MockStore}:conn-receipts:", receipts[0].EntityId, StringComparison.Ordinal);
        Assert.Equal(MockStore, first.GetProperty("source").GetString());
        Assert.Equal("conn-receipts", first.GetProperty("instanceId").GetString());
        Assert.Matches(@"^\d{4}-\d{2}-\d{2}$", first.GetProperty("date").GetString());
        Assert.NotEqual(0, first.GetProperty("totalCents").GetInt64());
        Assert.StartsWith($"{MockStore}:", first.GetProperty("storeRef").GetString(), StringComparison.Ordinal);
        Assert.True(first.GetProperty("items").GetArrayLength() > 0);
        // a line's own discount rides along: without it the lines add up to more than the receipt charged
        var discounted = receipts
            .Select(r => JsonDocument.Parse(r.DataJson).RootElement)
            .Where(r => r.TryGetProperty("items", out _))
            .SelectMany(r => r.GetProperty("items").EnumerateArray())
            .First(line => line.TryGetProperty("discountCents", out var off) && off.ValueKind == JsonValueKind.Number);
        Assert.True(discounted.GetProperty("discountCents").GetInt64() < 0);
        Assert.False(string.IsNullOrEmpty(discounted.GetProperty("discountLabel").GetString()));
        AssertNothingStoredResembles(bundle);

        // the same sync again is a no-op: every op id is deterministic
        var repeat = await SyncToTheEndAsync(client, MockStore, "conn-receipts", bundle, "2026-06-01");
        Assert.Equal(0, repeat["ingested"]!["receipts"]!.GetValue<int>());
        Assert.Equal(receipts.Count, factory.Read(db => db.EntityRows.Count(r => r.SpaceId == feedId && r.Entity == "receipt")));
    }

    /// <summary>A line keeps the shop's product id and what its quantity counts, each only as the kit's rule allows; a
    /// line without them is written as it always was, and the fetch notes where it ran and what it wrote.</summary>
    [Fact]
    public async Task A_fetched_line_keeps_its_product_and_its_unit_and_the_fetch_is_noted()
    {
        const string sub = "receipt-ids";
        const string connectionId = "conn-ids";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        static JsonObject Receipt(long crumble) => JsonNode.Parse($$$"""
            {"id":"rcp_ids","external_id":"R-IDS","purchased_at":"2026-11-03T10:15:00+01:00","total":{"value":{{{484 + crumble}}},"currency":"EUR"},
             "items":[
               {"name":"BANANEN","kind":"product","quantity":0.85,"total":{"value":169,"currency":"EUR"},"product_id":"  mock-p-1005 ","quantity_unit":"kg"},
               {"name":"THEE","kind":"product","quantity":2,"total":{"value":300,"currency":"EUR"},"product_id":"tea bag 20","quantity_unit":"pieces"},
               {"name":"KRUIMELVLAAI","kind":"product","quantity":1,"total":{"value":{{{crumble}}},"currency":"EUR"},"product_id":"{{{new string('7', 65)}}}"},
               {"name":"STATIEGELD","kind":"deposit","total":{"value":15,"currency":"EUR"}}
             ]}
            """)!.AsObject();
        async Task<ConnectorIngestCounts> FetchAsync(JsonObject receipt, string ranOn)
        {
            using var scope = factory.Services.CreateScope();
            var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
            return (await ingest.IngestAsync(new ConnectorFetch(userId, MockStore, "Mock", connectionId, ranOn), "receipt", [receipt], CancellationToken.None)).Counts;
        }

        Assert.Equal(1, (await FetchAsync(Receipt(1299), AccountSourceBook.RanOnEnvironment)).Receipts);

        var feedId = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef(connectionId), sub);
        var receiptId = $"rcp2:{MockStore}:{connectionId}:R-IDS";
        EntityRow Row() => factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.EntityId == receiptId));
        var items = JsonDocument.Parse(Row().DataJson).RootElement.GetProperty("items").EnumerateArray().ToList();
        Assert.Equal(("mock-p-1005", "kg"), (items[0].GetProperty("productId").GetString(), items[0].GetProperty("unit").GetString()));
        // an id that is no id and a unit that is no weight or volume are left out, never repaired
        Assert.All(items.Skip(1), line => Assert.False(line.TryGetProperty("productId", out _) || line.TryGetProperty("unit", out _)));
        Assert.Equal(["name", "totalCents", "kind"], items[3].EnumerateObject().Select(p => p.Name));

        var noted = factory.Read(db => db.ReceiptProvenances.Single(p => p.SpaceId == feedId && p.ReceiptId == receiptId));
        Assert.Equal(AccountSourceBook.RanOnEnvironment, noted.RanOn);
        Assert.Equal(ReceiptProvenances.ItemsStampOf(Row().FieldVersionsJson), noted.ItemsStamp);

        // the same receipt again writes nothing; a changed one fetched elsewhere is noted as such
        Assert.Equal(0, (await FetchAsync(Receipt(1299), AccountSourceBook.RanOnEnvironment)).Receipts);
        Assert.Equal(noted.ItemsStamp, factory.Read(db => db.ReceiptProvenances.Single(p => p.ReceiptId == receiptId)).ItemsStamp);
        Assert.Equal(1, (await FetchAsync(Receipt(1349), AccountSourceBook.RanOnOwnMachine)).Receipts);
        var after = factory.Read(db => db.ReceiptProvenances.Single(p => p.ReceiptId == receiptId));
        Assert.Equal((AccountSourceBook.RanOnOwnMachine, ReceiptProvenances.ItemsStampOf(Row().FieldVersionsJson)), (after.RanOn, after.ItemsStamp));
        Assert.NotEqual(noted.ItemsStamp, after.ItemsStamp);
    }

    /// <summary>A receipt's figures land as stated, estimated (the mark) or missing (null, never zero); a receipt
    /// without a total is kept, and the lines-add-up verdict is written only where a check was made.</summary>
    [Theory]
    [InlineData("stated")]
    [InlineData("estimated")]
    [InlineData("missing")]
    public async Task A_receipt_s_figures_land_stated_estimated_or_missing(string kind)
    {
        var sub = $"receipt-figures-{kind}";
        var connectionId = $"conn-figures-{kind}";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        var receipt = JsonNode.Parse(FiguresReceipts[kind])!.AsObject();

        using (var scope = factory.Services.CreateScope())
        {
            var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
            var counts = (await ingest.IngestAsync(new ConnectorFetch(userId, MockStore, "Mock", connectionId, null), "receipt", [receipt], CancellationToken.None)).Counts;
            Assert.Equal((1, 0), (counts.Receipts, counts.Dropped));
        }

        var feedId = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef(connectionId), sub);
        var stored = factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.Entity == "receipt")).DataJson;
        Assert.Equal(FiguresStored[kind], stored);
    }

    private static readonly Dictionary<string, string> FiguresReceipts = new(StringComparer.Ordinal)
    {
        ["stated"] = """
            {"id":"rcp_f","external_id":"F-1","merchant":{"id":"m","name":"Voorbeeldwinkel"},"purchased_at":"2026-11-03T10:15:00+01:00",
             "total":{"value":1000,"currency":"EUR"},"reconciled":false,"total_is_derived":false,
             "items":[{"name":"Kaas","total":{"value":600,"currency":"EUR"}},{"name":"Melk","total":{"value":300,"currency":"EUR"}}]}
            """,
        ["estimated"] = """
            {"id":"rcp_f","external_id":"F-2","merchant":{"id":"m","name":"Voorbeeldwinkel"},"purchased_at":"2026-11-03T10:15:00+01:00",
             "total":{"value":900,"currency":"EUR"},"reconciled":false,"total_is_derived":true,
             "items":[{"name":"Kaas","quantity":2,"unit_price":{"value":300,"currency":"EUR"},"total":{"value":600,"currency":"EUR"},"total_is_derived":true},
                      {"name":"Melk","total":{"value":300,"currency":"EUR"}}]}
            """,
        ["missing"] = """
            {"id":"rcp_f","external_id":"F-3","merchant":{"id":"m","name":"Voorbeeldwinkel"},"purchased_at":"2026-11-03T10:15:00+01:00",
             "currency":"EUR","reconciled":false,"total_is_derived":false,
             "items":[{"name":"Kaas","total":{"value":600,"currency":"EUR"}},{"name":"Bezorging","kind":"fee"}]}
            """,
    };

    // a missing figure is an explicit null; a worked-out one carries the mark; the verdict only beside a stated total
    // whose lines all have a price
    private static readonly Dictionary<string, string> FiguresStored = new(StringComparer.Ordinal)
    {
        ["stated"] = """{"source":"mock-store-simple","date":"2026-11-03","totalCents":1000,"currency":"EUR","storeRef":"mock-store-simple:F-1","instanceId":"conn-figures-stated","merchant":"Voorbeeldwinkel","items":[{"name":"Kaas","totalCents":600},{"name":"Melk","totalCents":300}],"reconciled":false}""",
        ["estimated"] = """{"source":"mock-store-simple","date":"2026-11-03","totalCents":900,"currency":"EUR","storeRef":"mock-store-simple:F-2","instanceId":"conn-figures-estimated","totalSure":"est","merchant":"Voorbeeldwinkel","items":[{"name":"Kaas","qty":2,"unitCents":300,"totalCents":600,"sure":"est"},{"name":"Melk","totalCents":300}]}""",
        ["missing"] = """{"source":"mock-store-simple","date":"2026-11-03","totalCents":null,"currency":"EUR","storeRef":"mock-store-simple:F-3","instanceId":"conn-figures-missing","merchant":"Voorbeeldwinkel","items":[{"name":"Kaas","totalCents":600},{"name":"Bezorging","kind":"fee","totalCents":null}]}""",
    };

    [Fact]
    public async Task A_bank_sync_lands_accounts_in_their_feeds_and_the_transactions_behind_them()
    {
        const string sub = "bank-syncer";
        using var client = factory.ClientFor(sub);
        var (status, view) = await LoginAsync(client, MockBank, "conn-bank");
        Assert.Equal(HttpStatusCode.OK, status);
        var bundle = view["bundle"]!.GetValue<string>();

        var body = await SyncToTheEndAsync(client, MockBank, "conn-bank", bundle);
        var ingested = body["ingested"]!;
        Assert.True(ingested["accounts"]!.GetValue<int>() > 0, body.ToJsonString());
        Assert.True(ingested["transactions"]!.GetValue<int>() > 0, body.ToJsonString());
        Assert.Equal(0, ingested["dropped"]!.GetValue<int>());

        var user = factory.Read(db => db.Users.Single(u => u.Sub == sub));
        var refs = factory.Read(db => db.ConnectorAccountRefs.Where(a => a.UserId == user.Id).ToList());
        Assert.Equal(ingested["accounts"]!.GetValue<int>(), refs.Count);
        foreach (var reference in refs)
        {
            var account = factory.Read(db => db.EntityRows.Single(r => r.SpaceId == reference.FeedSpaceId && r.Entity == "account" && r.EntityId == reference.AccountEntityId));
            var data = JsonDocument.Parse(account.DataJson).RootElement;
            Assert.Equal(ConnectorIngest.Source, data.GetProperty("source").GetString());
            Assert.Equal(MockBank, data.GetProperty("provider").GetString());
            Assert.True(data.TryGetProperty("name", out _));
            Assert.True(data.TryGetProperty("type", out _));
            Assert.True(data.TryGetProperty("lastSyncedAt", out _));
            var isIban = !reference.AccountRef.StartsWith("CONN:", StringComparison.Ordinal);
            Assert.Equal(isIban ? ImportIds.FeedSpaceId(reference.AccountRef) : ImportIds.PersonalFeedSpaceId(reference.AccountRef, sub), reference.FeedSpaceId);
            if (isIban) Assert.Equal(reference.AccountRef, data.GetProperty("iban").GetString());
            Assert.True(factory.Read(db => db.FeedSpaces.Any(f => f.Id == reference.FeedSpaceId && f.OwnerUserId == user.Id)));
        }

        var transactions = factory.Read(db => db.EntityRows.Where(r => refs.Select(a => a.FeedSpaceId).Contains(r.SpaceId) && r.Entity == "transaction").ToList());
        Assert.Equal(ingested["transactions"]!.GetValue<int>(), transactions.Count);
        var tx = JsonDocument.Parse(transactions[0].DataJson).RootElement;
        Assert.Contains(refs, a => a.AccountEntityId == tx.GetProperty("accountId").GetString());
        Assert.Matches(@"^\d{4}-\d{2}-\d{2}$", tx.GetProperty("date").GetString());
        Assert.True(tx.TryGetProperty("amountCents", out _));
        Assert.True(tx.TryGetProperty("importRef", out _));
        AssertNothingStoredResembles(bundle);
    }

    [Fact]
    public async Task A_registry_sync_lands_liability_accounts_in_the_registry_feed()
    {
        const string sub = "registry-syncer";
        using var client = factory.ClientFor(sub);
        var (status, view) = await LoginAsync(client, MockRegistry, "conn-registry");
        Assert.Equal(HttpStatusCode.OK, status);
        var bundle = view["bundle"]!.GetValue<string>();

        var body = await SyncToTheEndAsync(client, MockRegistry, "conn-registry", bundle);
        Assert.True(body["ingested"]!["positions"]!.GetValue<int>() > 0, body.ToJsonString());

        var feedId = ImportIds.PersonalFeedSpaceId(ConnectorIngest.RegistryFeedRef, sub);
        var positions = factory.Read(db => db.EntityRows.Where(r => r.SpaceId == feedId && r.Entity == "account").ToList());
        Assert.Equal(body["ingested"]!["positions"]!.GetValue<int>(), positions.Count);
        foreach (var position in positions)
        {
            var data = JsonDocument.Parse(position.DataJson).RootElement;
            Assert.StartsWith($"acct:{MockRegistry}:", position.EntityId, StringComparison.Ordinal);
            Assert.Equal(ConnectorIngest.Source, data.GetProperty("source").GetString());
            Assert.Contains(data.GetProperty("type").GetString(), LiabilityTypes);
            Assert.True(data.GetProperty("originalCents").GetInt64() > 0);
            Assert.True(data.TryGetProperty("note", out _));
        }
    }

    [Fact]
    public async Task A_disconnect_removes_the_binding_and_a_stranger_cannot()
    {
        using var owner = factory.ClientFor("disconnect-owner");
        using var stranger = factory.ClientFor("disconnect-stranger");
        var (_, view) = await LoginAsync(owner, MockStore, "conn-bye");
        var sessionId = view["sessionId"]!.GetValue<string>();

        using var refused = await stranger.DeleteAsync($"/connectors/{MockStore}/sessions/{sessionId}");
        Assert.NotEqual(HttpStatusCode.OK, refused.StatusCode);
        Assert.True(factory.Read(db => db.ConnectorSessions.Any(s => s.Id == sessionId)));

        using var request = new HttpRequestMessage(HttpMethod.Delete, $"/connectors/{MockStore}/sessions/{sessionId}")
        {
            Content = JsonContent.Create(new { bundle = view["bundle"]!.GetValue<string>() }),
        };
        using var response = await owner.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var outcome = await response.Content.ReadFromJsonAsync<JsonObject>();
        Assert.NotNull(outcome!["loggedOut"]);
        Assert.False(factory.Read(db => db.ConnectorSessions.Any(s => s.Id == sessionId)));

        using var gone = await owner.GetAsync($"/connectors/{MockStore}/login/{sessionId}");
        Assert.Equal(HttpStatusCode.NotFound, gone.StatusCode);
    }

    [Fact]
    public async Task Removing_a_connection_settles_the_reserved_rows_it_tracked_and_forgets_its_accounts()
    {
        const string sub = "remove-settles";
        const string connectionId = "conn-removed";
        const string shared = "NL12MOCK0000000101";
        const string own = "NL12MOCK0000000102";
        using var owner = factory.ClientFor(sub);
        using var partner = factory.ClientFor("remove-settles-partner");
        using var stranger = factory.ClientFor("remove-settles-stranger");
        var (_, view) = await LoginAsync(owner, MockBank, connectionId);
        var sessionId = view["sessionId"]!.GetValue<string>();
        Assert.True((await partner.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        var partnerId = factory.Read(db => db.Users.Single(u => u.Sub == "remove-settles-partner").Id);

        using (var scope = factory.Services.CreateScope())
        {
            var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
            var ct = CancellationToken.None;
            var fetch = new ConnectorFetch(userId, MockBank, "Mock", connectionId, AccountSourceBook.RanOnEnvironment);
            await ingest.IngestAsync(fetch, "account", [BankAccount("acc_rm_shared", shared), BankAccount("acc_rm_own", own)], ct);
            var landed = await ingest.IngestAsync(fetch, "transaction", [Reserved("acc_rm_shared", "S-1"), Reserved("acc_rm_own", "O-1")], ct);
            await ingest.SettlePendingAsync(userId, MockBank, connectionId, ["acc_rm_shared", "acc_rm_own"], landed.PendingRows, ct);
            // the partner's own consent, run on this environment's machines, reaches the shared account: a live reference
            // that can take its reserved row over
            await ingest.IngestAsync(
                new ConnectorFetch(partnerId, MockBank, "Mock", "conn-partner", AccountSourceBook.RanOnEnvironment), "account", [BankAccount("acc_rm_partner", shared)], ct);
        }
        var sharedReserved = ImportIds.TransactionId(shared, "pending:S-1");
        var ownReserved = ImportIds.TransactionId(own, "pending:O-1");
        bool Deleted(string id) => factory.Read(db => db.EntityRows.Single(r => r.Entity == "transaction" && r.EntityId == id).Deleted);
        List<string> TrackedBy(string id) => factory.Read(db => db.ConnectorPendingTxs.Where(p => p.EntityId == id).Select(p => p.AccountRefId).ToList());
        async Task<List<string>> ListedAsync() =>
            [.. (await owner.GetFromJsonAsync<JsonArray>("/connectors/accounts"))!.Where(a => a!["connectionId"]!.GetValue<string>() == connectionId).Select(a => a!["accountId"]!.GetValue<string>())];
        Assert.Equal(2, (await ListedAsync()).Count);

        using var refused = await stranger.DeleteAsync($"/connectors/{MockBank}/sessions/{sessionId}");
        Assert.NotEqual(HttpStatusCode.OK, refused.StatusCode);
        Assert.Equal(2, factory.Read(db => db.ConnectorAccountRefs.Count(a => a.UserId == userId && a.ConnectionId == connectionId)));

        using var request = new HttpRequestMessage(HttpMethod.Delete, $"/connectors/{MockBank}/sessions/{sessionId}")
        {
            Content = JsonContent.Create(new { bundle = view["bundle"]!.GetValue<string>() }),
        };
        using var response = await owner.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.NotNull((await response.Content.ReadFromJsonAsync<JsonObject>())!["loggedOut"]);

        Assert.False(factory.Read(db => db.ConnectorAccountRefs.Any(a => a.UserId == userId && a.ConnectionId == connectionId)));
        Assert.Empty(await ListedAsync());
        Assert.False(Deleted(sharedReserved));
        Assert.Equal(["acc_rm_partner"], TrackedBy(sharedReserved));
        Assert.True(Deleted(ownReserved));
        Assert.Empty(TrackedBy(ownReserved));
    }

    [Fact]
    public async Task Removing_a_connection_whose_sign_in_had_ended_forgets_it_by_the_connection_the_app_names()
    {
        const string sub = "remove-ended";
        const string connectionId = "conn-ended";
        const string iban = "NL12MOCK0000000104";
        using var owner = factory.ClientFor(sub);
        var (sessionId, _, userId) = await BankWithReservedRowAsync(owner, sub, connectionId, iban, "E-1");
        // an ended sign-in drops its binding, while the connection waits in the app to be signed in again
        factory.Write(db => db.ConnectorSessions.RemoveRange(db.ConnectorSessions.Where(s => s.Id == sessionId)));
        int References() => factory.Read(db => db.ConnectorAccountRefs.Count(a => a.UserId == userId && a.ConnectionId == connectionId));

        // an app that names no connection is answered as before, and nothing of the connection is found
        using (var unnamed = await owner.DeleteAsync($"/connectors/{MockBank}/sessions/{sessionId}"))
        {
            Assert.Equal(HttpStatusCode.OK, unnamed.StatusCode);
            Assert.Equal(1, References());
        }
        using (var malformed = Removal(sessionId, "conn ended/../x"))
        using (var refused = await owner.SendAsync(malformed))
        {
            Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        }

        using var removal = Removal(sessionId, connectionId);
        using var response = await owner.SendAsync(removal);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.NotNull((await response.Content.ReadFromJsonAsync<JsonObject>())!["loggedOut"]);
        Assert.Equal(0, References());
        var reserved = ImportIds.TransactionId(iban, "pending:E-1");
        Assert.True(factory.Read(db => db.EntityRows.Single(r => r.Entity == "transaction" && r.EntityId == reserved).Deleted));
        Assert.False(factory.Read(db => db.ConnectorPendingTxs.Any(p => p.EntityId == reserved)));
    }

    [Fact]
    public async Task A_named_connection_that_is_somebody_elses_or_still_bound_is_left_alone()
    {
        using var owner = factory.ClientFor("named-owner");
        using var stranger = factory.ClientFor("named-stranger");
        var (endedSession, _, ownerId) = await BankWithReservedRowAsync(owner, "named-owner", "conn-named-ended", "NL12MOCK0000000105", "N-1");
        factory.Write(db => db.ConnectorSessions.RemoveRange(db.ConnectorSessions.Where(s => s.Id == endedSession)));
        var (oldSession, _, _) = await BankWithReservedRowAsync(owner, "named-owner", "conn-named-bound", "NL12MOCK0000000106", "N-2");
        // signed in again: the connection is bound under a newer session, the old session id still in a device's hands
        var (_, again) = await LoginAsync(owner, MockBank, "conn-named-bound");
        Assert.NotEqual(oldSession, again["sessionId"]!.GetValue<string>());
        int References(string connectionId) => factory.Read(db => db.ConnectorAccountRefs.Count(a => a.UserId == ownerId && a.ConnectionId == connectionId));

        // the party answers "no such session" to the stranger, which reads as ended: only the caller's own references may follow
        using (var removal = Removal(endedSession, "conn-named-ended"))
        using (var foreign = await stranger.SendAsync(removal))
        {
            Assert.Equal("unsupported_resource", (await foreign.Content.ReadFromJsonAsync<JsonObject>())!["error"]!["code"]!.GetValue<string>());
            Assert.Equal(1, References("conn-named-ended"));
        }
        using (var removal = Removal(oldSession, "conn-named-bound"))
        using (var stale = await owner.SendAsync(removal))
        {
            Assert.Equal(HttpStatusCode.OK, stale.StatusCode);
            Assert.Equal(1, References("conn-named-bound"));
        }
        Assert.False(factory.Read(db => db.EntityRows.Single(r => r.Entity == "transaction" && r.EntityId == ImportIds.TransactionId("NL12MOCK0000000105", "pending:N-1")).Deleted));
        Assert.False(factory.Read(db => db.EntityRows.Single(r => r.Entity == "transaction" && r.EntityId == ImportIds.TransactionId("NL12MOCK0000000106", "pending:N-2")).Deleted));
    }

    [Fact]
    public async Task The_binding_tables_hold_ids_and_state_only()
    {
        // write-path scan: no persisted field may carry a bundle, input or credential, except the household-agent pointer (§5.5),
        // which the client-custody flows above prove stays empty
        var entities = factory.Read(db => db.Model.GetEntityTypes()
            .Where(e => e.ClrType.Namespace == typeof(ConnectorSession).Namespace)
            .Select(e => e.ClrType)
            .ToList());
        Assert.Equal(4, entities.Count);   // sessions, account references, the pending mirror (§15), the banks' fetch counts
        foreach (var property in entities.SelectMany(e => e.GetProperties()).Where(p => p.Name != nameof(ConnectorSession.KeptBundle)))
        {
            Assert.DoesNotMatch("(?i)bundle|input|credential|secret|token|password", property.Name);
        }
        Assert.Equal(
            // PendingArtifactsJobId (#441 L1) is a job id: the open question a scheduled failure left, never the picture itself.
            // BackfillSince/Until (#460) are the days older history still spans. ReplacesSessionId names the session a renewal ends
            // FetchedTo and History* (#838) are days and a job's id: where a shop's older receipts stand
            ["BackfillSince", "BackfillUntil", "ConnectionId", "CreatedAt", "FetchedTo", "HistoryDoneAt", "HistoryJobId", "HistoryTriedAt", "Id", "KeptBundle", "Label", "LastScheduledSyncAt", "LastScheduleError", "LastSeenAt", "PendingArtifactsJobId", "Provider", "ReplacesSessionId", "ScheduleNotBefore", "State", "UserId"],
            typeof(ConnectorSession).GetProperties().Select(p => p.Name).Order().ToArray());
        Assert.Equal(
            // Identity (#491) is the party's opaque hash naming an account across consents — a reference like the rest
            ["AccountEntityId", "AccountRef", "ConnectionId", "Currency", "Excluded", "ExternalId", "FeedSpaceId", "Id", "Identity", "Provider", "SeenAt", "UserId"],
            typeof(ConnectorAccountRef).GetProperties().Select(p => p.Name).Order().ToArray());
        Assert.Equal(
            // counts only, never whose
            ["AccountRef", "Count", "Day", "Provider"],
            typeof(BankFetchDay).GetProperties().Select(p => p.Name).Order().ToArray());
    }

    [Fact]
    public async Task Household_agents_enrol_with_a_command_the_person_can_paste()
    {
        using var client = factory.ClientFor("agent-owner");

        using var enrol = await client.PostAsJsonAsync("/connectors/agents/enrollment", new { name = "the kitchen laptop" });
        Assert.Equal(HttpStatusCode.OK, enrol.StatusCode);
        var minted = await enrol.Content.ReadFromJsonAsync<JsonObject>();
        var code = minted!["code"]!.GetValue<string>();
        Assert.False(string.IsNullOrEmpty(code));
        Assert.Equal(ConnectorApiFactory.AgentPublicUrl, minted["controlPlaneUrl"]!.GetValue<string>());
        Assert.Contains($"ENROLLMENT_CODE={code}", minted["composeCommand"]!.GetValue<string>(), StringComparison.Ordinal);
        Assert.True(minted["expiresAt"]!.GetValue<DateTimeOffset>() > DateTimeOffset.UtcNow);

        var agents = await client.GetFromJsonAsync<JsonObject>("/connectors/agents");
        Assert.NotNull(agents!["agents"]);

        using var unknown = await client.DeleteAsync("/connectors/agents/agt_00000000000000000000000000");
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
    }

    [Fact]
    public async Task A_provider_the_catalogue_does_not_carry_is_unknown()
    {
        using var client = factory.ClientFor("unknown-provider");
        using var response = await client.PostAsJsonAsync("/connectors/no-such-provider/sync", new { connectionId = "c", bundle = "sb_v1.x" });
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var error = (await response.Content.ReadFromJsonAsync<JsonObject>())!["error"]!;
        Assert.Equal("unsupported_resource", error["code"]!.GetValue<string>());
    }

    [Fact]
    public async Task A_bundle_from_another_subject_does_not_sync()
    {
        using var owner = factory.ClientFor("bundle-owner");
        using var thief = factory.ClientFor("bundle-thief");
        var (_, view) = await LoginAsync(owner, MockStore, "conn-stolen");
        var bundle = view["bundle"]!.GetValue<string>();

        using var response = await thief.PostAsJsonAsync($"/connectors/{MockStore}/sync", new { connectionId = "conn-stolen", bundle });
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        var error = (await response.Content.ReadFromJsonAsync<JsonObject>())!["error"]!;
        Assert.Equal("session_expired", error["code"]!.GetValue<string>());
        Assert.Equal("reauth", error["userAction"]!.GetValue<string>());
        Assert.False(factory.Read(db => db.ConnectorSessions.Any(s => s.ConnectionId == "conn-stolen" && s.UserId != db.Users.Single(u => u.Sub == "bundle-owner").Id)));
    }

    /// 200 inline or 202 with a job are both correct, and which arrives depends on load (the test host's one-second
    /// window makes 202 routine on CI); the answer is the sum of both.
    private static async Task<JsonObject> SyncToTheEndAsync(HttpClient client, string provider, string connectionId, string bundle, string? since = null)
    {
        using var sync = await client.PostAsJsonAsync($"/connectors/{provider}/sync", new { connectionId, bundle, since });
        var first = await sync.Content.ReadFromJsonAsync<JsonObject>();
        Assert.True(sync.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, first!.ToJsonString());
        if (sync.StatusCode == HttpStatusCode.OK) return first;

        var jobId = first["jobId"]!.GetValue<string>();
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (clock.Elapsed < TimeSpan.FromSeconds(30))
        {
            var job = await client.GetFromJsonAsync<JsonObject>($"/connectors/{provider}/jobs/{jobId}");
            var state = job!["state"]!.GetValue<string>();
            if (state == "succeeded") break;
            Assert.False(state is "failed" or "expired", job.ToJsonString());
            await Task.Delay(150);
        }

        using var collect = await client.PostAsJsonAsync($"/connectors/{provider}/jobs/{jobId}/collect", new { bundle });
        var collected = await collect.Content.ReadFromJsonAsync<JsonObject>();
        Assert.True(collect.StatusCode == HttpStatusCode.OK, collected!.ToJsonString());

        var ingested = new JsonObject();
        foreach (var key in new[] { "records", "receipts", "accounts", "transactions", "positions", "dropped" })
        {
            ingested[key] = (first["ingested"]?[key]?.GetValue<int>() ?? 0) + (collected["ingested"]?[key]?.GetValue<int>() ?? 0);
        }
        var body = new JsonObject
        {
            ["sessionId"] = first["sessionId"]?.GetValue<string>(),
            ["state"] = "active",
            ["ingested"] = ingested,
        };
        var session = collected["session"] ?? first["session"];
        if (session is not null) body["session"] = session.DeepClone();
        return body;
    }

    /// <summary>A bank connection whose one account carries one reserved row the connection tracks.</summary>
    private async Task<(string SessionId, string Bundle, Guid UserId)> BankWithReservedRowAsync(
        HttpClient client, string sub, string connectionId, string iban, string reference)
    {
        var (_, view) = await LoginAsync(client, MockBank, connectionId);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        var accountId = $"acc_{reference}";
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        await ingest.IngestAsync(userId, MockBank, "Mock", connectionId, "account", [BankAccount(accountId, iban)], CancellationToken.None);
        var landed = await ingest.IngestAsync(userId, MockBank, "Mock", connectionId, "transaction", [Reserved(accountId, reference)], CancellationToken.None);
        await ingest.SettlePendingAsync(userId, MockBank, connectionId, [accountId], landed.PendingRows, CancellationToken.None);
        return (view["sessionId"]!.GetValue<string>(), view["bundle"]!.GetValue<string>(), userId);
    }

    private static HttpRequestMessage Removal(string sessionId, string connectionId) =>
        new(HttpMethod.Delete, $"/connectors/{MockBank}/sessions/{sessionId}") { Content = JsonContent.Create(new { connectionId }) };

    private static JsonObject BankAccount(string id, string iban) =>
        new() { ["id"] = id, ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current" };

    private static JsonObject Reserved(string account, string reference) => new()
    {
        ["id"] = $"txn_{reference}",
        ["external_id"] = $"pending:{reference}",
        ["account_id"] = account,
        ["booked_at"] = "2026-10-06",
        ["amount"] = new JsonObject { ["value"] = -1300L, ["currency"] = "EUR" },
        ["counterparty"] = new JsonObject { ["name"] = "Corner shop" },
        ["description"] = "Corner shop",
    };

    private static async Task<(HttpStatusCode Status, JsonObject View)> LoginAsync(HttpClient client, string provider, string connectionId)
    {
        using var response = await client.PostAsJsonAsync($"/connectors/{provider}/login", new
        {
            connectionId,
            inputs = Credentials,
            label = "Shop of mine",
        });
        var view = await response.Content.ReadFromJsonAsync<JsonObject>();
        return (response.StatusCode, view!);
    }

    private void AssertNothingStoredResembles(string bundle)
    {
        var fingerprint = bundle[..Math.Min(40, bundle.Length)];
        var hits = factory.Read(db =>
            db.ConnectorSessions.AsEnumerable().Count(s =>
                (s.Label ?? string.Empty).Contains(fingerprint, StringComparison.Ordinal)
                // client custody: the relay never keeps the bundle (§5.5 keeps only a household agent's pointer)
                || (s.KeptBundle ?? string.Empty).Contains(fingerprint, StringComparison.Ordinal))
            + db.EntityRows.AsEnumerable().Count(r => r.DataJson.Contains(fingerprint, StringComparison.Ordinal))
            + db.SyncOps.AsEnumerable().Count(o => o.PayloadJson.Contains(fingerprint, StringComparison.Ordinal)));
        Assert.Equal(0, hits);
    }
}
