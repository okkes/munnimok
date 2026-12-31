using Connector.Kit.Errors;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Jobs;
using Microsoft.EntityFrameworkCore;

namespace Connector.Kit.Hosting.Jobs;

/// ends runs that nobody wants any more, whoever holds them. A run that ends by itself in that very moment may just have
/// queued its next step, so it is looked again until nothing is left
internal static class RunEnds
{
    /// <summary>What a run that was told to stop ends with. Its sign-in may still be kept once (JobOutcomeService), which this
    /// text gives way to.</summary>
    public const string Stopped = "munni's server had the connection's work stopped";

    public static IQueryable<JobRow> Open(IQueryable<JobRow> jobs) =>
        jobs.Where(j => j.State == JobState.Queued || j.State == JobState.Leased
                        || j.State == JobState.Running || j.State == JobState.AwaitingInput);

    public static async Task<int> EndAsync(
        ConnectorDbContext db,
        ConnectorSignals signals,
        Func<CancellationToken, Task<List<JobRow>>> find,
        ConnectorException why,
        DateTimeOffset now,
        CancellationToken ct)
    {
        var ended = 0;
        while (await find(ct) is { Count: > 0 } found)
        {
            var ids = found.ConvertAll(j => j.Id);
            ended += await Open(db.Jobs.Where(j => ids.Contains(j.Id)))
                .ExecuteUpdateAsync(s => s
                    .SetProperty(j => j.State, JobState.Failed)
                    .SetProperty(j => j.ErrorCode, why.Code)
                    .SetProperty(j => j.ErrorDetail, why.Detail)
                    .SetProperty(j => j.LeaseOwner, (string?)null)
                    .SetProperty(j => j.LeaseExpiresAt, (DateTimeOffset?)null)
                    .SetProperty(j => j.InputsJson, (string?)null)
                    .SetProperty(j => j.MaterialJson, (string?)null)
                    .SetProperty(j => j.UpdatedAt, now), ct);
            await db.Challenges
                .Where(c => ids.Contains(c.JobId) && c.AnswerValue != null)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.AnswerValue, (string?)null), ct);

            foreach (var job in found)
            {
                signals.Signal(ConnectorSignals.Job(job.Id));
                signals.Signal(ConnectorSignals.Session(job.SessionId));
            }
        }
        return ended;
    }
}
