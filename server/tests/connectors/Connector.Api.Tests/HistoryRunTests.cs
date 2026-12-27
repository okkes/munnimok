using System.Globalization;
using System.Net;
using System.Text.Json;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Endpoints;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;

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

    private static async Task<string> StartAsync(HttpClient http, string ticket)
    {
        using var response = await SendAsync(http, Url(Floor, Recent), ticket);
        var body = await response.JsonAsync();
        Assert.True(response.StatusCode == HttpStatusCode.Accepted, body.ToString());
        return body.Text("job_id");
    }

    private static async Task<HttpResponseMessage> SendAsync(HttpClient http, string url, string ticket)
    {
        using var request = Wire.Get(url);
        request.AddHeader(RequestContext.TicketHeader, ticket);
        request.AddHeader(RequestContext.TriggerHeader, "history");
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
