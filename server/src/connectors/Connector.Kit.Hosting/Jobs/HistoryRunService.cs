using Connector.Kit.AgentProtocol;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Jobs;
using Connector.Kit.Security;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Connector.Kit.Hosting.Jobs;

/// goes on with a history run where its last step stopped. The session material moves from the ending step to the next
/// one inside the transaction that ends it, so it rests on a live job row and nowhere else, and a restart between two
/// steps loses neither
public sealed class HistoryRunService(
    ConnectorDbContext db,
    RowSecrets secrets,
    TimeProvider time,
    ILogger<HistoryRunService> logger)
{
    /// <summary>The first step of the run a person's caller named so, whichever of their sessions it ran on; null when none
    /// was ever started under that id.</summary>
    public Task<JobRow?> FindAsync(string providerId, string subject, string runId, CancellationToken ct) =>
        db.Jobs.AsNoTracking()
            .Where(j => j.HistoryRunId == runId && j.ProviderId == providerId)
            .Join(db.Sessions.Where(s => s.Subject == subject), j => j.SessionId, s => s.Id, (j, _) => j)
            .FirstOrDefaultAsync(ct);

    /// <summary>The first step of the run a step belongs to: a caller that meets a run half-way has read none of it.</summary>
    public async Task<JobRow> FirstStepAsync(JobRow step, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(step);
        var first = step;
        while (first.HistoryStep > 0
               && await db.Jobs.AsNoTracking().FirstOrDefaultAsync(j => j.SessionId == first.SessionId && j.NextJobId == first.Id, ct) is { } before)
        {
            first = before;
        }
        return first;
    }

    /// stages, never saves: the caller's transaction carries it. Called before the job is completed, which clears its material
    public async Task StageAsync(JobRow job, JobResultRequest result, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(job);
        ArgumentNullException.ThrowIfNull(result);

        if (result.SessionMaterial is { } fresh) await HandOnAsync(job, fresh, ct);
        if (job.HistoryFloor is { } floor) Continue(job, floor, result);
    }

    // a fetch that waited behind this one was queued with the material this one has just spent
    private async Task HandOnAsync(JobRow job, SessionMaterial fresh, CancellationToken ct)
    {
        var waiting = await db.Jobs
            .Where(j => j.SessionId == job.SessionId && j.Id != job.Id && j.State == JobState.Queued && j.MaterialJson != null)
            .ToListAsync(ct);
        foreach (var next in waiting) next.MaterialJson = secrets.SealMaterial(next.Id, next.SessionId, fresh);
    }

    private void Continue(JobRow job, DateOnly floor, JobResultRequest result)
    {
        if (ConnectorJson.DeserializeOr<ResourceRequest?>(job.ParamsJson, null) is not { Since: not null, Until: not null } request) return;

        var days = result.Receipts.Select(r => DateOnly.FromDateTime(r.PurchasedAt.Date)).ToList();
        var step = HistoryWalk.After(request, floor, job.HistoryStep, days, result.Complete);
        job.HistoryReached = step.Reached;
        if (step.Next is not { } next || MaterialAfter(job, result) is not { } material) return;

        var now = time.GetUtcNow();
        var id = Ids.New(Ids.Job);
        db.Jobs.Add(new JobRow
        {
            Id = id,
            SessionId = job.SessionId,
            ProviderId = job.ProviderId,
            Kind = JobKind.Fetch,
            State = JobState.Queued,
            ParamsJson = ConnectorJson.Serialize(next),
            ResourceId = job.ResourceId,
            Step = JobStep.Queued,
            ConfigJson = job.ConfigJson,
            MaterialJson = secrets.SealMaterial(id, job.SessionId, material),
            ProfileId = job.ProfileId,
            FleetOnly = job.FleetOnly,
            Trigger = job.Trigger,
            HistoryFloor = floor,
            HistoryStep = job.HistoryStep + 1,
            CreatedAt = now,
            UpdatedAt = now,
        });
        job.NextJobId = id;
    }

    // material that no longer opens ends the run here; what it read so far stands
    private SessionMaterial? MaterialAfter(JobRow job, JobResultRequest result)
    {
        if (result.SessionMaterial is { } fresh) return fresh;
        try
        {
            return secrets.OpenMaterial(job);
        }
        catch (ConnectorException ex) when (ex.Code == ErrorCode.SessionExpired)
        {
            logger.LogWarning(ex, "job {JobId}: the history run ends here, its session could not be opened again", job.Id);
            return null;
        }
    }
}
