using System.Net;
using Connector.Kit;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Hosting;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Sessions;
using Microsoft.Extensions.DependencyInjection;
using Connector.Api.Tests.Infrastructure;

namespace Connector.Api.Tests;

/// a deleted munni account: what the control plane held for the person goes, a slot they held goes back to the pool
[Collection(ShopApiCollection.Name)]
public sealed class SubjectErasureTests(ShopApiFactory factory)
{
    private const string Provider = "ah";

    [Fact]
    public async Task Erasing_a_subject_removes_its_rows_releases_its_slot_and_a_second_call_changes_nothing()
    {
        var person = Flows.NewSubject("leaving");
        var neighbour = Flows.NewSubject("staying");
        var slot = AddAgent(person, hosted: true);
        var ownMachine = AddAgent(person, hosted: false);
        var sessionId = await QueueLoginAsync(person);
        var neighboursSession = await QueueLoginAsync(neighbour);
        Db.Write(factory, db =>
        {
            db.Profiles.Add(new ProfileRow { Id = "prf_" + Guid.NewGuid().ToString("N"), AgentId = ownMachine, ProviderId = Provider, Subject = person, Healthy = true });
            db.PrivateAgentRequests.Add(new PrivateAgentRequestRow
            {
                Id = "par_" + Guid.NewGuid().ToString("N"),
                Subject = person,
                State = PrivateAgentRequestState.Approved,
                AgentId = slot,
                CreatedAt = DateTimeOffset.UtcNow,
            });
        });

        using var relay = factory.CreateAuthorizedClient().ActAs(person);
        using var erased = await relay.DeleteAsync("/v1/subjects/mine");
        Assert.Equal(HttpStatusCode.NoContent, erased.StatusCode);

        Assert.False(Db.Read(factory, db => db.Sessions.Any(s => s.Subject == person)));
        Assert.False(Db.Read(factory, db => db.Jobs.Any(j => j.SessionId == sessionId)));
        Assert.False(Db.Read(factory, db => db.Profiles.Any(p => p.Subject == person)));
        Assert.False(Db.Read(factory, db => db.PrivateAgentRequests.Any(r => r.Subject == person)));
        Assert.False(Db.Read(factory, db => db.Agents.Any(a => a.Id == ownMachine)));
        var released = Db.Read(factory, db => db.Agents.Single(a => a.Id == slot));
        Assert.Equal(ConnectorOptions.PrivateSlotSubject, released.OwnerSubject);
        Assert.NotNull(released.ResetRequestedAt);

        using var again = await relay.DeleteAsync("/v1/subjects/mine");
        Assert.Equal(HttpStatusCode.NoContent, again.StatusCode);
        Assert.Equal(released.ResetRequestedAt, Db.Read(factory, db => db.Agents.Single(a => a.Id == slot)).ResetRequestedAt);

        Assert.True(Db.Read(factory, db => db.Jobs.Any(j => j.SessionId == neighboursSession)));
    }

    private string AddAgent(string owner, bool hosted)
    {
        var id = Ids.New(Ids.Agent);
        Db.Write(factory, db => db.Agents.Add(new AgentRow
        {
            Id = id,
            Name = "machine",
            Class = AgentClass.Byo,
            OwnerSubject = owner,
            Hosted = hosted,
            BoundAt = hosted ? DateTimeOffset.UtcNow : null,
            TokenHash = "test:" + id,
            CreatedAt = DateTimeOffset.UtcNow,
            LastHeartbeatAt = DateTimeOffset.UtcNow,
        }));
        return id;
    }

    private async Task<string> QueueLoginAsync(string subject)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();
        var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();

        var now = DateTimeOffset.UtcNow;
        var session = new SessionRow
        {
            Id = Ids.New(Ids.Session),
            ProviderId = Provider,
            Subject = subject,
            State = SessionState.Queued,
            ExpiresAt = now.AddHours(1),
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Sessions.Add(session);
        await db.SaveChangesAsync(CancellationToken.None);

        await queue.EnqueueAsync(new NewJob
        {
            SessionId = session.Id,
            ProviderId = Provider,
            Kind = JobKind.Login,
            Inputs = new Dictionary<string, string>(StringComparer.Ordinal) { ["username"] = subject },
        }, CancellationToken.None);

        return session.Id;
    }
}
