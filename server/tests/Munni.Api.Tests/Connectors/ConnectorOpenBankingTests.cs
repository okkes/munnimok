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
        var timed = new ConnectorScheduleService(factory.Services.GetRequiredService<IServiceScopeFactory>(), clock, TestOutage.Quiet(), NullLogger<ConnectorScheduleService>.Instance);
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
    public async Task Only_the_primary_connection_stamps_the_account_and_lands_its_balance_the_others_wait_beside_it()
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

        // the bank's own login and a second open-banking consent reach the same IBAN: both wait, the balance stays the primary's
        await ingest.IngestAsync(userId, "ing-nl", "ING", "conn-ing", "account", [Account("acc_rank_ing", 12_000)], ct);
        await ingest.IngestAsync(userId, "gocardless", "GoCardless", "conn-gc", "account", [Account("acc_rank_gc", 12_500)], ct);
        var after = Row();
        Assert.Contains("\"balanceCents\":10000", after);
        Assert.Contains("\"provider\":\"enablebanking\"", after);
        Assert.Contains("\"connectionId\":\"conn-eb\"", after);
        using (var sources = JsonDocument.Parse(after))
        {
            var listed = sources.RootElement.GetProperty(AccountSourceView.SourcesField).EnumerateArray()
                .Select(s => (s.GetProperty("connectionId").GetString(), s.GetProperty("role").GetString()))
                .ToList();
            Assert.Equal([("conn-eb", "primary"), ("conn-gc", "standby"), ("conn-ing", "standby")], listed);
        }

        const string own = "NL91MOCK0000000780";
        await ingest.IngestAsync(userId, "ing-nl", "ING", "conn-ing", "account", [new JsonObject { ["id"] = "acc_rank_solo", ["external_id"] = own, ["iban"] = own, ["display_name"] = "Spaar", ["currency"] = "EUR", ["type"] = "savings" }], ct);
        var solo = factory.Read(db => db.EntityRows.Single(r => r.Entity == "account" && r.EntityId == db.ConnectorAccountRefs.Single(a => a.Id == "acc_rank_solo").AccountEntityId).DataJson);
        Assert.Contains("\"provider\":\"ing-nl\"", solo);
        Assert.Contains("\"connectionId\":\"conn-ing\"", solo);
        // #536: the bank's own connector says what the account is; the open-banking account above says nothing of the kind
        Assert.Contains("\"partyType\":\"savings\"", solo);
        Assert.DoesNotContain("partyType", Row());
    }

    /// <summary>An unfinished pass settles nothing, yet the bank may book what it landed before the next whole pass,
    /// which then no longer reports the row: only a row that was remembered can be taken away.</summary>
    [Fact]
    public async Task A_reserved_row_landed_by_an_unfinished_pass_is_settled_by_the_next_whole_one()
    {
        const string sub = "pending-partial";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        const string iban = "NL91MOCK0000000712";
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-partial", "account",
            [new JsonObject { ["id"] = "acc_partial", ["external_id"] = iban, ["iban"] = iban, ["display_name"] = "Betaal", ["currency"] = "EUR", ["type"] = "current" }], ct);
        var reference = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_partial"));
        var reserved = Tx("txn_partial", "pending:P-9", "2026-09-30", -300, "NS", "NS Reizigers");
        reserved["account_id"] = "acc_partial";
        var landed = await ingest.IngestAsync(userId, Consent, "Mock", "conn-partial", "transaction", [reserved], ct);
        var pendingId = ImportIds.TransactionId(ImportIds.Normalize(iban), "pending:P-9");
        bool Gone() => factory.Read(db => db.EntityRows.Single(r => r.SpaceId == reference.FeedSpaceId && r.EntityId == pendingId).Deleted);

        await ingest.TrackPendingAsync(landed.PendingRows, ct);
        // the next page of the same pass names the row again
        await ingest.TrackPendingAsync(landed.PendingRows, ct);
        await ingest.TrackPendingAsync([], ct);

        Assert.Equal(1, factory.Read(db => db.ConnectorPendingTxs.Count(p => p.AccountRefId == "acc_partial")));
        Assert.False(Gone());

        Assert.Equal(1, await ingest.SettlePendingAsync(userId, Consent, "conn-partial", ["acc_partial"], [], ct));
        Assert.True(Gone());
        Assert.Equal(0, factory.Read(db => db.ConnectorPendingTxs.Count(p => p.AccountRefId == "acc_partial")));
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
        Assert.Equal((1, 3, 0), (first.Counts.Transactions, night.Counts.Transactions, again.Counts.Transactions));

        // #783: a row fetched again with other words beside it is written, and is nothing new to the account
        var reworded = await ingest.IngestAsync(userId, Consent, "Mock", "conn-new", "transaction",
        [
            On("acc_pay", Tx("txn_p1", "REF-P1", "2026-09-28", -1250, "Albert Heijn", "Albert Heijn 1350 AMSTERDAM PAS 012")),
            On("acc_pay", Tx("txn_p4", "REF-P4", "2026-10-02", -450, "Bakker", "Bakker Bart")),
        ], ct);
        Assert.Equal(1, reworded.Counts.Transactions);
        var feedId = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_pay").FeedSpaceId);
        var rewordedId = ImportIds.TransactionId(ImportIds.Normalize(paying), "REF-P1");
        Assert.Contains("PAS 012", factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.EntityId == rewordedId).DataJson));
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

    [Fact]
    public async Task Deleting_the_account_gives_a_hosted_slot_the_person_held_back_to_the_pool()
    {
        const string sub = "slot-holder-leaving";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        var slot = await factory.ControlPlane.EnrollPrivateSlotAsync("munni test leaving slot");
        await factory.ControlPlane.BindSlotAsync(slot, new SubjectMinter(ConnectorApiFactory.SubjectSalt).For(userId));

        using (var deleted = await client.DeleteAsync("/me"))
        {
            Assert.True(deleted.IsSuccessStatusCode, await deleted.Content.ReadAsStringAsync());
        }

        Assert.Equal(Connector.Kit.Hosting.ConnectorOptions.PrivateSlotSubject, await factory.ControlPlane.SlotOwnerAsync(slot));
    }

    [Fact]
    public async Task A_session_that_reaches_another_sessions_account_waits_beside_it_and_none_is_ended_for_it()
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
        Assert.Equal(["ses_sib_a", "ses_sib_b"], Sessions());
        var refs = factory.Read(db => db.ConnectorAccountRefs.Where(a => a.UserId == userId).Select(a => a.Id).OrderBy(id => id).ToList());
        Assert.Equal(["acc_sib_a", "acc_sib_b", "acc_sib_b2", "acc_sib_card_a", "acc_sib_card_b"], refs);
        var shared = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_sib_a"));
        var roles = factory.Read(db => db.AccountSources
            .Where(s => s.FeedSpaceId == shared.FeedSpaceId && s.AccountEntityId == shared.AccountEntityId)
            .ToDictionary(s => s.ConnectionId!, s => s.Role));
        Assert.Equal((SourceRoles.Primary, SourceRoles.Standby), (roles["conn-sib-a"], roles["conn-sib-b"]));
    }

    /// A disconnected connection's references took the reserved row's tracking with them, so once booked it stood
    /// beside its twin; the account's other references take it over, else it is tombstoned.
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
        static JsonObject Reserved(string account, string reference, string bookedAt = "2026-10-06") => new()
        {
            ["id"] = $"txn_{reference}",
            ["external_id"] = $"pending:{reference}",
            ["account_id"] = account,
            ["booked_at"] = bookedAt,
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

        // a second connection of the account waits beside the first: the first still tracks its reserved row
        await ingest.IngestAsync(userId, Consent, "Mock", "conn-res-b", "account", [Account("acc_res_b")], ct);
        Assert.Equal(["acc_res_a"], TrackedBy(reservedId));
        var disconnector = scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>();
        Assert.NotNull(await disconnector.DisconnectSessionAsync("ses_res_a", ct));
        Assert.Equal(["acc_res_b"], TrackedBy(reservedId));
        Assert.False(Deleted(reservedId));
        Assert.Equal(1, await ingest.SettlePendingAsync(userId, Consent, "conn-res-b", ["acc_res_b"], [], ct));
        Assert.True(Deleted(reservedId));

        // the standby took over when the first went: its rows count from a little before that day
        var today = DateTimeOffset.UtcNow.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        var second = await ingest.IngestAsync(userId, Consent, "Mock", "conn-res-b", "transaction", [Reserved("acc_res_b", "R-2", today)], ct);
        await ingest.SettlePendingAsync(userId, Consent, "conn-res-b", ["acc_res_b"], second.PendingRows, ct);
        var lastId = ImportIds.TransactionId(ImportIds.Normalize(iban), "pending:R-2");
        Assert.False(Deleted(lastId));
        Assert.NotNull(await disconnector.DisconnectSessionAsync("ses_res_b", ct));
        Assert.True(Deleted(lastId));
        Assert.Empty(TrackedBy(lastId));
    }

    private Task<(string SessionId, Guid UserId)> ConnectAsync(string sub, string connectionId) =>
        ConsentConnect.ConnectAsync(factory, sub, connectionId);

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

/// its own host: an account's bank rows are one record for everybody, so a fetch is news to a space only where no earlier
/// fetch of the same account landed them
public class ConnectorScheduledNoticeTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string Consent = MockBankConsentAdapter.ProviderId;

    [Fact]
    public async Task The_schedulers_fetch_tells_a_space_its_own_count_and_says_nothing_about_a_deleted_one()
    {
        const string sub = "told-by-space";
        var (_, userId) = await ConsentConnect.ConnectAsync(factory, sub, "conn-told");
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
}
