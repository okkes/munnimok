#pragma warning disable S107 // minimal-API handlers and DI constructors take their collaborators as parameters
using System.Text.Json.Nodes;
using Connector.Kit.Adapters;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Agents;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Hosting.Providers;
using Connector.Kit.Hosting.Staging;
using Connector.Kit.Hosting.Sessions;
using Connector.Kit.Hosting.Tickets;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Security;
using Connector.Kit.Sessions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Connector.Kit.Hosting.Endpoints;

/// A fetch is a job, so the response is the data, a job handle or a challenge: one code path, differing in how far it got
/// before the window closed.
internal static class ResourceEndpoints
{
    public static void Map(IEndpointRouteBuilder api)
    {
        api.MapGet("/{provider}/{resource}", async (
            HttpContext http,
            string provider,
            string resource,
            ITicketStore tickets,
            FetchRunner runner,
            CancellationToken ct) =>
        {
            // a ticket is a bearer secret for one subject; presented by anybody else it is treated as unknown
            var subject = RequestContext.RequireSubject(http);
            var grant = RequireGrant(http, tickets, provider, subject);

            return await runner.RunAsync(http, provider, resource, RequestContext.Query(http), grant, ct);
        })
        .Produces<DataResponse>(StatusCodes.Status200OK)
        .Produces<JobAcceptedResponse>(StatusCodes.Status202Accepted);

        // one-shot form: no ticket; the same path once the bundle is open
        api.MapPost("/{provider}/{resource}:fetch", async (
            HttpContext http,
            string provider,
            string resource,
            OneShotFetchRequest request,
            IProviderRegistry registry,
            SessionService sessions,
            FetchRunner runner,
            IOptions<ConnectorOptions> options,
            TimeProvider time,
            CancellationToken ct) =>
        {
            var manifest = registry.RequireManifest(provider);
            RequestContext.RequireSubjectAgreement(http, request.Subject);
            var opened = await sessions.OpenAsync(manifest.Id, request.Subject, request.Bundle, ct);

            var grant = new TicketGrant
            {
                Subject = request.Subject,
                SessionId = opened.Session.Id,
                ProviderId = manifest.Id,
                SignIn = opened.SignIn,
                Config = opened.Payload.Config,
                ExpiresAt = time.GetUtcNow().AddSeconds(options.Value.Timeouts.TicketSeconds),
            };

            return await runner.RunAsync(http, provider, resource, Flatten(request.Params), grant, ct, RequestContext.RecordOf(http, request.Record));
        })
        // 200 or 202 depending on how far the job got: why FetchRunner.RunAsync stays Task<IResult>
        .Produces<DataResponse>(StatusCodes.Status200OK)
        .Produces<JobAcceptedResponse>(StatusCodes.Status202Accepted);

        api.MapPost("/{provider}/{resource}/ack", async (
            HttpContext http,
            string provider,
            string resource,
            AckRequest request,
            IProviderRegistry registry,
            ITicketStore tickets,
            ResultService results,
            CancellationToken ct) =>
        {
            var manifest = registry.RequireManifest(provider);
            RequestContext.StampManifestVersion(http, manifest.ManifestVersion);

            // a ticket is a bearer secret for one subject; presented by anybody else it is treated as unknown
            var subject = RequestContext.RequireSubject(http);
            var grant = RequireGrant(http, tickets, provider, subject);

            if (manifest.Resource(resource) is null)
            {
                throw ConnectorException.Unsupported($"provider '{manifest.Id}' has no resource '{resource}'");
            }

            var purged = await results.AckAsync(grant.SessionId, resource, request.Cursor, ct);
            return ConnectorResults.Json(new AckResponse { Purged = purged });
        });
    }

    // tickets live in memory, so a restart forgets them: the header tells the caller that it is the ticket, not the sign-in
    private static TicketGrant RequireGrant(HttpContext http, ITicketStore tickets, string provider, string subject)
    {
        var ticket = RequestContext.RequireTicket(http);
        if (tickets.TryRedeem(ticket, provider, out var grant) && string.Equals(grant.Subject, subject, StringComparison.Ordinal)) return grant;

        http.Response.Headers[RequestContext.TicketHeader] = RequestContext.UnknownTicket;
        throw ConnectorException.SessionExpired("ticket is unknown or expired");
    }

    /// Flattened to the query-string shape so one validator sees both forms and they cannot diverge.
    private static Dictionary<string, IReadOnlyList<string>> Flatten(IReadOnlyDictionary<string, JsonNode?> body)
    {
        var result = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);

        foreach (var (key, node) in body)
        {
            switch (node)
            {
                case null:
                    continue;
                case JsonArray array:
                    result[key] = [.. array.Where(v => v is not null).Select(v => v!.ToString())];
                    break;
                default:
                    result[key] = [node.ToString()];
                    break;
            }
        }

        return result;
    }
}

public sealed record AckResponse
{
    public required int Purged { get; init; }
}

public sealed class FetchRunner(
    IProviderRegistry registry,
    ProviderStatusService statuses,
    ILeasedJobQueue queue,
    IInlineJobRunner inline,
    ConnectorDbContext db,
    ViewBuilder views,
    ResultService results,
    ConnectorSignals signals,
    SyncInterval interval,
    HistoryRunService runs,
    SessionService sessions,
    IOptions<ConnectorOptions> options,
    TimeProvider time)
{
    public async Task<IResult> RunAsync(
        HttpContext http,
        string providerId,
        string resourceId,
        IReadOnlyDictionary<string, IReadOnlyList<string>> query,
        TicketGrant grant,
        CancellationToken ct,
        bool record = false)
    {
        ArgumentNullException.ThrowIfNull(http);
        ArgumentNullException.ThrowIfNull(grant);

        var manifest = registry.RequireManifest(providerId);
        RequestContext.StampManifestVersion(http, manifest.ManifestVersion);

        var trigger = RequestContext.TriggerOf(http);
        var runId = trigger == FetchTrigger.History ? HistoryRunIdOf(http) : null;
        // asked again it is the run that exists, also one that has ended: before every check that could refuse a new one
        if (runId is not null && await runs.FindAsync(manifest.Id, grant.Subject, runId, ct) is { } known)
        {
            return ConnectorResults.Json(await views.AcceptedAsync(known, ct), StatusCodes.Status202Accepted);
        }

        var status = await statuses.GetAsync(manifest.Id, ct);
        if (!status.AcceptsWork)
        {
            throw new ConnectorException(ErrorCode.ProviderUnavailable, $"provider '{manifest.Id}' is {status.State}");
        }

        var resource = manifest.Resource(resourceId)
                       ?? throw ConnectorException.Unsupported($"provider '{manifest.Id}' has no resource '{resourceId}'");

        var request = ParamBinder.Bind(manifest, resource, query, time.GetUtcNow());

        var session = await db.Sessions.FirstOrDefaultAsync(s => s.Id == grant.SessionId, ct)
                      ?? throw ConnectorException.SessionExpired("session no longer exists");

        RequireOpen(session);

        await interval.RequireElapsedAsync(
            trigger, manifest, session.Subject, JobKind.Fetch, resource.Id, session.Id, ct);
        await RequireProfileHolderOnlineAsync(session, ct);

        // an in-flight fetch of this resource for this connection IS the caller's fetch, if it asks the same (prod 2026-10-06:
        // a reopening phone queued four Amazon fetches in 12 min; three died as agent_unavailable behind the session lease)
        var floor = trigger == FetchTrigger.History ? HistoryFloorOf(request) : null;
        if (await InFlightAsync(session.Id, request, floor is not null, ct) is { } inFlight)
        {
            return ConnectorResults.Json(await views.AcceptedAsync(inFlight, ct), StatusCodes.Status202Accepted);
        }

        var job = await EnqueueAsync(new NewJob
        {
            SessionId = session.Id,
            ProviderId = manifest.Id,
            Kind = JobKind.Fetch,
            ResourceId = resource.Id,
            Request = floor is null ? request : HistoryWalk.FirstStep(request),
            HistoryFloor = floor,
            HistoryRunId = runId,
            Config = MergeConfig(session, grant),
            SignIn = grant.SignIn,
            ProfileId = session.ProfileId,
            // routing comes off the session: the pin says which machine holds the browser, FleetOnly that the caller asked
            // for the fleet; forgetting it would land the fetch on the NAS the login was kept off
            FleetOnly = session.FleetOnly,
            Trigger = RequestContext.TriggerNameOf(http),
            Record = record,
        }, grant.Subject, ct);

        if (inline.CanRun(manifest)) inline.Dispatch();

        // nobody waits for a history run: the caller follows its steps in its own time
        if (floor is not null) return ConnectorResults.Json(await views.AcceptedAsync(job, ct), StatusCodes.Status202Accepted);

        var window = TimeSpan.FromSeconds(Math.Min(
            options.Value.Timeouts.FetchWaitSeconds,
            Math.Max(5, resource.TypicalDurationSeconds)));

        await WaitAsync(job.Id, window, ct);

        db.ChangeTracker.Clear();
        var settled = await db.Jobs.FirstAsync(j => j.Id == job.Id, ct);

        switch (settled.State)
        {
            case JobState.Succeeded:
            {
                var page = await results.ReadAsync(settled.Id, ct);
                var waiting = await sessions.WaitingAsync(settled.SessionId, ct);

                return ConnectorResults.Json(new DataResponse
                {
                    Resource = resource.Id,
                    Data = page.Data,
                    Cursor = page.Cursor,
                    Complete = settled.Complete,
                    Notes = Infrastructure.ConnectorJson.DeserializeOr<IReadOnlyList<string>>(settled.NotesJson, []),
                    Session = SessionBundle.Of(waiting),
                    RanOn = await RunPlace.OfJobAsync(db, options.Value, settled, ct),
                });
            }

            case JobState.Failed or JobState.Expired:
                throw new ConnectorException(settled.ErrorCode ?? ErrorCode.Internal, settled.ErrorDetail);

            default:
                return ConnectorResults.Json(await views.AcceptedAsync(settled, ct), StatusCodes.Status202Accepted);
        }
    }

    // a ticket outlives the run that ended its session: without this each later fetch is another refused call upstream.
    // Running and AwaitingInput stay open: a fetch of the same pass may be answering a question on this session
    private void RequireOpen(SessionRow session)
    {
        if (session.State is SessionState.NeedsReauth or SessionState.Blocked
            || SessionStateMachine.IsTerminal(session.State)
            || session.ExpiresAt <= time.GetUtcNow())
        {
            throw ConnectorException.SessionExpired($"session is {session.State}");
        }
    }

    private static DateOnly? HistoryFloorOf(ResourceRequest request) =>
        request is { Since: { } floor, Until: not null }
            ? floor
            : throw ConnectorException.InvalidRequest("a history run needs a first and a last day");

    /// two requests under one id at the same moment: the index lets one through, and the other is answered with its run
    private async Task<JobRow> EnqueueAsync(NewJob job, string subject, CancellationToken ct)
    {
        try
        {
            return await queue.EnqueueAsync(job, ct);
        }
        catch (DbUpdateException) when (job.HistoryRunId is not null)
        {
            db.ChangeTracker.Clear();
            if (await runs.FindAsync(job.ProviderId, subject, job.HistoryRunId, ct) is { } first) return first;
            throw;
        }
    }

    private static string? HistoryRunIdOf(HttpContext http)
    {
        var runId = RequestContext.IdempotencyKey(http);
        return runId is null || runId.Length <= JobRow.HistoryRunIdLength
            ? runId
            : throw ConnectorException.InvalidRequest($"{RequestContext.IdempotencyHeader} is longer than {JobRow.HistoryRunIdLength} characters");
    }

    /// a history run is one per connection whatever window it is asked for. The answer is its FIRST step: a caller that has
    /// to ask has read none of them, and one step skipped is receipts nobody ever reads
    private async Task<JobRow?> InFlightAsync(string sessionId, ResourceRequest request, bool history, CancellationToken ct)
    {
        var running = await db.Jobs.AsNoTracking()
            .Where(j => j.SessionId == sessionId
                        && j.Kind == JobKind.Fetch
                        && j.ResourceId == request.ResourceId
                        && (j.State == JobState.Queued
                            || j.State == JobState.Leased
                            || j.State == JobState.Running
                            || j.State == JobState.AwaitingInput))
            .OrderByDescending(j => j.CreatedAt)
            .ThenByDescending(j => j.Id)
            .ToListAsync(ct);
        var found = running.Find(j => history ? j.HistoryFloor is not null : j.HistoryFloor is null && SameAsk(j.ParamsJson, request));
        return history && found is not null ? await runs.FirstStepAsync(found, ct) : found;
    }

    internal static bool SameAsk(string paramsJson, ResourceRequest request)
    {
        var asked = Infrastructure.ConnectorJson.DeserializeOr<ResourceRequest?>(paramsJson, null);
        return asked is not null
               && asked.Since == request.Since
               && asked.Until == request.Until
               && asked.Selections.Count == request.Selections.Count
               && asked.Selections.All(s => request.Selections.TryGetValue(s.Key, out var values) && values.ToHashSet(StringComparer.Ordinal).SetEquals(s.Value));
    }

    /// Only for work pinned to a profile: an ordinary job whose owner is off self-heals (the fleet takes it after the head
    /// start), a pinned one fails after half an hour. Judged by the agent holding the profile, as the queue routes on the
    /// profile; the online window is the platform's single definition.
    private async Task RequireProfileHolderOnlineAsync(SessionRow session, CancellationToken ct)
    {
        if (session.ProfileId is not { } profileId) return;

        var holder = await db.Profiles
            .Where(p => p.Id == profileId)
            .Join(db.Agents, p => p.AgentId, a => a.Id, (_, a) => a)
            .AsNoTracking()
            .FirstOrDefaultAsync(ct);

        if (holder is not null && AgentLiveness.IsOnline(holder, time.GetUtcNow())) return;

        throw HolderRefusal(profileId, holder);
    }

    /// Revoked is checked first with its own code: IsOnline collapses revoked and silent, but starting a revoked agent gets 401,
    /// self-revokes and wipes its profiles. user_action derives from the code alone, so "reconnect" needs its own code.
    /// Internal for tests: the detail is only logged, never on the wire.
    internal static ConnectorException HolderRefusal(string profileId, AgentRow? holder)
    {
        if (holder is null)
        {
            return new ConnectorException(
                ErrorCode.AgentUnavailable,
                $"profile '{profileId}' or the agent holding it no longer exists; nothing can serve this session");
        }

        if (holder.Revoked)
        {
            return new ConnectorException(
                ErrorCode.AgentRevoked,
                $"agent '{holder.Id}' holding profile '{profileId}' was revoked; nothing can serve this session, "
                + "and starting that machine cannot help - its token no longer matches, so it would be answered "
                + "401 and wipe the profile on the way out; the connection has to be set up again");
        }

        return new ConnectorException(
            ErrorCode.AgentUnavailable,
            $"agent '{holder.Id}' holding profile '{profileId}' last checked in at {holder.LastHeartbeatAt:O}, "
            + $"more than {AgentLiveness.OfflineAfterSeconds}s ago; only that machine can serve this "
            + "session, so start the agent and fetch again");
    }

    /// The bundle's config wins: it is what the user connected with; the session row is a convenience copy.
    private static Dictionary<string, string> MergeConfig(SessionRow session, TicketGrant grant)
    {
        var merged = new Dictionary<string, string>(
            ConnectorJson.DeserializeOr<IReadOnlyDictionary<string, string>>(
                session.ConfigJson, new Dictionary<string, string>(StringComparer.Ordinal)),
            StringComparer.Ordinal);

        foreach (var (key, value) in grant.Config) merged[key] = value;
        return merged;
    }

    private async Task WaitAsync(string jobId, TimeSpan window, CancellationToken ct)
    {
        var deadline = time.GetUtcNow() + window;

        while (time.GetUtcNow() < deadline && !ct.IsCancellationRequested)
        {
            db.ChangeTracker.Clear();
            var state = await db.Jobs.Where(j => j.Id == jobId).Select(j => j.State).FirstOrDefaultAsync(ct);

            if (state is JobState.Succeeded or JobState.Failed or JobState.Expired or JobState.AwaitingInput) return;

            var remaining = deadline - time.GetUtcNow();
            if (remaining <= TimeSpan.Zero) return;

            await signals.WaitAsync(ConnectorSignals.Job(jobId),
                remaining < TimeSpan.FromMilliseconds(250) ? remaining : TimeSpan.FromMilliseconds(250), ct);
        }
    }
}
