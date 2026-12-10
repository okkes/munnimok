using System.Net;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit.Hosting.Endpoints;

namespace Connector.Api.Tests;

// min_interval_seconds is enforced for schedules only: a person pressing the button is not a firehose
[Collection(ShopApiCollection.Name)]
public sealed class SyncIntervalTests(ShopApiFactory factory)
{
    // its manifest asks for 60 s between syncs
    private const string Provider = RotatingStoreAdapter.ProviderId;

    private static readonly Dictionary<string, string> Credentials = new(StringComparer.Ordinal)
    {
        ["username"] = RotatingStoreAdapter.Username,
        ["password"] = RotatingStoreAdapter.Password,
    };

    private static string Receipts => $"/v1/{Provider}/{RotatingStoreAdapter.ReceiptsResource}?since=2026-06-01";

    [Fact]
    public async Task A_schedule_inside_the_interval_of_the_last_schedule_is_held_off_and_told_how_long_while_a_person_is_not()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("interval"), Credentials);
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        using (var first = await FetchAsync(http, ticket, "schedule"))
        {
            Assert.True(first.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, first.StatusCode.ToString());
        }

        using (var scheduled = await FetchAsync(http, ticket, "schedule"))
        {
            var error = await ErrorEnvelope.AssertAsync(scheduled, HttpStatusCode.TooManyRequests, "rate_limited");
            Assert.InRange(error.GetProperty("retry_after_seconds").GetInt32(), 1, 60);
            Assert.True(error.GetProperty("retriable").GetBoolean());
        }

        using (var pressed = await FetchAsync(http, ticket, "user"))
        {
            Assert.True(pressed.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, pressed.StatusCode.ToString());
        }

        await Flows.FetchPageAsync(http, Provider, Receipts, ticket);
    }

    // attended traffic never holds the schedule off: counting it made app syncs on open refuse the nightly one on prod
    [Fact]
    public async Task A_persons_fetch_inside_the_interval_does_not_hold_the_schedule_off()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("attended"), Credentials);
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        await Flows.FetchPageAsync(http, Provider, Receipts, ticket);

        using var scheduled = await FetchAsync(http, ticket, "schedule");

        Assert.True(scheduled.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, scheduled.StatusCode.ToString());
    }

    // a person with two consents at one party: once only the schedule fetches them, a shared clock left one a night
    [Fact]
    public async Task A_second_connection_of_the_same_person_gets_its_own_scheduled_fetch()
    {
        using var http = factory.CreateAuthorizedClient();
        var subject = Flows.NewSubject("two-connections");
        var first = await Flows.ResumeAsync(http, Provider, await Flows.ConnectAsync(http, Provider, subject, Credentials));
        var second = await Flows.ResumeAsync(http, Provider, await Flows.ConnectAsync(http, Provider, subject, Credentials));

        await SettledAsync(http, first, "schedule");

        using var scheduled = await FetchAsync(http, second, "schedule");
        Assert.True(scheduled.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, scheduled.StatusCode.ToString());
    }

    [Fact]
    public async Task The_first_schedule_ever_runs()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("first-schedule"), Credentials);
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        using var scheduled = await FetchAsync(http, ticket, "schedule");

        Assert.True(scheduled.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, scheduled.StatusCode.ToString());
    }

    [Fact]
    public async Task A_scheduled_login_inside_the_interval_is_held_off_too()
    {
        using var http = factory.CreateAuthorizedClient();
        var subject = Flows.NewSubject("login-interval");
        await Flows.ConnectAsync(http, Provider, subject, Credentials);

        // the clock starts at a scheduled login; the person's own sign-in above does not count
        using (var first = Wire.Post($"/v1/{Provider}/login", new { subject, inputs = Credentials }))
        {
            first.AddHeader(RequestContext.TriggerHeader, "schedule");
            using var started = await http.SendAsync(first);
            var body = await started.JsonAsync();
            Assert.True(started.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, started.StatusCode.ToString());
            // the interval counts jobs that SUCCEEDED: a 202 is still running, so a second login sent before it lands is inside nothing
            if (body.TextOrNull("bundle") is null) await Flows.AwaitBundleAsync(http, Provider, body.Text("session_id"));
        }

        using var request = Wire.Post($"/v1/{Provider}/login", new { subject, inputs = Credentials });
        request.AddHeader(RequestContext.TriggerHeader, "schedule");
        using var scheduled = await http.SendAsync(request);

        var error = await ErrorEnvelope.AssertAsync(scheduled, HttpStatusCode.TooManyRequests, "rate_limited");
        Assert.InRange(error.GetProperty("retry_after_seconds").GetInt32(), 1, 60);

        await Flows.ConnectAsync(http, Provider, subject, Credentials);
    }

    // #460: a backfill pass has its own interval clock: one of each per interval, two unattended reads where PSD2 allows four
    [Fact]
    public async Task A_backfill_pass_fits_beside_the_schedules_pass_and_a_second_one_inside_the_interval_is_held_off()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("backfill-interval"), Credentials);
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        await SettledAsync(http, ticket, "schedule");
        await SettledAsync(http, ticket, "backfill");

        using var second = await FetchAsync(http, ticket, "backfill");
        var error = await ErrorEnvelope.AssertAsync(second, HttpStatusCode.TooManyRequests, "rate_limited");
        Assert.InRange(error.GetProperty("retry_after_seconds").GetInt32(), 1, 60);
    }

    [Fact]
    public async Task A_trigger_the_connector_does_not_know_is_refused_rather_than_guessed()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("trigger"), Credentials);
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        using var response = await FetchAsync(http, ticket, "cron");

        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.BadRequest, "invalid_request");
    }

    /// <summary>A fetch under a trigger, followed to success: the interval counts jobs that succeeded.</summary>
    private static async Task SettledAsync(HttpClient http, string ticket, string trigger)
    {
        string? jobId;
        using (var response = await FetchAsync(http, ticket, trigger))
        {
            var body = await response.JsonAsync();
            if (response.StatusCode == HttpStatusCode.OK) return;
            Assert.True(response.StatusCode == HttpStatusCode.Accepted, $"{trigger} fetch answered {(int)response.StatusCode}: {body}");
            jobId = body.Text("job_id");
        }

        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (clock.Elapsed < TimeSpan.FromSeconds(30))
        {
            using var poll = await http.GetAsync($"/v1/{Provider}/jobs/{jobId}");
            var state = (await poll.JsonAsync()).Text("state");
            if (state == "succeeded") return;
            Assert.False(state is "failed" or "expired", $"{trigger} fetch job ended as {state}");
            await Task.Delay(100);
        }
        Assert.Fail($"{trigger} fetch job {jobId} never settled");
    }

    private static async Task<HttpResponseMessage> FetchAsync(HttpClient http, string ticket, string trigger)
    {
        using var request = Wire.Get(Receipts);
        request.AddHeader(RequestContext.TicketHeader, ticket);
        request.AddHeader(RequestContext.TriggerHeader, trigger);
        return await http.SendAsync(request);
    }
}
