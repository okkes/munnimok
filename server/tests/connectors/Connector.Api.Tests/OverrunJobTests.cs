using Connector.Kit;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Challenges;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Connector.Api.Tests.Infrastructure;

namespace Connector.Api.Tests;

/// a renewed lease says the agent is alive, not that the work is: two runs whose browser never answered were renewed
/// for hours, and every lease path waits for a lease to lapse
[Collection(ShopApiCollection.Name)]
public sealed class OverrunJobTests(ShopApiFactory factory)
{
    /// <summary>Browser-tier and pooled, so nothing in this suite will lease it.</summary>
    private const string UnservedProvider = "jumbo";

    private const string Password = "a-password-held-with-the-job";

    [Fact]
    public async Task A_job_held_for_hours_is_failed_however_fresh_its_lease_is()
    {
        var jobId = await HeldLoginAsync(age: TimeSpan.FromHours(6), leaseFor: TimeSpan.FromMinutes(2));

        await SweepAsync(queue => queue.FailOverrunAsync(CancellationToken.None));

        var job = await JobAsync(jobId);

        Assert.Equal(JobState.Failed, job.State);
        Assert.Equal(ErrorCode.AgentUnavailable, job.ErrorCode);
        Assert.Null(job.LeaseOwner);
        Assert.Null(job.LeaseExpiresAt);

        // a terminal job holding a credential is a credential at rest with no reason to exist
        Assert.Null(job.InputsJson);
    }

    [Fact]
    public async Task A_job_inside_the_length_of_a_real_run_is_left_to_its_agent()
    {
        // a sign-in with a person in it: a queue wait, a code, an approval in the bank's app
        var jobId = await HeldLoginAsync(age: TimeSpan.FromMinutes(45), leaseFor: TimeSpan.FromMinutes(2));

        await SweepAsync(queue => queue.FailOverrunAsync(CancellationToken.None));

        var job = await JobAsync(jobId);

        Assert.Equal(JobState.Running, job.State);
        Assert.Contains(Password, job.InputsJson!, StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_old_job_whose_agent_is_gone_fails_instead_of_starting_again()
    {
        // the lease lapsed and an attempt is left: the lease path alone would hand a sign-in from hours ago to the next agent
        var jobId = await HeldLoginAsync(age: TimeSpan.FromHours(6), leaseFor: TimeSpan.FromMinutes(-5));

        await factory.Services.GetServices<IHostedService>().OfType<ExpiryService>().Single()
            .SweepAsync(CancellationToken.None);

        var job = await JobAsync(jobId);

        Assert.Equal(JobState.Failed, job.State);
        Assert.Equal(ErrorCode.AgentUnavailable, job.ErrorCode);
    }

    private async Task<string> HeldLoginAsync(TimeSpan age, TimeSpan leaseFor)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();
        var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();

        var now = DateTimeOffset.UtcNow;
        var session = new SessionRow
        {
            Id = Ids.New(Ids.Session),
            ProviderId = UnservedProvider,
            Subject = $"u_overrun_{Guid.NewGuid():N}",
            State = SessionState.Running,
            ExpiresAt = now.AddHours(1),
            CreatedAt = now,
            UpdatedAt = now,
        };

        db.Sessions.Add(session);
        await db.SaveChangesAsync(CancellationToken.None);

        var job = await queue.EnqueueAsync(new NewJob
        {
            SessionId = session.Id,
            ProviderId = UnservedProvider,
            Kind = JobKind.Login,
            Inputs = new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["username"] = "somebody@example.test",
                ["password"] = Password,
            },
        }, CancellationToken.None);

        // moves the row's clock, not the host's: the suite shares one host on the system TimeProvider
        await db.Jobs.Where(j => j.Id == job.Id)
            .ExecuteUpdateAsync(s => s
                .SetProperty(j => j.State, JobState.Running)
                .SetProperty(j => j.LeaseOwner, "agent-holding-it")
                .SetProperty(j => j.Attempts, 1)
                .SetProperty(j => j.LeaseExpiresAt, now + leaseFor)
                .SetProperty(j => j.CreatedAt, now - age)
                .SetProperty(j => j.UpdatedAt, now));

        return job.Id;
    }

    private async Task SweepAsync(Func<ILeasedJobQueue, Task<int>> sweep)
    {
        using var scope = factory.Services.CreateScope();
        await sweep(scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>());
    }

    private async Task<JobRow> JobAsync(string jobId)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();

        return await db.Jobs.AsNoTracking().SingleAsync(j => j.Id == jobId);
    }
}
