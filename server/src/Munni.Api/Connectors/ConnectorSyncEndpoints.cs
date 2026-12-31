using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Validation;

namespace Munni.Api.Connectors;

// a run the provider cannot finish inside the window is a job the app follows and collects with the bundle
public static partial class ConnectorRelayEndpoints
{
    private static void MapSync(RouteGroupBuilder group)
    {
        group.MapPost("/{provider}/sync", Sync).WithValidation<ConnectorSyncRequest>();
        group.MapGet("/{provider}/jobs/{jobId}", Job);
        group.MapPost("/{provider}/jobs/{jobId}/answer", AnswerJob).WithValidation<ConnectorAnswerRequest>();
        group.MapPost("/{provider}/jobs/{jobId}/collect", CollectJob).WithValidation<ConnectorCollectRequest>();
        // what a failed run left behind is the person's to give (#441 L1): yes keeps the picture for the operator, no deletes it
        group.MapPost("/{provider}/jobs/{jobId}/artifacts/share", ShareArtifacts);
        group.MapDelete("/{provider}/jobs/{jobId}/artifacts", DeclineArtifacts);
        group.MapPost("/{provider}/custody", HandOver).WithValidation<ConnectorCustodyRequest>();
        group.MapPost("/{provider}/sessions/{sessionId}/stored", Stored).WithValidation<ConnectorStoredRequest>();
    }

    // the device's word that a sign-in it was handed is in its own store: only then does the control plane let its copy go.
    // The number alone travels, and the control plane holds the session to the caller's subject
    private static async Task<IResult> Stored(
        string provider, string sessionId, ConnectorStoredRequest request, HttpContext http, ConnectorRelay relay, ConnectorSyncService sync, CancellationToken ct)
    {
        await sync.StoredAsync(relay.SubjectOf(http), provider, sessionId, request.Number, ct);
        return Results.NoContent();
    }

    internal const string FetchedByServerCode = "fetched_by_server";

    private static async Task<bool> FetchedByServerAsync(ConnectorRelay relay, string provider, CancellationToken ct) =>
        FetchedByServer(await relay.Catalogue.ProviderAsync(relay.Client, provider, ct));

    // the party's banks allow a handful of fetches a day and the relay's schedule spends them: a device never
    // starts one, nor walks on from a job it started before
    private static IResult FetchedByServerRefusal(HttpContext http) => Envelope(
        http, StatusCodes.Status409Conflict,
        new ConnectorError(FetchedByServerCode, false, "none", $"connect.error.{FetchedByServerCode}", null, null));

    private static async Task<IResult> Sync(
        string provider, ConnectorSyncRequest request, HttpContext http, ConnectorRelay relay, ConnectorSyncService sync, ConnectorOptions options, CancellationToken ct)
    {
        if (await FetchedByServerAsync(relay, provider, ct)) return FetchedByServerRefusal(http);
        var userId = http.GetUserId();
        // a connection made while this environment still offered stand-ins fetches nothing more from one
        if (!OfferedToPeople(options, await relay.Catalogue.ProviderAsync(relay.Client, provider, ct))) return UnknownSession(http);
        if (!relay.Budget.TrySpend(userId, ConnectorBudget.Sync, out var retryAfter)) return BudgetExceeded(http, retryAfter);

        var outcome = await sync.SyncAsync(userId, relay.SubjectOf(http), provider, request, DeviceClassOf(http), ct);
        return Results.Json(outcome.Body, statusCode: outcome.Status);
    }

    private static async Task<IResult> Job(string provider, string jobId, HttpContext http, ConnectorRelay relay, ConnectorSyncService sync, CancellationToken ct)
    {
        var outcome = await sync.JobAsync(http.GetUserId(), relay.SubjectOf(http), provider, jobId, ct);
        return Results.Json(outcome.Body, statusCode: outcome.Status);
    }

    private static async Task<IResult> AnswerJob(
        string provider, string jobId, ConnectorAnswerRequest request, HttpContext http, ConnectorRelay relay, ConnectorSyncService sync, CancellationToken ct)
    {
        var outcome = await sync.AnswerJobAsync(http.GetUserId(), relay.SubjectOf(http), provider, jobId, request, ct);
        return Results.Json(outcome.Body, statusCode: outcome.Status);
    }

    private static async Task<IResult> CollectJob(
        string provider, string jobId, ConnectorCollectRequest request, HttpContext http, ConnectorRelay relay, ConnectorSyncService sync, CancellationToken ct)
    {
        if (await FetchedByServerAsync(relay, provider, ct)) return FetchedByServerRefusal(http);
        var outcome = await sync.CollectAsync(http.GetUserId(), relay.SubjectOf(http), provider, jobId, new ConnectorCollectCall(request, DeviceClass: DeviceClassOf(http)), ct);
        return Results.Json(outcome.Body, statusCode: outcome.Status);
    }

    // a consent only a device holds (from before the relay kept every one, or lost at its single delivery) is handed
    // over once, so the night has it; nothing is fetched, and the binding of another session is never displaced
    private static async Task<IResult> HandOver(
        string provider, ConnectorCustodyRequest request, HttpContext http, ConnectorRelay relay, ConnectorSyncService sync, CancellationToken ct)
    {
        if (!await FetchedByServerAsync(relay, provider, ct))
        {
            return Envelope(http, StatusCodes.Status400BadRequest,
                new ConnectorError("invalid_request", false, "none", "connect.error.invalid_request", null, null));
        }
        var userId = http.GetUserId();
        var bound = await relay.Db.ConnectorSessions.FirstOrDefaultAsync(
            s => s.UserId == userId && s.Provider == provider && s.ConnectionId == request.ConnectionId, ct);
        if (bound?.KeptBundle is not null || bound?.HeldAt is not null) return Results.NoContent();
        await ConnectorGate.RequireSettledAsync(relay.Db, ct);

        var resumed = await sync.ResumeAsync(relay.SubjectOf(http), provider, request.Bundle, ct);
        if (bound is not null && bound.Id != resumed.Text(SessionIdField)) return Results.NoContent();
        var row = await BindAsync(relay.Db, userId, provider, request.ConnectionId, resumed, relay.Time, ct);
        row.KeptBundle = request.Bundle;
        row.LastScheduleError = null;
        await relay.Db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    // relayed under their subject (the control plane holds it to the session's owner).
    // closes the hub's open question on the binding
    private static async Task<IResult> ShareArtifacts(string provider, string jobId, HttpContext http, ConnectorRelay relay, CancellationToken ct)
    {
        var reply = await relay.Client.PostAsync($"v1/{provider}/jobs/{jobId}/artifacts/share", new ConnectorCall { Subject = relay.SubjectOf(http) }, ct);
        if (!reply.IsSuccess) throw new ConnectorReplyException(reply);
        await CloseQuestionAsync(relay, http.GetUserId(), provider, jobId, ct);
        return Results.Json(ConnectorJson.ToCamel(reply.Object));
    }

    private static async Task<IResult> DeclineArtifacts(string provider, string jobId, HttpContext http, ConnectorRelay relay, CancellationToken ct)
    {
        var reply = await relay.Client.DeleteAsync($"v1/{provider}/jobs/{jobId}/artifacts", new ConnectorCall { Subject = relay.SubjectOf(http) }, ct);
        if (!reply.IsSuccess) throw new ConnectorReplyException(reply);
        await CloseQuestionAsync(relay, http.GetUserId(), provider, jobId, ct);
        return Results.NoContent();
    }

    private static async Task CloseQuestionAsync(ConnectorRelay relay, Guid userId, string provider, string jobId, CancellationToken ct)
    {
        var rows = await relay.Db.ConnectorSessions
            .Where(s => s.UserId == userId && s.Provider == provider && s.PendingArtifactsJobId == jobId)
            .ToListAsync(ct);
        if (rows.Count == 0) return;
        foreach (var row in rows) row.PendingArtifactsJobId = null;
        await relay.Db.SaveChangesAsync(ct);
    }
}
