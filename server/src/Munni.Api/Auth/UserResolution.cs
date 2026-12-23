using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Auth;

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
            // two first requests of one person at once must not both make room
            using var gate = await KeyedLock.AcquireAsync("devices:" + userId, http.RequestAborted);
            if (await db.UserDevices.FindAsync([userId, deviceId], http.RequestAborted) is not null) return true;
            await MakeRoomAsync(http, db, userId, http.RequestAborted);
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

    // a new device never waits for a person to tidy up: the one not seen for the longest time gives way. Its row goes, not
    // revoked: a revoked device erases itself, and one that gave way is only a new device again when it comes back.
    // A disconnected device keeps its row, since it still has to learn that it erases itself
    private static async Task MakeRoomAsync(HttpContext http, AppDbContext db, Guid userId, CancellationToken ct)
    {
        var room = http.RequestServices.GetRequiredService<Sync.SyncLimits>().DevicesKept - 1;
        var kept = await db.UserDevices.Where(d => d.UserId == userId && d.RevokedAt == null).OrderBy(d => d.LastSeenAt).ToListAsync(ct);
        if (kept.Count <= room) return;
        db.UserDevices.RemoveRange(kept.Take(kept.Count - room));
        var logger = http.RequestServices.GetRequiredService<ILogger<UserDevice>>();
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("sync limit devices-kept reached: {Gone} of {Kept} devices not seen for the longest time gave way", kept.Count - room, kept.Count);
        }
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
