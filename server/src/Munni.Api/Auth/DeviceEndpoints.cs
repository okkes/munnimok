using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Validation;

namespace Munni.Api.Auth;

public sealed record DeviceDto(
    string Id,
    string? Platform,
    string? Name,
    DateTimeOffset CreatedAt,
    DateTimeOffset LastSeenAt,
    bool Revoked);
public sealed record RenameDeviceRequest(string Name);
public sealed record DeviceStandingRequest(string Sub, string DeviceId);
public sealed record DeviceStanding(bool Revoked, bool Suspended);

// disconnect = wipe: a revoked device wipes itself on its next request.
// enforcement and last-seen stamping live in UserResolution.TouchDeviceAsync and DeviceGrants.AdmitAsync
public static class DeviceEndpoints
{
    public static void MapDevices(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/me/devices").RequireAuthorization().WithSafeRouteParams();
        group.MapGet("", List);
        group.MapPatch("/{deviceId}", Rename).WithValidation<RenameDeviceRequest>();
        group.MapPost("/{deviceId}/revoke", Revoke);
        // a disconnected device's sign-in is ended, so it can no longer ask as itself whether it has to erase: it asks
        // with the two ids only its account and it hold, and the answer says nothing but that, and whether the account's
        // access is suspended: signing in again would not help then
        app.MapPost("/devices/standing", Standing).AllowAnonymous().WithValidation<DeviceStandingRequest>();
    }

    private static async Task<IResult> Standing(DeviceStandingRequest request, AppDbContext db)
    {
        var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Sub == request.Sub);
        var device = user is null ? null : await db.UserDevices.FindAsync(user.Id, request.DeviceId);
        return Results.Ok(new DeviceStanding(device?.RevokedAt is not null, device is not null && user?.SuspendedAt is not null));
    }

    private static async Task<IResult> List(AppDbContext db, HttpContext http)
    {
        var me = http.GetUserId();
        var devices = await db.UserDevices.Where(d => d.UserId == me)
            .OrderByDescending(d => d.LastSeenAt)
            .Select(d => new DeviceDto(d.Id, d.Platform, d.Name, d.CreatedAt, d.LastSeenAt, d.RevokedAt != null))
            .ToListAsync();
        return Results.Ok(devices);
    }

    private static async Task<IResult> Rename(string deviceId, RenameDeviceRequest request, AppDbContext db, HttpContext http)
    {
        var device = await db.UserDevices.FindAsync(http.GetUserId(), deviceId);
        if (device is null) return Results.NotFound();
        device.Name = request.Name.Trim();
        await db.SaveChangesAsync();
        return Results.Ok();
    }

    // the device's sign-in ends with it: its grant is refused here at once and ended at the sign-in service in the background
    private static async Task<IResult> Revoke(string deviceId, AppDbContext db, HttpContext http, GrantRevocationSignal signal, TimeProvider time)
    {
        var device = await db.UserDevices.FindAsync(http.GetUserId(), deviceId);
        if (device is null) return Results.NotFound();
        var now = time.GetUtcNow();
        device.RevokedAt ??= now; // idempotent
        // the device first, in a write of its own: the grant's row may be written by another request at the same moment
        await db.SaveChangesAsync();
        if (device.GrantId is { } grant && !IsCallersOtherSignIn(http, deviceId, grant))
            await DeviceGrants.RecordAsync(db, device.UserId, grant, device.SessionUid, now);
        signal.Nudge();
        return Results.Ok();
    }

    // a stale row of this very browser (its device id was reset) shares the caller's grant: ending it would sign the caller out
    private static bool IsCallersOtherSignIn(HttpContext http, string deviceId, string grant) =>
        DeviceGrants.Read(http.User)?.GrantId == grant
        && !string.Equals(http.Request.Headers["X-Munni-Device"].FirstOrDefault(), deviceId, StringComparison.Ordinal);
}
