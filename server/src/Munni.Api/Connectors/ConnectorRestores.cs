using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Owed;

namespace Munni.Api.Connectors;

/// <summary>What settling a restore of the control plane's database found, kept once per restore: counts, never whose.</summary>
/// <param name="At">when it was settled</param>
/// <param name="Standing">goes on as it was, and nobody is asked anything</param>
/// <param name="Held">waits for its owner's word</param>
/// <param name="SignInAgain">the control plane no longer has a sign-in it can serve</param>
/// <param name="Ended">stood there again and is nobody's here: its end is owed</param>
public sealed record ConnectorRestoreSettled(DateTimeOffset At, int Standing, int Held, int SignInAgain, int Ended);

// the control plane's database put back from a backup, with or without this one: it stands as that night again, and runs
// nothing until this side has said which connections stand. This database is the one that knows: a session it has no row for
// was removed, one it has stands, and one the control plane does not have needs a new sign-in. Settled once per restore
public sealed class ConnectorRestores(AppDbContext db, ConnectorClient client, SubjectMinter minter, TimeProvider time, ILogger<ConnectorRestores> logger)
{
    /// <summary>The restore that is not released yet; while it stands no connection may be fetched from.</summary>
    internal const string WaitingKey = "connector-restore";

    /// <summary>One row per restore, written in the save that settles it.</summary>
    internal const string SettledPrefix = "connector-restored:";

    /// <summary>The last moment a session changed at the control plane, as last heard. There it only grows.</summary>
    internal const string NewestKey = "connector-newest";

    private sealed record Listed(string SessionId, string Provider, string Subject, string State, bool Restored);

    private sealed record Heard(string? Id, DateTimeOffset? Newest, List<Listed> Sessions);

    public static Task<bool> WaitsAsync(AppDbContext db, CancellationToken ct) => db.AppSettings.AsNoTracking().AnyAsync(s => s.Key == WaitingKey, ct);

    /// <summary>A person's sessions were erased there, so its newest moment may lie earlier from now on.</summary>
    public static async Task ForgetNewestAsync(AppDbContext db, CancellationToken ct)
    {
        if (await db.AppSettings.FindAsync([NewestKey], ct) is { } newest) db.AppSettings.Remove(newest);
    }

    /// <summary>One look; true when a restore was settled and released. A restart anywhere in it goes on at the next look.</summary>
    public async Task<bool> RunOnceAsync(CancellationToken ct)
    {
        try
        {
            return await LookAsync(ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && (ex is ConnectorReplyException || ConnectorScheduleService.IsTransport(ex)))
        {
            // a control plane that is away says so elsewhere every round; here it matters only while people wait for it
            var level = await WaitsAsync(db, ct) ? LogLevel.Warning : LogLevel.Debug;
            if (logger.IsEnabled(level)) logger.Log(level, ex, "whether the control plane's database was put back could not be settled; it is asked again");
            return false;
        }
    }

    private async Task<bool> LookAsync(CancellationToken ct)
    {
        var heard = await AskAsync(ct);
        if (heard.Id is null && !await FollowNewestAsync(heard.Newest, ct))
        {
            // released already, and the answer to that was lost
            await SetAsync(WaitingKey, null, ct);
            await db.SaveChangesAsync(ct);
            return false;
        }

        // the row is written first: from here on the gate is shut also where the control plane would serve
        var id = heard.Id ?? $"hand-{time.GetUtcNow().UtcDateTime.ToString("yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture)}";
        await SetAsync(WaitingKey, id, ct);
        await db.SaveChangesAsync(ct);
        if (heard.Id is null) await TellAsync("v1/restore", new { id }, ct);

        if (await ValueAsync(SettledPrefix + id, ct) is null) await SettleAsync(id, ct);
        await TellAsync($"v1/restore/{id}/release", null, ct);
        await SetAsync(WaitingKey, null, ct);
        await db.SaveChangesAsync(ct);
        return true;
    }

    /// <summary>True when the control plane says an earlier moment than it did before: another copy of its database, put back
    /// without the procedure that marks one.</summary>
    private async Task<bool> FollowNewestAsync(DateTimeOffset? newest, CancellationToken ct)
    {
        DateTimeOffset? known = await ValueAsync(NewestKey, ct) is { } text
            ? DateTimeOffset.Parse(text, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind)
            : null;
        if (known is { } before && (newest is null || newest < before)) return true;
        if (newest is { } now && now != known) await SetAsync(NewestKey, now.ToString("O", CultureInfo.InvariantCulture), ct);
        return false;
    }

    private async Task SettleAsync(string id, CancellationToken ct)
    {
        // read before the control plane is asked: a session is made there first, so every row read here is in its answer
        var rows = await db.ConnectorSessions.ToListAsync(ct);
        var listed = (await AskAsync(ct)).Sessions.ToDictionary(s => s.SessionId, StringComparer.Ordinal);
        var now = time.GetUtcNow();

        var (standing, held, signInAgain) = (0, 0, 0);
        foreach (var row in rows)
        {
            var there = listed.GetValueOrDefault(row.Id);
            // made since: nothing of that night
            if (there is { Restored: false }) continue;
            // the runs of the night ended there, and one begun since is not known there: the next sync starts another
            row.HistoryJobId = null;
            row.HistoryRunId = null;
            if (there is not { State: ConnectorRelayEndpoints.ActiveState })
            {
                SignInAgain(row);
                signInAgain++;
            }
            else if (there.Provider != row.Provider || there.Subject != minter.For(row.UserId))
            {
                await ConnectorGate.HoldAsync(db, row, now, ct);
            }
            if (row.HeldAt is not null) held++;
            else if (there is { State: ConnectorRelayEndpoints.ActiveState }) standing++;
        }

        var ended = await EndUnknownAsync(listed.Values, rows, now, ct);
        await EraseAgainAsync(now, ct);
        var settled = new ConnectorRestoreSettled(now, standing, held, signInAgain, ended);
        await SetAsync(SettledPrefix + id, JsonSerializer.Serialize(settled), ct);
        // what it says from now on is measured anew
        await SetAsync(NewestKey, null, ct);
        await db.SaveChangesAsync(ct);
        logger.LogWarning(
            "the control plane's database was put back: {Standing} connection(s) go on as they were, {Held} wait for their owner, {SignInAgain} need a new sign-in, {Ended} removed since are ended there again",
            standing, held, signInAgain, ended);
    }

    // the sign-in a device holds opens nothing there any more, so asking its owner whether to keep it would lead nowhere
    private static void SignInAgain(ConnectorSession row)
    {
        row.State = "needs_reauth";
        row.KeptBundle = null;
    }

    private async Task<int> EndUnknownAsync(IEnumerable<Listed> listed, List<ConnectorSession> rows, DateTimeOffset now, CancellationToken ct)
    {
        var known = rows.Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
        var ended = 0;
        foreach (var session in listed.Where(s => s.Restored && !known.Contains(s.SessionId) && !Over.Contains(s.State)))
        {
            await ConnectorEnds.OweAsync(db, session.SessionId, session.Provider, session.Subject, now, ct);
            ended++;
        }
        return ended;
    }

    private static readonly HashSet<string> Over = new(StringComparer.Ordinal) { "disabled", "failed", "expired" };

    // what an erased account left there came back too. Erasing it once more finds nothing where that night was later
    private async Task EraseAgainAsync(DateTimeOffset now, CancellationToken ct)
    {
        foreach (var erased in await db.AccountErasures.Where(e => e.ControlPlaneDone).ToListAsync(ct))
        {
            erased.ControlPlaneDone = false;
            erased.FinishedAt = null;
            erased.NextAttemptAt = now;
        }
    }

    private async Task<Heard> AskAsync(CancellationToken ct)
    {
        var reply = await client.GetAsync("v1/restore", new ConnectorCall(), ct);
        if (!reply.IsSuccess) throw new ConnectorReplyException(reply);
        return JsonSerializer.Deserialize<Heard>(reply.Object, ConnectorClient.WireJson)!;
    }

    private async Task TellAsync(string path, object? body, CancellationToken ct)
    {
        var reply = await client.PostAsync(path, new ConnectorCall { Body = body }, ct);
        if (!reply.IsSuccess) throw new ConnectorReplyException(reply);
    }

    private Task<string?> ValueAsync(string key, CancellationToken ct) =>
        db.AppSettings.AsNoTracking().Where(s => s.Key == key).Select(s => s.Value).FirstOrDefaultAsync(ct);

    /// <summary>With the caller's save; null takes the row away.</summary>
    private async Task SetAsync(string key, string? value, CancellationToken ct)
    {
        var row = await db.AppSettings.FindAsync([key], ct);
        if (value is null)
        {
            if (row is not null) db.AppSettings.Remove(row);
        }
        else if (row is null)
        {
            db.AppSettings.Add(new AppSetting { Key = key, Value = value });
        }
        else
        {
            row.Value = value;
        }
    }
}

/// <summary>Looks once a minute, and at a start: the control plane can be put back while this process runs on.</summary>
public sealed class ConnectorRestoreService(IServiceScopeFactory scopes, TimeProvider time, DatabaseOutage outage, ILogger<ConnectorRestoreService> logger)
    : RetryLoop(time, outage, logger, "connector-restore")
{
    public override async Task<int> RunOnceAsync(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<ConnectorRestores>().RunOnceAsync(ct) ? 1 : 0;
    }
}
