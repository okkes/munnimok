using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Sync;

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
        var gate = http.RequestServices.GetRequiredService<RestoreGate>();
        var isPublic = http.GetEndpoint()?.Metadata.GetMetadata<IAllowAnonymous>() is not null;
        var waits = !isPublic || http.GetEndpoint()?.Metadata.GetMetadata<WaitsForRestore>() is not null;
        if (waits && !await gate.IsOpenAsync(db, http.RequestAborted))
        {
            await RestoreGate.RefuseAsync(http);
            return;
        }
        // a public route answers whoever asks, also somebody who is let in nowhere else: then as nobody
        var asNobody = string.IsNullOrEmpty(sub) || (isPublic && !await gate.IsOpenAsync(db, http.RequestAborted));
        if (!asNobody && !await AdmitAsync(http, db, sub!, isPublic)) return;
        await next();
    }

    private static async Task<bool> AdmitAsync(HttpContext http, AppDbContext db, string sub, bool isPublic)
    {
        var user = await db.Users.FirstOrDefaultAsync(u => u.Sub == sub) ?? await MakeAsync(http, db, sub);
        if (isPublic && user.SuspendedAt is not null) return true;
        var grant = DeviceGrants.Read(http.User);
        // refused (401) or revoked (410) — the request ends here
        if (!await DeviceGrants.AdmitAsync(http, db, grant) || !await TouchDeviceAsync(http, db, user, grant)) return false;
        http.Items[ItemKey] = user.Id;
        return true;
    }

    private static async Task<User> MakeAsync(HttpContext http, AppDbContext db, string sub)
    {
        var user = new User { Id = Guid.NewGuid(), Sub = sub };
        await AccessSuspensions.FollowMarkAsync(db, user, http.RequestAborted);
        db.Users.Add(user);
        try
        {
            await db.SaveChangesAsync();
            http.RequestServices.GetRequiredService<FirstSignIns>().Note(sub);
            return user;
        }
        // a fresh launch fires parallel requests that all JIT-provision the same sub: the unique index (IX_Users_Sub) lets
        // one insert win, the losers adopt that row; or its mark was taken over a moment before
        catch (DbUpdateException ex) when (ex is DbUpdateConcurrencyException || SyncWriter.IsUniqueViolation(ex))
        {
            db.ChangeTracker.Clear();
            return await db.Users.FirstAsync(u => u.Sub == sub);
        }
    }

    // every request must name its device (X-Munni-Device): an unnamed one could never be disconnected, so 401 device-required
    // a revoked device gets 410, not 403: the sync engine reads 403 as "membership lost" and would purge the space
    // a disconnected device hears that first, suspended or not: its owner asked for it to be erased
    private static async Task<bool> TouchDeviceAsync(HttpContext http, AppDbContext db, User user, TokenGrant? grant)
    {
        var userId = user.Id;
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
        if (user.SuspendedAt is not null)
        {
            await AccessSuspensions.RefuseAsync(http);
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
