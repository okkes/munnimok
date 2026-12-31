using Connector.Kit.Errors;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Hosting.Providers;
using Connector.Kit.Hosting.Sessions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;

namespace Connector.Kit.Hosting.Endpoints;

/// what munni's server and this service say to each other after this database was put back from a backup. No subject: it is
/// about every connection at once
internal static class RestoreEndpoints
{
    public static void Map(IEndpointRouteBuilder api)
    {
        api.MapGet("/restore", ReadAsync);
        api.MapPost("/restore", MarkAsync).Produces(StatusCodes.Status204NoContent);
        api.MapPost("/restore/{id}/release", ReleaseAsync).Produces(StatusCodes.Status204NoContent);
    }

    private static async Task<ConnectorJsonResult<RestoreResponse>> ReadAsync(RestoreGuard guard, ConnectorDbContext db, CancellationToken ct)
    {
        var newest = await db.Sessions.OrderByDescending(s => s.UpdatedAt).Select(s => (DateTimeOffset?)s.UpdatedAt).FirstOrDefaultAsync(ct);
        if (await guard.OpenAsync(ct) is not { } restore) return ConnectorResults.Json(new RestoreResponse { Newest = newest });

        // the operator's own test connections are nobody's at munni's server, which would take them for removed
        var sessions = await db.Sessions.AsNoTracking()
            .Where(s => !s.Subject.StartsWith(CanaryService.SubjectPrefix))
            .Select(s => new RestoredSession
            {
                SessionId = s.Id,
                Provider = s.ProviderId,
                Subject = s.Subject,
                State = s.State,
                Restored = s.CreatedAt <= restore.MarkedAt,
            })
            .ToListAsync(ct);
        return ConnectorResults.Json(new RestoreResponse { Id = restore.Id, Newest = newest, Sessions = sessions });
    }

    private static async Task<IResult> MarkAsync(RestoreMarkRequest request, RestoreGuard guard, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Id) || request.Id.Length > RestoreRow.IdLength)
        {
            throw ConnectorException.InvalidRequest("a restore needs an id");
        }
        await guard.MarkAsync(request.Id, ct);
        return Results.NoContent();
    }

    private static async Task<IResult> ReleaseAsync(string id, RestoreGuard guard, CancellationToken ct) =>
        await guard.ReleaseAsync(id, ct) ? Results.NoContent() : throw ConnectorException.Unsupported("unknown restore");
}
