using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Accounts;

namespace Munni.Api.Tests.Connectors;

/// No agent runs here: a kept bundle is modelled by keeping the mock store's own.
/// Own fixture: the rows it keeps must not surprise the relay suite's write-path scan.
public class ConnectorScheduleTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string MockStore = "mock-store-simple";

    [Fact]
    public void A_bundle_is_kept_for_household_agent_and_server_custody_never_for_a_persons_own_secret()
    {
        Assert.True(ConnectorRelayEndpoints.KeepsBundle(new JsonObject { ["secret_custody"] = "agent" }));
        Assert.True(ConnectorRelayEndpoints.KeepsBundle(new JsonObject { ["secret_custody"] = "server" }));
        Assert.False(ConnectorRelayEndpoints.KeepsBundle(new JsonObject { ["secret_custody"] = "client" }));
        Assert.False(ConnectorRelayEndpoints.KeepsBundle(null));
    }

    [Fact]
    public async Task The_scheduler_syncs_a_kept_session_on_the_providers_interval_and_remembers_a_refusal()
    {
        const string sub = "scheduler";
        var (sessionId, bundle) = await LoginAsync(sub, "conn-scheduled");

        Assert.Null(factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId).KeptBundle));
        await KeepAsync(sessionId, bundle);

        var service = factory.Services.GetRequiredService<ConnectorScheduleService>();
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));

        var row = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
        Assert.NotNull(row.LastScheduledSyncAt);
        Assert.Null(row.LastScheduleError);
        Assert.Equal("active", row.State);
        Assert.NotNull(row.KeptBundle);
        var feedId = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef("conn-scheduled"), sub);
        Assert.True(factory.Read(db => db.EntityRows.Count(r => r.SpaceId == feedId && r.Entity == "receipt")) > 0);

        Assert.Equal(0, await service.RunOnceAsync(CancellationToken.None));

        // the connector also holds a scheduled fetch to the interval: a run the relay thinks is due is refused and remembered
        await PatchAsync(sessionId, s => s.LastScheduledSyncAt = DateTimeOffset.UtcNow.AddHours(-2));
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));
        row = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
        Assert.Equal("rate_limited", row.LastScheduleError);
        Assert.Equal("active", row.State);
        Assert.NotNull(row.KeptBundle);

        using var client = factory.ClientFor(sub);
        var sessions = await client.GetFromJsonAsync<JsonArray>("/connectors/sessions");
        var mine = sessions!.OfType<JsonObject>().Single(s => s["sessionId"]!.GetValue<string>() == sessionId);
        Assert.True(mine["scheduled"]!.GetValue<bool>());
        Assert.Equal("rate_limited", mine["lastScheduleError"]!.GetValue<string>());
        Assert.NotNull(mine["lastScheduledSyncAt"]);
    }

    [Fact]
    public async Task A_kept_bundle_the_connector_no_longer_honours_asks_the_person_to_sign_in_again()
    {
        const string sub = "scheduler-dead";
        var (sessionId, _) = await LoginAsync(sub, "conn-dead");
        await KeepAsync(sessionId, "sb_v1.not-a-bundle-anymore");

        var service = factory.Services.GetRequiredService<ConnectorScheduleService>();
        Assert.Equal(1, await service.RunOnceAsync(CancellationToken.None));

        var row = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
        Assert.NotNull(row.LastScheduleError);
        Assert.Equal("needs_reauth", row.State);
        Assert.Null(row.KeptBundle);
        Assert.Equal(0, await service.RunOnceAsync(CancellationToken.None));
    }

    [Fact]
    public async Task Where_stand_in_parties_are_not_offered_the_scheduler_leaves_a_kept_session_at_one_untouched()
    {
        const string sub = "scheduler-stand-in";
        var (sessionId, bundle) = await LoginAsync(sub, "conn-stand-in");
        await KeepAsync(sessionId, bundle);

        try
        {
            using var plain = factory.WithWebHostBuilder(builder => builder.UseSetting("Connectors:OfferFixtures", "false"));
            var service = plain.Services.GetRequiredService<ConnectorScheduleService>();
            Assert.Equal(0, await service.RunOnceAsync(CancellationToken.None));

            var row = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
            Assert.Null(row.LastScheduledSyncAt);
            Assert.Null(row.LastScheduleError);
            Assert.Equal("active", row.State);
            Assert.Equal(bundle, row.KeptBundle);
        }
        finally
        {
            // the suite's other runs count what is due in the same database
            await PatchAsync(sessionId, s => s.KeptBundle = null);
        }
    }

    [Fact]
    public async Task A_connection_whose_save_fails_keeps_its_own_run_and_the_rest_of_the_cycle_still_syncs()
    {
        var (failingId, failingBundle) = await LoginAsync("scheduler-failing", "conn-failing");
        var (laterId, laterBundle) = await LoginAsync("scheduler-later", "conn-later");
        // the cycle takes the longest-waiting session first: the failing one, then the other
        // longer ago than the stand-in shop's 28-day round of receipts: a run asks since its last, and a window of a
        // few days holds a receipt only on some days of the calendar
        var lastNight = DateTimeOffset.UtcNow.AddDays(-40);
        await PatchAsync(failingId, s => { s.KeptBundle = failingBundle; s.LastScheduledSyncAt = lastNight.AddHours(-1); });
        await PatchAsync(laterId, s => { s.KeptBundle = laterBundle; s.LastScheduledSyncAt = lastNight; });
        var failingFeed = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef("conn-failing"), "scheduler-failing");
        var laterFeed = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef("conn-later"), "scheduler-later");
        var scopes = new FailingFeedScopes(factory.Services.GetRequiredService<IServiceScopeFactory>(), failingFeed);
        var service = new ConnectorScheduleService(scopes, TimeProvider.System, TestOutage.Quiet(), NullLogger<ConnectorScheduleService>.Instance);

        try
        {
            await service.RunOnceAsync(CancellationToken.None);

            var failing = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == failingId));
            Assert.Equal("internal", failing.LastScheduleError);
            Assert.True(failing.LastScheduledSyncAt > lastNight, "the failed run was not remembered");
            Assert.Equal(0, factory.Read(db => db.EntityRows.Count(r => r.SpaceId == failingFeed)));

            var later = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == laterId));
            Assert.Null(later.LastScheduleError);
            Assert.True(later.LastScheduledSyncAt > lastNight, "the next connection never ran");
            Assert.True(factory.Read(db => db.EntityRows.Count(r => r.SpaceId == laterFeed && r.Entity == "receipt")) > 0);
        }
        finally
        {
            // the suite's other runs count what is due in the same database
            await PatchAsync(failingId, s => s.KeptBundle = null);
            await PatchAsync(laterId, s => s.KeptBundle = null);
        }
    }

    // refused at the door, or frozen with its connections open: a save that is sent and never answered
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_run_cut_short_by_a_database_out_of_reach_leaves_no_error_on_the_connection(bool silent)
    {
        var who = silent ? "scheduler-silent" : "scheduler-away";
        var connection = silent ? "conn-silent" : "conn-away";
        var (sessionId, bundle) = await LoginAsync(who, connection);
        await PatchAsync(sessionId, s => { s.KeptBundle = bundle; s.LastScheduledSyncAt = DateTimeOffset.UtcNow.AddDays(-40); });
        var feed = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef(connection), who);
        var told = new LevelLines<DatabaseOutage>();
        var lines = new LevelLines<ConnectorScheduleService>();
        var service = new ConnectorScheduleService(
            new FailingFeedScopes(factory.Services.GetRequiredService<IServiceScopeFactory>(), feed, silent ? TestOutage.Unanswered : TestOutage.Refused),
            TimeProvider.System, new DatabaseOutage("munni-api", TimeProvider.System, told, silent ? () => false : null), lines);

        try
        {
            await service.CycleAsync(CancellationToken.None);

            var row = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
            Assert.Null(row.LastScheduleError);
            Assert.Equal("active", row.State);
            Assert.Contains("work=connector-schedule", Assert.Single(told.At(LogLevel.Warning)));
            Assert.Empty(lines.At(LogLevel.Error));

            // nothing could be written down then: the turn goes on once the database is back, asking the same days
            Assert.InRange(service.NextPause(), TimeSpan.FromSeconds(50), TimeSpan.FromMinutes(1.2));
            await PatchAsync(sessionId, s => s.LastScheduledSyncAt = DateTimeOffset.UtcNow);
            await service.RunOnceAsync(CancellationToken.None);
            var back = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
            Assert.Equal((MunniSide.Code, 1), (back.LastScheduleError, back.ScheduleRetries));
            Assert.True(back.LastScheduledSyncAt < DateTimeOffset.UtcNow.AddDays(-39), "the broken-off run counted as the last fetch");
            Assert.NotNull(back.ScheduleRetryAt);
        }
        finally
        {
            // the suite's other runs count what is due in the same database
            await PatchAsync(sessionId, s => s.KeptBundle = null);
        }
    }

    /// The scheduler's own scopes, whose save of any change to one feed fails as a clash with another writer would.
    private sealed class FailingFeedScopes(IServiceScopeFactory inner, string feedId, Exception? fault = null) : IServiceScopeFactory
    {
        public IServiceScope CreateScope()
        {
            var scope = inner.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.SavingChanges += (_, _) =>
            {
                if (db.ChangeTracker.Entries<SyncOpRow>().Any(e => e.State == EntityState.Added && e.Entity.SpaceId == feedId))
                {
                    throw fault ?? new DbUpdateException("another writer took the feed's next sequence number");
                }
            };
            return scope;
        }
    }

    /// A deploy or restart during the preferred hour's tick used to cost a whole night (prod 2026-10-08):
    /// a later hour of a day without a run still runs, once.
    [Fact]
    public void A_missed_preferred_hour_is_caught_up_later_the_same_day_and_only_once()
    {
        var manifest = new JsonObject
        {
            ["unattended_fetch"] = true,
            ["limits"] = new JsonObject { ["min_interval_seconds"] = 20 * 3600, ["preferred_fetch_hour_local"] = 3 },
        };
        var amsterdam = BankZones.ZoneFor("NL18MOCK0123456789");
        // 2026-10-06 01:10Z is 03:10 in Amsterdam (summer time until the 25th)
        var clock = new ConnectorUnitTests.TestClock(new DateTimeOffset(2026, 10, 6, 1, 10, 0, TimeSpan.Zero));
        var service = new ConnectorScheduleService(factory.Services.GetRequiredService<IServiceScopeFactory>(), clock, TestOutage.Quiet(), NullLogger<ConnectorScheduleService>.Instance);
        var row = new ConnectorSession { Id = "ses_catchup", Provider = MockStore, ConnectionId = "c", State = "active", LastScheduledSyncAt = clock.GetUtcNow().AddDays(-1) };

        Assert.True(service.IsDue(row, manifest, amsterdam));          // the preferred hour, as ever
        clock.Advance(TimeSpan.FromHours(2));                           // 05:10: that hour's tick never came — still due, nothing ran today
        Assert.True(service.IsDue(row, manifest, amsterdam));
        row.LastScheduledSyncAt = clock.GetUtcNow();                    // it ran at 05:10
        clock.Advance(TimeSpan.FromHours(1));                           // 06:10: no second run today
        Assert.False(service.IsDue(row, manifest, amsterdam));
        clock.Advance(TimeSpan.FromHours(17));                          // 23:10: the interval has passed, the day has not
        Assert.False(service.IsDue(row, manifest, amsterdam));
        clock.Advance(TimeSpan.FromHours(4));                           // 03:10 the next night: the preferred hour again
        Assert.True(service.IsDue(row, manifest, amsterdam));
        row.LastScheduledSyncAt = clock.GetUtcNow();
        clock.Advance(TimeSpan.FromHours(22));                          // 01:10 the day after: before the hour, so not yet
        Assert.False(service.IsDue(row, manifest, amsterdam));
    }

    private async Task<(string SessionId, string Bundle)> LoginAsync(string sub, string connectionId)
    {
        using var client = factory.ClientFor(sub);
        using var response = await client.PostAsJsonAsync($"/connectors/{MockStore}/login", new
        {
            connectionId,
            inputs = new Dictionary<string, string> { ["username"] = "shopper", ["password"] = "hunter2" },
        });
        var view = await response.Content.ReadFromJsonAsync<JsonObject>();
        Assert.True(response.StatusCode == HttpStatusCode.OK, view!.ToJsonString());
        return (view["sessionId"]!.GetValue<string>(), view["bundle"]!.GetValue<string>());
    }

    private Task KeepAsync(string sessionId, string bundle) => PatchAsync(sessionId, s => s.KeptBundle = bundle);

    private async Task PatchAsync(string sessionId, Action<ConnectorSession> patch)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var row = await db.ConnectorSessions.SingleAsync(s => s.Id == sessionId);
        patch(row);
        await db.SaveChangesAsync();
    }
}
