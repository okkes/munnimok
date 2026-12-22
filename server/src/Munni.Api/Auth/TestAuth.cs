using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Munni.Api.Data;

namespace Munni.Api.Auth;

/// header identities are for a stack that holds nobody's data. Every hosted api is given a sign-in audience, so the two
/// together mean a test setting reached a real environment: the api then does not start
public static class TestAuthMode
{
    public static bool Enabled(IConfiguration config)
    {
        ArgumentNullException.ThrowIfNull(config);
        if (!config.GetValue<bool>("Auth:TestMode")) return false;
        if (!string.IsNullOrWhiteSpace(config["Auth:Audience"]))
        {
            throw new InvalidOperationException(
                "Auth:TestMode takes every identity from request headers and cannot run beside Auth:Audience: remove one of the two");
        }

        return true;
    }
}

// CI/e2e only (Auth:TestMode): X-User-Sub is the subject, X-User-Scope the `scope` claim ("admin" for operator routes),
// X-User-Client the `client_id` claim (equal to the subject for a machine), X-User-Grant / X-User-Session / X-User-Issued
// the sign-in grant, its session and `iat`. never enabled in production
public sealed class TestAuthHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string SchemeName = "TestAuth";

    private static readonly (string Header, string Claim)[] HeaderClaims =
    [
        ("X-User-Scope", "scope"),
        ("X-User-Client", "client_id"),
        ("X-User-Grant", DeviceGrants.GrantClaim),
        ("X-User-Session", DeviceGrants.SessionClaim),
        ("X-User-Issued", "iat"),
    ];

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var sub = Request.Headers["X-User-Sub"].FirstOrDefault();
        if (string.IsNullOrWhiteSpace(sub))
            return Task.FromResult(AuthenticateResult.Fail("missing X-User-Sub"));

        var claims = new List<Claim> { new("sub", sub) };
        foreach (var (header, claim) in HeaderClaims)
        {
            var value = Request.Headers[header].FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(value)) claims.Add(new Claim(claim, value));
        }

        var identity = new ClaimsIdentity(claims, SchemeName);
        var ticket = new AuthenticationTicket(new ClaimsPrincipal(identity), SchemeName);
        return Task.FromResult(AuthenticateResult.Success(ticket));
    }
}

public static class UserResolution
{
    private const string ItemKey = "munni.userId";

    public static async Task ResolveUser(HttpContext http, AppDbContext db, Func<Task> next)
    {
        // a machine is nobody's account: no user row, no device, and only the routes marked for one take it (#635)
        if (MachineCaller.Is(http.User))
        {
            if (http.GetEndpoint()?.Metadata.GetMetadata<AdmitsMachines>() is not null)
            {
                await next();
                return;
            }
            http.Response.StatusCode = StatusCodes.Status403Forbidden;
            await http.Response.WriteAsJsonAsync(new { error = "machine-not-admitted" });
            return;
        }

        // "sub" with MapInboundClaims=false; NameIdentifier as a safety net
        var sub = http.User.FindFirstValue("sub") ?? http.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!string.IsNullOrEmpty(sub))
        {
            var user = await db.Users.FirstOrDefaultAsync(u => u.Sub == sub);
            if (user is null)
            {
                user = new User { Id = Guid.NewGuid(), Sub = sub };
                db.Users.Add(user);
                try
                {
                    await db.SaveChangesAsync();
                    http.RequestServices.GetRequiredService<FirstSignIns>().Note(sub);
                }
                catch (DbUpdateException ex) when (Sync.SyncWriter.IsUniqueViolation(ex))
                {
                    // a fresh launch fires parallel requests that all JIT-provision the same sub:
                    // the unique index (IX_Users_Sub) lets one insert win, the losers adopt that row
                    db.Entry(user).State = EntityState.Detached;
                    user = await db.Users.FirstAsync(u => u.Sub == sub);
                }
            }
            http.Items[ItemKey] = user.Id;
            var grant = DeviceGrants.Read(http.User);
            // refused (401) or revoked (410) — the request ends here
            if (!await DeviceGrants.AdmitAsync(http, db, grant) || !await TouchDeviceAsync(http, db, user.Id, grant)) return;
        }
        await next();
    }

    // every request must name its device (X-Munni-Device): an unnamed one could never be disconnected, so 401 device-required
    // a revoked device gets 410, not 403: the sync engine reads 403 as "membership lost" and would purge the space
    private static async Task<bool> TouchDeviceAsync(HttpContext http, AppDbContext db, Guid userId, TokenGrant? grant)
    {
        var deviceId = http.Request.Headers["X-Munni-Device"].FirstOrDefault();
        if (string.IsNullOrWhiteSpace(deviceId) || deviceId.Length > 64)
        {
            http.Response.StatusCode = StatusCodes.Status401Unauthorized;
            await http.Response.WriteAsJsonAsync(new { error = "device-required" });
            return false;
        }

        var device = await db.UserDevices.FindAsync(userId, deviceId);
        if (device?.RevokedAt is not null)
        {
            http.Response.StatusCode = StatusCodes.Status410Gone;
            await http.Response.WriteAsJsonAsync(new { error = "device-revoked" });
            return false;
        }
        var now = DateTimeOffset.UtcNow;
        if (device is null)
        {
            var platform = http.Request.Headers["X-Munni-Platform"].FirstOrDefault();
            db.UserDevices.Add(new UserDevice
            {
                Id = deviceId,
                UserId = userId,
                Platform = platform is "android" or "ios" or "web" ? platform : null,
                CreatedAt = now,
                LastSeenAt = now,
                GrantId = grant?.GrantId,
                SessionUid = grant?.SessionUid,
            });
            try { await db.SaveChangesAsync(); }
            catch (DbUpdateException ex) when (Sync.SyncWriter.IsUniqueViolation(ex)) { db.ChangeTracker.Clear(); } // concurrent first requests — one wins
        }
        else if (Stamp(device, grant, now))
        {
            await db.SaveChangesAsync();
        }
        return true;
    }

    // last-seen is throttled to one write per quarter hour; a new sign-in on the same device is written at once
    private static bool Stamp(UserDevice device, TokenGrant? grant, DateTimeOffset now)
    {
        var changed = false;
        if (grant is not null && (device.GrantId != grant.GrantId || device.SessionUid != grant.SessionUid))
        {
            device.GrantId = grant.GrantId;
            device.SessionUid = grant.SessionUid;
            changed = true;
        }
        if (now - device.LastSeenAt > TimeSpan.FromMinutes(15))
        {
            device.LastSeenAt = now;
            changed = true;
        }
        return changed;
    }

    public static Guid GetUserId(this HttpContext http) =>
        http.Items[ItemKey] as Guid? ?? throw new InvalidOperationException("no resolved user");

    public static Guid? TryGetUserId(this HttpContext http) => http.Items[ItemKey] as Guid?;
}
