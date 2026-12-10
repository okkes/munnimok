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

    /// <summary>"required": a person's token without the grant claim is refused unless it was issued before this process started</summary>
    public const string ModeKey = "Auth:GrantClaim";

    public const int MaxIdLength = 128;

    public static TokenGrant? Read(ClaimsPrincipal user) =>
        Id(user, GrantClaim) is { } grant ? new TokenGrant(grant, Id(user, SessionClaim)) : null;

    private static string? Id(ClaimsPrincipal user, string claim) =>
        user.FindFirst(claim)?.Value is { Length: > 0 and <= MaxIdLength } value ? value : null;

    /// <summary>false = answered here: a revoked grant is 410 whatever device it names, a missing one (when required) 401</summary>
    public static async Task<bool> AdmitAsync(HttpContext http, AppDbContext db, TokenGrant? grant)
    {
        if (grant is null)
        {
            if (!http.RequestServices.GetRequiredService<GrantClaimPolicy>().Refuses(http.User)) return true;
            http.Response.StatusCode = StatusCodes.Status401Unauthorized;
            await http.Response.WriteAsJsonAsync(new { error = "grant-required" });
            return false;
        }
        if (!await db.RevokedGrants.AnyAsync(r => r.GrantId == grant.GrantId)) return true;
        http.Response.StatusCode = StatusCodes.Status410Gone;
        await http.Response.WriteAsJsonAsync(new { error = "device-revoked" });
        return false;
    }

    /// <summary>Remembers the grant as ended for this api; the sign-in service is told by <see cref="GrantRevoker"/>.</summary>
    public static async Task RecordAsync(AppDbContext db, Guid userId, string grantId, string? sessionUid, DateTimeOffset now)
    {
        if (await db.RevokedGrants.FindAsync(grantId) is not null) return;
        db.RevokedGrants.Add(new RevokedGrant { GrantId = grantId, UserId = userId, SessionUid = sessionUid, RevokedAt = now });
    }
}

// tokens minted before the customizer was in place carry no grant: those are admitted until they expire,
// a later one without it means the sign-in service lost its customizer
public sealed class GrantClaimPolicy(IConfiguration config, TimeProvider time)
{
    private readonly DateTimeOffset _startedAt = time.GetUtcNow();

    public bool Required => string.Equals(config[DeviceGrants.ModeKey], "required", StringComparison.OrdinalIgnoreCase);

    public bool Refuses(ClaimsPrincipal user)
    {
        if (!Required) return false;
        var issued = user.FindFirst("iat")?.Value;
        var before = long.TryParse(issued, NumberStyles.Integer, CultureInfo.InvariantCulture, out var seconds)
                     && DateTimeOffset.FromUnixTimeSeconds(seconds) < _startedAt;
        return !before;
    }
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

public sealed class GrantRevocationService(IServiceScopeFactory scopes, GrantRevocationSignal signal, ILogger<GrantRevocationService> logger) : BackgroundService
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
        }
        // only the host's own stop may leave the loop: anything else is tried again next cycle
        catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
        {
            logger.LogError(ex, "device grants: revocation cycle failed");
        }
    }
}
