using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;

namespace Munni.Api.Connectors;

// hourly, and at once when a consent was kept; syncs every session whose bundle the relay keeps (a household agent's
// pointer, an open-banking consent) on the provider's own interval (docs/connectors/relay.md)
public sealed class ConnectorScheduleService(IServiceScopeFactory scopeFactory, TimeProvider time, DatabaseOutage outage, ILogger<ConnectorScheduleService> logger) : BackgroundService
{
    internal TimeSpan JobPatience { get; set; } = TimeSpan.FromMinutes(10);

    internal TimeSpan JobPoll { get; set; } = TimeSpan.FromSeconds(5);

    /// <summary>The first cycle waits for the api to finish starting.</summary>
    internal TimeSpan StartDelay { get; set; } = TimeSpan.FromMinutes(2);

    internal TimeSpan Cadence { get; set; } = TimeSpan.FromHours(1);

    private readonly SemaphoreSlim _wake = new(0, 1);
    private readonly Lock _wakeGate = new();
    private int _wakes;
    private int _cycles;

    /// <summary>Cycles asked for ahead of the hour.</summary>
    internal int Wakes => Volatile.Read(ref _wakes);

    /// <summary>Cycles the loop ran.</summary>
    internal int Cycles => Volatile.Read(ref _cycles);

    /// <summary>Between the tries of a fetch that munni's own side broke off, inside the same turn; after the last one the
    /// connection waits for its next turn. A standstill of the machine lasts minutes, not hours.</summary>
    internal static readonly IReadOnlyList<TimeSpan> RetryPauses = [TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(15)];

    // what broke off for everybody at once does not come back for everybody at once
    private const double RetrySpread = 0.2;

    /// <summary>A rate-limited refusal without a retry-after: the party's day, as the api's fetch service stood down.</summary>
    internal static readonly TimeSpan RateLimitStandDown = TimeSpan.FromHours(12);

    internal static readonly IReadOnlySet<string> SignInCodes = new HashSet<string>(StringComparer.Ordinal)
    {
        "session_expired", "invalid_credentials", "mfa_failed", "consent_expired", "unsupported_resource", "agent_revoked",
    };

    private const string InternalCode = "internal";
    private const string RateLimitedCode = "rate_limited";
    private const string ScheduleTrigger = "schedule";
    private const string BackfillTrigger = "backfill";
    private const string ScheduleWork = "connector-schedule";
    private const string DayFormat = "yyyy-MM-dd";

    private sealed record Pass(string? Since, string? Until, string Trigger);

    // a fetch the database dropped out of could not be written down: kept here until the database is back
    private sealed record BrokenOff(string SessionId, DateTimeOffset? Before, int Retries, DateOnly? CountedOn);

    private readonly List<BrokenOff> _owed = [];
    private DateTimeOffset? _nextRetry;
    private int _cycleRetries;

    private sealed record Cycle(ConnectorRelay Relay, ConnectorSyncService Sync, int RunsPerDay);

    /// <summary>Asks for a cycle now: a party the relay alone fetches waits on it for its first fetch.</summary>
    public void Wake()
    {
        lock (_wakeGate)
        {
            _wakes++;
            if (_wake.CurrentCount == 0) _wake.Release();
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.Delay(StartDelay, stoppingToken);
        while (!stoppingToken.IsCancellationRequested)
        {
            await CycleAsync(stoppingToken);
            Interlocked.Increment(ref _cycles);
            await _wake.WaitAsync(NextPause(), stoppingToken);
        }
    }

    /// <summary>Until the next cycle: the hour, or sooner while something munni's own side broke off is to be tried again.</summary>
    internal TimeSpan NextPause()
    {
        if (_nextRetry is not { } at) return Cadence;
        var wait = at - time.GetUtcNow();
        if (wait < TimeSpan.Zero) return TimeSpan.Zero;
        return wait < Cadence ? wait : Cadence;
    }

    private DateTimeOffset? RetryAt(int retries) =>
        retries > RetryPauses.Count
            ? null
            : time.GetUtcNow() + RetryPauses[retries - 1] * (1 + Random.Shared.NextDouble() * RetrySpread); // NOSONAR(S2245) a spread of moments, not a secret

    public override void Dispose()
    {
        _wake.Dispose();
        base.Dispose();
    }

    internal async Task CycleAsync(CancellationToken stoppingToken)
    {
        try
        {
            await RunOnceAsync(stoppingToken);
            outage.Answered();
            _unreachableCycles = 0;
            _cycleRetries = 0;
        }
        // a call that timed out is an OperationCanceledException too, and one that leaves this loop stops the whole api:
        // only the host's own stop may
        catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
        {
            NoteCycleFailure(ex, retry: _cycleRetries > 0);
        }
    }

    // one or two unreachable cycles are normal on a deploy or router swap (GlitchTip 17-19, 2026-10-05): a warning.
    // only UnreachableCyclesBeforeError in a row raises the error that pages
    private int _unreachableCycles;

    internal const int UnreachableCyclesBeforeError = 3;

    internal static bool IsTransport(Exception ex) =>
        ex is HttpRequestException or System.Net.Sockets.SocketException or TaskCanceledException or TimeoutException
        || (ex is ConnectorReplyException reply && (int)reply.Reply.Status is 502 or 503 or 504);

    /// <param name="retry">A try between two hourly cycles.</param>
    internal void NoteCycleFailure(Exception ex, bool retry = false)
    {
        var away = outage.Note(ex, ScheduleWork);
        // a cycle that could not begin is tried again as a fetch is; what is no outage waits for the hour as ever
        _nextRetry = away || IsTransport(ex) ? RetryAt(++_cycleRetries) : null;
        if (_nextRetry is null) _cycleRetries = 0;
        if (away) return;
        if (!IsTransport(ex))
        {
            logger.LogError(ex, "connector schedule cycle failed");
            return;
        }
        // the count that pages is of the hourly cycles: the tries between them are the same silence
        if (retry) return;
        _unreachableCycles++;
        if (_unreachableCycles == UnreachableCyclesBeforeError)
        {
            logger.LogError(ex, "the connector control plane has been unreachable for {Cycles} schedule cycles", _unreachableCycles);
        }
        else
        {
            logger.LogWarning("connector schedule cycle skipped: the control plane could not be reached ({Reason}) — cycle {Cycle} of {Limit} before this is an incident", ex.Message, _unreachableCycles, UnreachableCyclesBeforeError);
        }
    }

    internal async Task<int> RunOnceAsync(CancellationToken ct)
    {
        using var scope = scopeFactory.CreateScope();
        var relay = scope.ServiceProvider.GetRequiredService<ConnectorRelay>();
        var options = scope.ServiceProvider.GetService<ConnectorOptions>() ?? new ConnectorOptions();
        var cycle = new Cycle(
            relay,
            scope.ServiceProvider.GetRequiredService<ConnectorSyncService>(),
            options.BankRunsPerDay);
        // two days back: a bank day ahead of UTC or behind it stays countable
        await BankFetchBudget.PruneAsync(relay.Db, DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime).AddDays(-2), ct);
        await TakeOverAsync(scope.ServiceProvider, relay.Db, ct);
        await SettleOwedAsync(relay.Db, ct);
        var due = await relay.Db.ConnectorSessions
            .Where(s => s.KeptBundle != null && s.State == "active" && s.HeldAt == null)
            .OrderBy(s => s.LastScheduledSyncAt)
            .ToListAsync(ct);
        var renewed = due.Select(s => s.ReplacesSessionId).OfType<string>().ToHashSet(StringComparer.Ordinal);
        var ran = 0;
        foreach (var row in due)
        {
            // a renewal that can fetch speaks for its connection now; a standby costs the bank no fetch
            if (renewed.Contains(row.Id)) continue;
            if (await TurnAsync(cycle, options, row, ct)) ran++;
        }
        // one whose moment passed was held back by something else, its bank's day or a standby: the hour looks at it again
        var now = time.GetUtcNow();
        _nextRetry = due.Where(s => s is { State: "active", KeptBundle: not null } && s.ScheduleRetryAt > now).Min(s => s.ScheduleRetryAt);
        return ran;
    }

    /// <summary>One connection's turn in the cycle; true when a fetch was started for it.</summary>
    private async Task<bool> TurnAsync(Cycle cycle, ConnectorOptions options, ConnectorSession row, CancellationToken ct)
    {
        var relay = cycle.Relay;
        // the runs before this one take minutes, and a person may have removed it meanwhile
        if (!await ConnectorGate.IsOpenAsync(relay.Db, row.Id, ct))
        {
            relay.Db.Entry(row).State = EntityState.Detached;
            return false;
        }
        if (await AccountSourceBook.StandsByOnlyAsync(relay.Db, row.UserId, row.Provider, row.ConnectionId, ct)) return false;
        var manifest = await relay.Catalogue.ProviderAsync(relay.Client, row.Provider, ct);
        // skipped, not refused: a refusal would mark the person's connection as needing a new sign-in
        if (manifest is null || !ConnectorRelayEndpoints.OfferedToPeople(options, manifest)) return false;
        var zone = await ZoneOfAsync(relay.Db, row, manifest, ct);
        return ConnectorRelayEndpoints.FetchedByServer(manifest)
            ? await BudgetedAsync(cycle, row, manifest, zone, ct)
            : await UnbudgetedAsync(cycle, row, manifest, zone, ct);
    }

    // the runs the database dropped out of, written down now that it is back
    private async Task SettleOwedAsync(AppDbContext db, CancellationToken ct)
    {
        foreach (var owed in _owed.ToList())
        {
            if (await db.ConnectorSessions.FirstOrDefaultAsync(s => s.Id == owed.SessionId, ct) is { } row)
            {
                if (owed.CountedOn is { } day) await BankFetchBudget.CountAsync(db, row, day, ct);
                TryAgain(row, owed.Before, owed.Retries);
                await db.SaveChangesAsync(ct);
            }
            _owed.Remove(owed);
        }
    }

    /// <summary>The turn is not over: munni's own side broke it off. The connection's last fetch stays the one before, so
    /// the next try asks the same days; after the last try the turn is spent like one that failed.</summary>
    private void TryAgain(ConnectorSession row, DateTimeOffset? before, int retries)
    {
        row.LastScheduleError = MunniSide.Code;
        row.ScheduleRetryAt = RetryAt(retries);
        row.ScheduleRetries = row.ScheduleRetryAt is null ? 0 : retries;
        row.LastScheduledSyncAt = row.ScheduleRetryAt is null ? time.GetUtcNow() : before;
    }

    // a primary whose sign-in ended hands the account to a standby that can still fetch, before anything is due
    private async Task TakeOverAsync(IServiceProvider services, AppDbContext db, CancellationToken ct)
    {
        var switched = await AccountSourceBook.TakeOverAsync(db, time.GetUtcNow(), ct);
        if (switched.Count == 0) return;
        await db.SaveChangesAsync(ct);
        var events = services.GetService<Sync.SpaceEventBroadcaster>();
        foreach (var feed in switched.Select(s => s.FeedSpaceId).Distinct(StringComparer.Ordinal)) events?.Publish(feed);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("{Count} account(s) switched to a standby connection: their primary's sign-in ended", switched.Count);
        }
    }

    private async Task<bool> UnbudgetedAsync(Cycle cycle, ConnectorSession row, JsonObject manifest, TimeZoneInfo zone, CancellationToken ct)
    {
        if (!IsDue(row, manifest, zone)) return false;
        await RunAsync(cycle, row, null, ct);
        // one pass over older history per run, after a run that went through (#460); a shop's goes on in a run of its own
        if (row is { BackfillUntil: not null, State: "active", KeptBundle: not null, LastScheduleError: null } && !ConnectorHistory.Serves(manifest))
        {
            await BackfillAsync(cycle, row, cycle.Relay.Minter.For(row.UserId), ct);
            await cycle.Relay.Db.SaveChangesAsync(ct);
        }
        return true;
    }

    // a party whose banks allow a handful of fetches a day: one run a night; the older history a run of its own, after
    // that night's and only while half the day is left, so a reconnect still has slots; nothing past the day's budget
    private async Task<bool> BudgetedAsync(Cycle cycle, ConnectorSession row, JsonObject manifest, TimeZoneInfo zone, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var day = BankFetchBudget.DayOf(now, zone);
        var due = IsDue(row, manifest, zone);
        if (!due && !BackfillWaits(row, day, zone)) return false;
        var spent = await BankFetchBudget.SpentAsync(cycle.Relay.Db, row, day, ct);
        if (!due)
        {
            if (spent * 2 >= cycle.RunsPerDay) return false;
            await BackfillRunAsync(cycle, row, day, ct);
            return true;
        }
        if (spent >= cycle.RunsPerDay)
        {
            row.ScheduleNotBefore = BankFetchBudget.NextDay(now, zone);
            await cycle.Relay.Db.SaveChangesAsync(ct);
            logger.LogWarning(
                "a scheduled fetch of {Provider} waits for the bank's next day: {Spent} of {Limit} runs spent", row.Provider, spent, cycle.RunsPerDay);
            return false;
        }
        await RunAsync(cycle, row, day, ct);
        return true;
    }

    // after the night's own run of the same bank day: an older pass never spends a day's slots before that night does
    private bool BackfillWaits(ConnectorSession row, DateOnly day, TimeZoneInfo zone) =>
        row is { BackfillUntil: not null, LastScheduleError: null, LastScheduledSyncAt: { } last }
        && (row.ScheduleNotBefore is not { } notBefore || time.GetUtcNow() >= notBefore)
        && BankFetchBudget.DayOf(last, zone) == day;

    private async Task BackfillRunAsync(Cycle cycle, ConnectorSession row, DateOnly day, CancellationToken ct)
    {
        await BackfillAsync(cycle, row, cycle.Relay.Minter.For(row.UserId), ct);
        await BankFetchBudget.CountAsync(cycle.Relay.Db, row, day, ct);
        await cycle.Relay.Db.SaveChangesAsync(ct);
    }

    // a session that never ran is due at once; catch-up: a restart in the preferred hour used to cost a whole night
    // (prod 2026-10-08), so a later hour of a day not yet run also counts, and the interval keeps it to one run
    internal bool IsDue(ConnectorSession row, JsonObject manifest, TimeZoneInfo? zone = null)
    {
        if (manifest["unattended_fetch"]?.GetValue<bool>() != true) return false;
        var now = time.GetUtcNow();
        if (row.ScheduleNotBefore is { } notBefore && now < notBefore) return false;
        if (row.ScheduleRetryAt is { } retry) return now >= retry;
        if (row.LastScheduledSyncAt is not { } last) return true;
        var limits = manifest["limits"] as JsonObject;
        var interval = limits?["min_interval_seconds"]?.GetValue<int>() ?? 0;
        if (now - last < TimeSpan.FromSeconds(interval)) return false;
        var hour = limits?["preferred_fetch_hour_local"]?.GetValue<int>();
        if (hour is null) return true;
        var local = TimeZoneInfo.ConvertTime(now, zone ?? TimeZoneInfo.Utc);
        if (local.Hour == hour) return true;
        return local.Hour > hour && TimeZoneInfo.ConvertTime(last, zone ?? TimeZoneInfo.Utc).Date != local.Date;
    }

    /// <summary>The bank's zone: the first IBAN the connection reaches, else the party's home country.</summary>
    internal static async Task<TimeZoneInfo> ZoneOfAsync(AppDbContext db, ConnectorSession row, JsonObject manifest, CancellationToken ct)
    {
        var iban = await db.ConnectorAccountRefs
            .Where(a => a.UserId == row.UserId && a.Provider == row.Provider && a.ConnectionId == row.ConnectionId && !a.AccountRef.StartsWith("CONN:"))
            .OrderBy(a => a.AccountRef)
            .Select(a => a.AccountRef)
            .FirstOrDefaultAsync(ct);
        return BankZones.ZoneFor(iban ?? manifest.Text("country"));
    }

    /// <summary>The night's run; <paramref name="day"/> is the bank day it counts on, null for a party without a daily budget.</summary>
    private async Task RunAsync(Cycle cycle, ConnectorSession row, DateOnly? day, CancellationToken ct)
    {
        var subject = cycle.Relay.Minter.For(row.UserId);
        var since = row.LastScheduledSyncAt is { } last
            ? DateOnly.FromDateTime(last.UtcDateTime).AddDays(-1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
            : null;
        var before = row.LastScheduledSyncAt;
        var retries = row.ScheduleRetries + 1;
        row.LastScheduledSyncAt = time.GetUtcNow();
        row.ScheduleNotBefore = null;
        row.ScheduleRetryAt = null;
        row.ScheduleRetries = 0;
        var brokenOff = false;
        try
        {
            brokenOff = await MainPassAsync(cycle, row, subject, since, ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && outage.IsAway(ex))
        {
            _owed.Add(new BrokenOff(row.Id, before, retries, cycle.Sync.PartyAsked ? day : null));
            throw;
        }

        // removed while it ran: there is no row left to write the run down on
        if (!await cycle.Relay.Db.ConnectorSessions.AsNoTracking().AnyAsync(s => s.Id == row.Id, ct))
        {
            cycle.Relay.Db.Entry(row).State = EntityState.Detached;
            return;
        }
        if (brokenOff) TryAgain(row, before, retries);
        // only what may have reached the bank costs one of its fetches of the day
        if (day is { } counted && (!brokenOff || cycle.Sync.PartyAsked))
        {
            await BankFetchBudget.CountAsync(cycle.Relay.Db, row, counted, ct);
        }
        await cycle.Relay.Db.SaveChangesAsync(ct);
    }

    /// <summary>True when munni's own side broke the pass off.</summary>
    private async Task<bool> MainPassAsync(Cycle cycle, ConnectorSession row, string subject, string? since, CancellationToken ct)
    {
        try
        {
            var pass = new Pass(since, null, ScheduleTrigger);
            var end = await PassAsync(cycle.Sync, row, subject, pass, ct);
            if (end.Finished is { } finished)
            {
                row.LastScheduleError = null;
                row.PendingArtifactsJobId = null;
                NoteBackfill(row, pass.Since, pass.Until, finished);
            }
            else if (end.Asked)
            {
                row.State = "awaiting_input";
                row.LastScheduleError = null;
                row.PendingArtifactsJobId = null;
            }
            else if (end.TimedOut)
            {
                // the person will find it in the hub; the connector expires it by itself
                row.LastScheduleError = "mfa_timeout";
            }
            else if (MunniSide.ForParty(end.Code, cycle.Relay.Catalogue.Known(row.Provider)) == MunniSide.Code)
            {
                return true;
            }
            else if (end.Code is { } code)
            {
                // the picture a failed run left behind waits on the person: the hub asks (#441 L1)
                if (end.JobFailed) row.PendingArtifactsJobId = end.ArtifactsJobId;
                Refused(row, code, end.RetryAfter);
            }
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && IsTransport(ex))
        {
            logger.LogWarning(ex, "scheduled connector sync of {Provider} was broken off: the control plane did not answer", row.Provider);
            DropUnsavedWrites(cycle.Relay.Db);
            return true;
        }
        // a database out of reach ends the cycle instead (RunAsync)
        catch (Exception ex) when (!ct.IsCancellationRequested && !outage.IsAway(ex))
        {
            logger.LogError(ex, "scheduled connector sync of {Provider} failed", row.Provider);
            DropUnsavedWrites(cycle.Relay.Db);
            row.LastScheduleError = InternalCode;
        }
        return false;
    }

    // the whole cycle shares one context: a pass's writes that failed to save stay tracked and would fail every later save
    // with them, this session's run and budget count and every connection after it; the session rows are the cycle's own
    private static void DropUnsavedWrites(AppDbContext db)
    {
        var unsaved = db.ChangeTracker.Entries()
            .Where(e => e.State is EntityState.Added or EntityState.Modified or EntityState.Deleted && e.Entity is not ConnectorSession)
            .ToList();
        foreach (var entry in unsaved) entry.State = EntityState.Detached;
    }

    private sealed record PassEnd(
        JsonObject? Finished = null,
        bool Asked = false,
        bool TimedOut = false,
        string? Code = null,
        int? RetryAfter = null,
        bool JobFailed = false,
        string? ArtifactsJobId = null);

    private async Task<PassEnd> PassAsync(ConnectorSyncService sync, ConnectorSession row, string subject, Pass pass, CancellationToken ct)
    {
        try
        {
            var request = new ConnectorSyncRequest(row.ConnectionId, row.KeptBundle!, pass.Since, pass.Until);
            var outcome = await sync.SyncAsync(row.UserId, subject, row.Provider, request, "native", ct, trigger: pass.Trigger);
            if (outcome.Status == StatusCodes.Status202Accepted) return await FollowJobAsync(sync, row, subject, outcome.Body, pass, ct);
            return outcome.Status >= 400
                ? new PassEnd(Code: CodeOf(outcome.Body) ?? InternalCode, RetryAfter: RetryAfterOf(outcome.Body))
                : new PassEnd(outcome.Body);
        }
        catch (ConnectorReplyException ex)
        {
            return new PassEnd(Code: ex.Reply.Error?.Code ?? InternalCode, RetryAfter: ex.Reply.Error?.RetryAfterSeconds);
        }
    }

    private async Task<PassEnd> FollowJobAsync(ConnectorSyncService sync, ConnectorSession row, string subject, JsonObject accepted, Pass pass, CancellationToken ct)
    {
        var jobId = accepted["jobId"]?.GetValue<string>();
        if (jobId is null) return new PassEnd();
        var deadline = time.GetUtcNow() + JobPatience;
        while (time.GetUtcNow() < deadline)
        {
            var job = await LookAsync(sync, row, subject, jobId, ct);
            var state = job?.Body["state"]?.GetValue<string>();
            switch (state)
            {
                case "succeeded":
                {
                    var (end, next) = await CollectAsync(sync, row, subject, jobId, pass, ct);
                    if (end is not null) return end;
                    jobId = next!;
                    break;
                }
                case "awaiting_input":
                    return new PassEnd(Asked: true);
                case "failed" or "expired":
                    return new PassEnd(
                        Code: CodeOf(job!.Body) ?? (state == "expired" ? "challenge_expired" : InternalCode),
                        RetryAfter: RetryAfterOf(job.Body),
                        JobFailed: true,
                        ArtifactsJobId: job.Body["artifactsJobId"]?.GetValue<string>());
                default:
                    await Task.Delay(JobPoll, ct);
                    break;
            }
        }
        return new PassEnd(TimedOut: true);
    }

    /// <summary>One look at a run; null when the look got no answer.</summary>
    private async Task<ConnectorOutcome?> LookAsync(ConnectorSyncService sync, ConnectorSession row, string subject, string jobId, CancellationToken ct)
    {
        try
        {
            return await sync.JobAsync(row.UserId, subject, row.Provider, jobId, ct);
        }
        // a control plane that restarts goes on with its jobs: the look is missed, not the run
        catch (Exception ex) when (IsTransport(ex) && !ct.IsCancellationRequested)
        {
            if (logger.IsEnabled(LogLevel.Debug)) logger.LogDebug(ex, "a look at a scheduled run of {Provider} got no answer", row.Provider);
            return null;
        }
    }

    /// <summary>Collects a run that succeeded: how the pass ended, or the run that goes on for it.</summary>
    private static async Task<(PassEnd? End, string? Next)> CollectAsync(
        ConnectorSyncService sync, ConnectorSession row, string subject, string jobId, Pass pass, CancellationToken ct)
    {
        var call = new ConnectorCollectCall(new ConnectorCollectRequest(row.KeptBundle!, pass.Since, pass.Until), pass.Trigger);
        var collected = await sync.CollectAsync(row.UserId, subject, row.Provider, jobId, call, ct);
        if (collected.Status == StatusCodes.Status202Accepted && collected.Body["jobId"]?.GetValue<string>() is { } next) return (null, next);
        return collected.Status >= 400
            ? (new PassEnd(Code: CodeOf(collected.Body) ?? InternalCode, RetryAfter: RetryAfterOf(collected.Body)), null)
            : (new PassEnd(collected.Body), null);
    }

    // declared to the connector as backfill: it holds it to the party's interval on its own clock; a refusal leaves it
    // for the next run, only one the person must act on touches the session
    private async Task BackfillAsync(Cycle cycle, ConnectorSession row, string subject, CancellationToken ct)
    {
        var pass = new Pass(
            row.BackfillSince?.ToString(DayFormat, CultureInfo.InvariantCulture),
            row.BackfillUntil!.Value.ToString(DayFormat, CultureInfo.InvariantCulture),
            BackfillTrigger);
        PassEnd end;
        try
        {
            end = await PassAsync(cycle.Sync, row, subject, pass, ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            if (!outage.Note(ex, ScheduleWork)) logger.LogWarning(ex, "backfill pass of {Provider} failed; it is asked again on the next scheduled run", row.Provider);
            DropUnsavedWrites(cycle.Relay.Db);
            return;
        }

        if (end.Finished is { } finished)
        {
            NoteBackfill(row, pass.Since, pass.Until, finished);
            return;
        }
        if (end.Asked)
        {
            row.State = "awaiting_input";
            return;
        }
        if (end.JobFailed) row.PendingArtifactsJobId = end.ArtifactsJobId;
        if (end.Code is { } code && (SignInCodes.Contains(code) || code == "blocked_by_provider"))
        {
            Refused(row, code, end.RetryAfter);
        }
        else if (end.Code is { } other && other != RateLimitedCode && logger.IsEnabled(LogLevel.Warning))
        {
            logger.LogWarning("backfill pass of {Provider} ended on {Code}; it is asked again on the next scheduled run", row.Provider, other);
        }
    }

    // the same rule as the app's connectorSync.nextBackfill (#460); the frontier day is asked again: a pass's cap can
    // cut a day in half and the ingest absorbs the overlap
    internal static void NoteBackfill(ConnectorSession row, string? since, string? until, JsonObject finished)
    {
        var partial = finished["complete"]?.GetValue<bool>() == false;
        if (!partial || Day(finished["oldest"]?.GetValue<string>()) is not { } oldest)
        {
            if (until is not null) Clear(row);
            return;
        }

        // the party widens a since by its settlement lag, so a pass can bring days below it: never ask from above them
        var from = Day(since) is { } stated && stated > oldest ? oldest : Day(since);
        if (until is not null)
        {
            if (oldest < Day(until))
            {
                row.BackfillSince = from;
                row.BackfillUntil = oldest;
            }
            else
            {
                Clear(row);
            }
            return;
        }

        row.BackfillSince = row.BackfillUntil is null ? from : Earliest(from, row.BackfillSince);
        row.BackfillUntil = row.BackfillUntil is { } pending && pending > oldest ? pending : oldest;
    }

    private static void Clear(ConnectorSession row)
    {
        row.BackfillUntil = null;
        row.BackfillSince = null;
    }

    private static DateOnly? Day(string? text) =>
        DateOnly.TryParseExact(text, DayFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var day) ? day : null;

    /// <summary>The earlier of two lower bounds, where null is the party's floor and so the earliest of all.</summary>
    private static DateOnly? Earliest(DateOnly? a, DateOnly? b)
    {
        if (a is not { } first || b is not { } second) return null;
        return first < second ? first : second;
    }

    private static string? CodeOf(JsonObject body) => body["error"]?["code"]?.GetValue<string>();

    private static int? RetryAfterOf(JsonObject body) =>
        body["error"]?["retryAfterSeconds"] is JsonValue value && value.TryGetValue<int>(out var seconds) ? seconds : null;

    internal void Refused(ConnectorSession row, string code, int? retryAfterSeconds)
    {
        row.LastScheduleError = code;
        if (SignInCodes.Contains(code))
        {
            row.State = "needs_reauth";
            row.KeptBundle = null;
        }
        else if (code == "blocked_by_provider")
        {
            row.State = "blocked";
        }
        else if (code == RateLimitedCode)
        {
            row.ScheduleNotBefore = time.GetUtcNow() + (retryAfterSeconds is { } seconds ? TimeSpan.FromSeconds(seconds) : RateLimitStandDown);
        }
    }
}
