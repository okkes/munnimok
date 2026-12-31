using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Owed;

namespace Munni.Api.Connectors;

// Party: ended, gone (the control plane no longer had it), refused (with the code) or unreachable; the last two are asked again
public sealed record SessionDisconnectOutcome(string Party, string? PartyError, int AccountsForgotten)
{
    public const string Ended = "ended";
    public const string Gone = "gone";
    public const string Refused = "refused";
    public const string Unreachable = "unreachable";
}

// a connection ends at the party as well as here (§15): deleting a feed ends the consent only when it was the last account,
// deleting the munni account ends every consent; where the relay keeps the bundle the party is told with it,
// a client-custody session is told without and expires on its own.
// Every end is one path: the save that forgets the session writes down that the control plane is owed its end, then it is
// asked, and what it does not confirm is asked again by OwedStepService
public sealed class ConnectorDisconnector(ConnectorRelay relay, ConnectorEnds ends, OwedSteps owed, ILogger<ConnectorDisconnector> logger)
{
    public async Task DisconnectFeedAsync(Guid userId, string feedSpaceId, CancellationToken ct = default)
    {
        var leaving = await relay.Db.ConnectorAccountRefs
            .Where(a => a.UserId == userId && a.FeedSpaceId == feedSpaceId && !a.Excluded)
            .ToListAsync(ct);
        if (leaving.Count == 0) return;
        var connections = leaving.Select(r => r.ConnectionId).OfType<string>().Distinct().ToList();
        var leavingIds = leaving.Select(r => r.Id).ToList();
        var staying = await relay.Db.ConnectorAccountRefs
            .Where(a => a.UserId == userId && a.ConnectionId != null && connections.Contains(a.ConnectionId) && !a.Excluded && !leavingIds.Contains(a.Id))
            .Select(a => a.ConnectionId!)
            .Distinct()
            .ToListAsync(ct);
        var ending = connections.Where(c => !staying.Contains(c)).ToList();

        var sessions = await relay.Db.ConnectorSessions.Where(s => s.UserId == userId && ending.Contains(s.ConnectionId)).ToListAsync(ct);
        foreach (var session in sessions) await OweEndAsync(session, ct);
        // a consent that ends takes every reference it ever made with it, the excluded ones included
        var forgotten = await relay.Db.ConnectorAccountRefs
            .Where(a => a.UserId == userId && a.ConnectionId != null && ending.Contains(a.ConnectionId))
            .ToListAsync(ct);
        forgotten.AddRange(leaving.Where(r => r.ConnectionId is null));
        await ForgetAsync(forgotten.DistinctBy(r => r.Id).ToList(), ct);
        foreach (var kept in leaving.Where(r => r.ConnectionId is not null && staying.Contains(r.ConnectionId)))
        {
            kept.Excluded = true;
        }
        await relay.Db.SaveChangesAsync(ct);
        await AskAsync(sessions.ConvertAll(s => s.Id), ct);
    }

    public async Task DisconnectAllAsync(Guid userId, CancellationToken ct = default)
    {
        var sessions = await relay.Db.ConnectorSessions.Where(s => s.UserId == userId).ToListAsync(ct);
        foreach (var session in sessions) await OweEndAsync(session, ct);
        await ForgetAsync(await relay.Db.ConnectorAccountRefs.Where(a => a.UserId == userId).ToListAsync(ct), ct);
        await relay.Db.SaveChangesAsync(ct);
        await AskAsync(sessions.ConvertAll(s => s.Id), ct);
    }

    // after DisconnectAllAsync told the sessions' ends: this takes the rest the control plane keeps for the person, a hosted slot they
    // hold included. Answering twice changes nothing there, so a later retry is safe
    public async Task<bool> EraseSubjectAsync(Guid userId, CancellationToken ct = default)
    {
        // the erase drops the sessions without signing out at the party, so their own ends go first
        var open = await relay.Db.OwedSteps.AsNoTracking()
            .Where(s => s.Kind == ConnectorEnds.StepKind && s.UserId == userId).Select(s => s.Key).ToListAsync(ct);
        if (!await AskAsync(open, ct)) return false;
        try
        {
            var reply = await relay.Client.DeleteAsync("v1/subjects/mine", new ConnectorCall { Subject = relay.Minter.For(userId) }, ct);
            if (reply.IsSuccess)
            {
                relay.Db.OwedSteps.RemoveRange(await relay.Db.OwedSteps.Where(s => s.Kind == ConnectorEnds.StepKind && s.UserId == userId).ToListAsync(ct));
                await ConnectorRestores.ForgetNewestAsync(relay.Db, ct);
                await relay.Db.SaveChangesAsync(ct);
                return true;
            }
            if (logger.IsEnabled(LogLevel.Warning))
            {
                logger.LogWarning("the control plane did not erase a deleted account's data: {Code}", reply.Error?.Code ?? "-");
            }
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "the control plane could not be reached to erase a deleted account's data");
        }
        return false;
    }

    // the binding and account references go whatever the party says, so nothing is scheduled or settled
    // the feed's account rows stay: a reconnect lands on them, history included (#445)
    public async Task<SessionDisconnectOutcome?> DisconnectSessionAsync(string sessionId, CancellationToken ct = default)
    {
        var session = await relay.Db.ConnectorSessions.FirstOrDefaultAsync(s => s.Id == sessionId, ct);
        if (session is null) return null;
        var (ended, forgotten) = await ForgetAllAsync(session, ct);
        var answer = await owed.SettleAsync(ConnectorEnds.StepKind, session.Id, ct);
        if (answer.End != StepEnd.Away) await AskAsync(ended.Where(id => id != session.Id), ct);
        return new SessionDisconnectOutcome(PartyOf(answer), answer.Code, forgotten);
    }

    private static string PartyOf(StepAnswer answer) => answer switch
    {
        { End: StepEnd.Done, Code: null } => SessionDisconnectOutcome.Ended,
        { End: StepEnd.Done } => SessionDisconnectOutcome.Gone,
        { End: StepEnd.Refused } => SessionDisconnectOutcome.Refused,
        _ => SessionDisconnectOutcome.Unreachable,
    };

    /// <summary>Forgets the connection and leaves telling the control plane to the background: for a start, which waits for
    /// nobody. False when the session is not known here.</summary>
    public async Task<bool> ForgetSessionAsync(string sessionId, CancellationToken ct = default)
    {
        var session = await relay.Db.ConnectorSessions.FirstOrDefaultAsync(s => s.Id == sessionId, ct);
        if (session is null) return false;
        await ForgetAllAsync(session, ct);
        return true;
    }

    /// <summary>The person's own ask, with what their device holds to sign out with. Null when neither the session nor an
    /// end of it is known here: what the control plane says is then all there is.</summary>
    public async Task<JsonObject?> EndMineAsync(Guid userId, string provider, string sessionId, string? bundle, CancellationToken ct = default)
    {
        var session = await relay.Db.ConnectorSessions.FirstOrDefaultAsync(s => s.Id == sessionId && s.UserId == userId && s.Provider == provider, ct);
        if (session is null && !await relay.Db.OwedSteps.AnyAsync(s => s.Kind == ConnectorEnds.StepKind && s.Key == sessionId && s.UserId == userId, ct)) return null;
        var ended = session is null ? [] : (await ForgetAllAsync(session, ct)).Ended;
        JsonObject? said = null;
        var answer = await owed.SettleAsync(ConnectorEnds.StepKind, sessionId, (step, stop) => ends.TryAsync(step, bundle, body => said = body, stop), ct);
        if (answer.End != StepEnd.Away) await AskAsync(ended.Where(id => id != sessionId), ct);
        return said ?? new JsonObject { ["logged_out"] = false, ["reason"] = answer.End == StepEnd.Done ? "gone" : "pending" };
    }

    // a renewal still signing in, or the session it renews, goes with it: the connection is gone, not one of its sign-ins
    private async Task<(List<string> Ended, int AccountsForgotten)> ForgetAllAsync(ConnectorSession session, CancellationToken ct)
    {
        if (session.HistoryJobId is not null)
        {
            await HistoryRunCounts.AddAsync(relay.Db, session.Provider, HistoryRunCounts.StoppedRemoved, relay.Time.GetUtcNow(), ct);
        }
        await OweEndAsync(session, ct);
        var siblings = await relay.Db.ConnectorSessions
            .Where(s => s.UserId == session.UserId && s.Provider == session.Provider && s.ConnectionId == session.ConnectionId && s.Id != session.Id)
            .ToListAsync(ct);
        foreach (var sibling in siblings) await OweEndAsync(sibling, ct);
        var forgotten = await ForgetReferencesAsync(session.UserId, session.Provider, session.ConnectionId, ct);
        await relay.Db.SaveChangesAsync(ct);
        return ([session.Id, .. siblings.Select(s => s.Id)], forgotten);
    }

    /// <summary>A renewal that fetched in full ends the session it renews at the party, the old consent with it; the
    /// connection, its references and its sources stay, now the renewal's.</summary>
    public async Task EndRenewedAsync(ConnectorSession renewal, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(renewal);
        if (renewal.ReplacesSessionId is not { } replaced) return;
        renewal.ReplacesSessionId = null;
        var old = await relay.Db.ConnectorSessions.FirstOrDefaultAsync(
            s => s.Id == replaced && s.UserId == renewal.UserId && s.ConnectionId == renewal.ConnectionId, ct);
        if (old is not null) await OweEndAsync(old, ct);
        await relay.Db.SaveChangesAsync(ct);
        if (old is not null) await AskAsync([old.Id], ct);
    }

    // an ended sign-in took its binding along, so only the connection id the app names still reaches its references,
    // and a connection bound under any session is one the person may still use
    public async Task<int> ForgetConnectionAsync(Guid userId, string provider, string connectionId, CancellationToken ct = default)
    {
        if (await relay.Db.ConnectorSessions.AnyAsync(s => s.UserId == userId && s.ConnectionId == connectionId, ct)) return 0;
        return await ForgetReferencesAsync(userId, provider, connectionId, ct);
    }

    private async Task<int> ForgetReferencesAsync(Guid userId, string provider, string connectionId, CancellationToken ct)
    {
        var refs = await relay.Db.ConnectorAccountRefs
            .Where(a => a.UserId == userId && a.Provider == provider && a.ConnectionId == connectionId)
            .ToListAsync(ct);
        await ForgetAsync(refs, ct);
        return refs.Count;
    }

    private async Task OweEndAsync(ConnectorSession session, CancellationToken ct)
    {
        await ConnectorEnds.OweAsync(relay.Db, session, relay.Time.GetUtcNow(), ct);
        relay.Db.ConnectorSessions.Remove(session);
    }

    /// <summary>Asks for each end; false when nobody answered: the rest would wait for the same silence and is left to the background.</summary>
    private async Task<bool> AskAsync(IEnumerable<string> sessionIds, CancellationToken ct)
    {
        foreach (var id in sessionIds)
        {
            if ((await owed.SettleAsync(ConnectorEnds.StepKind, id, ct)).End == StepEnd.Away) return false;
        }
        return true;
    }

    private async Task ForgetAsync(List<ConnectorAccountRef> refs, CancellationToken ct)
    {
        if (refs.Count == 0) return;
        await AccountSourceBook.RetireAsync(relay.Db, refs, relay.Time.GetUtcNow(), ct);
        // the reserved rows they tracked go to another live reference of the account, or are
        // tombstoned: nothing would ever settle them once the bank books them (#508)
        await PendingHandover.HandOverAsync(relay.Db, refs, ct);
        relay.Db.ConnectorAccountRefs.RemoveRange(refs);
        await relay.Db.SaveChangesAsync(ct);
    }
}
