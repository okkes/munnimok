using Connector.Api.Tests.Infrastructure;
using Connector.Kit;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Challenges;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Challenges;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Connector.Api.Tests;

/// the question and the agent's wait for it end at the same moment: a sweep that closed the job first threw away the
/// report of what the page looked like (#734)
[Collection(ShopApiCollection.Name)]
public sealed class UnansweredQuestionTests(ShopApiFactory factory)
{
    /// <summary>Browser-tier and pooled, so nothing in this suite will lease it.</summary>
    private const string UnservedProvider = "jumbo";

    private const string Agent = "agent-holding-it";

    private const string Note = "input during the live view: 2 press(es)";

    [Fact]
    public async Task An_agent_still_at_work_tells_how_the_question_ended()
    {
        var jobId = await AskedAsync(expiredFor: TimeSpan.FromSeconds(5), leaseFor: TimeSpan.FromMinutes(2));

        await SweepAsync();

        Assert.Equal(JobState.AwaitingInput, (await JobAsync(jobId)).State);

        using (var scope = factory.Services.CreateScope())
        {
            await scope.ServiceProvider.GetRequiredService<JobOutcomeService>().FailAsync(
                jobId,
                Agent,
                new JobFailRequest
                {
                    Code = ErrorCatalog.Wire(ErrorCode.ProviderChanged),
                    Detail = "the sign-in press did not take",
                    Notes = [Note],
                },
                CancellationToken.None);
        }

        var job = await JobAsync(jobId);

        Assert.Equal(JobState.Failed, job.State);
        Assert.Equal(ErrorCode.ProviderChanged, job.ErrorCode);
        Assert.Contains(Note, job.NotesJson, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(600, 120)]
    [InlineData(5, -5)]
    public async Task A_question_nobody_reports_on_still_ends_its_job(int expiredForSeconds, int leaseForSeconds)
    {
        var jobId = await AskedAsync(TimeSpan.FromSeconds(expiredForSeconds), TimeSpan.FromSeconds(leaseForSeconds));

        await SweepAsync();

        var job = await JobAsync(jobId);

        Assert.Equal(JobState.Failed, job.State);
        Assert.Equal(ErrorCode.ChallengeExpired, job.ErrorCode);
    }

    private async Task<string> AskedAsync(TimeSpan expiredFor, TimeSpan leaseFor)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();
        var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();

        var now = DateTimeOffset.UtcNow;
        var session = new SessionRow
        {
            Id = Ids.New(Ids.Session),
            ProviderId = UnservedProvider,
            Subject = $"u_unanswered_{Guid.NewGuid():N}",
            State = SessionState.AwaitingInput,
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
            Inputs = new Dictionary<string, string>(StringComparer.Ordinal) { ["username"] = "somebody@example.test" },
        }, CancellationToken.None);

        db.Challenges.Add(new ChallengeRow
        {
            Id = Ids.New(Ids.Challenge),
            JobId = job.Id,
            Type = ChallengeType.LiveView,
            PayloadJson = "{}",
            ExpiresAt = now - expiredFor,
            CreatedAt = now.AddMinutes(-20),
        });
        await db.SaveChangesAsync(CancellationToken.None);

        // moves the row's clock, not the host's: the suite shares one host on the system TimeProvider
        await db.Jobs.Where(j => j.Id == job.Id)
            .ExecuteUpdateAsync(s => s
                .SetProperty(j => j.State, JobState.AwaitingInput)
                .SetProperty(j => j.LeaseOwner, Agent)
                .SetProperty(j => j.Attempts, 1)
                .SetProperty(j => j.LeaseExpiresAt, now + leaseFor)
                .SetProperty(j => j.UpdatedAt, now));

        return job.Id;
    }

    private Task SweepAsync() =>
        factory.Services.GetServices<IHostedService>().OfType<ExpiryService>().Single().SweepAsync(CancellationToken.None);

    private async Task<JobRow> JobAsync(string jobId)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();

        return await db.Jobs.AsNoTracking().SingleAsync(j => j.Id == jobId);
    }
}
