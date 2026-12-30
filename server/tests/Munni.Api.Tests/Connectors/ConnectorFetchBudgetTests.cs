using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using BankConnector.Adapters.MockBank;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;

namespace Munni.Api.Tests.Connectors;

/// <summary>The four fetches a day a bank behind an aggregator may allow per account.</summary>
public sealed class BankBudgetApiFactory : ConnectorApiFactory
{
    protected override int BankRunsPerDay => 4;
}

/// <summary>
/// A party whose banks allow a handful of fetches per account a day is fetched by the relay's scheduler alone,
/// which counts every run on the bank's own day (Amsterdam for the stand-in aggregator's Dutch accounts).
/// Every test starts alone: the scheduler runs whatever session is due, and the stand-in hands everyone the same IBANs.
/// </summary>
public class ConnectorFetchBudgetTests(BankBudgetApiFactory factory) : IClassFixture<BankBudgetApiFactory>
{
    private static readonly string CurrentRef = ImportIds.Normalize(MockBankLedger.CurrentIban);

    private sealed class CapturingLogger : ILogger<ConnectorScheduleService>
    {
        public List<string> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception));
    }

    // the control plane holds a session's scheduled fetches 20 real hours apart, so these nights start from a run
    // said to have happened the night before rather than from one the scheduler made seconds ago
    [Fact]
    public async Task A_night_makes_one_run_and_the_older_history_takes_a_run_of_its_own_after_it()
    {
        Alone();
        var (sessionId, _) = await ConsentConnect.ConnectAsync(factory, "budget-night", "conn-budget-night");
        var night = new DateTimeOffset(2026, 9, 30, 1, 0, 0, TimeSpan.Zero);   // 03:00 in Amsterdam, the party's hour
        var day = new DateOnly(2026, 9, 30);
        var clock = new ConnectorUnitTests.TestClock(night);
        var scheduler = Scheduler(clock);
        Patch(sessionId, row =>
        {
            row.LastScheduledSyncAt = night.AddDays(-1);
            row.BackfillUntil = day.AddDays(-200);   // what a partial first pass leaves
        });

        Assert.Equal(1, await scheduler.RunOnceAsync(CancellationToken.None));
        var after = Session(sessionId);
        Assert.Null(after.LastScheduleError);
        Assert.NotNull(after.BackfillUntil);   // the night fetched once; the older history waits
        Assert.Equal(1, Spent(day));

        clock.Advance(TimeSpan.FromHours(1));
        Assert.Equal(1, await scheduler.RunOnceAsync(CancellationToken.None));   // the older pass, a run of its own
        Assert.Null(Session(sessionId).BackfillUntil);
        Assert.Equal(2, Spent(day));

        clock.Advance(TimeSpan.FromHours(1));
        Assert.Equal(0, await scheduler.RunOnceAsync(CancellationToken.None));
    }

    [Fact]
    public async Task The_older_history_never_takes_the_second_half_of_a_banks_day()
    {
        Alone();
        var (sessionId, _) = await ConsentConnect.ConnectAsync(factory, "budget-half", "conn-budget-half");
        var night = new DateTimeOffset(2026, 11, 4, 2, 0, 0, TimeSpan.Zero);   // 03:00 in Amsterdam, winter time
        var day = new DateOnly(2026, 11, 4);
        var clock = new ConnectorUnitTests.TestClock(night);
        var scheduler = Scheduler(clock);
        Patch(sessionId, row =>
        {
            row.LastScheduledSyncAt = night.AddDays(-1);
            row.BackfillUntil = new DateOnly(2026, 3, 1);
        });

        Assert.Equal(1, await scheduler.RunOnceAsync(CancellationToken.None));
        Assert.Null(Session(sessionId).LastScheduleError);
        // a reconnect spent another run on the same account that day
        factory.Write(db => db.BankFetchDays.Single(d => d.AccountRef == CurrentRef && d.Day == day).Count = 2);

        clock.Advance(TimeSpan.FromHours(1));
        Assert.Equal(0, await scheduler.RunOnceAsync(CancellationToken.None));
        Assert.NotNull(Session(sessionId).BackfillUntil);
    }

    [Fact]
    public async Task A_night_over_the_days_budget_waits_for_the_banks_next_day_and_the_log_holds_counts_only()
    {
        Alone();
        var (sessionId, userId) = await ConsentConnect.ConnectAsync(factory, "budget-spent", "conn-budget-spent");
        var night = new DateTimeOffset(2026, 10, 14, 1, 0, 0, TimeSpan.Zero);   // 03:00 in Amsterdam, summer time
        var day = new DateOnly(2026, 10, 14);
        var clock = new ConnectorUnitTests.TestClock(night.AddDays(-1));
        var log = new CapturingLogger();
        var scheduler = Scheduler(clock, log);
        var longAgo = new DateOnly(2026, 10, 1);
        factory.Write(db => db.BankFetchDays.Add(new BankFetchDay { Provider = ConsentConnect.Provider, AccountRef = CurrentRef, Day = longAgo, Count = 3 }));
        Assert.Equal(1, await scheduler.RunOnceAsync(CancellationToken.None));   // the connect's own fetch counts too
        Assert.Equal(1, Spent(day.AddDays(-1)));
        Assert.Equal(0, Spent(longAgo));   // past days are pruned

        factory.Write(db => db.BankFetchDays.Add(new BankFetchDay { Provider = ConsentConnect.Provider, AccountRef = CurrentRef, Day = day, Count = 4 }));
        clock.Advance(TimeSpan.FromDays(1));
        Assert.Equal(0, await scheduler.RunOnceAsync(CancellationToken.None));

        var row = Session(sessionId);
        Assert.Equal(night.AddDays(-1), row.LastScheduledSyncAt);
        Assert.Equal(new DateTimeOffset(2026, 10, 14, 22, 0, 0, TimeSpan.Zero), row.ScheduleNotBefore);   // midnight in Amsterdam
        var line = Assert.Single(log.Lines, l => l.Contains("waits for the bank's next day", StringComparison.Ordinal));
        Assert.Contains("4 of 4", line, StringComparison.Ordinal);
        Assert.DoesNotContain(CurrentRef, line, StringComparison.Ordinal);
        Assert.DoesNotContain(userId.ToString(), line, StringComparison.Ordinal);

        clock.Advance(TimeSpan.FromDays(1));
        Assert.Equal(1, await scheduler.RunOnceAsync(CancellationToken.None));
        Assert.Equal(1, Spent(day.AddDays(1)));
    }

    [Fact]
    public async Task A_kept_consent_wakes_the_scheduler_and_a_wake_runs_a_cycle_before_the_hour()
    {
        Alone();
        var hosted = factory.Services.GetRequiredService<ConnectorScheduleService>();
        var before = hosted.Wakes;
        await ConsentConnect.ConnectAsync(factory, "budget-wake", "conn-budget-wake");
        Assert.True(hosted.Wakes > before, "the kept consent asked for its first fetch");

        using var loop = Scheduler(TimeProvider.System);
        loop.StartDelay = TimeSpan.Zero;
        await loop.StartAsync(CancellationToken.None);
        await UntilAsync(() => loop.Cycles >= 1);
        loop.Wake();
        await UntilAsync(() => loop.Cycles >= 2);
        await loop.StopAsync(CancellationToken.None);
    }

    [Fact]
    public async Task A_device_never_fetches_a_party_the_relay_fetches_and_is_told_so()
    {
        Alone();
        var (sessionId, _) = await ConsentConnect.ConnectAsync(factory, "budget-device", "conn-budget-device");
        var bundle = Session(sessionId).KeptBundle;
        using var client = factory.ClientFor("budget-device");

        using var sync = await client.PostAsJsonAsync($"/connectors/{ConsentConnect.Provider}/sync", new { connectionId = "conn-budget-device", bundle });
        await AssertFetchedByServerAsync(sync);
        using var collect = await client.PostAsJsonAsync($"/connectors/{ConsentConnect.Provider}/jobs/job_budget/collect", new { bundle });
        await AssertFetchedByServerAsync(collect);

        Assert.Null(Session(sessionId).LastScheduledSyncAt);
        Assert.Empty(factory.Read(db => db.BankFetchDays.ToList()));
    }

    [Fact]
    public async Task A_consent_only_a_device_holds_is_handed_over_once_without_a_fetch_and_never_over_another_session()
    {
        Alone();
        var (sessionId, userId) = await ConsentConnect.ConnectAsync(factory, "budget-custody", "conn-budget-custody");
        var bundle = Session(sessionId).KeptBundle!;
        Patch(sessionId, row => row.KeptBundle = null);   // lost at its single delivery: only the device has it
        using var client = factory.ClientFor("budget-custody");
        var custody = $"/connectors/{ConsentConnect.Provider}/custody";

        using (var handed = await client.PostAsJsonAsync(custody, new { connectionId = "conn-budget-custody", bundle }))
        {
            Assert.Equal(HttpStatusCode.NoContent, handed.StatusCode);
        }
        var kept = Session(sessionId);
        Assert.Equal(bundle, kept.KeptBundle);
        Assert.Equal("active", kept.State);
        Assert.Null(kept.LastScheduledSyncAt);
        Assert.Empty(factory.Read(db => db.ConnectorAccountRefs.Where(a => a.UserId == userId).ToList()));   // nothing fetched

        // a newer sign-in's binding stands, whatever an older bundle on a device says
        factory.Write(db =>
        {
            db.ConnectorSessions.RemoveRange(db.ConnectorSessions);
            db.ConnectorSessions.Add(new ConnectorSession { Id = "ses_budget_newer", UserId = userId, Provider = ConsentConnect.Provider, ConnectionId = "conn-budget-custody", State = "active" });
        });
        using (var stale = await client.PostAsJsonAsync(custody, new { connectionId = "conn-budget-custody", bundle }))
        {
            Assert.Equal(HttpStatusCode.NoContent, stale.StatusCode);
        }
        var standing = Assert.Single(factory.Read(db => db.ConnectorSessions.Where(s => s.UserId == userId).ToList()));
        Assert.Equal("ses_budget_newer", standing.Id);
        Assert.Null(standing.KeptBundle);

        using var own = await client.PostAsJsonAsync("/connectors/mock-bank-simple/custody", new { connectionId = "conn-budget-own", bundle });
        Assert.Equal(HttpStatusCode.BadRequest, own.StatusCode);
    }

    // the control plane gone before the bank was asked, and gone with the question: one costs the bank's day nothing
    [Theory]
    [InlineData(false, 0)]
    [InlineData(true, 1)]
    public async Task A_fetch_munnis_own_side_broke_off_is_tried_again_and_counts_only_what_may_have_reached_the_bank(bool arrived, int counted)
    {
        Alone();
        var who = arrived ? "budget-cut" : "budget-unasked";
        var (sessionId, _) = await ConsentConnect.ConnectAsync(factory, who, $"conn-{who}");
        var night = new DateTimeOffset(2026, 10, 21, 1, 0, 0, TimeSpan.Zero);
        var day = new DateOnly(2026, 10, 21);
        var clock = new ConnectorUnitTests.TestClock(night.AddDays(-1));
        var scheduler = Scheduler(clock);
        // the accounts are known only once a run reached them
        Assert.Equal(1, await scheduler.RunOnceAsync(CancellationToken.None));
        Patch(sessionId, row => row.LastScheduledSyncAt = night.AddDays(-1));
        clock.Advance(TimeSpan.FromDays(1));

        factory.Between = request => request.RequestUri!.AbsolutePath.EndsWith("/accounts", StringComparison.Ordinal)
            ? throw (arrived ? new TaskCanceledException("timed out") : new HttpRequestException(HttpRequestError.ConnectionError, "refused"))
            : null;
        try
        {
            await scheduler.CycleAsync(CancellationToken.None);
            var row = Session(sessionId);
            Assert.Equal(("active", MunniSide.Code, 1), (row.State, row.LastScheduleError, row.ScheduleRetries));
            Assert.NotNull(row.KeptBundle);
            Assert.Equal(night.AddDays(-1), row.LastScheduledSyncAt);
            Assert.InRange(row.ScheduleRetryAt!.Value - clock.GetUtcNow(), TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1.2));
            Assert.Equal(row.ScheduleRetryAt.Value - clock.GetUtcNow(), scheduler.NextPause());
            Assert.Equal(counted, Spent(day));

            // not before its moment, and three times at most in one turn
            Assert.Equal(0, await scheduler.RunOnceAsync(CancellationToken.None));
            foreach (var tries in new[] { 2, 3, 0 })
            {
                clock.Advance(Session(sessionId).ScheduleRetryAt!.Value - clock.GetUtcNow());
                Assert.Equal(1, await scheduler.RunOnceAsync(CancellationToken.None));
                Assert.Equal(tries, Session(sessionId).ScheduleRetries);
            }
            row = Session(sessionId);
            Assert.Null(row.ScheduleRetryAt);
            Assert.Equal(clock.GetUtcNow(), row.LastScheduledSyncAt);
            Assert.Equal(counted * 4, Spent(day));
            Assert.Equal("active", row.State);
        }
        finally
        {
            factory.Between = null;
        }
    }

    [Fact]
    public async Task A_try_that_gets_through_ends_the_turn_and_takes_the_error_off_the_connection()
    {
        Alone();
        var (sessionId, _) = await ConsentConnect.ConnectAsync(factory, "budget-back", "conn-budget-back");
        var clock = new ConnectorUnitTests.TestClock(new DateTimeOffset(2026, 10, 22, 1, 0, 0, TimeSpan.Zero));
        var scheduler = Scheduler(clock);
        factory.Between = request => request.RequestUri!.AbsolutePath.EndsWith("/resume", StringComparison.Ordinal)
            ? new HttpResponseMessage(HttpStatusCode.BadGateway)
            : null;
        await scheduler.CycleAsync(CancellationToken.None);
        factory.Between = null;
        Assert.Equal(MunniSide.Code, Session(sessionId).LastScheduleError);

        clock.Advance(TimeSpan.FromMinutes(2));
        Assert.Equal(1, await scheduler.RunOnceAsync(CancellationToken.None));

        var row = Session(sessionId);
        Assert.Equal((null, null, 0), (row.LastScheduleError, row.ScheduleRetryAt, row.ScheduleRetries));
        Assert.Equal(clock.GetUtcNow(), row.LastScheduledSyncAt);
        Assert.Equal(1, Spent(new DateOnly(2026, 10, 22)));
        Assert.Equal(TimeSpan.FromHours(1), scheduler.NextPause());
    }

    [Fact]
    public async Task A_try_that_has_to_wait_for_the_banks_next_day_does_not_keep_the_schedule_awake()
    {
        Alone();
        var (sessionId, _) = await ConsentConnect.ConnectAsync(factory, "budget-late", "conn-budget-late");
        var clock = new ConnectorUnitTests.TestClock(new DateTimeOffset(2026, 10, 23, 1, 0, 0, TimeSpan.Zero));
        var scheduler = Scheduler(clock);
        Patch(sessionId, row =>
        {
            row.ScheduleRetryAt = clock.GetUtcNow().AddMinutes(-1);
            row.ScheduleNotBefore = clock.GetUtcNow().AddHours(20);
        });

        Assert.Equal(0, await scheduler.RunOnceAsync(CancellationToken.None));
        Assert.Equal(TimeSpan.FromHours(1), scheduler.NextPause());
    }

    private static async Task AssertFetchedByServerAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var error = (await response.Content.ReadFromJsonAsync<JsonObject>())!["error"]!;
        Assert.Equal("fetched_by_server", error["code"]!.GetValue<string>());
        Assert.Equal("connect.error.fetched_by_server", error["messageKey"]!.GetValue<string>());
    }

    private ConnectorScheduleService Scheduler(TimeProvider clock, ILogger<ConnectorScheduleService>? log = null) =>
        new(factory.Services.GetRequiredService<IServiceScopeFactory>(), clock, TestOutage.Quiet(), log ?? NullLogger<ConnectorScheduleService>.Instance);

    private void Alone() => factory.Write(db =>
    {
        db.ConnectorSessions.RemoveRange(db.ConnectorSessions);
        db.BankFetchDays.RemoveRange(db.BankFetchDays);
    });

    private int Spent(DateOnly day) => factory.Read(db => db.BankFetchDays
        .Where(d => d.Provider == ConsentConnect.Provider && d.AccountRef == CurrentRef && d.Day == day)
        .Select(d => d.Count)
        .SingleOrDefault());

    private ConnectorSession Session(string sessionId) => factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));

    private void Patch(string sessionId, Action<ConnectorSession> patch) =>
        factory.Write(db => patch(db.ConnectorSessions.Single(s => s.Id == sessionId)));

    private static async Task UntilAsync(Func<bool> condition)
    {
        var clock = Stopwatch.StartNew();
        while (!condition())
        {
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(30), "the condition never held");
            await Task.Delay(50);
        }
    }
}
