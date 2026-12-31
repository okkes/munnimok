using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Sync;

namespace Munni.Api.Connectors;

/// <summary>State: <c>filling</c> while a run reads on, <c>waiting</c> until the next sync starts one, <c>done</c> for a
/// day after the last. Until: the day down to which the receipts are in; null once all are.</summary>
public sealed record ConnectorHistoryDto(string State, DateOnly? Until);

// a shop's first fetch asks the recent weeks alone, so the connection is of use at once; the older receipts follow in a run
// of the control plane, whose steps go on without the app. The run holds the sign-in, never this relay: following it takes
// the person's subject alone, and where it stopped is on the connection's row
public sealed class ConnectorHistory(
    ConnectorRelay relay,
    ConnectorIngest ingest,
    SpaceEventBroadcaster events,
    ConnectorHistoryService follower,
    ILogger<ConnectorHistory> logger)
{
    internal const int RecentDays = 30;

    private const string DayFormat = "yyyy-MM-dd";
    private const string HistoryTrigger = "history";
    private const string ReceiptShape = "receipt";
    private const string NoJobId = "a history run without a job id";

    private static readonly TimeSpan DoneShownFor = TimeSpan.FromDays(1);

    /// <summary>Whether a party's older records are read this way: the shops, whose receipts take a first and a last day.</summary>
    internal static bool Serves(JsonObject? manifest) => manifest?.Text("kind") == "store" && ReceiptsOf(manifest) is not null;

    /// <summary>The window a pass really asks: a shop asked without a first day gets the recent weeks, or, fetched before,
    /// the days since.</summary>
    internal static ConnectorSyncRequest WindowFor(ConnectorSession? row, JsonObject? manifest, ConnectorSyncRequest request, DateTimeOffset now)
    {
        if (request.Since is not null || request.Until is not null || !Serves(manifest)) return request;
        var since = row?.FetchedTo?.AddDays(-1) ?? Today(now).AddDays(-RecentDays);
        return request with { Since = Text(since) };
    }

    /// <summary>What a regular pass that went through says of the connection: how far on it is whole, and, the first time,
    /// from which day down its older receipts are still to come.</summary>
    internal static void NotePass(ConnectorSession row, DateOnly since, DateOnly? cutShortAt, DateTimeOffset now)
    {
        if (row.FetchedTo is not { } to)
        {
            row.BackfillUntil = cutShortAt ?? since;
            row.BackfillSince = null;
            row.HistoryDoneAt = null;
            row.FetchedTo = Today(now);
            return;
        }
        if (cutShortAt is null && since <= to) row.FetchedTo = Today(now);
    }

    internal static ConnectorHistoryDto? ViewOf(ConnectorSession row, DateTimeOffset now)
    {
        // a bank's older days are its own schedule's and are not told here
        if (row.FetchedTo is null) return null;
        if (row.BackfillUntil is { } until) return new ConnectorHistoryDto(row.HistoryJobId is null ? "waiting" : "filling", until);
        return row.HistoryDoneAt is { } done && now - done < DoneShownFor ? new ConnectorHistoryDto("done", null) : null;
    }

    /// <summary>Starts a run over what is still to come, while the caller's ticket is at hand. A party that refuses it now
    /// leaves the days for a later sync: the pass that brought the person's new receipts has gone through either way.</summary>
    public async Task StartAsync(ConnectorSession row, JsonObject manifest, string subject, string ticket, CancellationToken ct)
    {
        using var held = await KeyedLock.AcquireAsync(LockOf(row.Id), ct);
        // the follower, or another device's sync, can have found or started the run since the caller read the row
        if (!await RereadAsync(row, ct)) return;

        var now = relay.Time.GetUtcNow();
        // put on hold while the pass that brought its new receipts was going on
        if (!await ConnectorGate.IsOpenAsync(relay.Db, row.Id, ct)) return;
        if (row.BackfillUntil is not { } until || row.HistoryJobId is not null || Rests(row, manifest, now)) return;
        if (ReceiptsOf(manifest) is not { } resource) return;

        var since = row.BackfillSince is { } from ? Text(from) : null;
        if (!ConnectorSyncService.Reaches(resource, manifest, since, Text(until), now))
        {
            Finish(row, now);
            await relay.Db.SaveChangesAsync(ct);
            return;
        }

        var fresh = row.HistoryRunId is null;
        if (fresh)
        {
            row.HistoryRunId = $"hr_{Guid.NewGuid():N}";
            await relay.Db.SaveChangesAsync(ct);
        }

        var path = $"v1/{row.Provider}/{resource.Text("id")}{ConnectorSyncService.QueryFor(resource, manifest, since, Text(until))}";
        await AskAsync(row, path, new ConnectorCall { Subject = subject, Ticket = ticket, Trigger = HistoryTrigger, IdempotencyKey = row.HistoryRunId }, fresh, now, ct);
        await relay.Db.SaveChangesAsync(ct);
        if (row.HistoryJobId is null) return;
        await HistoryRunCounts.AddAsync(relay.Db, row.Provider, HistoryRunCounts.Started, now, ct);
        follower.Wake();
    }

    /// <summary>Asks the control plane for the run. A refusal or a silence is written on the row and thrown at nobody:
    /// the days then wait for a later sync.</summary>
    private async Task AskAsync(ConnectorSession row, string path, ConnectorCall call, bool fresh, DateTimeOffset now, CancellationToken ct)
    {
        try
        {
            var reply = await relay.Client.GetAsync(path, call, ct);
            if (!reply.IsSuccess) throw new ConnectorReplyException(reply);
            row.HistoryJobId = reply.Object.Text("job_id") ?? throw new InvalidOperationException(NoJobId);
        }
        catch (Exception ex) when (ex is ConnectorReplyException or HttpRequestException || (ex is TaskCanceledException && !ct.IsCancellationRequested))
        {
            // the shop's own pause holds only where the shop was asked
            row.HistoryTriedAt = IsOurs(ex) ? null : now;
            // refused at its first asking there is no run under the id; after any other failure there may be one, and the
            // id stays until the control plane has said so
            if (fresh && IsRefusal(ex)) row.HistoryRunId = null;
            logger.LogWarning(ex, "the older receipts of a {Provider} connection wait for its next sync: no run could be started", row.Provider);
        }
    }

    private static bool IsOurs(Exception ex) =>
        ex is ConnectorReplyException reply ? MunniSide.IsOurs(reply.Reply.Error?.Code) : ConnectorScheduleService.IsTransport(ex);

    private static bool IsRefusal(Exception ex) => ex is ConnectorReplyException reply && (int)reply.Reply.Status is >= 400 and < 500;

    /// <summary>The row as it stands now; false when the connection is gone.</summary>
    private async Task<bool> RereadAsync(ConnectorSession row, CancellationToken ct)
    {
        var entry = relay.Db.Entry(row);
        await entry.ReloadAsync(ct);
        return entry.State != Microsoft.EntityFrameworkCore.EntityState.Detached;
    }

    private static string LockOf(string sessionId) => $"receipt-history:{sessionId}";

    /// <summary>Lands every step of the connection's run that has settled; true while the run still goes on.</summary>
    public async Task<bool> FollowAsync(string sessionId, CancellationToken ct)
    {
        if (await relay.Db.ConnectorSessions.FirstOrDefaultAsync(s => s.Id == sessionId, ct) is not { } row) return false;
        var subject = relay.Minter.For(row.UserId);
        while (true)
        {
            // step by step: a sync that wants to start a run waits for one landing, never for a whole history
            using var held = await KeyedLock.AcquireAsync(LockOf(sessionId), ct);
            if (!await RereadAsync(row, ct) || !await ConnectorGate.IsOpenAsync(relay.Db, sessionId, ct)) return false;
            if ((row.HistoryJobId ?? await FindAsync(row, subject, ct)) is not { } jobId) return false;
            if (!await SettleAsync(row, jobId, subject, ct)) return true;
        }
    }

    /// <summary>The first step of a run whose start nobody answered; null when there is none to look for, or the control
    /// plane never started it. The id stays then: the request can still be on its way, and the next sync asks under it.</summary>
    private async Task<string?> FindAsync(ConnectorSession row, string subject, CancellationToken ct)
    {
        if (row.HistoryRunId is not { } runId) return null;
        var reply = await relay.Client.GetAsync($"v1/{row.Provider}/history/{runId}", new ConnectorCall { Subject = subject }, ct);
        if (reply.Error?.Code == "unsupported_resource") return null;
        if (!reply.IsSuccess) throw new ConnectorReplyException(reply);

        row.HistoryJobId = reply.Object.Text("job_id") ?? throw new InvalidOperationException(NoJobId);
        await relay.Db.SaveChangesAsync(ct);
        await HistoryRunCounts.AddAsync(relay.Db, row.Provider, HistoryRunCounts.Started, relay.Time.GetUtcNow(), ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("a run over the older receipts of a {Provider} connection was found again; it is read from its first step", row.Provider);
        }
        return row.HistoryJobId;
    }

    /// <summary>Lands one step of the run; false while that step still goes on.</summary>
    private async Task<bool> SettleAsync(ConnectorSession row, string jobId, string subject, CancellationToken ct)
    {
        var reply = await relay.Client.GetAsync($"v1/{row.Provider}/jobs/{jobId}?keep_bundle=true", new ConnectorCall { Subject = subject }, ct);
        if (!reply.IsSuccess && reply.Error?.Code != "unsupported_resource") throw new ConnectorReplyException(reply);

        // a run nobody knows any more: the refusal is about its number, not about the shop or the sign-in
        var job = reply.IsSuccess ? reply.Object : [];
        var state = reply.IsSuccess ? job.Text(ConnectorRelayEndpoints.StateField) : "forgotten";
        string? ended;
        if (state is "succeeded" && job["history"] is JsonObject step) ended = await LandAsync(row, job, step, ct);
        else if (state is "succeeded" or "failed" or "expired" or "forgotten") ended = Stop(row, job);
        else return false;
        await relay.Db.SaveChangesAsync(ct);
        if (ended is not null) await HistoryRunCounts.AddAsync(relay.Db, row.Provider, ended, relay.Time.GetUtcNow(), ct);
        return true;
    }

    /// <summary>How the run ended with this step; null while it goes on.</summary>
    private async Task<string?> LandAsync(ConnectorSession row, JsonObject job, JsonObject step, CancellationToken ct)
    {
        if (step["lapsed"]?.GetValue<bool>() == true)
        {
            // nobody read it in time and its receipts are gone: the days stay to be asked again, by a run of their own
            Leave(row);
            return HistoryRunCounts.StoppedMunni;
        }

        // the connection can be removed while its page is on the way: nothing may land in a feed that was erased
        if (job["data"] is JsonArray { Count: > 0 } data && await relay.Db.ConnectorSessions.AsNoTracking().AnyAsync(s => s.Id == row.Id, ct))
        {
            var manifest = await relay.Catalogue.ProviderAsync(relay.Client, row.Provider, ct);
            var landed = await ingest.IngestAsync(
                new ConnectorFetch(row.UserId, row.Provider, manifest?.Text("name") ?? row.Provider, row.ConnectionId, job.Text("ran_on")),
                ReceiptShape, data, ct);
            foreach (var spaceId in landed.TouchedSpaces) events.Publish(spaceId);
        }

        var now = relay.Time.GetUtcNow();
        var adjoins = Adjoins(row, Day(step.Text("until")));
        if (adjoins && step["done"]?.GetValue<bool>() == true)
        {
            Finish(row, now);
            return HistoryRunCounts.Completed;
        }
        // a step read a second time says a day the row is past already
        if (adjoins && Day(step.Text("reached")) is { } reached && reached < row.BackfillUntil) row.BackfillUntil = reached;
        row.HistoryJobId = step.Text("next_job_id");
        if (row.HistoryJobId is not null) return null;
        Leave(row);
        if (!adjoins) return HistoryRunCounts.StoppedMunni;
        row.HistoryTriedAt = now;
        return HistoryRunCounts.StoppedLimit;
    }

    // a relay put back from an older copy can meet a run that begins below the day it knows of: what the step brought is
    // in, and the days between are still to be asked, so they stay where the next run starts
    private static bool Adjoins(ConnectorSession row, DateOnly? until) =>
        until is null || row.BackfillUntil is null || until >= row.BackfillUntil;

    // the next run is another one, under an id of its own
    private static void Leave(ConnectorSession row)
    {
        row.HistoryJobId = null;
        row.HistoryRunId = null;
    }

    /// <summary>What stopped the run.</summary>
    private string Stop(ConnectorSession row, JsonObject job)
    {
        Leave(row);
        if (job.Text("artifacts_job_id") is { } picture) row.PendingArtifactsJobId = picture;

        var code = MunniSide.ForParty(job["error"]?["code"]?.GetValue<string>(), relay.Catalogue.Known(row.Provider));
        var ours = MunniSide.IsOurs(code);
        // the shop is not at fault and is owed no pause: the very next sync goes on
        row.HistoryTriedAt = ours ? null : relay.Time.GetUtcNow();
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("the run over the older receipts of a {Provider} connection stopped on {Code}; the next sync goes on from where it was", row.Provider, code ?? "-");
        }
        // the run of a sign-in the person has replaced since says nothing about the new one
        var signIn = code is not null && ConnectorScheduleService.SignInCodes.Contains(code);
        if (code is not null && job.Text(ConnectorRelayEndpoints.SessionIdField) == row.Id)
        {
            if (signIn)
            {
                row.State = "needs_reauth";
                row.KeptBundle = null;
            }
            else if (code == "blocked_by_provider")
            {
                row.State = "blocked";
            }
        }
        if (ours) return HistoryRunCounts.StoppedMunni;
        return signIn ? HistoryRunCounts.StoppedSignIn : HistoryRunCounts.StoppedShop;
    }

    private static void Finish(ConnectorSession row, DateTimeOffset now)
    {
        row.BackfillUntil = null;
        row.BackfillSince = null;
        Leave(row);
        row.HistoryTriedAt = null;
        row.HistoryDoneAt = now;
    }

    // a run that stopped is not started again before the party's own pause between two syncs has passed
    private static bool Rests(ConnectorSession row, JsonObject manifest, DateTimeOffset now)
    {
        var interval = (manifest["limits"] as JsonObject)?["min_interval_seconds"]?.GetValue<int>() ?? 0;
        return row.HistoryTriedAt is { } tried && now - tried < TimeSpan.FromSeconds(interval);
    }

    private static JsonObject? ReceiptsOf(JsonObject manifest) =>
        ConnectorSyncService.PassResources(manifest, "until").FirstOrDefault(r => r.Text("returns") == ReceiptShape);

    private static DateOnly Today(DateTimeOffset now) => DateOnly.FromDateTime(now.UtcDateTime);

    private static string Text(DateOnly day) => day.ToString(DayFormat, CultureInfo.InvariantCulture);

    private static DateOnly? Day(string? text) =>
        DateOnly.TryParseExact(text, DayFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var day) ? day : null;
}
