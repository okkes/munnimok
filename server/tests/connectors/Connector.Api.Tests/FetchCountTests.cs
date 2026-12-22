using System.Net;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Connector.Kit.Sessions;
using Microsoft.Extensions.DependencyInjection;

namespace Connector.Api.Tests;

// a fetch shows a climbing counter rather than a spinner: the job's view carries progress.found,
// and a report without a count leaves the last one standing
[Collection(ShopApiCollection.Name)]
public sealed class FetchCountTests(ShopApiFactory factory)
{
    private const string Provider = "ah";

    [Fact]
    public async Task The_count_an_agent_reports_rides_the_jobs_view_and_outlives_a_report_without_one()
    {
        var subject = Flows.NewSubject("fetch-count");
        var (sessionId, jobId) = Seed(subject, JobState.Leased, "agent-counting");

        using (var scope = factory.Services.CreateScope())
        {
            var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();
            await queue.ProgressAsync(jobId, "agent-counting",
                new ProgressReport { Step = JobStep.Downloading, Found = 120 }, CancellationToken.None);
            await queue.ProgressAsync(jobId, "agent-counting",
                new ProgressReport { Step = JobStep.Parsing }, CancellationToken.None);
        }

        using var http = factory.CreateAuthorizedClient().ActAs(subject);
        using var view = await http.GetAsync($"/v1/{Provider}/jobs/{jobId}");
        Assert.Equal(HttpStatusCode.OK, view.StatusCode);

        var progress = (await view.JsonAsync()).GetProperty("progress");
        Assert.Equal("parsing", progress.Text("step"));
        Assert.Equal(120, progress.GetProperty("found").GetInt32());

        var row = Db.Read(factory, db => db.Jobs.Single(j => j.Id == jobId));
        Assert.Equal(sessionId, row.SessionId);
        Assert.Equal(120, row.Found);
    }

    [Fact]
    public async Task The_lines_an_agent_reports_ride_the_jobs_view_and_outlive_a_report_without_them()
    {
        var subject = Flows.NewSubject("fetch-log");
        var (_, jobId) = Seed(subject, JobState.Leased, "agent-telling");

        using (var scope = factory.Services.CreateScope())
        {
            var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();
            await queue.ProgressAsync(jobId, "agent-telling", new ProgressReport
            {
                Step = JobStep.Downloading,
                Log =
                [
                    new JobLogLine { Kind = JobLogKind.Opening },
                    new JobLogLine
                    {
                        Kind = JobLogKind.Fetching,
                        Account = "6543",
                        From = new DateOnly(2026, 9, 1),
                        To = new DateOnly(2026, 9, 30),
                    },
                    new JobLogLine { Kind = JobLogKind.Fetched, Account = "6543", Count = 12 },
                    new JobLogLine { Kind = JobLogKind.Fetched, Type = Kit.Normalization.AccountType.CreditCard, Count = 2 },
                ],
            }, CancellationToken.None);
            // an agent of an older build sends no lines at all
            await queue.ProgressAsync(jobId, "agent-telling",
                new ProgressReport { Step = JobStep.Parsing }, CancellationToken.None);
        }

        using var http = factory.CreateAuthorizedClient().ActAs(subject);
        using var view = await http.GetAsync($"/v1/{Provider}/jobs/{jobId}");

        var log = (await view.JsonAsync()).GetProperty("progress").GetProperty("log").EnumerateArray().ToList();
        Assert.Equal(["opening", "fetching", "fetched", "fetched"], log.Select(line => line.Text("kind")));
        Assert.Equal("credit_card", log[3].Text("type"));
        Assert.Equal("6543", log[1].Text("account"));
        Assert.Equal("2026-09-01", log[1].Text("from"));
        Assert.Equal("2026-09-30", log[1].Text("to"));
        Assert.Equal(12, log[2].GetProperty("count").GetInt32());
    }

    // every report carries every line so far and is stored whole: the agent's own bounds hold for what is kept too
    [Fact]
    public async Task A_report_keeps_no_more_lines_steps_or_account_characters_than_an_agent_writes()
    {
        var subject = Flows.NewSubject("fetch-log-bound");
        var (_, jobId) = Seed(subject, JobState.Leased, "agent-verbose");

        using (var scope = factory.Services.CreateScope())
        {
            var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();
            await queue.ProgressAsync(jobId, "agent-verbose", new ProgressReport
            {
                Step = JobStep.Downloading,
                StepsDone = [.. Enumerable.Repeat(JobStep.Authenticating, 500), JobStep.Downloading],
                Log = [.. Enumerable.Range(0, JobLog.MaximumLines * 3)
                    .Select(i => new JobLogLine { Kind = JobLogKind.Fetched, Account = $"000000{i:D4}", Count = i })],
            }, CancellationToken.None);
        }

        using var http = factory.CreateAuthorizedClient().ActAs(subject);
        using var view = await http.GetAsync($"/v1/{Provider}/jobs/{jobId}");

        var log = (await view.JsonAsync()).GetProperty("progress").GetProperty("log").EnumerateArray().ToList();
        Assert.Equal(JobLog.MaximumLines, log.Count);
        Assert.Equal("0000", log[0].Text("account"));
        Assert.Equal(0, log[0].GetProperty("count").GetInt32());

        var steps = Db.Read(factory, db => db.Jobs.Single(j => j.Id == jobId).StepsDoneJson);
        Assert.Equal(2, System.Text.Json.JsonDocument.Parse(steps).RootElement.GetArrayLength());
    }

    [Fact]
    public async Task A_job_that_never_counted_shows_no_count()
    {
        var subject = Flows.NewSubject("fetch-count-none");
        var (_, jobId) = Seed(subject, JobState.Queued, owner: null);

        using var http = factory.CreateAuthorizedClient().ActAs(subject);
        using var view = await http.GetAsync($"/v1/{Provider}/jobs/{jobId}");
        Assert.Equal(HttpStatusCode.OK, view.StatusCode);

        var progress = (await view.JsonAsync()).GetProperty("progress");
        Assert.False(progress.TryGetProperty("found", out _), "a job that counted nothing carries no number");
        Assert.False(progress.TryGetProperty("log", out _), "a job that said nothing carries no lines");
    }

    private (string SessionId, string JobId) Seed(string subject, JobState state, string? owner)
    {
        var now = DateTimeOffset.UtcNow;
        var sessionId = Ids.New(Ids.Session);
        var jobId = Ids.New(Ids.Job);

        Db.Write(factory, db =>
        {
            db.Sessions.Add(new SessionRow
            {
                Id = sessionId,
                ProviderId = Provider,
                Subject = subject,
                State = SessionState.Active,
                ExpiresAt = now.AddHours(1),
                CreatedAt = now,
                UpdatedAt = now,
            });
            db.Jobs.Add(new JobRow
            {
                Id = jobId,
                SessionId = sessionId,
                ProviderId = Provider,
                Kind = JobKind.Fetch,
                ResourceId = "receipts",
                State = state,
                LeaseOwner = owner,
                LeaseExpiresAt = owner is null ? null : now.AddMinutes(5),
                Step = owner is null ? JobStep.Queued : JobStep.AgentAssigned,
                CreatedAt = now,
                UpdatedAt = now,
            });
        });

        return (sessionId, jobId);
    }
}
