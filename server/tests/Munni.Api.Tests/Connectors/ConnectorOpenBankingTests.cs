using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using BankConnector.Adapters.MockBank;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

public class ConnectorOpenBankingTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string Consent = MockBankConsentAdapter.ProviderId;
    private const string Admin = "openid profile admin";
    private const string ReturnUrl = "https://app.test/gc-callback";

    [Fact]
    public async Task A_consent_is_kept_by_the_relay_and_the_scheduler_fetches_it_without_a_device_in_the_banks_hour()
    {
        const string sub = "consent-keeper";
        var (sessionId, userId) = await ConnectAsync(sub, "conn-consent");
        var row = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
        Assert.NotNull(row.KeptBundle);   // server custody: the consent id and the accounts, never a secret
        Assert.Equal("active", row.State);

        var service = factory.Services.GetRequiredService<ConnectorScheduleService>();
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));   // a session that never ran is due at once
        row = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
        Assert.Null(row.LastScheduleError);
        Assert.NotNull(row.LastScheduledSyncAt);
        var feedId = ImportIds.FeedSpaceId(MockBankLedger.CurrentIban);
        Assert.True(factory.Read(db => db.EntityRows.Count(r => r.SpaceId == feedId && r.Entity == "transaction")) > 0);
        var reference = factory.Read(db => db.ConnectorAccountRefs.First(a => a.UserId == userId && a.AccountRef == ImportIds.Normalize(MockBankLedger.CurrentIban)));
        Assert.Equal("conn-consent", reference.ConnectionId);

        using var operatorClient = factory.ClientFor("the-quota-operator", scope: Admin);
        var status = await operatorClient.GetFromJsonAsync<JsonObject>("/lab/status");
        var party = status!["providers"]!.AsArray().OfType<JsonObject>().Single(p => p["providerId"]!.GetValue<string>() == Consent);
        Assert.Equal(4, party["quota"]!["limit"]!.GetValue<int>());
        Assert.Equal(3, party["quota"]!["remaining"]!.GetValue<int>());

        Assert.Equal(0, await service.RunOnceAsync(CancellationToken.None));

        using var scope = factory.Services.CreateScope();
        var relay = scope.ServiceProvider.GetRequiredService<ConnectorRelay>();
        var manifest = await relay.Catalogue.ProviderAsync(relay.Client, Consent, CancellationToken.None);
        Assert.NotNull(manifest);
        var clock = new ConnectorUnitTests.TestClock(new DateTimeOffset(2026, 9, 30, 1, 0, 0, TimeSpan.Zero));   // 03:00 in Amsterdam
        var timed = new ConnectorScheduleService(factory.Services.GetRequiredService<IServiceScopeFactory>(), clock, NullLogger<ConnectorScheduleService>.Instance);
        var probe = new ConnectorSession { Id = "ses_probe", Provider = Consent, ConnectionId = "c", State = "active", LastScheduledSyncAt = clock.GetUtcNow().AddHours(-21) };
        var amsterdam = BankZones.ZoneFor(MockBankLedger.CurrentIban);
        Assert.True(timed.IsDue(probe, manifest, amsterdam));
        probe.LastScheduledSyncAt = clock.GetUtcNow();
        clock.Advance(TimeSpan.FromHours(2));                                   // 05:00 local: not the hour, and today's run is done
        Assert.False(timed.IsDue(probe, manifest, amsterdam));
        clock.Advance(TimeSpan.FromHours(22));                                  // 03:00 local, the next day
        Assert.True(timed.IsDue(probe, manifest, amsterdam));
        probe.ScheduleNotBefore = clock.GetUtcNow().AddHours(1);
        Assert.False(timed.IsDue(probe, manifest, amsterdam));
        Assert.Equal(amsterdam, await ConnectorScheduleService.ZoneOfAsync(relay.Db, row, manifest, CancellationToken.None));

        timed.Refused(probe, "rate_limited", 1800);
        Assert.Equal(clock.GetUtcNow().AddSeconds(1800), probe.ScheduleNotBefore);
        Assert.Equal("active", probe.State);
        timed.Refused(probe, "rate_limited", null);
        Assert.Equal(clock.GetUtcNow() + ConnectorScheduleService.RateLimitStandDown, probe.ScheduleNotBefore);
        timed.Refused(probe, "consent_expired", null);
        Assert.Equal("needs_reauth", probe.State);
        Assert.Null(probe.KeptBundle);
    }

    [Fact]
    public async Task The_overlay_fills_only_what_nobody_said_a_device_s_category_outranks_it_before_and_after()
    {
        const string sub = "overlay-floor";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        const string iban = "NL91MOCK0000000778";
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-floor", "account",
            [new JsonObject { ["id"] = "acc_floor", ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current" }], ct);
        var reference = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_floor"));
        var spaceId = $"space_{Guid.NewGuid():N}";
        await client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
            [new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "space", spaceId, new Dictionary<string, JsonElement> { ["name"] = JsonSerializer.SerializeToElement("Floor") }, ServerHlc.Now(0))]));
        Assert.True((await client.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(reference.FeedSpaceId, reference.AccountEntityId, "2026-01-01"))).IsSuccessStatusCode);

        // filed BEFORE the party's facts landed (a device attached the account itself, or a whole-history re-overlay)
        var bookedId = ImportIds.TransactionId(ImportIds.Normalize(iban), "REF-F1");
        var metaId = ImportIds.TxMetaId(spaceId, bookedId);
        var filed = new Dictionary<string, JsonElement> { ["txId"] = JsonSerializer.SerializeToElement(bookedId), ["catId"] = JsonSerializer.SerializeToElement("tuition"), ["needsReview"] = JsonSerializer.SerializeToElement(0) };
        await client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "txMeta", metaId, filed, "000000200-0000-dev1")]));
        var tx = Tx("txn_f1", "REF-F1", "2026-09-28", -1250, "Albert Heijn", "Albert Heijn 1350 AMSTERDAM");
        tx["account_id"] = "acc_floor";
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-floor", "transaction", [tx], ct);
        var meta = factory.Read(db => db.EntityRows.Single(r => r.SpaceId == spaceId && r.Entity == "txMeta" && r.EntityId == metaId));
        Assert.Contains("\"catId\":\"tuition\"", meta.DataJson);   // the overlay filled nothing the person had said
        Assert.Contains("\"needsReview\":0", meta.DataJson);
        Assert.Contains("\"txType\":\"expense\"", meta.DataJson);   // ...and only what nobody had
        Assert.Contains($"\"txType\":\"{ServerHlc.Floor}\"", meta.FieldVersionsJson);

        // a row the party filed first: the prediction stands until a device speaks, and any device stamp wins
        var later = Tx("txn_f2", "REF-F2", "2026-09-29", -300, "NS", "NS Reizigers");
        later["account_id"] = "acc_floor";
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-floor", "transaction", [later], ct);
        var laterMetaId = ImportIds.TxMetaId(spaceId, ImportIds.TransactionId(ImportIds.Normalize(iban), "REF-F2"));
        Assert.Contains($"\"catId\":\"{ServerHlc.Floor}\"", factory.Read(db => db.EntityRows.Single(r => r.SpaceId == spaceId && r.EntityId == laterMetaId).FieldVersionsJson));
        var chosen = new Dictionary<string, JsonElement> { ["catId"] = JsonSerializer.SerializeToElement("transport"), ["needsReview"] = JsonSerializer.SerializeToElement(0) };
        await client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "txMeta", laterMetaId, chosen, "000000001-0000-dev1")]));
        Assert.Contains("\"catId\":\"transport\"", factory.Read(db => db.EntityRows.Single(r => r.SpaceId == spaceId && r.EntityId == laterMetaId).DataJson));
    }

    private sealed class CapturingLogger : Microsoft.Extensions.Logging.ILogger<ConnectorIngest>
    {
        public List<string> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(Microsoft.Extensions.Logging.LogLevel logLevel) => true;

        public void Log<TState>(
            Microsoft.Extensions.Logging.LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) => Lines.Add(formatter(state, exception));
    }

    [Fact]
    public async Task Rows_that_name_an_account_the_relay_never_saw_are_dropped_and_the_log_counts_them_without_naming_the_account()
    {
        const string sub = "orphan-rows";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        const string iban = "NL91MOCK0000000881";
        // a party may use the IBAN itself as its account id: the log must never carry it
        const string stranger = "NL91MOCK0000000999";
        var log = new CapturingLogger();
        using var scope = factory.Services.CreateScope();
        var ingest = ActivatorUtilities.CreateInstance<ConnectorIngest>(scope.ServiceProvider, log);
        var ct = CancellationToken.None;
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-orphan", "account",
            [new JsonObject { ["id"] = "acc_known", ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current" }], ct);

        JsonObject Row(string id, string reference, string accountId)
        {
            var tx = Tx(id, reference, "2026-11-10", -500, "Shop", "Shop 1");
            tx["account_id"] = accountId;
            return tx;
        }
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-orphan", "transaction",
            [Row("t1", "REF-K1", "acc_known"), Row("t2", "REF-S1", stranger), Row("t3", "REF-S2", stranger), Row("t4", "REF-O1", "acc_other")], ct);

        var feedId = ImportIds.FeedSpaceId(iban);
        Assert.Equal(1, factory.Read(db => db.EntityRows.Count(r => r.SpaceId == feedId && r.Entity == "transaction")));
        var line = Assert.Single(log.Lines, l => l.Contains("transactions dropped", StringComparison.Ordinal));
        Assert.Contains("3 of 4 transactions dropped", line);
        Assert.Contains("3 name one of 2 accounts", line);
        Assert.DoesNotContain(stranger, string.Join('\n', log.Lines));
        Assert.DoesNotContain("acc_other", string.Join('\n', log.Lines));
    }

    [Fact]
    public async Task An_open_banking_feed_is_never_taken_over_by_a_lesser_party_feeding_the_same_account()
    {
        const string sub = "feed-rank";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        const string iban = "NL91MOCK0000000779";
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;
        JsonObject Account(string id, long balance) => new() { ["id"] = id, ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current", ["balance"] = new JsonObject { ["amount"] = new JsonObject { ["value"] = balance, ["currency"] = "EUR" } } };
        string Row() => factory.Read(db => db.EntityRows.Single(r => r.Entity == "account" && r.EntityId == db.ConnectorAccountRefs.Single(a => a.Id == "acc_rank_eb").AccountEntityId && r.SpaceId == db.ConnectorAccountRefs.Single(a => a.Id == "acc_rank_eb").FeedSpaceId).DataJson);

        await ingest.IngestAsync(userId, "enablebanking", "Enable Banking", "conn-eb", "account", [Account("acc_rank_eb", 10_000)], ct);
        Assert.Contains("\"provider\":\"enablebanking\"", Row());
        Assert.Contains("\"connectionId\":\"conn-eb\"", Row());

        // the bank's own login reaches the same IBAN: its balance lands, the account stays Enable Banking's
        await ingest.IngestAsync(userId, "ing-nl", "ING", "conn-ing", "account", [Account("acc_rank_ing", 12_000)], ct);
        var afterIng = Row();
        Assert.Contains("\"balanceCents\":12000", afterIng);
        Assert.Contains("\"provider\":\"enablebanking\"", afterIng);
        Assert.Contains("\"connectionId\":\"conn-eb\"", afterIng);
        Assert.DoesNotContain("conn-ing", afterIng);

        // another open-banking consent takes the stamps over (equal rank), the bank login still cannot
        await ingest.IngestAsync(userId, "gocardless", "GoCardless", "conn-gc", "account", [Account("acc_rank_gc", 12_500)], ct);
        Assert.Contains("\"connectionId\":\"conn-gc\"", Row());
        await ingest.IngestAsync(userId, "ing-nl", "ING", "conn-ing", "account", [Account("acc_rank_ing", 13_000)], ct);
        Assert.Contains("\"connectionId\":\"conn-gc\"", Row());
        Assert.Contains("\"provider\":\"gocardless\"", Row());

        const string own = "NL91MOCK0000000780";
        await ingest.IngestAsync(userId, "ing-nl", "ING", "conn-ing", "account", [new JsonObject { ["id"] = "acc_rank_solo", ["external_id"] = own, ["iban"] = own, ["display_name"] = "Spaar", ["currency"] = "EUR", ["type"] = "savings" }], ct);
        var solo = factory.Read(db => db.EntityRows.Single(r => r.Entity == "account" && r.EntityId == db.ConnectorAccountRefs.Single(a => a.Id == "acc_rank_solo").AccountEntityId).DataJson);
        Assert.Contains("\"provider\":\"ing-nl\"", solo);
        Assert.Contains("\"connectionId\":\"conn-ing\"", solo);
        // #536: the bank's own connector says what the account is; the open-banking account above says nothing of the kind
        Assert.Contains("\"partyType\":\"savings\"", solo);
        Assert.DoesNotContain("partyType", Row());
    }

    [Fact]
    public async Task The_pending_mirror_follows_the_bank_and_the_overlay_predicts_where_the_account_is_attached()
    {
        const string sub = "pending-mirror";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);   // provisions the user
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        const string iban = "NL91MOCK0000000777";
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;

        var accounts = await ingest.IngestAsync(userId, Consent, "Mock", "conn-mirror", "account",
            [new JsonObject { ["id"] = "acc_mirror", ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current", ["institution"] = "MOCK_NL" }], ct);
        Assert.Equal(1, accounts.Counts.Accounts);
        var reference = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_mirror"));
        Assert.Equal("conn-mirror", reference.ConnectionId);
        // the institution the lookup listed rides the account row, so the app shows the same logo
        Assert.Contains("\"bankId\":\"MOCK_NL\"", factory.Read(db => db.EntityRows.Single(r => r.SpaceId == reference.FeedSpaceId && r.EntityId == reference.AccountEntityId).DataJson));

        var spaceId = $"space_{Guid.NewGuid():N}";
        await client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
            [new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "space", spaceId, new Dictionary<string, JsonElement> { ["name"] = JsonSerializer.SerializeToElement("Mirror") }, ServerHlc.Now(0))]));
        var attached = await client.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(reference.FeedSpaceId, reference.AccountEntityId, "2026-01-01"));
        Assert.True(attached.IsSuccessStatusCode, await attached.Content.ReadAsStringAsync());

        var landed = await ingest.IngestAsync(userId, Consent, "Mock", "conn-mirror", "transaction",
            [Tx("txn_1", "REF-1", "2026-09-28", -1250, "Albert Heijn", "Albert Heijn 1350 AMSTERDAM"), Tx("txn_2", "pending:P-1", "2026-09-30", -300, "NS", "NS Reizigers")], ct);
        Assert.Equal(2, landed.Counts.Transactions);
        var pendingRow = Assert.Single(landed.PendingRows);
        Assert.Equal("acc_mirror", pendingRow.AccountRefId);
        Assert.Equal(1, landed.NewBySpace[spaceId]);   // the booked row; the reserved one is told when the bank books it
        var pendingId = ImportIds.TransactionId(ImportIds.Normalize(iban), "pending:P-1");
        Assert.Contains("\"pending\":1", factory.Read(db => db.EntityRows.Single(r => r.SpaceId == reference.FeedSpaceId && r.EntityId == pendingId).DataJson));
        var bookedId = ImportIds.TransactionId(ImportIds.Normalize(iban), "REF-1");
        var meta = factory.Read(db => db.EntityRows.Single(r => r.SpaceId == spaceId && r.Entity == "txMeta" && r.EntityId == ImportIds.TxMetaId(spaceId, bookedId)));
        // every fetched row waits in the review, keyword suggestion included: the person still confirms
        Assert.Contains("\"catId\":\"groceries\"", meta.DataJson);
        Assert.Contains("\"needsReview\":1", meta.DataJson);
        Assert.DoesNotContain("uncategorized", meta.DataJson);
        Assert.Empty(factory.Read(db => db.EntityRows.Where(r => r.SpaceId == spaceId && r.Entity == "txMeta" && r.EntityId == ImportIds.TxMetaId(spaceId, pendingId)).ToList()));

        Assert.Equal(0, await ingest.SettlePendingAsync(userId, Consent, "conn-mirror", ["acc_mirror"], landed.PendingRows, ct));
        Assert.Equal(1, factory.Read(db => db.ConnectorPendingTxs.Count(p => p.AccountRefId == "acc_mirror")));
        // a pass that did not carry the account says nothing about its reserved rows
        Assert.Equal(0, await ingest.SettlePendingAsync(userId, Consent, "conn-mirror", [], [], ct));
        Assert.Equal(1, factory.Read(db => db.ConnectorPendingTxs.Count(p => p.AccountRefId == "acc_mirror")));
        Assert.Equal(1, await ingest.SettlePendingAsync(userId, Consent, "conn-mirror", ["acc_mirror"], [], ct));
        Assert.True(factory.Read(db => db.EntityRows.Single(r => r.SpaceId == reference.FeedSpaceId && r.EntityId == pendingId).Deleted));
        Assert.Equal(0, factory.Read(db => db.ConnectorPendingTxs.Count(p => p.AccountRefId == "acc_mirror")));
    }

    /// #610: a nightly fetch told every space attached to any account of the connection the whole count - also a space
    /// whose account brought nothing new, and a reserved row the bank books later under a new reference.
    [Fact]
    public async Task A_fetch_counts_for_each_space_the_booked_rows_that_are_new_to_it()
    {
        const string sub = "new-by-space";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        const string paying = "NL91MOCK0000000791";
        const string saving = "NL91MOCK0000000792";
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;
        JsonObject Account(string id, string iban) => new() { ["id"] = id, ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Rekening", ["currency"] = "EUR", ["type"] = "current" };
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-new", "account", [Account("acc_pay", paying), Account("acc_save", saving)], ct);

        async Task<string> SpaceAsync(string name, string accountId, string historyFrom)
        {
            var spaceId = $"space_{Guid.NewGuid():N}";
            await client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
                [new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "space", spaceId, new Dictionary<string, JsonElement> { ["name"] = JsonSerializer.SerializeToElement(name) }, ServerHlc.Now(0))]));
            var reference = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == accountId));
            var attached = await client.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(reference.FeedSpaceId, reference.AccountEntityId, historyFrom));
            Assert.True(attached.IsSuccessStatusCode, await attached.Content.ReadAsStringAsync());
            return spaceId;
        }
        var household = await SpaceAsync("Household", "acc_pay", "2026-01-01");
        var savings = await SpaceAsync("Savings", "acc_save", "2026-01-01");
        var sinceOctober = await SpaceAsync("Since October", "acc_pay", "2026-10-01");

        static JsonObject On(string accountId, JsonObject tx)
        {
            tx["account_id"] = accountId;
            return tx;
        }
        JsonObject Interest() => On("acc_save", Tx("txn_s1", "REF-S1", "2026-09-20", 5000, "Rente", "Rente derde kwartaal"));
        var first = await ingest.IngestAsync(userId, Consent, "Mock", "conn-new", "transaction", [Interest()], ct);
        Assert.Equal(1, Assert.Single(first.NewBySpace, s => s.Key == savings).Value);

        var night = await ingest.IngestAsync(userId, Consent, "Mock", "conn-new", "transaction",
        [
            On("acc_pay", Tx("txn_p1", "REF-P1", "2026-09-28", -1250, "Albert Heijn", "Albert Heijn 1350 AMSTERDAM")),
            On("acc_pay", Tx("txn_p2", "REF-P2", "2026-09-29", -300, "NS", "NS Reizigers")),
            On("acc_pay", Tx("txn_p3", "pending:P-3", "2026-09-30", -900, "Jumbo", "Jumbo 1234 UTRECHT")),
            Interest(),
        ], ct);
        Assert.Equal(2, Assert.Single(night.NewBySpace).Value);
        Assert.Equal(household, night.NewBySpace.Keys.Single());
        // a space that shows the account from a later day on is not told about rows it does not show
        Assert.DoesNotContain(sinceOctober, night.NewBySpace.Keys);

        var again = await ingest.IngestAsync(userId, Consent, "Mock", "conn-new", "transaction",
            [On("acc_pay", Tx("txn_p1", "REF-P1", "2026-09-28", -1250, "Albert Heijn", "Albert Heijn 1350 AMSTERDAM")), Interest()], ct);
        Assert.Empty(again.NewBySpace);
    }

    [Fact]
    public async Task The_schedulers_fetch_tells_a_space_its_own_count_and_says_nothing_about_a_deleted_one()
    {
        const string sub = "told-by-space";
        var (_, userId) = await ConnectAsync(sub, "conn-told");
        using var client = factory.ClientFor(sub);
        var endpoint = $"https://fcm.googleapis.com/fcm/send/{sub}";
        Assert.True((await client.PostAsJsonAsync("/me/push-subscriptions", new Munni.Api.Push.SubscribeRequest(endpoint, "p", "a"))).IsSuccessStatusCode);

        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        const string iban = MockBankLedger.CurrentIban;
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-told", "account",
            [new JsonObject { ["id"] = "acc_told", ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current" }], CancellationToken.None);
        var reference = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_told"));
        async Task<string> SpaceAsync(string name)
        {
            var spaceId = $"space_{Guid.NewGuid():N}";
            await client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
                [new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "space", spaceId, new Dictionary<string, JsonElement> { ["name"] = JsonSerializer.SerializeToElement(name) }, ServerHlc.Now(0))]));
            Assert.True((await client.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(reference.FeedSpaceId, reference.AccountEntityId, "2026-01-01"))).IsSuccessStatusCode);
            return spaceId;
        }
        var household = await SpaceAsync("Household");
        var deleted = await SpaceAsync("Old household");
        await client.PostAsJsonAsync($"/sync/{deleted}/push", new PushRequest("dev1",
            [new SyncOpDto(Guid.NewGuid().ToString("N"), deleted, "space", deleted, [], ServerHlc.Now(1), Deleted: true)]));

        var service = factory.Services.GetRequiredService<ConnectorScheduleService>();
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));

        var told = Assert.Single(factory.Pushes.SentTo(endpoint));
        using var payload = JsonDocument.Parse(told);
        Assert.Equal("new-transactions", payload.RootElement.GetProperty("type").GetString());
        Assert.Equal(household, payload.RootElement.GetProperty("spaceId").GetString());
        Assert.Equal("Household", payload.RootElement.GetProperty("spaceName").GetString());
        var waiting = factory.Read(db => db.EntityRows.Count(r => r.SpaceId == household && r.Entity == "txMeta"));
        Assert.True(waiting > 0);
        Assert.Equal(waiting, payload.RootElement.GetProperty("count").GetInt32());
    }

    [Fact]
    public async Task The_relay_lists_a_partys_options_vendors_a_logo_and_the_operator_reads_the_inventory()
    {
        using var client = factory.ClientFor("lookup-user");
        var options = await client.GetFromJsonAsync<JsonObject>($"/connectors/{Consent}/options/institution?q=mock&country=NL");
        var first = options!["options"]!.AsArray().OfType<JsonObject>().First();
        Assert.Equal(MockBankConsentAdapter.Institution, first["value"]!.GetValue<string>());
        Assert.True(first["hasLogo"]!.GetValue<bool>());

        using var logo = await client.GetAsync($"/connectors/{Consent}/options/institution/{Token(MockBankConsentAdapter.Institution)}/logo");
        Assert.Equal(HttpStatusCode.OK, logo.StatusCode);
        Assert.Equal("image/png", logo.Content.Headers.ContentType?.MediaType);
        Assert.Equal("public, max-age=2592000, immutable", logo.Headers.CacheControl?.ToString());
        Assert.Equal("nosniff", Assert.Single(logo.Headers.GetValues("X-Content-Type-Options")));
        // #655: a plain image tag names no origin, and what the browser keeps of its answer serves the CORS read too
        Assert.Equal("*", Assert.Single(logo.Headers.GetValues("Access-Control-Allow-Origin")));
        Assert.False(logo.Headers.Contains("Vary"));
        // an image tag sends no token: the logo stays open while everything else asks who is calling
        using var tagFetch = await factory.CreateClient().GetAsync($"/connectors/{Consent}/options/institution/{Token(MockBankConsentAdapter.Institution)}/logo");
        Assert.Equal(HttpStatusCode.OK, tagFetch.StatusCode);
        using var asked = new HttpRequestMessage(HttpMethod.Get, $"/connectors/{Consent}/options/institution/{Token(MockBankConsentAdapter.Institution)}/logo");
        asked.Headers.Add("Origin", "https://app.mock.invalid");
        using var crossOrigin = await client.SendAsync(asked);
        Assert.Equal("*", Assert.Single(crossOrigin.Headers.GetValues("Access-Control-Allow-Origin")));
        Assert.False(crossOrigin.Headers.Contains("Vary"));
        using var none = await client.GetAsync($"/connectors/{Consent}/options/institution/{Token("mock-institution-plain")}/logo");
        Assert.Equal(HttpStatusCode.NotFound, none.StatusCode);
        Assert.Equal("*", Assert.Single(none.Headers.GetValues("Access-Control-Allow-Origin")));
        using var unsupported = await client.GetAsync("/connectors/mock-store-simple/options/institution");
        Assert.Equal(HttpStatusCode.BadRequest, unsupported.StatusCode);   // the connector's own refusal, relayed

        using var operatorClient = factory.ClientFor("the-inventory-operator", scope: Admin);
        var consents = await operatorClient.GetFromJsonAsync<JsonObject>($"/lab/providers/{Consent}/remote-consents");
        var list = consents!["consents"]!.AsArray().OfType<JsonObject>().ToList();
        Assert.Contains(list, c => c["origin"]!.GetValue<string>() == "https://other.mock.invalid" && c["reference"]!.GetValue<string>() == "legacy");
        using var revoked = await operatorClient.DeleteAsync($"/lab/providers/{Consent}/remote-consents/mock-consent-elsewhere");
        Assert.Equal(HttpStatusCode.NoContent, revoked.StatusCode);
        var after = await operatorClient.GetFromJsonAsync<JsonObject>($"/lab/providers/{Consent}/remote-consents");
        Assert.DoesNotContain(after!["consents"]!.AsArray().OfType<JsonObject>(), c => c["id"]!.GetValue<string>() == "mock-consent-elsewhere");
        using var plain = factory.ClientFor("plain-user");
        Assert.Equal(HttpStatusCode.Forbidden, (await plain.GetAsync($"/lab/providers/{Consent}/remote-consents")).StatusCode);
    }

    [Fact]
    public async Task Deleting_a_feed_takes_its_account_out_of_the_consent_and_the_last_one_ends_it_at_the_party()
    {
        const string sub = "consent-leaver";
        var (sessionId, userId) = await ConnectAsync(sub, "conn-leaving");
        var service = factory.Services.GetRequiredService<ConnectorScheduleService>();
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));
        var refs = factory.Read(db => db.ConnectorAccountRefs.Where(a => a.UserId == userId).ToList());
        Assert.True(refs.Count > 1, "the mock consent reaches several accounts");
        using var client = factory.ClientFor(sub);

        var currentFeed = ImportIds.FeedSpaceId(MockBankLedger.CurrentIban);
        using (var deleted = await client.DeleteAsync($"/me/feeds/{currentFeed}"))
        {
            Assert.True(deleted.IsSuccessStatusCode, await deleted.Content.ReadAsStringAsync());
        }
        Assert.True(factory.Read(db => db.ConnectorAccountRefs.Single(a => a.UserId == userId && a.FeedSpaceId == currentFeed).Excluded));
        Assert.Single(factory.Read(db => db.ConnectorSessions.Where(s => s.Id == sessionId).ToList()));
        await PatchAsync(sessionId, s => s.LastScheduledSyncAt = null);
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));
        Assert.True(factory.Read(db => db.ConnectorAccountRefs.Single(a => a.UserId == userId && a.FeedSpaceId == currentFeed).Excluded), "a fetch does not invent the dropped account back");

        foreach (var feed in factory.Read(db => db.ConnectorAccountRefs.Where(a => a.UserId == userId && !a.Excluded).Select(a => a.FeedSpaceId).Distinct().ToList()))
        {
            using var deleted = await client.DeleteAsync($"/me/feeds/{feed}");
            Assert.True(deleted.IsSuccessStatusCode, await deleted.Content.ReadAsStringAsync());
        }
        var remaining = factory.Read(db => db.ConnectorAccountRefs.Where(a => a.UserId == userId)
            .Select(a => $"{a.Id} conn={a.ConnectionId} excluded={a.Excluded} feed={a.FeedSpaceId}").ToList());
        Assert.True(factory.Read(db => db.ConnectorSessions.Count(s => s.Id == sessionId)) == 0, $"the session survived; refs: {string.Join(" | ", remaining)}");
        Assert.Empty(remaining);
        using var gone = await client.GetAsync($"/connectors/{Consent}/login/{sessionId}");
        Assert.Equal(HttpStatusCode.NotFound, gone.StatusCode);
    }

    /// Prod 2026-10-08: a reconnect into a new connection left the old session bound and scheduled, and the two burnt
    /// the bank's daily budget; the new session's accounts pass retires every other session reaching the same accounts.
    [Fact]
    public async Task A_reconnect_into_a_new_session_supersedes_the_old_one_that_reached_the_same_accounts()
    {
        const string sub = "consent-reconnector";
        var (first, userId) = await ConnectAsync(sub, "conn-first");
        var service = factory.Services.GetRequiredService<ConnectorScheduleService>();
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));
        var currentIban = ImportIds.Normalize(MockBankLedger.CurrentIban);
        Assert.Equal("conn-first", factory.Read(db => db.ConnectorAccountRefs.Single(a => a.UserId == userId && a.AccountRef == currentIban).ConnectionId));

        var (second, _) = await ConnectAsync(sub, "conn-second");
        Assert.Equal(2, factory.Read(db => db.ConnectorSessions.Count(s => s.UserId == userId)));
        using var client = factory.ClientFor(sub);
        var bundle = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == second).KeptBundle);
        Assert.NotNull(bundle);
        await SyncToTheEndAsync(client, "conn-second", bundle);

        Assert.Equal([second], factory.Read(db => db.ConnectorSessions.Where(s => s.UserId == userId).Select(s => s.Id).ToList()));
        var refs = factory.Read(db => db.ConnectorAccountRefs.Where(a => a.UserId == userId).ToList());
        var ibans = refs.Where(r => !r.AccountRef.StartsWith("CONN:", StringComparison.Ordinal)).ToList();
        Assert.NotEmpty(ibans);
        Assert.All(ibans, r => Assert.Equal("conn-second", r.ConnectionId));
        Assert.Single(ibans, r => r.AccountRef == currentIban);
        // the ledger's card without an IBAN is keyed per session and proves nothing: its old reference is left where it was
        Assert.Contains(refs, r => r.AccountRef.StartsWith("CONN:", StringComparison.Ordinal) && r.ConnectionId == "conn-first");
        var listed = await client.GetFromJsonAsync<JsonArray>("/connectors/sessions");
        Assert.Equal([second], listed!.OfType<JsonObject>().Select(s => s["sessionId"]!.GetValue<string>()));
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));
        Assert.Equal(Connector.Kit.Sessions.SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(first));
        Assert.Equal(Connector.Kit.Sessions.SessionState.Active, await factory.ControlPlane.SessionStateAsync(second));
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/connectors/{Consent}/login/{first}")).StatusCode);
    }

    private static async Task SyncToTheEndAsync(HttpClient client, string connectionId, string bundle)
    {
        using var sync = await client.PostAsJsonAsync($"/connectors/{Consent}/sync", new { connectionId, bundle });
        var status = sync.StatusCode;
        var body = await sync.Content.ReadFromJsonAsync<JsonObject>();
        while (status == HttpStatusCode.Accepted)
        {
            var jobId = body!["jobId"]!.GetValue<string>();
            for (var i = 0; i < 300 && body["state"]?.GetValue<string>() != "succeeded"; i++)
            {
                await Task.Delay(100);
                body = await client.GetFromJsonAsync<JsonObject>($"/connectors/{Consent}/jobs/{jobId}");
                Assert.False(body!["state"]?.GetValue<string>() is "failed" or "expired", body.ToJsonString());
            }
            using var collect = await client.PostAsJsonAsync($"/connectors/{Consent}/jobs/{jobId}/collect", new { bundle });
            status = collect.StatusCode;
            body = await collect.Content.ReadFromJsonAsync<JsonObject>();
        }
        Assert.True(status == HttpStatusCode.OK, body!.ToJsonString());
    }

    [Fact]
    public async Task A_session_that_reaches_other_accounts_keeps_its_place_and_a_card_without_an_iban_proves_nothing()
    {
        const string sub = "consent-sibling";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);   // provisions the user
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        factory.Write(db => db.ConnectorSessions.AddRange(
            new ConnectorSession { Id = "ses_sib_a", UserId = userId, Provider = Consent, ConnectionId = "conn-sib-a", State = "active" },
            new ConnectorSession { Id = "ses_sib_b", UserId = userId, Provider = Consent, ConnectionId = "conn-sib-b", State = "active" }));
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;
        static JsonObject Account(string id, string iban) => new() { ["id"] = id, ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current" };
        static JsonObject Card(string id) => new() { ["id"] = id, ["external_id"] = "card-1", ["display_name"] = "Card", ["currency"] = "EUR", ["type"] = "credit_card" };
        List<string> Sessions() => factory.Read(db => db.ConnectorSessions.Where(s => s.UserId == userId).OrderBy(s => s.Id).Select(s => s.Id).ToList());

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-sib-a", "account", [Account("acc_sib_a", "NL91MOCK0000000781")], ct);
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-sib-b", "account", [Account("acc_sib_b", "NL91MOCK0000000782")], ct);
        Assert.Equal(["ses_sib_a", "ses_sib_b"], Sessions());

        // the same card without an IBAN under both: keyed per session, it says nothing about the sessions
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-sib-a", "account", [Card("acc_sib_card_a")], ct);
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-sib-b", "account", [Card("acc_sib_card_b")], ct);
        Assert.Equal(["ses_sib_a", "ses_sib_b"], Sessions());

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-sib-b", "account", [Account("acc_sib_b2", "NL91MOCK0000000781")], ct);
        Assert.Equal(["ses_sib_b"], Sessions());
        var refs = factory.Read(db => db.ConnectorAccountRefs.Where(a => a.UserId == userId).Select(a => a.Id).OrderBy(id => id).ToList());
        Assert.Equal(["acc_sib_b", "acc_sib_b2", "acc_sib_card_a", "acc_sib_card_b"], refs);
    }

    /// #508: a superseded or disconnected connection's references took the reserved row's tracking with them, so once
    /// booked it stood beside its twin; the new connection's references take it over, else it is tombstoned.
    [Fact]
    public async Task A_reserved_row_outlives_its_connection_only_as_long_as_another_one_tracks_it()
    {
        const string sub = "reserved-handover";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);   // provisions the user
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        factory.Write(db => db.ConnectorSessions.AddRange(
            new ConnectorSession { Id = "ses_res_a", UserId = userId, Provider = Consent, ConnectionId = "conn-res-a", State = "active" },
            new ConnectorSession { Id = "ses_res_b", UserId = userId, Provider = Consent, ConnectionId = "conn-res-b", State = "active" }));
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;
        const string iban = "NL91MOCK0000000790";
        static JsonObject Account(string id) => new() { ["id"] = id, ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current" };
        static JsonObject Reserved(string account, string reference) => new()
        {
            ["id"] = $"txn_{reference}",
            ["external_id"] = $"pending:{reference}",
            ["account_id"] = account,
            ["booked_at"] = "2026-10-06",
            ["amount"] = new JsonObject { ["value"] = -1300L, ["currency"] = "EUR" },
            ["counterparty"] = new JsonObject { ["name"] = "PAY.nl*X TU DELFT" },
            ["description"] = "PAY.nl*X TU DELFT",
        };
        bool Deleted(string id) => factory.Read(db => db.EntityRows.Single(r => r.EntityId == id && r.Entity == "transaction").Deleted);
        List<string> TrackedBy(string id) => factory.Read(db => db.ConnectorPendingTxs.Where(p => p.EntityId == id).Select(p => p.AccountRefId).ToList());

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-res-a", "account", [Account("acc_res_a")], ct);
        var first = await ingest.IngestAsync(userId, Consent, "Mock", "conn-res-a", "transaction", [Reserved("acc_res_a", "R-1")], ct);
        await ingest.SettlePendingAsync(userId, Consent, "conn-res-a", ["acc_res_a"], first.PendingRows, ct);
        var reservedId = ImportIds.TransactionId(ImportIds.Normalize(iban), "pending:R-1");
        Assert.Equal(["acc_res_a"], TrackedBy(reservedId));

        await ingest.IngestAsync(userId, Consent, "Mock", "conn-res-b", "account", [Account("acc_res_b")], ct);
        Assert.Equal(["acc_res_b"], TrackedBy(reservedId));
        Assert.False(Deleted(reservedId));
        Assert.Equal(1, await ingest.SettlePendingAsync(userId, Consent, "conn-res-b", ["acc_res_b"], [], ct));
        Assert.True(Deleted(reservedId));

        var second = await ingest.IngestAsync(userId, Consent, "Mock", "conn-res-b", "transaction", [Reserved("acc_res_b", "R-2")], ct);
        await ingest.SettlePendingAsync(userId, Consent, "conn-res-b", ["acc_res_b"], second.PendingRows, ct);
        var lastId = ImportIds.TransactionId(ImportIds.Normalize(iban), "pending:R-2");
        Assert.False(Deleted(lastId));
        var disconnector = scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>();
        Assert.NotNull(await disconnector.DisconnectSessionAsync("ses_res_b", ct));
        Assert.True(Deleted(lastId));
        Assert.Empty(TrackedBy(lastId));
    }

    private async Task<(string SessionId, Guid UserId)> ConnectAsync(string sub, string connectionId)
    {
        using var client = factory.ClientFor(sub);
        using var response = await client.PostAsJsonAsync($"/connectors/{Consent}/login", new
        {
            connectionId,
            inputs = new Dictionary<string, string> { ["country"] = "NL", ["institution"] = MockBankConsentAdapter.Institution },
            config = new Dictionary<string, string> { ["return_url"] = ReturnUrl },
        });
        var view = await response.Content.ReadFromJsonAsync<JsonObject>();
        Assert.True(response.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, view!.ToJsonString());
        var sessionId = view["sessionId"]!.GetValue<string>();

        var awaiting = await AwaitStateAsync(client, sessionId, "awaiting_input");
        var challenge = Assert.IsType<JsonObject>(awaiting["challenge"]);
        Assert.Equal("redirect", challenge["type"]!.GetValue<string>());
        Assert.Equal(ReturnUrl + "*", challenge["returnPattern"]!.GetValue<string>());
        var code = challenge["code"]!.GetValue<string>();
        using var answered = await client.PostAsJsonAsync($"/connectors/{Consent}/login/{sessionId}/answer",
            new { challengeId = challenge["id"]!.GetValue<string>(), value = $"{ReturnUrl}?ref={code}" });
        Assert.True(answered.IsSuccessStatusCode, await answered.Content.ReadAsStringAsync());
        await AwaitStateAsync(client, sessionId, "active");
        return (sessionId, factory.Read(db => db.Users.Single(u => u.Sub == sub).Id));
    }

    private static async Task<JsonObject> AwaitStateAsync(HttpClient client, string sessionId, string state)
    {
        JsonObject? last = null;
        for (var i = 0; i < 150; i++)
        {
            last = await client.GetFromJsonAsync<JsonObject>($"/connectors/{Consent}/login/{sessionId}");
            if (last!["state"]?.GetValue<string>() == state) return last;
            await Task.Delay(100);
        }
        Assert.Fail($"session never reached '{state}': {last?.ToJsonString()}");
        throw new UnreachableException();
    }

    private async Task PatchAsync(string sessionId, Action<ConnectorSession> patch)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var row = await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.SingleAsync(db.ConnectorSessions, s => s.Id == sessionId);
        patch(row);
        await db.SaveChangesAsync();
    }

    private static JsonObject Tx(string id, string externalId, string bookedAt, long cents, string counterparty, string description) => new()
    {
        ["id"] = id,
        ["external_id"] = externalId,
        ["account_id"] = "acc_mirror",
        ["booked_at"] = bookedAt,
        ["amount"] = new JsonObject { ["value"] = cents, ["currency"] = "EUR" },
        ["counterparty"] = new JsonObject { ["name"] = counterparty },
        ["description"] = description,
    };

    private static string Token(string value) =>
        Convert.ToBase64String(Encoding.UTF8.GetBytes(value)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
