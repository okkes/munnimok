using System.Net;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Owed;

namespace Munni.Api.Connectors;

// every door a fetch can start at asks here: a session whose end is still owed is gone for the person although the control
// plane would serve it, and one a restore put on hold waits for its owner's word
internal static class ConnectorGate
{
    public const string HeldCode = "connection_held";

    /// <summary>Throws what the asker is told; returns when the session may fetch.</summary>
    public static async Task RequireOpenAsync(AppDbContext db, Guid userId, string connectionId, string sessionId, CancellationToken ct)
    {
        await RequireNotEndedAsync(db, sessionId, ct);
        var bound = await db.ConnectorSessions.AsNoTracking()
            .Where(s => s.UserId == userId && s.ConnectionId == connectionId)
            .Select(s => new { s.Id, s.HeldAt })
            .ToListAsync(ct);
        // a session made by signing in again after the hold is the owner's word already; any other the device still knows is not
        if (bound.Exists(s => s.HeldAt is not null) && !bound.Exists(s => s.Id == sessionId && s.HeldAt is null))
        {
            throw Refusal(HttpStatusCode.Conflict, HeldCode);
        }
        await RequireSettledAsync(db, ct);
    }

    /// <summary>While the control plane's database is another copy than the one it was, nobody's connection is known to stand
    /// there. It passes by itself: nothing is asked of the person.</summary>
    public static async Task RequireSettledAsync(AppDbContext db, CancellationToken ct)
    {
        if (await ConnectorRestores.WaitsAsync(db, ct)) throw new ConnectorReplyException(new ConnectorReply(HttpStatusCode.ServiceUnavailable, null, null, null, null, null, MunniSide.Error));
    }

    public static async Task RequireNotEndedAsync(AppDbContext db, string sessionId, CancellationToken ct)
    {
        if (await OwedSteps.StandsAsync(db, ConnectorEnds.StepKind, sessionId, ct)) throw Refusal(HttpStatusCode.BadRequest, "unsupported_resource");
    }

    /// <summary>Whether the session still stands here and may fetch, for work that chose it a while ago.</summary>
    public static async Task<bool> IsOpenAsync(AppDbContext db, string sessionId, CancellationToken ct) =>
        await db.ConnectorSessions.AsNoTracking().AnyAsync(s => s.Id == sessionId && s.HeldAt == null, ct)
        && !await ConnectorRestores.WaitsAsync(db, ct);

    /// <summary>Puts a connection on hold with the caller's save, and owes the control plane the stop of its work. The run over
    /// a shop's older receipts is let go: the days it had left stay on the row, for a run of their own once the owner has
    /// spoken.</summary>
    public static async Task HoldAsync(AppDbContext db, ConnectorSession session, DateTimeOffset now, CancellationToken ct)
    {
        session.HeldAt ??= now;
        session.HistoryJobId = null;
        session.HistoryRunId = null;
        await ConnectorStops.OweAsync(db, session, now, ct);
    }

    private static ConnectorReplyException Refusal(HttpStatusCode status, string code) => new(new ConnectorReply(
        status, null, null, null, null, null, new ConnectorError(code, false, "none", $"connect.error.{code}", null, null)));
}
