using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Admin;

/// <summary>Suspends a person's remote access, or gives it back. It counts here at once; the sign-in service is told by an
/// owed step, so neither waits for it to be up. Nothing of the person's is erased, on the server or on a device.</summary>
public static class AdminAccessEndpoints
{
    public const string ErrorSelf = "cannot suspend yourself here";

    public static void Map(RouteGroupBuilder admin)
    {
        admin.MapPost("/users/{sub}/suspend", (string sub, HttpContext http, AppDbContext db, SpaceEventBroadcaster events, TimeProvider time, ILogger<User> logger) =>
            ChangeAsync(sub, true, new Hands(http, db, events, time.GetUtcNow(), logger)));
        admin.MapPost("/users/{sub}/lift", (string sub, HttpContext http, AppDbContext db, SpaceEventBroadcaster events, TimeProvider time, ILogger<User> logger) =>
            ChangeAsync(sub, false, new Hands(http, db, events, time.GetUtcNow(), logger)));
    }

    private sealed record Hands(HttpContext Http, AppDbContext Db, SpaceEventBroadcaster Events, DateTimeOffset Now, ILogger Logger);

    private static async Task<IResult> ChangeAsync(string sub, bool suspend, Hands hands)
    {
        var (http, db, events, now, logger) = hands;
        var ct = http.RequestAborted;
        using var turn = await AccessSuspensions.LockAsync(sub, ct);
        if (await db.Users.FirstOrDefaultAsync(u => u.Sub == sub, ct) is not { } target) return Results.NotFound();
        if (suspend && target.Id == http.GetUserId()) return Results.BadRequest(new { error = ErrorSelf });
        var changed = suspend
            ? await AccessSuspensions.SuspendAsync(db, sub, AccessSuspensions.ByMunni, now, ct)
            : await AccessSuspensions.LiftAsync(db, sub, ct);
        // asked twice is done once: the first already owes it to the sign-in service
        if (changed)
        {
            await SignInStandings.OweAsync(db, sub, now, ct);
            await db.SaveChangesAsync(ct);
            if (suspend) events.EndFor(target.Id);
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("access: operator {Operator} {What} the remote access of {User}", http.GetUserId(), suspend ? "suspended" : "gave back", target.Id);
            }
        }
        return Results.Ok(new { suspended = suspend });
    }
}
