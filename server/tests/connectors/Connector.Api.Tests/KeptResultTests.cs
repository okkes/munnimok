using System.Net;
using System.Net.Http.Headers;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Auth;
using Connector.Kit.Hosting.Challenges;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Connector.Api.Tests;

/// what the control plane owes an agent that keeps a finished result: time to come back, and the same answer twice
[Collection(ShopApiCollection.Name)]
public sealed class KeptResultTests(ShopApiFactory factory)
{
    // browser-tier and pooled, so nothing in this suite will lease it
    private const string UnservedProvider = "jumbo";

    [Fact]
    public async Task A_result_handed_over_twice_is_acknowledged_twice_and_staged_once()
    {
        var token = "cta_" + Guid.NewGuid().ToString("N");
        var (jobId, sessionId) = LeasedFetch(token);
        using var agent = factory.CreateClient();
        agent.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

        for (var time = 0; time < 2; time++)
        {
            using var request = Wire.Post($"/agent/v1/jobs/{jobId}/result", new { complete = true, receipts = Array.Empty<object>() });
            using var answer = await agent.SendAsync(request);
            Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        }

        Assert.Equal(JobState.Succeeded, Db.Read(factory, db => db.Jobs.AsNoTracking().Single(j => j.Id == jobId).State));
        Assert.Equal(SessionState.Active, Db.Read(factory, db => db.Sessions.AsNoTracking().Single(s => s.Id == sessionId).State));
    }

    // the run was told to stop while the shop was answering: the sign-in it renewed is the only one that still works
    [Fact]
    public async Task A_result_of_a_run_that_was_stopped_leaves_its_sign_in_once_and_none_of_its_records()
    {
        var token = "cta_" + Guid.NewGuid().ToString("N");
        var (jobId, sessionId) = LeasedFetch(token);
        using (var scope = factory.Services.CreateScope())
        {
            await scope.ServiceProvider.GetRequiredService<HistoryRunService>().StopAsync(sessionId, DateTimeOffset.UtcNow, CancellationToken.None);
        }
        using var agent = factory.CreateClient();
        agent.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

        await HandOverAsync();
        var left = PendingOf(sessionId);
        Assert.NotNull(left);
        Assert.Equal(0, Db.StagedRows(factory, sessionId));

        // its owner took it, and the agent never heard that the result had arrived
        Db.Write(factory, db => db.Sessions.Single(s => s.Id == sessionId).PendingBundle = null);
        await HandOverAsync();
        Assert.Null(PendingOf(sessionId));

        async Task HandOverAsync()
        {
            using var request = Wire.Post($"/agent/v1/jobs/{jobId}/result", new { complete = true, session_material = new { refresh_token = "renewed" }, receipts = Array.Empty<object>() });
            using var answer = await agent.SendAsync(request);
            Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        }
    }

    private string? PendingOf(string sessionId) => Db.Read(factory, db => db.Sessions.AsNoTracking().Single(s => s.Id == sessionId).PendingBundle);

    // a credential went to the shop and the agent was lost: a sign-in is begun again, a fetch is munni's own trouble
    [Theory]
    [InlineData(JobKind.Fetch, ErrorCode.AgentUnavailable)]
    [InlineData(JobKind.Login, ErrorCode.SessionExpired)]
    public async Task A_lost_agent_ends_a_sign_in_and_never_a_session_that_was_being_fetched_with(JobKind kind, ErrorCode expected)
    {
        var (jobId, _) = LeasedFetch("cta_" + Guid.NewGuid().ToString("N"));
        Db.Write(factory, db =>
        {
            var job = db.Jobs.Single(j => j.Id == jobId);
            job.Kind = kind;
            job.CredentialSubmitted = true;
            job.LeaseExpiresAt = DateTimeOffset.UtcNow.AddMinutes(-1);
        });

        using var scope = factory.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>().RequeueExpiredLeasesAsync(CancellationToken.None);

        var ended = Db.Read(factory, db => db.Jobs.AsNoTracking().Single(j => j.Id == jobId));
        Assert.Equal((JobState.Failed, expected), (ended.State, ended.ErrorCode));
    }

    [Fact]
    public void Leases_are_taken_back_only_once_agents_had_time_to_return_after_a_standstill()
    {
        var clock = new HandClock();
        var grace = new LeaseGrace(clock, TimeSpan.FromSeconds(120));

        // just started: whatever lapsed did so while nobody could renew it
        Assert.False(grace.MayTakeBack());
        Assert.True(After(119, 1));

        grace.Failed();
        Assert.False(After(15));
        Assert.True(After(110, 15));

        // no round failed, there was none: the machine stood still
        Assert.False(After(600));
        Assert.True(After(110, 15));

        bool After(params int[] seconds)
        {
            var may = false;
            foreach (var pause in seconds)
            {
                clock.Now += TimeSpan.FromSeconds(pause);
                may = grace.MayTakeBack();
            }
            return may;
        }
    }

    private (string JobId, string SessionId) LeasedFetch(string token)
    {
        var (agentId, jobId, sessionId) = (Ids.New(Ids.Agent), Ids.New(Ids.Job), Ids.New(Ids.Session));
        var now = DateTimeOffset.UtcNow;
        Db.Write(factory, db =>
        {
            db.Agents.Add(new AgentRow
            {
                Id = agentId,
                Name = "keeper",
                Class = AgentClass.Pooled,
                TokenHash = AgentAuth.Hash(token),
                CreatedAt = now,
                LastHeartbeatAt = now,
            });
            db.Sessions.Add(new SessionRow
            {
                Id = sessionId,
                ProviderId = UnservedProvider,
                Subject = $"u_kept_{Guid.NewGuid():N}",
                State = SessionState.Active,
                ExpiresAt = now.AddHours(1),
                CreatedAt = now,
                UpdatedAt = now,
            });
            db.Jobs.Add(new JobRow
            {
                Id = jobId,
                SessionId = sessionId,
                ProviderId = UnservedProvider,
                Kind = JobKind.Fetch,
                ResourceId = "receipts",
                State = JobState.Running,
                Attempts = 1,
                LeaseOwner = agentId,
                AgentId = agentId,
                LeaseExpiresAt = now.AddMinutes(2),
                CreatedAt = now,
                UpdatedAt = now,
            });
        });
        return (jobId, sessionId);
    }
}
