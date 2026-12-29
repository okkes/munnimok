using System.Globalization;
using System.Net;
using System.Security.Claims;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Auth;

/// <summary>The sign-in service's grant (and the session that authorised it) a person's access token was minted under.</summary>
public sealed record TokenGrant(string GrantId, string? SessionUid);

// the sign-in service copies each access token's grant and session into these claims (the wizard's token customizer):
// a disconnected device is then refused by its sign-in, not by the device name it chooses to send
public static class DeviceGrants
{
    public const string GrantClaim = "munni_grant";
    public const string SessionClaim = "munni_session";

    /// <summary>"required": once a token is seen to carry the grant claim, a person's later token without it is refused</summary>
    public const string ModeKey = "Auth:GrantClaim";

    public const int MaxIdLength = 128;

    public static TokenGrant? Read(ClaimsPrincipal user) =>
        Id(user, GrantClaim) is { } grant ? new TokenGrant(grant, Id(user, SessionClaim)) : null;

    private static string? Id(ClaimsPrincipal user, string claim) =>
        user.FindFirst(claim)?.Value is { Length: > 0 and <= MaxIdLength } value ? value : null;

    /// <summary>false = answered here: a revoked grant is 410 whatever device it names, a missing one (when demanded) 401</summary>
    public static async Task<bool> AdmitAsync(HttpContext http, AppDbContext db, TokenGrant? grant)
    {
        var policy = http.RequestServices.GetRequiredService<GrantClaimPolicy>();
        if (grant is null)
        {
            if (!await policy.RefusesAsync(http.User, db)) return true;
            http.Response.StatusCode = StatusCodes.Status401Unauthorized;
            await http.Response.WriteAsJsonAsync(new { error = "grant-required" });
            return false;
        }
        await policy.SawAsync(http.User, db);
        if (!await db.RevokedGrants.AnyAsync(r => r.GrantId == grant.GrantId)) return true;
        http.Response.StatusCode = StatusCodes.Status410Gone;
        await http.Response.WriteAsJsonAsync(new { error = "device-revoked" });
        return false;
    }

    /// <summary>Remembers the grant as ended for this api; the sign-in service is told by <see cref="GrantRevoker"/>.</summary>
    public static async Task RecordAsync(AppDbContext db, Guid userId, string grantId, string? sessionUid, DateTimeOffset now)
    {
        if (await Recorded(db, grantId)) return;
        var row = new RevokedGrant { GrantId = grantId, UserId = userId, SessionUid = sessionUid, RevokedAt = now };
        db.RevokedGrants.Add(row);
        try
        {
            await db.SaveChangesAsync();
        }
        // a phone installed again kept its sign-in, so several of a person's rows name one grant: disconnected
        // together, each request writes it and one write wins. The grant is ended either way
        catch (DbUpdateException)
        {
            db.Entry(row).State = EntityState.Detached;
            if (!await Recorded(db, grantId)) throw;
        }
    }

    private static Task<bool> Recorded(AppDbContext db, string grantId) =>
        db.RevokedGrants.AsNoTracking().AnyAsync(r => r.GrantId == grantId);
}

// the claim is demanded from the first token seen to carry it, not from a deploy: the api can reach an environment
// before the Bootstrap that puts the customizer in place, and until then nobody's token has one. tokens issued before
// that first one are honest until they expire; a later one without it means the sign-in service lost its customizer
public sealed class GrantClaimPolicy(IConfiguration config, TimeProvider time, ILogger<GrantClaimPolicy> logger)
{
    public const string SeenKey = "auth:grant-claim-from";

    private static readonly TimeSpan LookupEvery = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan WarnEvery = TimeSpan.FromMinutes(10);

    // unix seconds of the first token seen with the claim, as stored for every start of the api; 0 = not known here yet
    private long _from;
    private long _lookedUpAt;
    private long _warnedAt;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public bool Required => string.Equals(config[DeviceGrants.ModeKey], "required", StringComparison.OrdinalIgnoreCase);

    public async Task SawAsync(ClaimsPrincipal user, AppDbContext db)
    {
        if (!Required || Volatile.Read(ref _from) != 0 || IssuedAt(user) is not { } issued) return;
        // the first requests after a start arrive together: one writes the row and the rest wait for its answer,
        // because every write that loses is a failed statement in the error log
        await _gate.WaitAsync();
        try
        {
            if (Volatile.Read(ref _from) != 0) return;
            var stored = await StoredAsync(db);
            if (stored is null)
            {
                db.AppSettings.Add(new AppSetting { Key = SeenKey, Value = issued.ToString(CultureInfo.InvariantCulture) });
                try
                {
                    await db.SaveChangesAsync();
                }
                catch (DbUpdateException)
                {
                    // another instance of the api wrote it first: one row wins and both mean the same moment
                    db.ChangeTracker.Clear();
                    stored = await StoredAsync(db);
                }
            }
            Volatile.Write(ref _from, stored ?? issued);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<bool> RefusesAsync(ClaimsPrincipal user, AppDbContext db)
    {
        if (!Required) return false;
        var from = Volatile.Read(ref _from);
        if (from == 0)
        {
            var now = time.GetUtcNow().UtcTicks;
            if (now - Volatile.Read(ref _lookedUpAt) < LookupEvery.Ticks) return false;
            Volatile.Write(ref _lookedUpAt, now);
            if (await StoredAsync(db) is not { } stored) return false;
            Volatile.Write(ref _from, stored);
            from = stored;
        }
        if (IssuedAt(user) is { } issued && issued <= from) return false;
        Warn();
        return true;
    }

    private void Warn()
    {
        var now = time.GetUtcNow().UtcTicks;
        if (now - Volatile.Read(ref _warnedAt) < WarnEvery.Ticks) return;
        Volatile.Write(ref _warnedAt, now);
        logger.LogError("device grants: a person's token issued after the grant claim was first seen carries none — the sign-in service lost its token customizer; a Bootstrap of this environment puts it back");
    }

    private static async Task<long?> StoredAsync(AppDbContext db) =>
        await db.AppSettings.AsNoTracking().Where(s => s.Key == SeenKey).Select(s => s.Value).FirstOrDefaultAsync() is { } value
        && long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var seconds) && seconds > 0
            ? seconds
            : null;

    private static long? IssuedAt(ClaimsPrincipal user) =>
        long.TryParse(user.FindFirst("iat")?.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var seconds) && seconds > 0
            ? seconds
            : null;
}

/// <summary>Wakes the revocation worker when a device is disconnected, so the sign-in service hears of it at once.</summary>
public sealed class GrantRevocationSignal
{
    private readonly Channel<bool> _channel = Channel.CreateBounded<bool>(new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite });

    public void Nudge() => _channel.Writer.TryWrite(true);

    public async Task WaitAsync(TimeSpan most, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(most);
        try
        {
            await _channel.Reader.ReadAsync(timeout.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            // the poll interval passed without a nudge
        }
    }
}

// ends each revoked grant at the sign-in service: its session with every grant it authorised, then the grant itself
// (a session can expire before its refresh grant does); 404 is an end too. Failures back off and retry until they succeed
public sealed class GrantRevoker(ILogtoManagement logto, TimeProvider time, ILogger<GrantRevoker> logger)
{
    internal const int Batch = 50;
    internal static readonly TimeSpan FirstRetry = TimeSpan.FromSeconds(30);
    internal static readonly TimeSpan LongestRetry = TimeSpan.FromHours(1);

    /// <summary>a confirmed end is kept this long: the grant's last access tokens are refused until they expire</summary>
    internal static readonly TimeSpan KeepEnded = TimeSpan.FromDays(30);

    public async Task<int> EndPendingAsync(AppDbContext db, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        await PruneAsync(db, now, ct);
        var due = await db.RevokedGrants
            .Where(r => r.EndedAt == null && (r.RetryAt == null || r.RetryAt <= now))
            .OrderBy(r => r.RevokedAt)
            .Take(Batch)
            .ToListAsync(ct);
        if (due.Count == 0) return 0;

        var session = await ConnectAsync(ct);
        var ended = session is null ? 0 : await EndAllAsync(db, session, due, now, ct);
        if (session is null)
        {
            foreach (var grant in due) Postpone(grant, now);
        }
        await db.SaveChangesAsync(ct);
        return ended;
    }

    private async Task<int> EndAllAsync(AppDbContext db, LogtoSession session, List<RevokedGrant> due, DateTimeOffset now, CancellationToken ct)
    {
        var userIds = due.Select(r => r.UserId).Distinct().ToList();
        var subs = await db.Users.Where(u => userIds.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.Sub, ct);
        var ended = 0;
        foreach (var grant in due)
        {
            // a deleted account took its identity at the sign-in service with it
            if (!subs.TryGetValue(grant.UserId, out var sub) || await EndAsync(session, sub, grant, ct))
            {
                grant.EndedAt = now;
                ended++;
            }
            else
            {
                Postpone(grant, now);
            }
        }
        return ended;
    }

    private static async Task PruneAsync(AppDbContext db, DateTimeOffset now, CancellationToken ct)
    {
        var horizon = now - KeepEnded;
        var old = await db.RevokedGrants.Where(r => r.EndedAt != null && r.EndedAt < horizon).ToListAsync(ct);
        if (old.Count == 0) return;
        db.RevokedGrants.RemoveRange(old);
        await db.SaveChangesAsync(ct);
    }

    private async Task<LogtoSession?> ConnectAsync(CancellationToken ct)
    {
        try
        {
            var session = await logto.ConnectAsync(ct);
            if (session is null) logger.LogWarning("device grants: no machine app for the sign-in service here — revoked grants are refused by the api only");
            return session;
        }
        // a refused or unreachable token mint: every revocation of this cycle waits for the next
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "device grants: the sign-in service is not reachable — revocations retried later");
            return null;
        }
    }

    internal static void Postpone(RevokedGrant grant, DateTimeOffset now)
    {
        grant.Attempts++;
        var wait = TimeSpan.FromTicks(FirstRetry.Ticks * (1L << Math.Min(grant.Attempts - 1, 7)));
        grant.RetryAt = now + (wait > LongestRetry ? LongestRetry : wait);
    }

    private async Task<bool> EndAsync(LogtoSession session, string sub, RevokedGrant grant, CancellationToken ct)
    {
        var user = Uri.EscapeDataString(sub);
        try
        {
            if (grant.SessionUid is { } sessionUid
                && !await GoneAsync(session, $"/api/users/{user}/sessions/{Uri.EscapeDataString(sessionUid)}?revokeGrantsTarget=all", ct))
                return false;
            return await GoneAsync(session, $"/api/users/{user}/grants/{Uri.EscapeDataString(grant.GrantId)}", ct);
        }
        catch (Exception ex) when ((ex is HttpRequestException or TaskCanceledException) && !ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "device grants: ending a grant failed — retried later");
            return false;
        }
    }

    private async Task<bool> GoneAsync(LogtoSession session, string path, CancellationToken ct)
    {
        using var request = session.Request(HttpMethod.Delete, path);
        using var response = await session.Http.SendAsync(request, ct);
        if (response.IsSuccessStatusCode || response.StatusCode == HttpStatusCode.NotFound) return true;
        // a token the service no longer takes: the next attempt mints afresh
        if (response.StatusCode == HttpStatusCode.Unauthorized) logto.Forget();
        logger.LogWarning("device grants: the sign-in service answered {Status} to a revocation", (int)response.StatusCode);
        return false;
    }
}

public sealed class GrantRevocationService(IServiceScopeFactory scopes, GrantRevocationSignal signal, DatabaseOutage outage, ILogger<GrantRevocationService> logger) : BackgroundService
{
    internal static readonly TimeSpan Poll = TimeSpan.FromMinutes(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            await CycleAsync(stoppingToken);
            await signal.WaitAsync(Poll, stoppingToken);
        }
    }

    internal async Task CycleAsync(CancellationToken stoppingToken)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await scope.ServiceProvider.GetRequiredService<GrantRevoker>().EndPendingAsync(db, stoppingToken);
            outage.Answered();
        }
        // only the host's own stop may leave the loop: anything else is tried again next cycle
        catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
        {
            if (!outage.Note(ex, "device-grants")) logger.LogError(ex, "device grants: revocation cycle failed");
        }
    }
}
