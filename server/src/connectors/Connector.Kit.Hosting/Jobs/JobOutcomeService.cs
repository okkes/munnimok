#pragma warning disable S107 // minimal-API handlers and DI constructors take their collaborators as parameters
using Connector.Kit.Adapters;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Hosting.Live;
using Connector.Kit.Hosting.Providers;
using Connector.Kit.Hosting.Staging;
using Connector.Kit.Hosting.Sessions;
using Connector.Kit.Jobs;
using Connector.Kit.Logging;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Connector.Kit.Hosting.Jobs;

// every outcome path (agent result, agent failure, inline runner) lands here,
// so the mapping to session, bundle and health cannot drift
public sealed class JobOutcomeService(
    ConnectorDbContext db,
    ILeasedJobQueue queue,
    SessionService sessions,
    ResultService results,
    ProviderStatusService providerStatus,
    JobArtifactService artifactStore,
    LiveChannel live,
    HistoryRunService history,
    RowSecrets secrets,
    ConnectorSignals signals,
    TimeProvider time,
    ILogger<JobOutcomeService> logger)
{
    private static readonly IReadOnlyDictionary<string, string> EmptyInputs =
        new Dictionary<string, string>(StringComparer.Ordinal);

    // the failures only a developer can answer; every other code names something the person does: a warning, never an event
    internal static readonly IReadOnlySet<ErrorCode> PagesTheOperator =
        new HashSet<ErrorCode> { ErrorCode.Internal, ErrorCode.ProviderChanged, ErrorCode.ReconciliationFailed };

    /// <summary>Whether a job has its outcome already, whatever it is.</summary>
    public Task<bool> HasEndedAsync(string jobId, CancellationToken ct) =>
        db.Jobs.AnyAsync(
            j => j.Id == jobId && (j.State == JobState.Succeeded || j.State == JobState.Failed || j.State == JobState.Expired), ct);

    public async Task<JobOutcome> SucceedAsync(string jobId, string? leaseOwner, JobResultRequest result, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(result);

        var job = await db.Jobs.FirstOrDefaultAsync(j => j.Id == jobId, ct)
                  ?? throw ConnectorException.Unsupported($"unknown job '{jobId}'");

        if (WasStopped(job)) return await EndedElsewhereAsync(job.Id, string.Empty, leaseOwner, result, ct);

        if (leaseOwner is not null && !string.Equals(job.LeaseOwner, leaseOwner, StringComparison.Ordinal))
        {
            throw ConnectorException.Unsupported($"job '{jobId}' is not leased to '{leaseOwner}'");
        }

        var session = await db.Sessions.FirstOrDefaultAsync(s => s.Id == job.SessionId, ct)
                      ?? throw ConnectorException.Unsupported($"unknown session '{job.SessionId}'");

        // the records, the job, the bundle and the session's state stand or fall together: a result that lost its job to
        // a cancel or a sweep leaves nothing behind
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var cursor = await results.StageAsync(job, result, ct);
        job.Complete = result.Complete;
        job.NotesJson = Infrastructure.ConnectorJson.Serialize(result.Notes);

        // Kept because the consumer shows it: without a name from the provider,
        // two connections to the same store are indistinguishable in a UI.
        if (result.ProviderAccount is { } account)
        {
            session.ProviderAccountJson = Infrastructure.ConnectorJson.Serialize(account);
        }

        SignIn? renewed = null;
        if (result.SessionMaterial is { } material)
        {
            renewed = await sessions.StageNewestAsync(session, material, result.Reachable, result.ExpiresAt, ct);

            // T4 pointers name the machine that holds the real session; the
            // session row has to agree, or the next job routes nowhere.
            if (material.AgentId is { } agentId) session.AgentId = agentId;
            if (material.ProfileId is { } profileId) session.ProfileId = profileId;

            // sealed from this job's inputs before CompleteAsync clears them at terminal state, which is why it sits in the success path
            var inputs = InputsOf(job);

            session.PendingCredentialBundle =
                sessions.SealCredentials(session, inputs) ?? session.PendingCredentialBundle;
        }

        // a session parked on a question is running again by definition: there is no edge awaiting_input -> active
        if (session.State == SessionState.AwaitingInput) sessions.Stage(session, SessionState.Running);
        if (SessionStateMachine.CanTransition(session.State, SessionState.Active)) sessions.Stage(session, SessionState.Active);

        await history.StageAsync(job, result, renewed, ct);

        // ONE commit for the job, the bundle and the session's state: the sync interval, which measures from the job table,
        // must never see an active session before its succeeded job
        if (!await queue.CompleteAsync(job.Id, leaseOwner, ct))
        {
            await transaction.RollbackAsync(ct);
            return await EndedElsewhereAsync(job.Id, cursor, leaseOwner, result, ct);
        }

        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        await db.Entry(job).ReloadAsync(ct);

        // woken after the commit: a waiter woken inside it would read the rows as they were and wait again
        signals.Signal(ConnectorSignals.Job(job.Id));
        signals.Signal(ConnectorSignals.Session(session.Id));
        if (job.NextJobId is not null) signals.Signal(ConnectorSignals.Queue);

        // recovers only `degraded` (machine-set): `paused` and `retired` are human decisions a success must not overrule
        await providerStatus.RecoverAsync(job.ProviderId, ct);

        await PurgeChallengeAnswersAsync(job.Id, ct);
        live.Drop(job.Id);

        logger.LogInformation("job {JobId} ({Kind}/{Provider}) succeeded with {Count} record(s) via {Via}",
            job.Id, job.Kind, job.ProviderId, result.Accounts.Count + result.Transactions.Count + result.Receipts.Count,
            LogSafe.Line(result.Via ?? "-"));

        return new JobOutcome(job, session, cursor, result.Complete);
    }

    private static bool WasStopped(JobRow job) => job is { State: JobState.Failed, ErrorCode: ErrorCode.WorkHeld, ErrorDetail: RunEnds.Stopped };

    /// <summary>A run that was told to stop can have had the party's answer already, and with it the only sign-in that still
    /// works. That is kept, once, for the connection's next run; the records are not, and are asked again.</summary>
    public async Task KeepSignInAsync(string jobId, string? runBy, JobResultRequest result, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(result);
        if (result.SessionMaterial is not { } material) return;

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        // offered again after an answer that got lost, it would put a spent sign-in over the one its owner has by now
        var first = await db.Jobs
            .Where(j => j.Id == jobId && j.AgentId == runBy && j.State == JobState.Failed
                        && j.ErrorCode == ErrorCode.WorkHeld && j.ErrorDetail == RunEnds.Stopped)
            .ExecuteUpdateAsync(s => s.SetProperty(j => j.ErrorDetail, RunEnds.Stopped + "; the sign-in it had renewed was kept"), ct);
        if (first == 0) return;

        var session = await db.Jobs.Where(j => j.Id == jobId)
            .Join(db.Sessions, j => j.SessionId, s => s.Id, (_, s) => s).FirstOrDefaultAsync(ct);
        if (session is null || !SessionStateMachine.IsUsable(session.State)) return;

        if (session.State == SessionState.Active)
        {
            // counted like every renewed sign-in, so the device's older one is told from it
            await sessions.StageNewestAsync(session, material, result.Reachable, result.ExpiresAt, ct);
            session.UpdatedAt = time.GetUtcNow();
            await db.SaveChangesAsync(ct);
        }

        await transaction.CommitAsync(ct);
        logger.LogInformation("job {JobId} was stopped while it ran: the sign-in it had renewed is kept, its records are not", LogSafe.Line(jobId));
    }

    // none of the records is kept; the caller answers from the rows as the other outcome left them
    private async Task<JobOutcome> EndedElsewhereAsync(string jobId, string cursor, string? runBy, JobResultRequest result, CancellationToken ct)
    {
        db.ChangeTracker.Clear();
        await KeepSignInAsync(jobId, runBy, result, ct);
        var job = await db.Jobs.FirstAsync(j => j.Id == jobId, ct);
        var session = await db.Sessions.FirstAsync(s => s.Id == job.SessionId, ct);
        logger.LogInformation("job {JobId} had already ended as {State}: its result was not kept", job.Id, job.State);
        return new JobOutcome(job, session, cursor, result.Complete);
    }

    public async Task<JobRow> FailAsync(string jobId, string? leaseOwner, JobFailRequest failure, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(failure);

        var code = ParseCode(failure.Code);
        var job = await queue.FailAsync(jobId, leaseOwner, code, failure.Detail, ct);

        // notes carry the reason on a failed job, which has no staged records
        if (failure.Notes.Count > 0)
        {
            job.NotesJson = Infrastructure.ConnectorJson.Serialize(failure.Notes);
            await db.SaveChangesAsync(ct);
        }

        // kept by whose run it was (#441 L1)
        if (failure.Artifacts is { } artifacts) await artifactStore.KeepAsync(job, artifacts, ct);

        if (code == ErrorCode.ProviderChanged)
        {
            await providerStatus.DegradeAsync(job.ProviderId, "connect.provider.changed", ct);
        }

        // a retried job is still alive and its answer may still be wanted
        if (job.State != JobState.Failed) return job;

        await PurgeChallengeAnswersAsync(job.Id, ct);

        // dropped here, not beside the requeue check: a job to be tried again still has a human in front of it
        live.Drop(job.Id);

        var session = await db.Sessions.FirstOrDefaultAsync(s => s.Id == job.SessionId, ct);
        if (session is not null) await EndFailedAsync(session, job, code, ct);

        // a failure needing a developer is an error (reaches GlitchTip); one the person can act on is only a warning
        if (PagesTheOperator.Contains(code))
        {
            logger.LogError("job {JobId} ({Kind}/{Provider}) failed: {Code} {Detail}",
                job.Id, job.Kind, job.ProviderId, ErrorCatalog.Wire(code), LogSafe.Line(failure.Detail ?? "-"));
        }
        else
        {
            logger.LogWarning("job {JobId} ({Kind}/{Provider}) failed: {Code} {Detail}",
                job.Id, job.Kind, job.ProviderId, ErrorCatalog.Wire(code), LogSafe.Line(failure.Detail ?? "-"));
        }

        return job;
    }

    private async Task EndFailedAsync(SessionRow session, JobRow job, ErrorCode code, CancellationToken ct)
    {
        // what the party refused was an older sign-in than the session has: that says nothing about the newest one
        var older = SignInCodes.Contains(code) && job.Kind != JobKind.Login && job.BundleNumber < session.BundleNumber;
        var said = older ? ErrorCode.ProviderUnavailable : code;
        if (SignInCodes.Contains(said)) SessionService.StageNothingWaiting(session);

        await sessions.TransitionOrTerminateAsync(session, SessionStateFor(said, session.State, job.Kind), ct);
    }

    // inputs that no longer open cost the person their kept credentials, never the run that already succeeded
    private IReadOnlyDictionary<string, string> InputsOf(JobRow job)
    {
        try
        {
            return secrets.OpenInputs(job);
        }
        catch (ConnectorException ex) when (ex.Code == ErrorCode.SessionExpired)
        {
            logger.LogWarning(ex, "job {JobId}: its sign-in details could not be opened to keep them", job.Id);
            return EmptyInputs;
        }
    }

    // a challenge answer is credential material (Lidl Plus's redirect_url carries a live authorization code)
    // purged at terminal state, not at answer time: the adapter reads it back out of this column
    private Task<int> PurgeChallengeAnswersAsync(string jobId, CancellationToken ct) =>
        db.Challenges
            .Where(c => c.JobId == jobId && c.AnswerValue != null)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.AnswerValue, (string?)null), ct);

    // the provider no longer honours the session: only a person signing in again mends these
    internal static readonly IReadOnlySet<ErrorCode> SignInCodes = new HashSet<ErrorCode>
    {
        ErrorCode.InvalidCredentials, ErrorCode.SessionExpired, ErrorCode.MfaFailed, ErrorCode.ConsentExpired, ErrorCode.AgentRevoked,
    };

    // each terminal code has a user meaning (sign in again / provider refusing / broken); one generic state would blur them
    // a failure not the session's leaves a working session working: an ING rate_limited once ended one, so every resume
    // failed and a second session burnt the bank's daily budget beside it (prod 2026-10-08)
    public static SessionState SessionStateFor(ErrorCode code, SessionState current, JobKind kind) => code switch
    {
        ErrorCode.BlockedByProvider => SessionState.Blocked,
        _ when SignInCodes.Contains(code) => current == SessionState.Active ? SessionState.NeedsReauth : SessionState.Failed,
        _ when current == SessionState.Active => SessionState.Active,
        _ when current == SessionState.Running && kind != JobKind.Login => SessionState.Active,
        _ => SessionState.Failed,
    };

    // an unknown wire code is internal, not a guess at the nearest match
    public static ErrorCode ParseCode(string? wire)
    {
        if (string.IsNullOrWhiteSpace(wire)) return ErrorCode.Internal;

        return Enum.GetValues<ErrorCode>().FirstOrDefault(
            candidate => string.Equals(ErrorCatalog.Wire(candidate), wire, StringComparison.OrdinalIgnoreCase),
            ErrorCode.Internal);
    }
}

public readonly record struct JobOutcome(JobRow Job, SessionRow Session, string Cursor, bool Complete);
