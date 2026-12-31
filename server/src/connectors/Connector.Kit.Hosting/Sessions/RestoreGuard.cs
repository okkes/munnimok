using Connector.Kit.Errors;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Jobs;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Connector.Kit.Hosting.Sessions;

/// this database was put back from a backup, so its connections stand as they did that night, those removed since included.
/// Only munni's server knows which still stand: until it releases the restore nothing is run or queued for a session from
/// before it. A sign-in made after it is nobody's from that night and goes on as ever.
/// The jobs of the night end for good: the service that was running went on with each of them after the backup was made, and
/// the sign-in they carry has been spent since
public sealed class RestoreGuard(ConnectorDbContext db, ConnectorSignals signals, TimeProvider time, ILogger<RestoreGuard> logger)
{
    private const string OfTheNight = "it came back with a backup; the run it belongs to went on after that backup was made";

    /// <summary>The newest restore munni's server has not released yet; it covers every older one.</summary>
    public Task<RestoreRow?> OpenAsync(CancellationToken ct) =>
        db.Restores.AsNoTracking().Where(r => r.ReleasedAt == null)
            .OrderByDescending(r => r.MarkedAt).ThenByDescending(r => r.Id)
            .FirstOrDefaultAsync(ct);

    public Task<bool> HoldsAsync(string sessionId, CancellationToken ct) => HeldIn(db).AnyAsync(s => s.Id == sessionId, ct);

    public async Task RequireReleasedAsync(string sessionId, CancellationToken ct)
    {
        if (await HoldsAsync(sessionId, ct))
        {
            throw new ConnectorException(ErrorCode.WorkHeld, "this database was put back; munni's server has not said yet which connections stand");
        }
    }

    internal static IQueryable<SessionRow> HeldIn(ConnectorDbContext db) =>
        db.Sessions.Where(s => db.Restores.Any(r => r.ReleasedAt == null && s.CreatedAt <= r.MarkedAt));

    /// <summary>At every start, before anything can run.</summary>
    public async Task EndJobsOfTheNightAsync(CancellationToken ct)
    {
        if (await OpenAsync(ct) is not { } restore) return;
        var ended = await RunEnds.EndAsync(
            db, signals,
            // a sign-out queued since is of a connection that ended since, and goes on
            token => RunEnds.Open(db.Jobs.AsNoTracking().Where(j => j.CreatedAt <= restore.MarkedAt
                || (j.Kind != JobKind.Logout && HeldIn(db).Any(s => s.Id == j.SessionId)))).ToListAsync(token),
            new ConnectorException(ErrorCode.WorkHeld, OfTheNight), time.GetUtcNow(), ct);
        logger.LogWarning(
            "this database was put back ({Restore}): {Ended} job(s) of that night ended, and nothing runs for its connections until munni's server has said which still stand",
            restore.Id, ended);
    }

    /// <summary>For a database put back without the procedure that marks it: munni's server found out and says so.</summary>
    public async Task MarkAsync(string id, CancellationToken ct)
    {
        if (await db.Restores.AnyAsync(r => r.Id == id, ct)) return;
        db.Restores.Add(new RestoreRow { Id = id, MarkedAt = time.GetUtcNow() });
        await db.SaveChangesAsync(ct);
        await EndJobsOfTheNightAsync(ct);
    }

    /// <returns>false when no such restore is known here</returns>
    public async Task<bool> ReleaseAsync(string id, CancellationToken ct)
    {
        if (await db.Restores.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, ct) is not { } restore) return false;
        var now = time.GetUtcNow();
        // one put back later than the caller knows of stays closed
        var released = await db.Restores
            .Where(r => r.ReleasedAt == null && r.MarkedAt <= restore.MarkedAt)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.ReleasedAt, now), ct);
        if (released > 0) logger.LogInformation("the restore {Restore} is released: connections are served again", restore.Id);
        return true;
    }
}
