using Connector.Kit.Errors;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Security;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;

namespace Connector.Kit.Hosting.Sessions;

/// the sign-in a party renewed waits here, sealed, until its holder says it has stored it. A session's sign-ins are
/// counted, and the count is sealed into each: the newest one wins, whoever brings it and in whatever order they come
public sealed partial class SessionService
{
    /// stages the sign-in a run brought as the session's newest; the caller's save carries it, and has to be in a transaction
    public async Task<SignIn> StageNewestAsync(
        SessionRow session, SessionMaterial material, IReadOnlyList<ReachableAccount> accounts, DateTimeOffset? adapterExpiry, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(session);

        // counted in the row itself: the caller's copy can be older than what another request has written since
        await db.Sessions.Where(s => s.Id == session.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.BundleNumber, x => x.BundleNumber + 1), ct);
        session.BundleNumber = await db.Sessions.AsNoTracking()
            .Where(s => s.Id == session.Id).Select(s => s.BundleNumber).SingleAsync(ct);

        var newest = Seal(session, material, accounts, adapterExpiry);
        session.ExpiresAt = newest.ExpiresAt;
        session.PendingBundle = newest.Bundle;
        session.PendingBundleAt = time.GetUtcNow();
        return new SignIn(material, session.BundleNumber);
    }

    /// <summary>Keeps the sign-in a party renewed in the middle of a run, before the run has a result.</summary>
    public async Task RenewedAsync(string jobId, string leaseOwner, SessionMaterial material, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(material);

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var mine = db.Jobs.Where(j => j.Id == jobId && j.LeaseOwner == leaseOwner
                                      && (j.State == JobState.Leased || j.State == JobState.Running || j.State == JobState.AwaitingInput));
        // the job is written first: a removal ends the runs before it clears the session, so it never misses what is kept here
        var now = time.GetUtcNow();
        if (await mine.ExecuteUpdateAsync(s => s.SetProperty(j => j.UpdatedAt, now), ct) != 1)
        {
            throw ConnectorException.Unsupported($"job '{jobId}' is not leased to '{leaseOwner}'");
        }

        var sessionId = await db.Jobs.AsNoTracking().Where(j => j.Id == jobId).Select(j => j.SessionId).SingleAsync(ct);
        var session = await db.Sessions.SingleAsync(s => s.Id == sessionId, ct);
        var kept = await StageNewestAsync(session, material, [], null, ct);
        // a refusal later in this run is about the new one
        await mine.ExecuteUpdateAsync(s => s.SetProperty(j => j.BundleNumber, kept.Number), ct);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
    }

    /// <summary>What a run of the session goes on: the newest of what its caller brought and what waits here. Throws when
    /// the caller's is spent and nothing newer waits.</summary>
    public async Task<SignIn> ForRunAsync(JobRow job, SessionMaterial carried, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(job);

        var brought = new SignIn(carried, job.BundleNumber);
        var session = await db.Sessions.AsNoTracking().FirstOrDefaultAsync(s => s.Id == job.SessionId, ct);
        if (session is null) return brought;
        if (session.BundleNumber >= job.BundleNumber && Opened(session) is { } waiting) return new SignIn(waiting, session.BundleNumber);
        return IsSpent(session, job.BundleNumber) ? throw Replaced() : brought;
    }

    /// <summary>What waits for the session's holder; null when nothing does, or the session has ended.</summary>
    public async Task<WaitingSignIn?> WaitingAsync(string sessionId, CancellationToken ct)
    {
        var session = await db.Sessions.AsNoTracking().FirstOrDefaultAsync(s => s.Id == sessionId, ct);
        return session is null ? null : WaitingOf(session);
    }

    /// <summary>The same of a row at hand, as it was when it was read.</summary>
    internal WaitingSignIn? WaitingOf(SessionRow session)
    {
        if (!MayHandOut(session.State) || session.ExpiresAt <= time.GetUtcNow()) return null;
        return session is { PendingBundle: null, PendingCredentialBundle: null }
            ? null
            : new WaitingSignIn(session.PendingBundle, session.BundleNumber, session.PendingCredentialBundle);
    }

    /// <summary>The holder has stored this sign-in: the waiting copy goes, unless it is a newer one.</summary>
    public Task StoredAsync(string sessionId, int number, CancellationToken ct) =>
        DropWaitingAsync(db.Sessions.Where(s => s.Id == sessionId && s.BundleNumber <= number), ct);

    /// <summary>Lets go what nobody came for in time. The count stays, so an older sign-in is still told as one.</summary>
    public Task<int> ExpireWaitingAsync(CancellationToken ct)
    {
        var cutoff = time.GetUtcNow().AddDays(-_options.Timeouts.WaitingBundleDays);
        return DropWaitingAsync(db.Sessions.Where(s => s.PendingBundleAt != null && s.PendingBundleAt < cutoff), ct);
    }

    /// <summary>The party has refused the newest sign-in: nothing of it is handed out any more.</summary>
    internal static void StageNothingWaiting(SessionRow session)
    {
        session.PendingBundle = null;
        session.PendingBundleAt = null;
        session.PendingCredentialBundle = null;
    }

    private Task<int> DropWaitingAsync(IQueryable<SessionRow> of, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        return of
            .Where(s => s.PendingBundle != null || s.PendingCredentialBundle != null)
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.PendingBundle, (string?)null)
                .SetProperty(x => x.PendingBundleAt, (DateTimeOffset?)null)
                .SetProperty(x => x.PendingCredentialBundle, (string?)null)
                .SetProperty(x => x.UpdatedAt, now), ct);
    }

    /// a holder with a later sign-in than this database knows of: the database was put back from a copy. What waits in it is
    /// older, and so is its word that the session ran out; a removed session stays removed
    private async Task TakeUpAsync(SessionRow session, BundlePayload payload, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        await db.Sessions
            .Where(s => s.Id == session.Id && s.BundleNumber < payload.Number
                        && (s.State == SessionState.Active || s.State == SessionState.NeedsReauth || s.State == SessionState.Expired))
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.BundleNumber, payload.Number)
                .SetProperty(x => x.PendingBundle, (string?)null)
                .SetProperty(x => x.PendingBundleAt, (DateTimeOffset?)null)
                .SetProperty(x => x.State, SessionState.Active)
                .SetProperty(x => x.ExpiresAt, payload.ExpiresAt)
                .SetProperty(x => x.UpdatedAt, now), ct);
        await db.Entry(session).ReloadAsync(ct);
    }

    private SessionMaterial? Opened(SessionRow session)
    {
        if (session.PendingBundle is not { } waiting) return null;
        try
        {
            return codec.Open(waiting, Binding(session.ProviderId, session.Subject, session.ManifestVersion)).Material;
        }
        catch (ConnectorException)
        {
            return null;
        }
    }

    // only where a renewal ends the sign-in before it, and that sign-in is the holder's own secret: a pointer to a machine
    // or a consent goes on working however often it was issued again
    private bool IsSpent(SessionRow session, int number)
    {
        if (number >= session.BundleNumber) return false;
        var manifest = registry.RequireManifest(session.ProviderId);
        return manifest.Auth.Session.RotatesOnUse && manifest.SecretCustody == SecretCustody.Client;
    }

    private static bool MayHandOut(SessionState state) =>
        state is SessionState.Active or SessionState.Running or SessionState.AwaitingInput;

    private static ConnectorException Replaced() => ConnectorException.SessionExpired("a newer sign-in has replaced this one");
}
