using Connector.Kit;
using Connector.Kit.Adapters;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Agents;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Sessions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Connector.Kit.Hosting.Endpoints;

/// Hosted private agents (#420 A2): munni's own browser containers serving one person at a time. A free slot belongs to
/// PrivateSlotSubject (nobody, not the fleet); approval binds it to the person. Release asks the agent to wipe; the slot
/// is free again once its heartbeat says it did. The operator approves: a slot is somebody's signed-in bank.
internal static class PrivateAgentEndpoints
{
    public static void Map(IEndpointRouteBuilder api, IEndpointRouteBuilder admin)
    {
        api.MapGet("/private-agents/mine", MineAsync);
        api.MapPost("/private-agents/requests", RequestAsync);
        api.MapDelete("/private-agents/requests/{requestId}", WithdrawAsync)
            .Produces(StatusCodes.Status204NoContent);
        api.MapDelete("/private-agents/mine", GiveBackAsync)
            .Produces(StatusCodes.Status204NoContent);

        admin.MapGet("/private-agents", OverviewAsync);
        admin.MapPost("/private-agents/requests/{requestId}/approve", ApproveAsync);
        admin.MapPost("/private-agents/requests/{requestId}/deny", DenyAsync);
        admin.MapPost("/private-agents/{agentId}/release", TakeBackAsync)
            .Produces(StatusCodes.Status204NoContent);
        admin.MapPost("/private-agents/{agentId}/test-release", TestReleaseAsync)
            .Produces(StatusCodes.Status204NoContent)
            .Produces(StatusCodes.Status409Conflict);
    }

    internal const string HeldByPerson = "held by a person: a test may not release it";

    internal static bool IsBound(AgentRow agent) =>
        agent.Hosted && !string.Equals(agent.OwnerSubject, ConnectorOptions.PrivateSlotSubject, StringComparison.Ordinal);

    /// <summary>What an approval can hand out: enrolled as a slot, alive, unbound, and clean.</summary>
    private static bool IsFree(AgentRow agent, DateTimeOffset now) =>
        agent.Hosted && !IsBound(agent) && agent.ResetRequestedAt is null && AgentLiveness.IsOnline(agent, now);

    private static async Task<ConnectorJsonResult<PrivateAgentStatusResponse>> MineAsync(
        HttpContext http,
        ConnectorDbContext db,
        IProviderRegistry registry,
        TimeProvider time,
        CancellationToken ct)
    {
        var subject = RequestContext.RequireSubject(http);
        var now = time.GetUtcNow();

        var hosted = await db.Agents.AsNoTracking().Where(a => a.Hosted && !a.Revoked).ToListAsync(ct);
        var mine = hosted.Find(a => a.OwnerSubject == subject);
        var profiles = mine is null
            ? []
            : await db.Profiles.AsNoTracking().Where(p => p.AgentId == mine.Id).ToListAsync(ct);
        var request = await db.PrivateAgentRequests.AsNoTracking()
            .Where(r => r.Subject == subject)
            .OrderByDescending(r => r.CreatedAt)
            .FirstOrDefaultAsync(ct);

        return ConnectorResults.Json(new PrivateAgentStatusResponse
        {
            // Offered is "a slot exists", bound or not, online or not: an
            // environment with no private slots shows no door at all, and one
            // whose slots are all taken shows the door with nothing free.
            Offered = hosted.Count > 0,
            Free = hosted.Count(a => IsFree(a, now)),
            Request = request is null ? null : View(request),
            Agent = mine is null ? null : AgentAdminEndpoints.View(mine, profiles, registry, now),
        });
    }

    private static async Task<ConnectorJsonResult<PrivateAgentRequestView>> RequestAsync(
        HttpContext http,
        PrivateAgentRequestBody body,
        ConnectorDbContext db,
        TimeProvider time,
        CancellationToken ct)
    {
        RequestContext.RequireSubjectAgreement(http, body.Subject);
        var subject = body.Subject;

        if (!await db.Agents.AnyAsync(a => a.Hosted && !a.Revoked, ct))
        {
            throw ConnectorException.InvalidRequest("this connector hosts no private agents");
        }

        if (await db.Agents.AnyAsync(a => a.Hosted && !a.Revoked && a.OwnerSubject == subject, ct))
        {
            throw ConnectorException.InvalidRequest("a hosted agent is already bound to this subject");
        }

        // Asking twice is one request: the person reloading the screen must
        // not queue a second decision for the operator.
        var pending = await db.PrivateAgentRequests
            .FirstOrDefaultAsync(r => r.Subject == subject && r.State == PrivateAgentRequestState.Pending, ct);
        if (pending is not null) return ConnectorResults.Json(View(pending));

        var row = new PrivateAgentRequestRow
        {
            Id = Ids.New(Ids.PrivateAgentRequest),
            Subject = subject,
            CreatedAt = time.GetUtcNow(),
        };
        db.PrivateAgentRequests.Add(row);
        await db.SaveChangesAsync(ct);

        return ConnectorResults.Json(View(row));
    }

    private static async Task<IResult> WithdrawAsync(
        HttpContext http,
        string requestId,
        ConnectorDbContext db,
        TimeProvider time,
        CancellationToken ct)
    {
        var subject = RequestContext.RequireSubject(http);

        var row = await db.PrivateAgentRequests.FirstOrDefaultAsync(r => r.Id == requestId && r.Subject == subject, ct)
                  ?? throw ConnectorException.Unsupported($"unknown request '{requestId}'");

        if (row.State == PrivateAgentRequestState.Pending)
        {
            row.State = PrivateAgentRequestState.Withdrawn;
            row.DecidedAt = time.GetUtcNow();
            await db.SaveChangesAsync(ct);
        }

        return Results.NoContent();
    }

    private static async Task<IResult> GiveBackAsync(
        HttpContext http,
        ConnectorDbContext db,
        TimeProvider time,
        CancellationToken ct)
    {
        var subject = RequestContext.RequireSubject(http);

        var agent = await db.Agents.FirstOrDefaultAsync(a => a.Hosted && !a.Revoked && a.OwnerSubject == subject, ct)
                    ?? throw ConnectorException.Unsupported("no hosted agent is bound to this subject");

        await ReleaseAsync(db, agent, time.GetUtcNow(), ct);
        return Results.NoContent();
    }

    private static async Task<ConnectorJsonResult<PrivateAgentAdminResponse>> OverviewAsync(
        ConnectorDbContext db,
        IProviderRegistry registry,
        TimeProvider time,
        CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var slots = await db.Agents.AsNoTracking()
            .Where(a => a.Hosted && !a.Revoked)
            .OrderBy(a => a.CreatedAt)
            .ToListAsync(ct);
        var ids = slots.Select(a => a.Id).ToList();
        var profiles = await db.Profiles.AsNoTracking().Where(p => ids.Contains(p.AgentId)).ToListAsync(ct);

        // every open request plus 30 days of decisions: history enough for a household
        var since = now.AddDays(-30);
        var requests = await db.PrivateAgentRequests.AsNoTracking()
            .Where(r => r.State == PrivateAgentRequestState.Pending || r.CreatedAt > since)
            .OrderBy(r => r.State == PrivateAgentRequestState.Pending ? 0 : 1)
            .ThenByDescending(r => r.CreatedAt)
            .ToListAsync(ct);

        return ConnectorResults.Json(new PrivateAgentAdminResponse
        {
            Total = slots.Count,
            Free = slots.Count(a => IsFree(a, now)),
            Slots =
            [
                .. slots.Select(a => new PrivateAgentSlotView
                {
                    Agent = AgentAdminEndpoints.View(a, profiles, registry, now),
                    Subject = IsBound(a) ? a.OwnerSubject : null,
                }),
            ],
            Requests = [.. requests.Select(View)],
        });
    }

    private static async Task<ConnectorJsonResult<PrivateAgentRequestView>> ApproveAsync(
        string requestId,
        ConnectorDbContext db,
        TimeProvider time,
        CancellationToken ct)
    {
        var request = await RequirePendingAsync(db, requestId, ct);
        var now = time.GetUtcNow();

        // Somebody already holding a slot is not handed a second one; the
        // approval records the one they have.
        var held = await db.Agents.FirstOrDefaultAsync(a => a.Hosted && !a.Revoked && a.OwnerSubject == request.Subject, ct);
        if (held is null)
        {
            held = await BindFreeSlotAsync(db, request.Subject, now, ct)
                   ?? throw new ConnectorException(
                       ErrorCode.AgentUnavailable,
                       "no free hosted agent: every private slot is bound, offline or still wiping; add private slots "
                       + "to the environment in the wizard, or release one");
        }

        request.State = PrivateAgentRequestState.Approved;
        request.DecidedAt = now;
        request.AgentId = held.Id;
        await db.SaveChangesAsync(ct);

        return ConnectorResults.Json(View(request));
    }

    /// <summary>The oldest free slot, bound to <paramref name="subject"/>; a slot another approval took in between is
    /// passed over for the next one.</summary>
    private static async Task<AgentRow?> BindFreeSlotAsync(ConnectorDbContext db, string subject, DateTimeOffset now, CancellationToken ct)
    {
        var live = AgentLiveness.OnlineSince(now);
        while (true)
        {
            var free = await db.Agents
                .Where(a => a.Hosted
                            && !a.Revoked
                            && a.OwnerSubject == ConnectorOptions.PrivateSlotSubject
                            && a.ResetRequestedAt == null
                            && a.LastHeartbeatAt > live)
                .OrderBy(a => a.CreatedAt)
                .Select(a => a.Id)
                .FirstOrDefaultAsync(ct);
            if (free is null) return null;
            if (await TryBindAsync(db, free, subject, now, ct)) return await db.Agents.FirstAsync(a => a.Id == free, ct);
        }
    }

    /// <summary>Written only over a slot that is still free: two approvals at once never hand one slot to two people.</summary>
    internal static async Task<bool> TryBindAsync(ConnectorDbContext db, string agentId, string subject, DateTimeOffset now, CancellationToken ct) =>
        await db.Agents
            .Where(a => a.Id == agentId && !a.Revoked && a.OwnerSubject == ConnectorOptions.PrivateSlotSubject && a.ResetRequestedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(a => a.OwnerSubject, subject).SetProperty(a => a.BoundAt, now), ct) == 1;

    private static async Task<ConnectorJsonResult<PrivateAgentRequestView>> DenyAsync(
        string requestId,
        ConnectorDbContext db,
        TimeProvider time,
        CancellationToken ct)
    {
        var request = await RequirePendingAsync(db, requestId, ct);

        request.State = PrivateAgentRequestState.Denied;
        request.DecidedAt = time.GetUtcNow();
        await db.SaveChangesAsync(ct);

        return ConnectorResults.Json(View(request));
    }

    private static async Task<IResult> TakeBackAsync(
        string agentId,
        ConnectorDbContext db,
        TimeProvider time,
        CancellationToken ct)
    {
        var agent = await db.Agents.FirstOrDefaultAsync(a => a.Id == agentId && a.Hosted && !a.Revoked, ct)
                    ?? throw ConnectorException.Unsupported($"unknown hosted agent '{agentId}'");

        await ReleaseAsync(db, agent, time.GetUtcNow(), ct);
        return Results.NoContent();
    }

    /// A test scenario's release: the caller's own subject or a free slot only. A slot somebody else holds keeps their kept
    /// logins; taking it back is the operator's TakeBack, never a test step.
    private static async Task<IResult> TestReleaseAsync(
        string agentId,
        HttpContext http,
        ConnectorDbContext db,
        TimeProvider time,
        CancellationToken ct)
    {
        var subject = RequestContext.RequireSubject(http);
        var agent = await db.Agents.FirstOrDefaultAsync(a => a.Id == agentId && a.Hosted && !a.Revoked, ct)
                    ?? throw ConnectorException.Unsupported($"unknown hosted agent '{agentId}'");

        if (IsBound(agent) && !string.Equals(agent.OwnerSubject, subject, StringComparison.Ordinal))
        {
            return Results.Conflict(new { error = HeldByPerson });
        }

        await ReleaseAsync(db, agent, time.GetUtcNow(), ct);
        return Results.NoContent();
    }

    /// Profile rows go now (they would show the next person somebody else's sign-ins); sessions pinned to them expire, as their
    /// jobs would wait half an hour to fail. Idempotent.
    internal static async Task ReleaseAsync(ConnectorDbContext db, AgentRow agent, DateTimeOffset now, CancellationToken ct)
    {
        var profileIds = await db.Profiles.Where(p => p.AgentId == agent.Id).Select(p => p.Id).ToListAsync(ct);

        if (profileIds.Count > 0)
        {
            await db.Sessions
                .Where(s => s.ProfileId != null && profileIds.Contains(s.ProfileId) && s.State != SessionState.Expired)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(x => x.State, SessionState.Expired)
                    .SetProperty(x => x.UpdatedAt, now), ct);
            await db.Profiles.Where(p => p.AgentId == agent.Id).ExecuteDeleteAsync(ct);
        }

        await db.PrivateAgentRequests
            .Where(r => r.AgentId == agent.Id && r.State == PrivateAgentRequestState.Approved)
            .ExecuteUpdateAsync(r => r.SetProperty(x => x.State, PrivateAgentRequestState.Released), ct);

        agent.OwnerSubject = ConnectorOptions.PrivateSlotSubject;
        agent.BoundAt = null;
        agent.ResetRequestedAt = now;
        await db.SaveChangesAsync(ct);

        // after the owner changed: a claim racing this release is refused by the new owner, one that won is taken back here
        await EfLeasedJobQueue.TakeBackFromAsync(db, agent.Id, now, ct);
    }

    private static async Task<PrivateAgentRequestRow> RequirePendingAsync(ConnectorDbContext db, string requestId, CancellationToken ct)
    {
        var request = await db.PrivateAgentRequests.FirstOrDefaultAsync(r => r.Id == requestId, ct)
                      ?? throw ConnectorException.Unsupported($"unknown request '{requestId}'");

        return request.State == PrivateAgentRequestState.Pending
            ? request
            : throw ConnectorException.InvalidRequest($"request '{requestId}' is {Wire(request.State)}, not pending");
    }

    private static string Wire(PrivateAgentRequestState state) => state.ToString().ToLowerInvariant();

    private static PrivateAgentRequestView View(PrivateAgentRequestRow row) => new()
    {
        Id = row.Id,
        Subject = row.Subject,
        State = Wire(row.State),
        CreatedAt = row.CreatedAt,
        DecidedAt = row.DecidedAt,
        AgentId = row.AgentId,
    };
}
