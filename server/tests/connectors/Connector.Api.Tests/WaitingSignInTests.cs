using System.Globalization;
using System.Net;
using System.Text.Json;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Challenges;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Connector.Api.Tests;

// a shop that renews its sign-in with every fetch and refuses the one before: the renewed one waits here until the device
// that asked, or another of the same person, says it has stored it
[Collection(ShopApiCollection.Name)]
public sealed class WaitingSignInTests(ShopApiFactory factory)
{
    private const string Provider = HistoryStoreAdapter.ProviderId;

    // browser-tier and pooled, so nothing in this suite will lease it
    private const string UnservedProvider = "jumbo";

    private static readonly DateOnly Today = DateOnly.FromDateTime(DateTime.UtcNow);

    private static readonly Dictionary<string, string> Credentials = new(StringComparer.Ordinal)
    {
        ["username"] = "history-user",
        ["password"] = "history-password",
    };

    /// <summary>What one device holds.</summary>
    private sealed record Held(string Bundle, int Number);

    [Fact]
    public async Task Answers_that_never_arrive_cost_no_sign_in_however_many_are_lost_in_a_row()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-lost");

        await FetchAsync(http, connection, first);
        await FetchAsync(http, connection, first);
        var arrived = await FetchAsync(http, connection, first);

        Assert.Equal(3, Reads(connection));
        Assert.True(arrived.Number > first.Number);
        await Flows.StoredAsync(http, Provider, connection.SessionId, arrived.Number);
        await FetchAsync(http, connection, arrived);
        Assert.Equal("active", await StateAsync(http, connection));
    }

    [Fact]
    public async Task The_waiting_copy_goes_when_it_is_stored_and_only_then()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-stored");
        var renewed = await FetchAsync(http, connection, first);

        // handed out is not stored, and neither is an older one
        Assert.Equal(renewed, await WaitingAsync(http, connection));
        await Flows.StoredAsync(http, Provider, connection.SessionId, first.Number);
        Assert.Equal(renewed, await WaitingAsync(http, connection));

        await Flows.StoredAsync(http, Provider, connection.SessionId, renewed.Number);
        Assert.Null(await WaitingAsync(http, connection));
        Assert.Null(RowOf(connection).PendingBundle);
        // said again it changes nothing
        await Flows.StoredAsync(http, Provider, connection.SessionId, renewed.Number);
        await FetchAsync(http, connection, renewed);
    }

    // whoever reads the bundle stops asking and keeps the state beside it: both are of one look at the row
    [Fact]
    public async Task A_view_never_shows_a_sign_in_beside_a_state_from_before_it()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-one-look");
        await FetchAsync(http, connection, first);
        using var scope = factory.Services.CreateScope();
        var looked = RowOf(connection);
        (looked.State, looked.PendingBundle) = (SessionState.Running, null);

        var view = await scope.ServiceProvider.GetRequiredService<Kit.Hosting.Endpoints.ViewBuilder>()
            .SessionAsync(looked, deliverBundle: true, CancellationToken.None);

        Assert.Equal((SessionState.Running, null), (view.State, view.Bundle));
    }

    [Fact]
    public async Task Only_the_session_s_own_person_can_say_it_is_stored()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-whose");
        var renewed = await FetchAsync(http, connection, first);

        http.ActAs(Flows.NewSubject("somebody-else"));
        using var request = Wire.Post($"/v1/{Provider}/sessions/{connection.SessionId}/stored", new { number = renewed.Number });
        using var response = await http.SendAsync(request);
        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.BadRequest, "unsupported_resource");
        Assert.NotNull(RowOf(connection).PendingBundle);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Of_two_devices_whichever_comes_first_both_arrive_at_the_newest(bool olderFirst)
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, shared) = await ConnectAsync(http, "wait-two");
        var phone = await FetchAsync(http, connection, shared);
        var laptop = shared;

        if (olderFirst)
        {
            laptop = await FetchAsync(http, connection, laptop);
            phone = await FetchAsync(http, connection, phone);
        }
        else
        {
            phone = await FetchAsync(http, connection, phone);
            laptop = await FetchAsync(http, connection, laptop);
        }

        // the one behind says what it has: what the other left is newer and stays
        var (behind, ahead) = phone.Number < laptop.Number ? (phone, laptop) : (laptop, phone);
        await Flows.StoredAsync(http, Provider, connection.SessionId, behind.Number);
        Assert.Equal(ahead, await WaitingAsync(http, connection));
        await FetchAsync(http, connection, behind);
        Assert.Equal("active", await StateAsync(http, connection));
    }

    [Fact]
    public async Task Two_fetches_at_the_same_moment_end_with_one_newest_sign_in()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, shared) = await ConnectAsync(http, "wait-at-once");

        // two windows, so neither is answered with the other's run
        var both = await Task.WhenAll(FetchAsync(http, connection, shared, 20), FetchAsync(http, connection, shared, 40));

        Assert.Equal(2, Reads(connection));
        var newest = await WaitingAsync(http, connection);
        Assert.Equal(both.Max(h => h.Number), newest?.Number);
        foreach (var held in both) await FetchAsync(http, connection, held);
        Assert.Equal("active", await StateAsync(http, connection));
    }

    [Fact]
    public async Task An_older_sign_in_with_nothing_waiting_is_never_shown_to_the_shop_and_ends_nothing()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, older) = await ConnectAsync(http, "wait-older");
        var newest = await FetchAsync(http, connection, older);
        await Flows.StoredAsync(http, Provider, connection.SessionId, newest.Number);
        var reads = Reads(connection);

        using var response = await ResumeAsync(http, connection, older);
        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.Unauthorized, "session_expired");

        Assert.Equal(reads, Reads(connection));
        Assert.Equal("active", await StateAsync(http, connection));
        await FetchAsync(http, connection, newest);
    }

    [Fact]
    public async Task A_run_asked_with_a_sign_in_that_was_replaced_before_it_began_ends_nothing()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, shared) = await ConnectAsync(http, "wait-ticket");
        var ticket = await Flows.ResumeAsync(http, Provider, connection);
        var newest = await FetchAsync(http, connection, shared);
        await Flows.StoredAsync(http, Provider, connection.SessionId, newest.Number);
        var reads = Reads(connection);

        using (var late = await Flows.FetchAsync(http, Url(50), ticket))
        {
            Assert.Equal("session_expired", await CodeAsync(http, late));
        }

        Assert.Equal(reads, Reads(connection));
        Assert.Equal("active", await StateAsync(http, connection));
        await FetchAsync(http, connection, newest);
    }

    // tickets live in memory: one from before a restart says nothing about the sign-in, and its caller is told which it is
    [Fact]
    public async Task A_ticket_nobody_knows_any_more_says_so_beside_the_refusal()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, _) = await ConnectAsync(http, "wait-no-ticket");
        http.ActAs(connection.Subject);

        using var response = await Flows.FetchAsync(http, Url(30), "tkt_from_before");

        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.Unauthorized, "session_expired");
        Assert.Equal("unknown", Assert.Single(response.Headers.GetValues("X-Connector-Ticket")));
    }

    [Fact]
    public async Task A_run_that_breaks_after_the_shop_renewed_leaves_the_renewed_sign_in_waiting()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-broken");
        // the queue tries a broken run once more, and that try goes on the renewed one
        HistoryStoreAdapter.BreakAfterRenewal(connection.SessionId, 1, ErrorCode.Internal);
        HistoryStoreAdapter.BreakAfterRenewal(connection.SessionId, 2, ErrorCode.Internal);

        using (var broken = await Flows.FetchAsync(http, Url(30), await Flows.ResumeAsync(http, Provider, connection)))
        {
            Assert.Equal("internal", await CodeAsync(http, broken));
        }

        await FetchAsync(http, connection, first);
        Assert.Equal("active", await StateAsync(http, connection));
    }

    [Fact]
    public async Task A_sign_in_the_shop_itself_refuses_ends_the_session_and_nothing_waits_any_more()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-refused");
        var renewed = await FetchAsync(http, connection, first);
        HistoryStoreAdapter.Refuse(connection.SessionId, 1, ErrorCode.SessionExpired);

        using (var refused = await Flows.FetchAsync(http, Url(30), await Flows.ResumeAsync(http, Provider, connection with { Bundle = renewed.Bundle })))
        {
            Assert.Equal("session_expired", await CodeAsync(http, refused));
        }

        await Flows.AwaitStateAsync(http, Provider, connection.SessionId, "needs_reauth");
        Assert.Null(RowOf(connection).PendingBundle);
    }

    [Fact]
    public async Task A_sign_in_nobody_comes_for_is_let_go_after_a_month_and_the_older_one_is_still_told_as_older()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-month");
        var renewed = await FetchAsync(http, connection, first);

        await WaitedAsync(connection, days: 29);
        Assert.Equal(renewed, await WaitingAsync(http, connection));
        await WaitedAsync(connection, days: 31);
        Assert.Null(await WaitingAsync(http, connection));

        using (var response = await ResumeAsync(http, connection, first))
        {
            await ErrorEnvelope.AssertAsync(response, HttpStatusCode.Unauthorized, "session_expired");
        }
        // a device that has the newest goes on as before
        await FetchAsync(http, connection, renewed);
    }

    [Fact]
    public async Task A_removed_connection_hands_nothing_out_and_runs_nothing()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-removed");
        var ticket = await Flows.ResumeAsync(http, Provider, connection);
        var renewed = await FetchAsync(http, connection, first);
        var jobId = Db.LatestJob(factory, connection.SessionId).Id;

        using (var removed = await http.DeleteAsync($"/v1/{Provider}/sessions/{connection.SessionId}"))
        {
            Assert.Equal(HttpStatusCode.OK, removed.StatusCode);
        }
        // also one that a write from before the removal would leave behind
        Db.Write(factory, db => db.Sessions.Single(s => s.Id == connection.SessionId).PendingBundle = renewed.Bundle);

        Assert.Null(await WaitingAsync(http, connection));
        Assert.Null(SessionOf(await JobAsync(http, jobId)));
        foreach (var held in new[] { first, renewed })
        {
            using var response = await ResumeAsync(http, connection, held);
            await ErrorEnvelope.AssertAsync(response, HttpStatusCode.Unauthorized, "session_expired");
        }
        using var fetch = await Flows.FetchAsync(http, Url(60), ticket);
        await ErrorEnvelope.AssertAsync(fetch, HttpStatusCode.Unauthorized, "session_expired");
        Assert.Equal(1, Reads(connection));
    }

    [Fact]
    public async Task A_removal_in_the_middle_of_a_run_keeps_nothing_that_run_renewed()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, _) = await ConnectAsync(http, "wait-removed-mid-run");
        var answer = HistoryStoreAdapter.HoldAnswer(connection.SessionId, 1);
        HistoryStoreAdapter.BreakAfterRenewal(connection.SessionId, 1, ErrorCode.Internal);
        var ticket = await Flows.ResumeAsync(http, Provider, connection);
        var fetch = Flows.FetchAsync(http, Url(30), ticket);
        await ReadsAsync(connection, 1);

        using (var other = factory.CreateAuthorizedClient())
        {
            other.ActAs(connection.Subject);
            using var removed = await other.DeleteAsync($"/v1/{Provider}/sessions/{connection.SessionId}");
            Assert.Equal(HttpStatusCode.OK, removed.StatusCode);
        }
        answer.SetResult();
        using var broken = await fetch;

        Assert.NotEqual(HttpStatusCode.OK, broken.StatusCode);
        Assert.Null(RowOf(connection).PendingBundle);
        Assert.Equal(SessionState.Disabled, RowOf(connection).State);
    }

    [Theory]
    [InlineData(SessionState.Active)]
    [InlineData(SessionState.NeedsReauth)]
    [InlineData(SessionState.Expired)]
    public async Task After_the_database_is_put_back_the_device_s_newer_sign_in_wins_and_the_old_waiting_copy_goes(SessionState told)
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-put-back");
        var backedUp = await FetchAsync(http, connection, first);
        var at = RowOf(connection);
        var device = await FetchAsync(http, connection, await FetchAsync(http, connection, backedUp));

        Db.Write(factory, db =>
        {
            var row = db.Sessions.Single(s => s.Id == connection.SessionId);
            (row.PendingBundle, row.PendingBundleAt, row.BundleNumber, row.State) = (at.PendingBundle, at.PendingBundleAt, at.BundleNumber, told);
            if (told == SessionState.Expired) row.ExpiresAt = DateTimeOffset.UtcNow.AddDays(-1);
        });

        var next = await FetchAsync(http, connection, device);

        Assert.True(next.Number > device.Number);
        Assert.Equal("active", await StateAsync(http, connection));
        await FetchAsync(http, connection, next);
    }

    [Fact]
    public async Task What_a_device_stored_since_the_backup_lets_an_older_waiting_copy_go()
    {
        using var http = factory.CreateAuthorizedClient();
        var (connection, first) = await ConnectAsync(http, "wait-put-back-stored");
        var renewed = await FetchAsync(http, connection, first);

        await Flows.StoredAsync(http, Provider, connection.SessionId, renewed.Number + 5);

        Assert.Null(RowOf(connection).PendingBundle);
    }

    // an agent's machine can die at any moment after the shop renewed: the run that takes its place goes on what was kept
    [Fact]
    public async Task An_agent_s_run_that_renewed_and_died_is_taken_up_with_the_renewed_sign_in()
    {
        var token = "cta_" + Guid.NewGuid().ToString("N");
        var (jobId, sessionId) = LeasedFetch(token);
        using var http = factory.CreateClient();
        http.DefaultRequestHeaders.Authorization = new("Bearer", token);

        Assert.Equal(HttpStatusCode.NoContent, await SayRenewedAsync(http, jobId, "renewed"));
        Db.Write(factory, db => db.Jobs.Single(j => j.Id == jobId).LeaseExpiresAt = DateTimeOffset.UtcNow.AddMinutes(-1));

        using var scope = factory.Services.CreateScope();
        var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();
        await queue.RequeueExpiredLeasesAsync(CancellationToken.None);
        Assert.Equal(HttpStatusCode.BadRequest, await SayRenewedAsync(http, jobId, "late"));

        var job = Db.Read(factory, db => db.Jobs.Single(j => j.Id == jobId));
        var session = Db.Read(factory, db => db.Sessions.Single(s => s.Id == sessionId));
        Assert.Equal(JobState.Queued, job.State);
        Assert.Equal((1, 1), (job.BundleNumber, session.BundleNumber));
        var sessions = scope.ServiceProvider.GetRequiredService<Connector.Kit.Hosting.Sessions.SessionService>();
        var next = await sessions.ForRunAsync(job, new Connector.Kit.Security.SessionMaterial { AccessToken = "spent" }, CancellationToken.None);
        Assert.Equal("renewed", next.Material.AccessToken);
        // the queue is shared with every other class
        Db.Write(factory, db => db.Jobs.Single(j => j.Id == jobId).State = JobState.Failed);
    }

    private static async Task<HttpStatusCode> SayRenewedAsync(HttpClient agent, string jobId, string token)
    {
        using var request = Wire.Post($"/agent/v1/jobs/{jobId}/renewed", new { session_material = new { access_token = token } });
        using var response = await agent.SendAsync(request);
        return response.StatusCode;
    }

    private (string JobId, string SessionId) LeasedFetch(string token)
    {
        var agentId = "agt_" + Guid.NewGuid().ToString("N");
        var sessionId = "ses_" + Guid.NewGuid().ToString("N");
        var jobId = "job_" + Guid.NewGuid().ToString("N");
        var now = DateTimeOffset.UtcNow;
        Db.Write(factory, db =>
        {
            db.Agents.Add(new AgentRow
            {
                Id = agentId, Name = "renewing agent", Class = AgentClass.Pooled, OwnerSubject = Kit.Hosting.ConnectorOptions.DevFleetSubject,
                CapabilitiesJson = "{}", TokenHash = Kit.Hosting.Auth.AgentAuth.Hash(token), LastHeartbeatAt = now, CreatedAt = now,
            });
            db.Sessions.Add(new SessionRow
            {
                Id = sessionId, ProviderId = UnservedProvider, Subject = Flows.NewSubject("renewing"), State = SessionState.Active,
                ManifestVersion = 1, ExpiresAt = now.AddDays(1), CreatedAt = now, UpdatedAt = now,
            });
            db.Jobs.Add(new JobRow
            {
                Id = jobId, SessionId = sessionId, ProviderId = UnservedProvider, Kind = JobKind.Fetch, ResourceId = "receipts",
                State = JobState.Running, LeaseOwner = agentId, LeaseExpiresAt = now.AddMinutes(2), Attempts = 1, CreatedAt = now, UpdatedAt = now,
            });
        });
        return (jobId, sessionId);
    }

    private static async Task<(Connection Connection, Held First)> ConnectAsync(HttpClient http, string label)
    {
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject(label), Credentials);
        var held = await WaitingAsync(http, connection) ?? throw new InvalidOperationException("the sign-in left nothing to hold");
        await Flows.StoredAsync(http, Provider, connection.SessionId, held.Number);
        return (connection, held);
    }

    /// <summary>One sync of a device that holds this: what it is handed back.</summary>
    private static async Task<Held> FetchAsync(HttpClient http, Connection connection, Held held, int days = 30)
    {
        var ticket = await Flows.ResumeAsync(http, Provider, connection with { Bundle = held.Bundle });
        var page = await Flows.FetchPageAsync(http, Provider, Url(days), ticket);
        return SessionOf(page) ?? throw new InvalidOperationException($"nothing was renewed: {page}");
    }

    private static Held? SessionOf(JsonElement view) =>
        view.TryGetProperty("session", out var session) && session.ValueKind == JsonValueKind.Object
            ? new Held(session.Text("bundle"), session.GetProperty("number").GetInt32())
            : null;

    private static async Task<Held?> WaitingAsync(HttpClient http, Connection connection)
    {
        http.ActAs(connection.Subject);
        var view = await Flows.ReadSessionAsync(http, Provider, connection.SessionId);
        return view.TextOrNull("bundle") is { } bundle ? new Held(bundle, view.GetProperty("bundle_number").GetInt32()) : null;
    }

    private static async Task<HttpResponseMessage> ResumeAsync(HttpClient http, Connection connection, Held held)
    {
        http.ActAs(connection.Subject);
        using var request = Wire.Post($"/v1/{Provider}/sessions/resume", new { subject = connection.Subject, bundle = held.Bundle });
        return await http.SendAsync(request);
    }

    private static async Task<JsonElement> JobAsync(HttpClient http, string jobId)
    {
        using var response = await http.GetAsync($"/v1/{Provider}/jobs/{jobId}");
        return await response.JsonAsync();
    }

    /// <summary>What a fetch was refused with, inside its window or as the job it became.</summary>
    private static async Task<string> CodeAsync(HttpClient http, HttpResponseMessage response)
    {
        var body = await response.JsonAsync();
        if (response.StatusCode != HttpStatusCode.Accepted) return body.GetProperty("error").Text("code");
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (clock.Elapsed < Flows.SettleBudget)
        {
            var view = await JobAsync(http, body.Text("job_id"));
            if (view.Text("state") is "failed") return view.GetProperty("error").Text("code");
            await Task.Delay(50);
        }
        Assert.Fail("the run was not refused");
        return string.Empty;
    }

    private async Task WaitedAsync(Connection connection, int days)
    {
        Db.Write(factory, db => db.Sessions.Single(s => s.Id == connection.SessionId).PendingBundleAt = DateTimeOffset.UtcNow.AddDays(-days));
        await factory.Services.GetServices<Microsoft.Extensions.Hosting.IHostedService>().OfType<ExpiryService>().Single().SweepAsync(CancellationToken.None);
    }

    private static async Task ReadsAsync(Connection connection, int count)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (Reads(connection) < count)
        {
            Assert.True(clock.Elapsed < Flows.SettleBudget, "the shop was not read");
            await Task.Delay(20);
        }
    }

    private static int Reads(Connection connection) => HistoryStoreAdapter.ReadsOf(connection.SessionId).Count;

    private SessionRow RowOf(Connection connection) =>
        Db.Read(factory, db => db.Sessions.AsNoTracking().Single(s => s.Id == connection.SessionId));

    private static async Task<string> StateAsync(HttpClient http, Connection connection)
    {
        http.ActAs(connection.Subject);
        return (await Flows.ReadSessionAsync(http, Provider, connection.SessionId)).Text("state");
    }

    private static string Url(int days) =>
        $"/v1/{Provider}/receipts?since={Today.AddDays(-days).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)}";
}
