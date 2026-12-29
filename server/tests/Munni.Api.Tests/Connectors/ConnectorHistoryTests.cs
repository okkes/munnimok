using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit.Adapters;
using Connector.Kit.Errors;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using ShopConnector.Adapters.Mock;

namespace Munni.Api.Tests.Connectors;

/// <summary>The follower does not run by itself here: a test decides when a run is looked at.</summary>
public sealed class HistoryApiFactory : ConnectorApiFactory
{
    protected override IReadOnlyList<IProviderAdapter> ExtraAdapters => [new HistoryStoreAdapter()];

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureServices(services =>
        {
            foreach (var hosted in services.Where(d => d.ServiceType == typeof(IHostedService)
                         && d.ImplementationFactory?.Method.ReturnType == typeof(ConnectorHistoryService)).ToList())
            {
                services.Remove(hosted);
            }
        });
    }
}

/// <summary>#838: a shop's first fetch brings the recent weeks and the connection is of use; the older receipts follow
/// without a device, from where they stopped, and each once.</summary>
public class ConnectorHistoryTests(HistoryApiFactory factory) : IClassFixture<HistoryApiFactory>
{
    private const string Shop = HistoryStoreAdapter.ProviderId;

    private static readonly DateOnly Today = DateOnly.FromDateTime(DateTime.UtcNow);
    private static readonly DateOnly Floor = Today.AddDays(-HistoryStoreAdapter.HistoryDays);
    private static readonly DateOnly Recent = Today.AddDays(-30);

    [Fact]
    public async Task The_first_fetch_brings_the_recent_weeks_and_the_connection_reads_as_made_while_the_rest_is_to_come()
    {
        var shop = await ShopAsync("history-first");

        var first = await shop.SyncAsync();

        Assert.Equal("active", first["state"]!.GetValue<string>());
        Assert.True(first["complete"]!.GetValue<bool>(), first.ToJsonString());
        Assert.Equal(DaysFrom(Recent), shop.ReceiptDays());
        var history = await shop.HistoryAsync();
        Assert.Equal(("filling", Iso(Recent)), (history!["state"]!.GetValue<string>(), history["until"]!.GetValue<string>()));

        // the person's own sign-in is in no row of the relay, also while the run goes on
        Assert.Null(shop.Row().KeptBundle);
    }

    [Fact]
    public async Task The_older_receipts_follow_without_the_app_each_once_and_a_finished_history_is_not_read_again()
    {
        var shop = await ShopAsync("history-whole");
        await shop.SyncAsync();

        await FollowToTheEndAsync();

        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
        var row = shop.Row();
        Assert.Equal((null, null), (row.BackfillUntil, row.HistoryJobId));
        Assert.Equal("done", (await shop.HistoryAsync())!["state"]!.GetValue<string>());

        // the device still holds the bundle of its first fetch; the run has spent it since
        var reads = HistoryStoreAdapter.ReadsOf(shop.SessionId).Count;
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        Assert.Equal(0, await RunOnceAsync());
        Assert.Equal(reads + 1, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());

        // a day later nothing is said of it any more
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).HistoryDoneAt = DateTimeOffset.UtcNow.AddDays(-2));
        Assert.Null(await shop.HistoryAsync());
    }

    [Fact]
    public async Task A_run_that_stops_goes_on_from_where_it_was_after_the_partys_pause()
    {
        var shop = await ShopAsync("history-stops");
        // the first fetch and two steps go through; the party's own trouble ends a job for good, a passing one is tried twice
        HistoryStoreAdapter.Refuse(shop.SessionId, afterReads: 3, ErrorCode.ProviderChanged);
        await shop.SyncAsync();
        await FollowToTheEndAsync();

        var stopped = shop.Row();
        Assert.True(stopped.BackfillUntil < Recent, "two steps moved the day the receipts are in from");
        Assert.Equal("active", stopped.State);
        Assert.Equal(DaysFrom(stopped.BackfillUntil!.Value), shop.ReceiptDays());
        Assert.Equal("waiting", (await shop.HistoryAsync())!["state"]!.GetValue<string>());

        // inside the party's pause a sync brings its own days and starts nothing
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        Assert.Null(shop.Row().HistoryJobId);

        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).HistoryTriedAt = DateTimeOffset.UtcNow.AddHours(-1));
        var before = HistoryStoreAdapter.ReadsOf(shop.SessionId).Count;
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        await FollowToTheEndAsync();

        Assert.Equal(stopped.BackfillUntil, HistoryStoreAdapter.ReadsOf(shop.SessionId)[before + 1].Until);
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
        Assert.Null(shop.Row().BackfillUntil);
    }

    // munni's own trouble in the middle of a run, and another device that holds the sign-in: nobody presses or signs in
    [Fact]
    public async Task A_run_munni_broke_off_goes_on_at_the_very_next_sync_of_any_device_with_the_sign_in()
    {
        var shop = await ShopAsync("history-ours");
        // tried twice by the control plane itself before it gives the step up
        HistoryStoreAdapter.Refuse(shop.SessionId, afterReads: 2, ErrorCode.Internal, times: 2);
        await shop.SyncAsync();
        await FollowToTheEndAsync();

        var stopped = shop.Row();
        Assert.True(stopped.BackfillUntil < Recent && stopped.BackfillUntil > Floor, $"stopped at {stopped.BackfillUntil}");
        Assert.Equal(("active", null, null), (stopped.State, stopped.HistoryJobId, stopped.HistoryTriedAt));

        var before = HistoryStoreAdapter.ReadsOf(shop.SessionId).Count;
        await shop.OnAnotherDevice().SyncAsync(Iso(Today.AddDays(-1)));
        await FollowToTheEndAsync();

        Assert.Equal(stopped.BackfillUntil, HistoryStoreAdapter.ReadsOf(shop.SessionId)[before + 1].Until);
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
        Assert.Equal((null, "active"), (shop.Row().BackfillUntil, shop.Row().State));
    }

    [Fact]
    public async Task A_run_the_control_plane_forgot_goes_on_from_the_day_it_had_reached()
    {
        var shop = await ShopAsync("history-forgotten");
        // a run still alive in the control plane would spend the sign-in beside the next one: this one has ended, half-way
        HistoryStoreAdapter.Refuse(shop.SessionId, afterReads: 2, ErrorCode.Internal, times: 2);
        await shop.SyncAsync();
        await FollowToTheEndAsync();
        var stopped = shop.Row();
        Assert.True(stopped.BackfillUntil < Recent && stopped.BackfillUntil > Floor, $"stopped at {stopped.BackfillUntil}");

        // stands for a control plane put back from an older copy: the row names a run it never heard of
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).HistoryJobId = "job_nobody_knows");
        Assert.Equal(0, await RunOnceAsync());
        Assert.Equal((stopped.BackfillUntil, null, null, "active"), (shop.Row().BackfillUntil, shop.Row().HistoryJobId, shop.Row().HistoryTriedAt, shop.Row().State));

        var before = HistoryStoreAdapter.ReadsOf(shop.SessionId).Count;
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        Assert.NotNull(shop.Row().HistoryJobId);
        await FollowToTheEndAsync();

        Assert.Equal(stopped.BackfillUntil, HistoryStoreAdapter.ReadsOf(shop.SessionId)[before + 1].Until);
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
        Assert.Equal((null, "active"), (shop.Row().BackfillUntil, shop.Row().State));
    }

    [Fact]
    public async Task The_operator_reads_how_runs_end_per_shop_and_which_wait_for_a_device_without_whose_they_are()
    {
        factory.Write(db => db.HistoryRunCounts.RemoveRange(db.HistoryRunCounts));
        factory.Write(db => db.ConnectorSessions.RemoveRange(db.ConnectorSessions));

        var whole = await ShopAsync("history-count-whole");
        await whole.SyncAsync();
        await FollowToTheEndAsync();
        var refused = await ShopAsync("history-count-refused");
        HistoryStoreAdapter.Refuse(refused.SessionId, afterReads: 2, ErrorCode.ProviderChanged);
        await refused.SyncAsync();
        await FollowToTheEndAsync();
        var expired = await ShopAsync("history-count-expired");
        HistoryStoreAdapter.Refuse(expired.SessionId, afterReads: 1, ErrorCode.SessionExpired);
        await expired.SyncAsync();
        await FollowToTheEndAsync();
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == expired.SessionId).LastSeenAt = DateTimeOffset.UtcNow.AddDays(-8));
        factory.Write(db => db.HistoryRunCounts.Add(new HistoryRunCount { Provider = Shop, Month = "2020-01", Outcome = HistoryRunCounts.Started, Count = 40 }));

        using var admin = factory.ClientFor("history-operator", scope: "openid profile admin");
        var doc = await admin.GetFromJsonAsync<JsonObject>("/admin/bank-connections");

        var figures = Assert.Single(doc!["shopHistory"]!.AsArray())!.Deserialize<ShopHistoryDto>(JsonSerializerOptions.Web);
        Assert.Equal(new ShopHistoryDto(Shop, Started: 3, Completed: 1, StoppedMunni: 0, StoppedShop: 1, StoppedSignIn: 1, StoppedLimit: 0, StoppedRemoved: 0, Waiting: 2, DeviceAway: 1), figures);
    }

    [Fact]
    public async Task New_receipts_are_fetched_while_the_older_ones_still_come()
    {
        var shop = await ShopAsync("history-beside");
        await shop.SyncAsync();
        var gate = HistoryStoreAdapter.Hold(shop.SessionId);
        await RunOnceAsync();
        var held = HistoryStoreAdapter.ReadsOf(shop.SessionId).Count;

        var regular = shop.SyncAsync(Iso(Today.AddDays(-1)));
        gate.SetResult();
        await regular;

        Assert.True(HistoryStoreAdapter.ReadsOf(shop.SessionId).Count > held);
        Assert.Equal(Today, shop.Row().FetchedTo);
        await FollowToTheEndAsync();
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
    }

    [Fact]
    public async Task A_sign_in_the_shop_no_longer_takes_stops_the_run_and_the_next_one_goes_on_with_it()
    {
        var shop = await ShopAsync("history-signin");
        HistoryStoreAdapter.Refuse(shop.SessionId, afterReads: 1, ErrorCode.SessionExpired);
        await shop.SyncAsync();
        await FollowToTheEndAsync();

        var ended = shop.Row();
        Assert.Equal("needs_reauth", ended.State);
        Assert.Equal(Recent, ended.BackfillUntil);

        await shop.SignInAsync();
        Assert.Equal(Recent, shop.Row().BackfillUntil);
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        await FollowToTheEndAsync();

        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
        Assert.Equal("active", shop.Row().State);
    }

    [Fact]
    public async Task A_connection_fetched_before_this_was_kept_is_whole_and_reads_nothing_twice()
    {
        var shop = await ShopAsync("history-known");

        await shop.SyncAsync(Iso(Today.AddDays(-14)));

        var row = shop.Row();
        Assert.Equal((null, null, null), (row.FetchedTo, row.BackfillUntil, row.HistoryJobId));
        Assert.Null(await shop.HistoryAsync());
        Assert.Single(HistoryStoreAdapter.ReadsOf(shop.SessionId));
    }

    [Fact]
    public async Task A_device_that_lost_its_memory_asks_from_the_connections_last_fetch_and_not_for_the_history_again()
    {
        var shop = await ShopAsync("history-memory");
        await shop.SyncAsync();
        await FollowToTheEndAsync();
        var lastWeek = Today.AddDays(-9);
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).FetchedTo = lastWeek);

        await shop.SyncAsync();

        Assert.Equal(lastWeek.AddDays(-1), HistoryStoreAdapter.ReadsOf(shop.SessionId)[^1].Since);
        Assert.Equal((Today, null), (shop.Row().FetchedTo, shop.Row().BackfillUntil));
    }

    [Fact]
    public async Task Nothing_lands_any_more_for_a_connection_that_was_removed()
    {
        var shop = await ShopAsync("history-removed");
        await shop.SyncAsync();
        var landed = shop.ReceiptDays();

        using var removed = await shop.Client.SendAsync(new HttpRequestMessage(HttpMethod.Delete, $"/connectors/{Shop}/sessions/{shop.SessionId}")
        {
            Content = JsonContent.Create(new { bundle = shop.Bundle }),
        });
        Assert.True(removed.IsSuccessStatusCode, await removed.Content.ReadAsStringAsync());

        Assert.Equal(0, await RunOnceAsync());
        Assert.Equal(landed, shop.ReceiptDays());
        Assert.Empty(factory.Read(db => db.ConnectorSessions.Where(s => s.ConnectionId == shop.ConnectionId).ToList()));
    }

    [Fact]
    public async Task The_schedule_starts_the_same_run_for_a_sign_in_it_may_keep()
    {
        var shop = await ShopAsync("history-scheduled");
        // stands for a household agent's bundle, which holds no secret
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).KeptBundle = shop.Bundle);
        try
        {
            await factory.Services.GetRequiredService<ConnectorScheduleService>().RunOnceAsync(CancellationToken.None);

            Assert.Null(shop.Row().LastScheduleError);
            Assert.Equal(DaysFrom(Recent), shop.ReceiptDays());
            Assert.NotNull(shop.Row().HistoryJobId);
            await FollowToTheEndAsync();
            Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
        }
        finally
        {
            factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).KeptBundle = null);
        }
    }

    // the state is on the rows: every look is a service that was not there before, as after a restart
    private Task<int> RunOnceAsync() => new ConnectorHistoryService(
        factory.Services.GetRequiredService<IServiceScopeFactory>(), TestOutage.Quiet(), NullLogger<ConnectorHistoryService>.Instance).RunOnceAsync(CancellationToken.None);

    private async Task FollowToTheEndAsync()
    {
        var clock = Stopwatch.StartNew();
        while (await RunOnceAsync() > 0)
        {
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(60), "the run never ended");
            await Task.Delay(50);
        }
    }

    private static string Iso(DateOnly day) => day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static IEnumerable<string> DaysFrom(DateOnly since) => HistoryStoreAdapter.Days(Today, since, Today).Select(Iso).Order(StringComparer.Ordinal);

    private async Task<ConnectedShop> ShopAsync(string sub)
    {
        var shop = new ConnectedShop(factory, sub);
        await shop.SignInAsync();
        return shop;
    }

    private sealed class ConnectedShop(HistoryApiFactory factory, string sub)
    {
        public HttpClient Client { get; } = factory.ClientFor(sub);

        public string ConnectionId { get; } = $"conn-{sub}";

        /// <summary>The same person's other device, with the sign-in their devices share.</summary>
        public ConnectedShop OnAnotherDevice()
        {
            var other = new ConnectedShop(factory, sub) { SessionId = SessionId, Bundle = Bundle };
            other.Client.DefaultRequestHeaders.Remove("X-Munni-Device");
            other.Client.DefaultRequestHeaders.Add("X-Munni-Device", $"second-{sub}");
            return other;
        }

        public string SessionId { get; private set; } = string.Empty;

        public string Bundle { get; private set; } = string.Empty;

        public ConnectorSession Row() => factory.Read(db => db.ConnectorSessions.Single(s => s.Id == SessionId));

        public async Task SignInAsync()
        {
            var inputs = new Dictionary<string, string> { ["username"] = "shopper", ["password"] = "hunter2" };
            using var response = await Client.PostAsJsonAsync($"/connectors/{Shop}/login", new { connectionId = ConnectionId, inputs });
            var view = (await response.Content.ReadFromJsonAsync<JsonObject>())!;
            Assert.True(response.StatusCode == HttpStatusCode.OK, view.ToJsonString());
            SessionId = view["sessionId"]!.GetValue<string>();
            Bundle = view["bundle"]!.GetValue<string>();
        }

        public async Task<JsonObject> SyncAsync(string? since = null)
        {
            using var sync = await Client.PostAsJsonAsync($"/connectors/{Shop}/sync", new { connectionId = ConnectionId, bundle = Bundle, since });
            var body = (await sync.Content.ReadFromJsonAsync<JsonObject>())!;
            var status = sync.StatusCode;
            while (status == HttpStatusCode.Accepted)
            {
                var jobId = body["jobId"]!.GetValue<string>();
                await JobAsync(jobId);
                using var collect = await Client.PostAsJsonAsync($"/connectors/{Shop}/jobs/{jobId}/collect", new { bundle = Bundle, since });
                body = (await collect.Content.ReadFromJsonAsync<JsonObject>())!;
                status = collect.StatusCode;
            }
            Assert.True(status == HttpStatusCode.OK, body.ToJsonString());
            Bundle = body["session"]?["bundle"]?.GetValue<string>() ?? Bundle;
            return body;
        }

        public async Task<JsonObject?> HistoryAsync()
        {
            var sessions = await Client.GetFromJsonAsync<JsonArray>("/connectors/sessions");
            return sessions!.OfType<JsonObject>().Single(s => s["connectionId"]!.GetValue<string>() == ConnectionId)["history"] as JsonObject;
        }

        /// <summary>The day of every receipt that landed: one receipt a day, so a doubled one shows.</summary>
        public IEnumerable<string> ReceiptDays()
        {
            var feedId = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef(ConnectionId), sub);
            return factory.Read(db => db.EntityRows.Where(r => r.SpaceId == feedId && r.Entity == "receipt" && !r.Deleted).Select(r => r.DataJson).ToList())
                .Select(json => JsonDocument.Parse(json).RootElement.GetProperty("date").GetString()![..10])
                .Order(StringComparer.Ordinal);
        }

        private async Task JobAsync(string jobId)
        {
            var clock = Stopwatch.StartNew();
            while (true)
            {
                var view = (await Client.GetFromJsonAsync<JsonObject>($"/connectors/{Shop}/jobs/{jobId}"))!;
                if (view["session"]?["bundle"]?.GetValue<string>() is { } fresh) Bundle = fresh;
                var state = view["state"]!.GetValue<string>();
                if (state == "succeeded") return;
                Assert.False(state is "failed" or "expired", view.ToJsonString());
                Assert.True(clock.Elapsed < TimeSpan.FromSeconds(30), view.ToJsonString());
                await Task.Delay(50);
            }
        }
    }
}

/// <summary>The stand-in shop a person can connect on a test stack, with the follower running as it does there.</summary>
public class ConnectorHistoryStandInTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    [Fact]
    public async Task The_stand_in_shop_fills_by_itself_from_the_recent_weeks_down_to_its_first_receipt()
    {
        const string sub = "history-stand-in";
        const string connectionId = "conn-history-stand-in";
        factory.Services.GetRequiredService<ConnectorHistoryService>().Pace = TimeSpan.FromMilliseconds(100);
        using var client = factory.ClientFor(sub);
        var inputs = new Dictionary<string, string> { ["username"] = "shopper", ["password"] = "hunter2" };
        using var login = await client.PostAsJsonAsync($"/connectors/{MockStoreAdapters.Simple}/login", new { connectionId, inputs });
        var bundle = (await login.Content.ReadFromJsonAsync<JsonObject>())!["bundle"]!.GetValue<string>();

        var first = await client.SyncToTheEndAsync(MockStoreAdapters.Simple, connectionId, bundle);
        var recent = first["ingested"]!["receipts"]!.GetValue<int>();
        Assert.True(recent > 0, "every four weeks hold receipts, whatever the day");

        var clock = Stopwatch.StartNew();
        JsonObject? history;
        do
        {
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(60), "the history never ended");
            await Task.Delay(100);
            var sessions = await client.GetFromJsonAsync<JsonArray>("/connectors/sessions");
            history = sessions!.OfType<JsonObject>().Single()["history"] as JsonObject;
        }
        while (history?["state"]?.GetValue<string>() != "done");

        var feedId = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef(connectionId), sub);
        var ids = factory.Read(db => db.EntityRows.Where(r => r.SpaceId == feedId && r.Entity == "receipt").Select(r => r.EntityId).ToList());
        Assert.True(ids.Count > recent, $"{ids.Count} receipts, {recent} of them from the first fetch");

        // one whole read holds the same receipts under the same ids: nothing is new to the feed
        var whole = await client.SyncToTheEndAsync(MockStoreAdapters.Simple, connectionId, bundle, "2020-01-01");
        Assert.Equal(0, whole["ingested"]!["receipts"]!.GetValue<int>());
        Assert.Equal(ids.Count, factory.Read(db => db.EntityRows.Count(r => r.SpaceId == feedId && r.Entity == "receipt")));
    }
}

/// <summary>The counts' own queries. MUNNI_TEST_POSTGRES names a server (Host=…;Username=…;Password=…): they then run on
/// the engine production runs.</summary>
public class HistoryRunCountsTests
{
    private static readonly CancellationToken Ct = CancellationToken.None;

    private static async Task<AppDbContext> StoreAsync()
    {
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        if (string.IsNullOrEmpty(server))
        {
            return new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"history-counts-{Guid.NewGuid():N}").Options);
        }
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql($"{server};Database=history_counts_{Guid.NewGuid():N}").Options);
        await db.Database.MigrateAsync(Ct);
        return db;
    }

    [Fact]
    public async Task The_last_three_months_are_read_per_shop_and_only_a_connection_whose_older_receipts_wait_counts_as_waiting()
    {
        await using var db = await StoreAsync();
        var now = new DateTimeOffset(2026, 12, 29, 10, 0, 0, TimeSpan.Zero);
        await HistoryRunCounts.AddAsync(db, "shop-a", HistoryRunCounts.Started, now, Ct);
        await HistoryRunCounts.AddAsync(db, "shop-a", HistoryRunCounts.Started, now, Ct);
        await HistoryRunCounts.AddAsync(db, "shop-a", HistoryRunCounts.Completed, now.AddMonths(-2), Ct);
        await HistoryRunCounts.AddAsync(db, "shop-a", HistoryRunCounts.StoppedShop, now.AddMonths(-3), Ct);
        ConnectorSession Row(string id, string provider, DateOnly? until, string? job, int seenDaysAgo) => new()
        {
            Id = id, UserId = Guid.NewGuid(), Provider = provider, ConnectionId = id, State = "active", CreatedAt = now,
            LastSeenAt = now.AddDays(-seenDaysAgo), FetchedTo = new DateOnly(2026, 12, 29), BackfillUntil = until, HistoryJobId = job,
        };
        db.ConnectorSessions.AddRange(
            Row("waits", "shop-a", new DateOnly(2026, 11, 1), null, 0),
            Row("away", "shop-a", new DateOnly(2026, 10, 1), null, 8),
            Row("runs", "shop-a", new DateOnly(2026, 9, 1), "job_1", 0),
            Row("whole", "shop-b", null, null, 0));
        await db.SaveChangesAsync(Ct);
        db.ChangeTracker.Clear();

        var read = await HistoryRunCounts.ReadAsync(db, now, Ct);

        Assert.Equal(
            [new ShopHistoryDto("shop-a", Started: 2, Completed: 1, StoppedMunni: 0, StoppedShop: 0, StoppedSignIn: 0, StoppedLimit: 0, StoppedRemoved: 0, Waiting: 2, DeviceAway: 1)],
            read);
    }
}
