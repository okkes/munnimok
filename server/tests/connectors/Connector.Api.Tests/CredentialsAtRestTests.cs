using Connector.Kit;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Challenges;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Challenges;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Hosting.Sessions;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Security;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Connector.Api.Tests.Infrastructure;

namespace Connector.Api.Tests;

/// what a person types for a sign-in or a challenge rests in the control plane's database only sealed, under the
/// environment's key, and is opened only where a run is handed its work
[Collection(ShopApiCollection.Name)]
public sealed class CredentialsAtRestTests(ShopApiFactory factory)
{
    // browser-tier and relayable: a headless agent may lease its sign-in, and the inline runner never does
    private const string Provider = "ah";

    private const string Username = "someone@example.test";
    private const string Password = "a-made-up-password-7731";
    private const string Token = "made-up-access-token-5521";

    [Fact]
    public async Task What_a_person_types_rests_sealed_and_the_agent_is_handed_it_as_typed()
    {
        var jobId = await QueueAsync();

        var row = await JobAsync(jobId);
        Assert.True(RowSecretCodec.IsSealed(row.InputsJson));
        Assert.True(RowSecretCodec.IsSealed(row.MaterialJson));
        foreach (var typed in new[] { Username, Password, Token })
        {
            Assert.DoesNotContain(typed, row.InputsJson!, StringComparison.Ordinal);
            Assert.DoesNotContain(typed, row.MaterialJson!, StringComparison.Ordinal);
        }

        var leased = await LeaseUntilAsync(jobId);

        Assert.NotNull(leased);
        Assert.Equal(Username, leased.Inputs["username"]);
        Assert.Equal(Password, leased.Inputs["password"]);
        Assert.Equal(Token, leased.Material?.AccessToken);
    }

    [Fact]
    public async Task A_sealed_value_moved_into_another_job_is_refused_and_that_job_ends_instead_of_running()
    {
        var own = await QueueAsync();
        var other = await QueueAsync();
        var stolen = (await JobAsync(own)).InputsJson;
        Db.Write(factory, db => db.Jobs.Single(j => j.Id == other).InputsJson = stolen);

        Assert.Null(await LeaseUntilAsync(other));

        var refused = await JobAsync(other);
        Assert.Equal(JobState.Failed, refused.State);
        Assert.Equal(ErrorCode.SessionExpired, refused.ErrorCode);
        Assert.Null(refused.InputsJson);
        Assert.Null(refused.MaterialJson);
    }

    [Fact]
    public async Task An_answer_rests_sealed_and_the_waiting_run_reads_it_as_typed()
    {
        const string code = "604812";
        var jobId = await QueueAsync();
        await LeaseUntilAsync(jobId);

        using var scope = factory.Services.CreateScope();
        var challenges = scope.ServiceProvider.GetRequiredService<ChallengeService>();
        var raised = await challenges.RaiseAsync(jobId, new PendingChallenge
        {
            Type = ChallengeType.MfaCode,
            ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(5),
            Payload = new ChallengePayload { PromptKey = "connect.challenge.otp" },
        }, CancellationToken.None);

        await challenges.AnswerAsync(raised.Id, jobId, code, CancellationToken.None);

        var stored = Db.Read(factory, db => db.Challenges.AsNoTracking().Single(c => c.Id == raised.Id));
        Assert.True(RowSecretCodec.IsSealed(stored.AnswerValue));
        Assert.DoesNotContain(code, stored.AnswerValue!, StringComparison.Ordinal);

        var answer = await challenges.AwaitAnswerAsync(jobId, TimeSpan.FromSeconds(1), CancellationToken.None, raised.Id);
        Assert.Equal(code, answer?.Value);

        // the same sealed text under another challenge is somebody else's answer: it does not open there
        var secrets = factory.Services.GetRequiredService<RowSecrets>();
        var elsewhere = new ChallengeRow { Id = Ids.New(Ids.Challenge), JobId = jobId, AnswerValue = stored.AnswerValue };
        Assert.Equal(
            ErrorCode.SessionExpired,
            Assert.Throws<ConnectorException>(() => secrets.OpenAnswer(elsewhere)).Code);
    }

    [Fact]
    public async Task Values_written_before_sealing_are_sealed_when_the_service_starts_and_still_open_for_the_run()
    {
        var inputs = ConnectorJson.Serialize(new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["username"] = Username,
            ["password"] = Password,
        });
        var material = ConnectorJson.Serialize(new SessionMaterial { AccessToken = Token });
        const string answer = "https://shop.example.test/return?code=made-up-auth-code";

        var jobId = await QueueAsync();
        var challengeId = Ids.New(Ids.Challenge);
        Db.Write(factory, db =>
        {
            var job = db.Jobs.Single(j => j.Id == jobId);
            job.InputsJson = inputs;
            job.MaterialJson = material;
            db.Challenges.Add(new ChallengeRow
            {
                Id = challengeId,
                JobId = jobId,
                Type = ChallengeType.Redirect,
                ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(5),
                AnsweredAt = DateTimeOffset.UtcNow,
                AnswerValue = answer,
                CreatedAt = DateTimeOffset.UtcNow,
            });
        });

        // a second host on the same database is a restart: the deploy that brings this code meets rows like these
        using var restarted = factory.WithWebHostBuilder(_ => { });
        var secrets = restarted.Services.GetRequiredService<RowSecrets>();

        try
        {
            var job = await JobAsync(jobId);
            var challenge = Db.Read(factory, db => db.Challenges.AsNoTracking().Single(c => c.Id == challengeId));

            Assert.True(RowSecretCodec.IsSealed(job.InputsJson));
            Assert.True(RowSecretCodec.IsSealed(job.MaterialJson));
            Assert.True(RowSecretCodec.IsSealed(challenge.AnswerValue));
            Assert.DoesNotContain(Password, job.InputsJson!, StringComparison.Ordinal);
            Assert.DoesNotContain(Token, job.MaterialJson!, StringComparison.Ordinal);
            Assert.DoesNotContain("made-up-auth-code", challenge.AnswerValue!, StringComparison.Ordinal);

            Assert.Equal(Password, secrets.OpenInputs(job)["password"]);
            Assert.Equal(Token, secrets.OpenMaterial(job)?.AccessToken);
            Assert.Equal(answer, secrets.OpenAnswer(challenge));
        }
        finally
        {
            // sealed under the second host's development key: the first host could never hand this job to a run
            Db.Write(factory, db =>
            {
                db.Challenges.Remove(db.Challenges.Single(c => c.Id == challengeId));
                db.Jobs.Remove(db.Jobs.Single(j => j.Id == jobId));
            });
        }
    }

    private async Task<string> QueueAsync()
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();
        var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();

        var now = DateTimeOffset.UtcNow;
        var session = new SessionRow
        {
            Id = Ids.New(Ids.Session),
            ProviderId = Provider,
            Subject = $"u_atrest_{Guid.NewGuid():N}",
            State = SessionState.Queued,
            ExpiresAt = now.AddHours(1),
            CreatedAt = now,
            UpdatedAt = now,
        };

        db.Sessions.Add(session);
        await db.SaveChangesAsync(CancellationToken.None);

        var job = await queue.EnqueueAsync(new NewJob
        {
            SessionId = session.Id,
            ProviderId = Provider,
            Kind = JobKind.Login,
            Inputs = new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["username"] = Username,
                ["password"] = Password,
            },
            SignIn = new SignIn(new SessionMaterial { AccessToken = Token }, 1),
        }, CancellationToken.None);

        return job.Id;
    }

    // the suite shares one host: other classes leave sign-ins for this provider queued, oldest first
    private async Task<LeasedJob?> LeaseUntilAsync(string jobId)
    {
        for (var attempt = 0; attempt < 25; attempt++)
        {
            using var scope = factory.Services.CreateScope();
            var leased = await scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>().TryLeaseAsync(
                Ids.New(Ids.Agent),
                ownerSubject: null,
                new AgentCapabilities
                {
                    Providers = [Provider],
                    Egress = new EgressRequirement { Country = "NL", Kind = EgressRequirement.Residential },
                },
                [JobKind.Login],
                TimeSpan.FromMinutes(2),
                CancellationToken.None);

            if (leased is null) return null;
            if (leased.JobId == jobId) return leased;
        }

        return null;
    }

    private async Task<JobRow> JobAsync(string jobId)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();
        return await db.Jobs.AsNoTracking().SingleAsync(j => j.Id == jobId);
    }
}
