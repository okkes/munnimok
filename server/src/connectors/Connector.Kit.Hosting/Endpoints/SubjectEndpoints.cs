using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;

namespace Connector.Kit.Hosting.Endpoints;

/// What the control plane holds for one person, erased when their munni account is deleted. The account deletion retries
/// it until it answers, so a second call finds nothing left and changes nothing.
internal static class SubjectEndpoints
{
    public static void Map(IEndpointRouteBuilder api)
    {
        api.MapDelete("/subjects/mine", EraseMineAsync)
            .Produces(StatusCodes.Status204NoContent);
    }

    private static async Task<IResult> EraseMineAsync(
        HttpContext http,
        ConnectorDbContext db,
        TimeProvider time,
        CancellationToken ct)
    {
        var subject = RequestContext.RequireSubject(http);
        await EraseAsync(db, subject, time.GetUtcNow(), ct);
        return Results.NoContent();
    }

    internal static async Task EraseAsync(ConnectorDbContext db, string subject, DateTimeOffset now, CancellationToken ct)
    {
        await LetGoOfAgentsAsync(db, subject, now, ct);

        var sessions = db.Sessions.Where(s => s.Subject == subject).Select(s => s.Id);
        var jobs = db.Jobs.Where(j => sessions.Contains(j.SessionId)).Select(j => j.Id);

        await db.Challenges.Where(c => jobs.Contains(c.JobId)).ExecuteDeleteAsync(ct);
        await db.Results.Where(r => sessions.Contains(r.SessionId)).ExecuteDeleteAsync(ct);
        await db.JobArtifacts.Where(a => sessions.Contains(a.SessionId)).ExecuteDeleteAsync(ct);
        await db.JobTraces.Where(t => sessions.Contains(t.SessionId)).ExecuteDeleteAsync(ct);
        await db.Jobs.Where(j => sessions.Contains(j.SessionId)).ExecuteDeleteAsync(ct);
        await db.Sessions.Where(s => s.Subject == subject).ExecuteDeleteAsync(ct);

        await db.Profiles.Where(p => p.Subject == subject).ExecuteDeleteAsync(ct);
        await db.Enrollments.Where(e => e.Subject == subject).ExecuteDeleteAsync(ct);
        await db.PrivateAgentRequests.Where(r => r.Subject == subject).ExecuteDeleteAsync(ct);
    }

    // a hosted slot goes back to the pool through its wipe, never deleted: it is munni's container, not the person's.
    // The person's own machines are revoked first, so whatever they still held is taken back before the rows go
    private static async Task LetGoOfAgentsAsync(ConnectorDbContext db, string subject, DateTimeOffset now, CancellationToken ct)
    {
        foreach (var slot in await db.Agents.Where(a => a.Hosted && !a.Revoked && a.OwnerSubject == subject).ToListAsync(ct))
        {
            await PrivateAgentEndpoints.ReleaseAsync(db, slot, now, ct);
        }

        var own = await db.Agents.Where(a => !a.Hosted && a.OwnerSubject == subject).ToListAsync(ct);
        foreach (var agent in own.Where(a => !a.Revoked))
        {
            await AgentAdminEndpoints.RevokeAsync(db, agent, now, ct);
        }

        var ownIds = own.Select(a => a.Id).ToList();
        await db.Profiles.Where(p => ownIds.Contains(p.AgentId)).ExecuteDeleteAsync(ct);
        await db.Agents.Where(a => ownIds.Contains(a.Id)).ExecuteDeleteAsync(ct);
    }
}
