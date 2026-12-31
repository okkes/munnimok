using System.Globalization;
using System.Net;
using System.Text.Json;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Endpoints;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Hosting.Sessions;
using Connector.Kit.Jobs;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Connector.Api.Tests;

// a new connection's older records: read in steps that follow each other without the caller, newest to oldest
[Collection(ShopApiCollection.Name)]
public sealed class HistoryRunTests(ShopApiFactory factory)
{
    private const string Provider = HistoryStoreAdapter.ProviderId;

    private static readonly DateOnly Today = DateOnly.FromDateTime(DateTime.UtcNow);
    private static readonly DateOnly Floor = Today.AddDays(-HistoryStoreAdapter.HistoryDays);
    private static readonly DateOnly Recent = Today.AddDays(-30);

    private static readonly Dictionary<string, string> Credentials = new(StringComparer.Ordinal)
    {
        ["username"] = "history-user",
        ["password"] = "history-password",
    };

    private static readonly DateOnly Day = new(2026, 6, 30);
    private static readonly DateOnly[] OneDay = [Day.AddDays(-50)];
    private static readonly DateOnly[] CutShort = [Day.AddDays(-3), Day.AddDays(-40)];
    private static readonly DateOnly[] NoFurther = [Day];

    [Fact]
    public void The_windows_double_from_ninety_days_and_the_last_one_ends_on_the_day_asked_for()
    {
        var floor = Day.AddDays(-700);
        var request = HistoryWalk.FirstStep(Ask(floor, Day));
        var windows = new List<(int From, int To)> { Window(request) };
        for (var step = 0; HistoryWalk.After(request, floor, step, OneDay, complete: true).Next is { } next; step++)
        {
            request = next;
            windows.Add(Window(request));
        }

        Assert.Equal([(90, 0), (270, 90), (630, 270), (700, 630)], windows);
    }

    [Fact]
    public void A_step_cut_short_goes_on_from_its_oldest_day_and_one_that_got_no_further_is_not_repeated()
    {
        var floor = Day.AddDays(-700);
        var first = HistoryWalk.FirstStep(Ask(floor, Day));

        var cut = HistoryWalk.After(first, floor, 0, CutShort, complete: false);
        Assert.Equal(Day.AddDays(-40), cut.Reached);
        Assert.Equal(Day.AddDays(-40), cut.Next!.Until);

        var stuck = HistoryWalk.After(first, floor, 0, NoFurther, complete: false);
        Assert.Equal(first.Since, stuck.Reached);
    }

    [Fact]
    public void An_empty_window_is_followed_by_one_down_to_the_floor_and_a_run_ends_after_its_last_step()
    {
        var floor = Day.AddDays(-7000);
        var first = HistoryWalk.FirstStep(Ask(floor, Day));

        var next = HistoryWalk.After(first, floor, 0, [], complete: true).Next!;
        Assert.Equal((floor, Day.AddDays(-90)), (next.Since!.Value, next.Until!.Value));

        var last = HistoryWalk.After(first, floor, HistoryWalk.MaxSteps - 1, OneDay, complete: true);
        Assert.Equal((Day.AddDays(-90), null), (last.Reached, last.Next));
    }

    [Fact]
    public async Task The_steps_follow_each_other_without_the_caller_and_bring_every_older_record_once()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "history-walk");
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        var steps = await FollowAsync(http, await StartAsync(http, ticket));

        Assert.True(steps.Count > 3, $"{steps.Count} steps");
        Assert.True(steps[^1].GetProperty("history").GetProperty("done").GetBoolean());
        var brought = steps.SelectMany(IdsOf).ToHashSet(StringComparer.Ordinal);
        Assert.Equal(HistoryStoreAdapter.Days(Today, Floor, Recent).Select(IdOf).Order(), brought.Order());

        // newest to oldest, each from where the last one stopped
        var reads = HistoryStoreAdapter.ReadsOf(connection.SessionId);
        Assert.Equal(Recent, reads[0].Until);
        for (var i = 1; i < reads.Count; i++) Assert.Equal(steps[i - 1].GetProperty("history").Text("reached"), Iso(reads[i].Until!.Value));

        // no sign-in material stays behind once the run is over
        Assert.Equal(0, Db.Read(factory, db => db.Jobs.Count(j => j.SessionId == connection.SessionId && j.MaterialJson != null)));
    }

    [Fact]
    public async Task A_reader_that_keeps_no_bundle_leaves_the_rotated_one_for_the_one_that_does()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "history-bundle");
        var steps = await FollowAsync(http, await StartAsync(http, await Flows.ResumeAsync(http, Provider, connection)));
        Assert.All(steps, step => Assert.False(step.TryGetProperty("session", out var session) && session.ValueKind != JsonValueKind.Null, step.ToString()));

        // the bundle the caller holds is spent: its fetch runs on what the last step left, and hands the newest over
        var ticket = await Flows.ResumeAsync(http, Provider, connection);
        var page = await Flows.FetchPageAsync(http, Provider, Url(Recent, Today), ticket);
        Assert.StartsWith("sb_v1.", page.GetProperty("session").Text("bundle"), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_fetch_asked_for_while_a_step_runs_goes_between_two_steps_on_the_material_that_step_left()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "history-beside");
        var ticket = await Flows.ResumeAsync(http, Provider, connection);
        var gate = HistoryStoreAdapter.Hold(connection.SessionId);
        var first = await StartAsync(http, ticket);

        using var asked = await Flows.FetchAsync(http, Url(Today.AddDays(-1), Today), ticket);
        Assert.Equal(HttpStatusCode.Accepted, asked.StatusCode);
        var regular = (await asked.JsonAsync()).Text("job_id");
        Assert.NotEqual(first, regular);
        gate.SetResult();

        var steps = await FollowAsync(http, first);
        Assert.True(steps[^1].GetProperty("history").GetProperty("done").GetBoolean());
        Assert.Equal("succeeded", (await SettledAsync(http, regular)).Text("state"));
        // second in line: the older history never holds a new receipt back until it is through
        Assert.Equal(Today, HistoryStoreAdapter.ReadsOf(connection.SessionId)[1].Until);
    }

    [Fact]
    public async Task A_step_that_fails_ends_the_run_and_leaves_the_session_to_start_another()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "history-fails");
        var ticket = await Flows.ResumeAsync(http, Provider, connection);
        HistoryStoreAdapter.Refuse(connection.SessionId, afterReads: 0, ErrorCode.ProviderChanged);

        var steps = await FollowAsync(http, await StartAsync(http, ticket));
        Assert.Equal("failed", Assert.Single(steps).Text("state"));

        // asked again it starts, and goes all the way
        var again = await FollowAsync(http, await StartAsync(http, await Flows.ResumeAsync(http, Provider, connection)));
        Assert.True(again[^1].GetProperty("history").GetProperty("done").GetBoolean());
    }

    [Fact]
    public async Task Asked_for_twice_it_is_one_run_and_a_run_without_a_last_day_is_refused()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "history-twice");
        var ticket = await Flows.ResumeAsync(http, Provider, connection);
        var gate = HistoryStoreAdapter.Hold(connection.SessionId);

        var first = await StartAsync(http, ticket);
        Assert.Equal(first, await StartAsync(http, ticket));
        gate.SetResult();
        await FollowAsync(http, first);

        using var open = await SendAsync(http, $"/v1/{Provider}/receipts?since={Iso(Floor)}", ticket);
        await ErrorEnvelope.AssertAsync(open, HttpStatusCode.BadRequest, "invalid_request");
    }

    [Fact]
    public async Task Asked_again_under_its_id_a_run_is_the_same_one_from_its_first_step_while_it_goes_on_and_after()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "history-id");
        var ticket = await Flows.ResumeAsync(http, Provider, connection);
        var runId = $"hr_{Guid.NewGuid():N}";
        var held = HistoryStoreAdapter.HoldAfter(connection.SessionId, 2);

        var first = await StartAsync(http, ticket, runId);
        await ReadsAsync(connection, 2);

        // the third step runs now
        Assert.Equal(first, await StartAsync(http, ticket, runId));
        Assert.Equal(first, await FoundAsync(http, runId));
        // a caller with another id, or none, has read no step of it either
        Assert.Equal(first, await StartAsync(http, ticket, "hr_another"));
        Assert.Equal(first, await StartAsync(http, ticket));

        held.SetResult();
        var steps = await FollowAsync(http, first);
        Assert.True(steps[^1].GetProperty("history").GetProperty("done").GetBoolean());
        var reads = HistoryStoreAdapter.ReadsOf(connection.SessionId).Count;
        Assert.Equal(first, await StartAsync(http, ticket, runId));
        Assert.Equal(first, await FoundAsync(http, runId));
        Assert.Equal(reads, HistoryStoreAdapter.ReadsOf(connection.SessionId).Count);

        // each step says which days it speaks of
        Assert.Equal(Iso(Recent), steps[0].GetProperty("history").Text("until"));
        Assert.Equal(steps[0].GetProperty("history").Text("reached"), steps[1].GetProperty("history").Text("until"));
    }

    [Fact]
    public async Task Starts_under_one_id_at_the_same_moment_are_one_run()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "history-at-once");
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        var started = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => StartAsync(http, ticket, "hr_at_once")));

        Assert.Single(started.Distinct());
        await FollowAsync(http, started[0]);
        Assert.Equal(1, Db.Read(factory, db => db.Jobs.Count(j => j.SessionId == connection.SessionId && j.HistoryFloor != null && j.HistoryStep == 0)));
    }

    [Fact]
    public async Task A_run_is_found_by_its_own_person_alone_and_an_id_nobody_started_is_unknown()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "history-whose");
        var first = await StartAsync(http, await Flows.ResumeAsync(http, Provider, connection), "hr_whose");
        await FollowAsync(http, first);

        using var never = await http.GetAsync($"/v1/{Provider}/history/hr_never");
        await ErrorEnvelope.AssertAsync(never, HttpStatusCode.BadRequest, "unsupported_resource");
        http.ActAs(Flows.NewSubject("somebody-else"));
        using var others = await http.GetAsync($"/v1/{Provider}/history/hr_whose");
        await ErrorEnvelope.AssertAsync(others, HttpStatusCode.BadRequest, "unsupported_resource");
    }


    // ---- munni's server put the connection on hold

    [Fact]
    public async Task A_run_told_to_stop_reads_nothing_more_and_keeps_only_the_sign_in_its_last_answer_brought()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "stop-midway");
        var answer = HistoryStoreAdapter.HoldAnswer(connection.SessionId, read: 2);
        var first = await StartAsync(http, await Flows.ResumeAsync(http, Provider, connection));
        await ReadsAsync(connection, 2);

        // asked again it is done as well
        Assert.Equal(HttpStatusCode.NoContent, await StopAsync(http, connection));
        Assert.Equal(HttpStatusCode.NoContent, await StopAsync(http, connection));
        answer.SetResult();
        var late = await KeptAsync(connection);

        Assert.Equal((JobState.Failed, ErrorCode.WorkHeld, null), (late.State, late.ErrorCode, late.NextJobId));
        Assert.Equal(0, Db.Read(factory, db => db.Results.Count(r => r.JobId == late.Id)));
        Assert.Equal(2, HistoryStoreAdapter.ReadsOf(connection.SessionId).Count);
        Assert.Equal(0, Db.Read(factory, db => db.Jobs.Count(j => j.SessionId == connection.SessionId && j.MaterialJson != null)));
        var brought = IdsOf(await SettledAsync(http, first)).ToList();

        // the caller's own sign-in was spent by the first read, and what the late answer left is the one that works
        var again = await FollowAsync(http, await StartAsync(http, await Flows.ResumeAsync(http, Provider, connection)));
        Assert.True(again[^1].GetProperty("history").GetProperty("done").GetBoolean());
        Assert.Equal(HistoryStoreAdapter.Days(Today, Floor, Recent).Select(IdOf).Order(), brought.Concat(again.SelectMany(IdsOf)).Distinct().Order());
    }

    [Fact]
    public async Task A_stop_ends_what_was_asked_for_before_it_and_never_a_run_of_later()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "stop-late");
        var before = DateTimeOffset.UtcNow;
        var held = HistoryStoreAdapter.HoldAfter(connection.SessionId, 2);
        var first = await StartAsync(http, await Flows.ResumeAsync(http, Provider, connection));
        await ReadsAsync(connection, 2);

        // the third step was queued long after the hold, by a run that began after it as well
        Assert.Equal(HttpStatusCode.NoContent, await StopAsync(http, connection, before));
        held.SetResult();

        Assert.True((await FollowAsync(http, first))[^1].GetProperty("history").GetProperty("done").GetBoolean());
    }

    [Fact]
    public async Task A_stop_reaches_only_its_own_persons_session()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "stop-whose");
        var held = HistoryStoreAdapter.HoldAfter(connection.SessionId, 1);
        var first = await StartAsync(http, await Flows.ResumeAsync(http, Provider, connection));
        await ReadsAsync(connection, 1);

        http.ActAs(Flows.NewSubject("somebody-else"));
        Assert.Equal(HttpStatusCode.BadRequest, await StopAsync(http, connection));
        http.ActAs(connection.Subject);
        Assert.Equal(HttpStatusCode.BadRequest, await StopAsync(http, connection with { SessionId = "ses_nobody" }));
        held.SetResult();

        Assert.True((await FollowAsync(http, first))[^1].GetProperty("history").GetProperty("done").GetBoolean());
    }

    [Fact]
    public async Task A_connection_that_ends_takes_the_run_along_and_keeps_nothing_its_last_answer_brought()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await ConnectAsync(http, "end-midway");
        var answer = HistoryStoreAdapter.HoldAnswer(connection.SessionId, read: 1);
        await StartAsync(http, await Flows.ResumeAsync(http, Provider, connection));
        await ReadsAsync(connection, 1);

        using var ended = await http.DeleteAsync($"/v1/{Provider}/sessions/{connection.SessionId}");
        Assert.Equal(HttpStatusCode.OK, ended.StatusCode);
        answer.SetResult();

        // the machine is free again once that late answer was turned away
        var other = await ConnectAsync(http, "end-midway-next");
        await FollowAsync(http, await StartAsync(http, await Flows.ResumeAsync(http, Provider, other)));
        Assert.Single(HistoryStoreAdapter.ReadsOf(connection.SessionId));
        Assert.Equal(0, Db.StagedRows(factory, connection.SessionId));
        Assert.Null(Db.Read(factory, db => db.Sessions.AsNoTracking().Single(s => s.Id == connection.SessionId).PendingBundle));
    }

    [Fact]
    public async Task An_inline_run_that_was_ended_sends_its_party_no_further_request()
    {
        var (jobId, sent) = ($"job_{Guid.NewGuid():N}", 0);
        var now = DateTimeOffset.UtcNow;
        Db.Write(factory, db => db.Jobs.Add(new JobRow
        {
            Id = jobId, SessionId = "ses_nobody", ProviderId = Provider, State = JobState.Running, LeaseOwner = InlineJobRunner.AgentId, CreatedAt = now, UpdatedAt = now,
        }));
        using var party = new HttpMessageInvoker(new EndedRunHandler(
            factory.Services.GetRequiredService<IServiceScopeFactory>(), Microsoft.Extensions.Logging.Abstractions.NullLogger<EndedRunHandler>.Instance)
        {
            InnerHandler = new Party(() => sent++),
        });
        InlineRun.JobId = jobId;

        await AskAsync();
        Db.Write(factory, db => (db.Jobs.Single(j => j.Id == jobId).State, db.Jobs.Local.Single().LeaseOwner) = (JobState.Failed, null));
        var refused = await Assert.ThrowsAsync<ConnectorException>(AskAsync);

        Assert.Equal((ErrorCode.WorkHeld, 1), (refused.Code, sent));

        async Task AskAsync()
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, "https://shop.test/receipts");
            using var response = await party.SendAsync(request, CancellationToken.None);
        }
    }

    private sealed class Party(Action asked) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            asked();
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK));
        }
    }

    private static async Task<HttpStatusCode> StopAsync(HttpClient http, Connection connection, DateTimeOffset? before = null)
    {
        using var request = Wire.Post($"/v1/{Provider}/sessions/{connection.SessionId}/stop", new { before = before ?? DateTimeOffset.UtcNow });
        using var response = await http.SendAsync(request);
        return response.StatusCode;
    }

    /// <summary>The stopped job, once the sign-in of its late answer was kept.</summary>
    private async Task<JobRow> KeptAsync(Connection connection)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            var kept = Db.Read(factory, db => db.Jobs.AsNoTracking().FirstOrDefault(j =>
                j.SessionId == connection.SessionId && j.ErrorCode == ErrorCode.WorkHeld && j.ErrorDetail != RunEnds.Stopped));
            if (kept is not null) return kept;
            Assert.True(clock.Elapsed < Flows.SettleBudget, "the late answer was never looked at");
            await Task.Delay(20);
        }
    }

    private static async Task ReadsAsync(Connection connection, int count)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (HistoryStoreAdapter.ReadsOf(connection.SessionId).Count < count)
        {
            Assert.True(clock.Elapsed < Flows.SettleBudget, "the shop was not read");
            await Task.Delay(20);
        }
    }

    private static async Task<string> FoundAsync(HttpClient http, string runId)
    {
        using var response = await http.GetAsync($"/v1/{Provider}/history/{runId}");
        var body = await response.JsonAsync();
        Assert.True(response.StatusCode == HttpStatusCode.OK, body.ToString());
        return body.Text("job_id");
    }

    private static ResourceRequest Ask(DateOnly since, DateOnly until) => new() { ResourceId = "receipts", Since = since, Until = until };

    private static (int From, int To) Window(ResourceRequest request) =>
        (Day.DayNumber - request.Since!.Value.DayNumber, Day.DayNumber - request.Until!.Value.DayNumber);

    private static Task<Connection> ConnectAsync(HttpClient http, string label) =>
        Flows.ConnectAsync(http, Provider, Flows.NewSubject(label), Credentials);

    private static string Iso(DateOnly day) => day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static string IdOf(DateOnly day) => $"hist-{Iso(day)}";

    private static string Url(DateOnly since, DateOnly until) => $"/v1/{Provider}/receipts?since={Iso(since)}&until={Iso(until)}";

    private static IEnumerable<string> IdsOf(JsonElement step) =>
        step.GetProperty("data").EnumerateArray().Select(r => r.Text("external_id"));

    private static async Task<string> StartAsync(HttpClient http, string ticket, string? runId = null)
    {
        using var response = await SendAsync(http, Url(Floor, Recent), ticket, runId);
        var body = await response.JsonAsync();
        Assert.True(response.StatusCode == HttpStatusCode.Accepted, body.ToString());
        return body.Text("job_id");
    }

    private static async Task<HttpResponseMessage> SendAsync(HttpClient http, string url, string ticket, string? runId = null)
    {
        using var request = Wire.Get(url);
        request.AddHeader(RequestContext.TicketHeader, ticket);
        request.AddHeader(RequestContext.TriggerHeader, "history");
        if (runId is not null) request.AddHeader(RequestContext.IdempotencyHeader, runId);
        return await http.SendAsync(request);
    }

    /// <summary>The views of a run's steps, each read once it settled and without taking the rotated bundle.</summary>
    private static async Task<List<JsonElement>> FollowAsync(HttpClient http, string firstJob)
    {
        var steps = new List<JsonElement>();
        var jobId = firstJob;
        while (jobId is not null)
        {
            var view = await SettledAsync(http, jobId);
            steps.Add(view);
            jobId = view.TryGetProperty("history", out var history) && history.ValueKind == JsonValueKind.Object
                ? history.TextOrNull("next_job_id")
                : null;
        }
        return steps;
    }

    private static async Task<JsonElement> SettledAsync(HttpClient http, string jobId)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (clock.Elapsed < Flows.SettleBudget)
        {
            using var poll = await http.GetAsync($"/v1/{Provider}/jobs/{jobId}?keep_bundle=true");
            var view = await poll.JsonAsync();
            if (view.Text("state") is "succeeded" or "failed" or "expired") return view;
            await Task.Delay(50);
        }
        Assert.Fail($"job {jobId} never settled");
        return default;
    }
}
