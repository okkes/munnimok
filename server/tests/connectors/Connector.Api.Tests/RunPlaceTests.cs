using System.Net;
using Connector.Kit;
using Connector.Kit.Hosting;
using Connector.Kit.Hosting.Agents;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Endpoints;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Sessions;
using ShopConnector.Adapters.Mock;
using Connector.Api.Tests.Infrastructure;

namespace Connector.Api.Tests;

// where a run happened is what the consumer records as proof, so it is read off the machine's enrolment: a machine can
// rename its own class on any heartbeat
[Collection(ShopApiCollection.Name)]
public sealed class RunPlaceTests(ShopApiFactory factory)
{
    private const string Provider = MockStoreAdapters.Simple;

    private static readonly Dictionary<string, string> Credentials = new(StringComparer.Ordinal)
    {
        ["username"] = "shopper",
        ["password"] = "not-a-real-password",
    };

    [Fact]
    public async Task A_run_on_the_control_plane_itself_says_it_ran_on_the_environment()
    {
        using var http = factory.CreateAuthorizedClient();
        var connection = await Flows.ConnectAsync(http, Provider, Flows.NewSubject("ran_on_inline"), Credentials);
        var ticket = await Flows.ResumeAsync(http, Provider, connection);

        var page = await Flows.FetchPageAsync(http, Provider, $"/v1/{Provider}/receipts?since=2026-01-01", ticket);
        var session = await Flows.ReadSessionAsync(http, Provider, connection.SessionId);

        Assert.Equal(RunPlace.Environment, page.TextOrNull("ran_on"));
        Assert.Equal(RunPlace.Environment, session.TextOrNull("ran_on"));
    }

    [Fact]
    public async Task A_job_is_placed_by_how_its_machine_was_enrolled_and_not_by_the_class_it_declares()
    {
        var subject = Flows.NewSubject("ran_on_job");
        var session = Session(subject);
        var theirs = Enroll(subject, AgentClass.Pooled);
        var fleet = Enroll(ConnectorOptions.DevFleetSubject, AgentClass.Byo);
        var slot = Enroll(subject, AgentClass.Byo, hosted: true);
        var nobodys = Enroll(owner: null, AgentClass.Byo);

        using var http = factory.CreateAuthorizedClient().ActAs(subject);

        Assert.Equal(RunPlace.OwnMachine, await JobPlaceAsync(http, Job(session, theirs)));
        Assert.Equal(RunPlace.Environment, await JobPlaceAsync(http, Job(session, fleet)));
        Assert.Equal(RunPlace.Environment, await JobPlaceAsync(http, Job(session, slot)));
        Assert.Null(await JobPlaceAsync(http, Job(session, nobodys)));
        Assert.Null(await JobPlaceAsync(http, Job(session, agentId: null, JobState.Queued)));
    }

    [Fact]
    public async Task The_operator_route_places_every_asked_session_from_its_succeeded_runs()
    {
        var subject = Flows.NewSubject("ran_on_sessions");
        var theirs = Enroll(subject, AgentClass.Byo);
        var fleet = Enroll(ConnectorOptions.DevFleetSubject, AgentClass.Pooled);

        var mixed = Session(subject);
        Job(mixed, fleet);
        Job(mixed, theirs);
        Job(mixed, fleet);

        var pooled = Session(subject);
        Job(pooled, fleet);
        Job(pooled, theirs, JobState.Failed);

        var untold = Session(subject);
        Job(untold, "agt_" + Guid.NewGuid().ToString("N"));

        const string unknown = "ses_nobody";

        using var http = factory.CreateAuthorizedClient();
        using var response = await http.SendAsync(Wire.Post("/v1/admin/sessions/ran-on",
            new { session_ids = new[] { mixed, pooled, untold, unknown } }));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var places = (await response.JsonAsync()).GetProperty("sessions").EnumerateArray()
            .ToDictionary(s => s.Text("session_id"), s => s.TextOrNull("ran_on"), StringComparer.Ordinal);

        Assert.Equal(4, places.Count);
        Assert.Equal(RunPlace.OwnMachine, places[mixed]);
        Assert.Equal(RunPlace.Environment, places[pooled]);
        Assert.Null(places[untold]);
        Assert.Null(places[unknown]);
    }

    [Fact]
    public async Task The_operator_route_refuses_more_sessions_than_one_call_carries()
    {
        var many = Enumerable.Range(0, RunPlaceRequest.Max + 1).Select(i => $"ses_{i}").ToArray();

        using var http = factory.CreateAuthorizedClient();
        using var response = await http.SendAsync(Wire.Post("/v1/admin/sessions/ran-on", new { session_ids = many }));

        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.BadRequest, "invalid_request");
    }

    private static async Task<string?> JobPlaceAsync(HttpClient http, string jobId)
    {
        using var response = await http.GetAsync($"/v1/{Provider}/jobs/{jobId}");
        var body = await response.JsonAsync();
        Assert.True(response.StatusCode == HttpStatusCode.OK, body.ToString());
        return body.TextOrNull("ran_on");
    }

    private string Session(string subject)
    {
        var now = DateTimeOffset.UtcNow;
        var id = Ids.New(Ids.Session);
        Db.Write(factory, db => db.Sessions.Add(new SessionRow
        {
            Id = id,
            ProviderId = Provider,
            Subject = subject,
            State = SessionState.Active,
            ExpiresAt = now.AddHours(1),
            CreatedAt = now,
            UpdatedAt = now,
        }));
        return id;
    }

    private string Job(string sessionId, string? agentId, JobState state = JobState.Succeeded)
    {
        var now = DateTimeOffset.UtcNow;
        var id = Ids.New(Ids.Job);
        Db.Write(factory, db => db.Jobs.Add(new JobRow
        {
            Id = id,
            SessionId = sessionId,
            ProviderId = Provider,
            Kind = JobKind.Fetch,
            ResourceId = "receipts",
            State = state,
            AgentId = agentId,
            CreatedAt = now,
            UpdatedAt = now,
        }));
        return id;
    }

    private string Enroll(string? owner, AgentClass declared, bool hosted = false)
    {
        var id = "agt_" + Guid.NewGuid().ToString("N");
        Db.Write(factory, db => db.Agents.Add(new AgentRow
        {
            Id = id,
            Name = "run place test agent",
            Class = declared,
            OwnerSubject = owner,
            Hosted = hosted,
            CapabilitiesJson = "{}",
            TokenHash = Connector.Kit.Hosting.Auth.AgentAuth.Hash("tok_" + Guid.NewGuid().ToString("N")),
            LastHeartbeatAt = DateTimeOffset.UtcNow,
            CreatedAt = DateTimeOffset.UtcNow,
        }));
        return id;
    }
}
