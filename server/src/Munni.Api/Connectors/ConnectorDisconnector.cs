using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;

namespace Munni.Api.Connectors;

// Party: ended, gone (the control plane no longer had it), refused (with the code) or unreachable
public sealed record SessionDisconnectOutcome(string Party, string? PartyError, int AccountsForgotten)
{
    public const string Ended = "ended";
    public const string Gone = "gone";
    public const string Refused = "refused";
    public const string Unreachable = "unreachable";
}

// a connection ends at the party as well as here (§15): deleting a feed ends the consent only when it was the last account,
// deleting the munni account ends every consent; where the relay keeps the bundle the party is told with it,
// a client-custody session is told without and expires on its own
public sealed class ConnectorDisconnector(ConnectorRelay relay, ILogger<ConnectorDisconnector> logger)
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

        foreach (var session in await relay.Db.ConnectorSessions.Where(s => s.UserId == userId && ending.Contains(s.ConnectionId)).ToListAsync(ct))
        {
            await EndAsync(session, ct);
        }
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
    }

    public async Task DisconnectAllAsync(Guid userId, CancellationToken ct = default)
    {
        var sessions = await relay.Db.ConnectorSessions.Where(s => s.UserId == userId).ToListAsync(ct);
        foreach (var session in sessions) await EndAsync(session, ct);
        await ForgetAsync(await relay.Db.ConnectorAccountRefs.Where(a => a.UserId == userId).ToListAsync(ct), ct);
    }

    // after DisconnectAllAsync told the sessions' ends: this takes the rest the control plane keeps for the person, a hosted slot they
    // hold included. Answering twice changes nothing there, so a later retry is safe
    public async Task<bool> EraseSubjectAsync(Guid userId, CancellationToken ct = default)
    {
        try
        {
            var reply = await relay.Client.DeleteAsync("v1/subjects/mine", new ConnectorCall { Subject = relay.Minter.For(userId) }, ct);
            if (reply.IsSuccess) return true;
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

    // best effort at the party; the binding and account references go either way, so nothing is scheduled or settled
    // the feed's account rows stay: a reconnect lands on them, history included (#445)
    public async Task<SessionDisconnectOutcome?> DisconnectSessionAsync(string sessionId, CancellationToken ct = default)
    {
        var session = await relay.Db.ConnectorSessions.FirstOrDefaultAsync(s => s.Id == sessionId, ct);
        if (session is null) return null;
        var (party, error) = await EndAsync(session, ct);
        return new SessionDisconnectOutcome(party, error, await ForgetSessionAsync(session, ct));
    }

    // for a caller that already had the party end the session: a second sign-out there would only be refused. A renewal
    // still signing in, or the session it renews, goes with it: the connection is gone, not one of its sign-ins
    public async Task<int> ForgetSessionAsync(ConnectorSession session, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(session);
        if (session.HistoryJobId is not null)
        {
            await HistoryRunCounts.AddAsync(relay.Db, session.Provider, HistoryRunCounts.StoppedRemoved, relay.Time.GetUtcNow(), ct);
        }
        relay.Db.ConnectorSessions.Remove(session);
        var siblings = await relay.Db.ConnectorSessions
            .Where(s => s.UserId == session.UserId && s.Provider == session.Provider && s.ConnectionId == session.ConnectionId && s.Id != session.Id)
            .ToListAsync(ct);
        foreach (var sibling in siblings) await EndAsync(sibling, ct);
        var forgotten = await ForgetReferencesAsync(session.UserId, session.Provider, session.ConnectionId, ct);
        await relay.Db.SaveChangesAsync(ct);
        return forgotten;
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
        if (old is not null) await EndAsync(old, ct);
        await relay.Db.SaveChangesAsync(ct);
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

    private async Task<(string Party, string? Error)> EndAsync(ConnectorSession session, CancellationToken ct)
    {
        (string Party, string? Error) outcome;
        try
        {
            var reply = await relay.Client.DeleteAsync($"v1/{session.Provider}/sessions/{session.Id}", new ConnectorCall
            {
                Subject = relay.Minter.For(session.UserId),
                Body = new WireDisconnect(session.KeptBundle),
            }, ct);
            if (reply.IsSuccess)
            {
                outcome = (SessionDisconnectOutcome.Ended, null);
            }
            else if (reply.Error?.Code is "unsupported_resource" or "session_expired")
            {
                // the control plane no longer had it: nothing to end, nothing to warn about
                outcome = (SessionDisconnectOutcome.Gone, reply.Error.Code);
            }
            else
            {
                var code = reply.Error?.Code ?? "-";
                outcome = (SessionDisconnectOutcome.Refused, code);
                if (logger.IsEnabled(LogLevel.Warning))
                {
                    logger.LogWarning("could not end connector session {Session} of {Provider} at the party: {Code}", session.Id, session.Provider, code);
                }
            }
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            // the party being away — or too slow, which arrives as a cancelled call — is no reason to keep a row the person asked to be rid of
            logger.LogWarning(ex, "could not end connector session {Session} of {Provider} at the party", session.Id, session.Provider);
            outcome = (SessionDisconnectOutcome.Unreachable, null);
        }
        relay.Db.ConnectorSessions.Remove(session);
        return outcome;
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
