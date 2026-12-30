using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Owed;

namespace Munni.Api.Sync;

/// <summary>What was found to do at the sign-in service after a restore: counts and kinds, never who.</summary>
public sealed record SignInsCarried(DateTimeOffset At, IReadOnlyDictionary<string, int> Owed, IReadOnlyList<string> Unread)
{
    public bool Whole => Unread.Count == 0;
}

// the sign-in service was put back to the night as well. Which roles, sign-ins and invitations lost their use since is read
// from the database the restore set aside, once per restore, and written down as steps the service is asked for when it is
// up: its own database is never written to from here
public sealed class RestoreSignInCarry(AppDbContext db, ISignInDatabases databases, TimeProvider time, ILogger logger)
{
    public const string NotCarried =
        "restore access: the sign-in service's database from before the restore could not be used — its roles, suspended sign-ins and invitations stand as the backup had them and must be looked at by hand; tried again at the next start";

    /// <summary>Every start: finishes what the newest restore still owes. Never stops the API from starting.</summary>
    public static Task<SignInsCarried?> RunAsync(IServiceProvider services, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(services);
        var db = services.GetRequiredService<AppDbContext>();
        return new RestoreSignInCarry(
            db, new PostgresSignIns(db.Database.GetConnectionString() ?? ""), services.GetRequiredService<TimeProvider>(), logger).RunOnceAsync(ct);
    }

    public async Task<SignInsCarried?> RunOnceAsync(CancellationToken ct)
    {
        try
        {
            return await CarryAsync(ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            db.ChangeTracker.Clear();
            logger.LogError(ex, NotCarried);
            return null;
        }
    }

    private async Task<SignInsCarried?> CarryAsync(CancellationToken ct)
    {
        var generation = await RestoreGenerations.CurrentAsync(db, ct);
        if (generation == RestoreGenerations.None) return null;
        var settings = await db.AppSettings.AsNoTracking()
            .Where(s => s.Key == RestoreGenerations.SignInsBeforePrefix + generation || s.Key == RestoreGenerations.SignInsCarriedPrefix + generation)
            .ToListAsync(ct);
        // no database is named where the sign-in service was not put back with munni's, or was made anew
        if (settings is not [{ } named] || !named.Key.StartsWith(RestoreGenerations.SignInsBeforePrefix, StringComparison.Ordinal)) return null;

        var before = await databases.ReadAsync(named.Value, ct);
        var now = await databases.ReadAsync(PostgresSignIns.Live, ct);
        if (RestoreSignInRule.SaysNothing(now, before)) throw new InvalidOperationException("the sign-in service's database from before holds no people");
        var plan = RestoreSignInRule.Plan(now, before, RestoreAccessRule.MomentOf(generation));

        foreach (var action in plan.Actions) await SignInEnds.OweAsync(db, action, time.GetUtcNow(), ct);
        var carried = new SignInsCarried(time.GetUtcNow(), plan.Actions.GroupBy(a => a.Kind).ToDictionary(g => g.Key, g => g.Count()), plan.Unread);
        // with the steps: a start that is cut short does all of it again or none
        db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.SignInsCarriedPrefix + generation, Value = JsonSerializer.Serialize(carried) });
        await db.SaveChangesAsync(ct);
        Report(carried);
        return carried;
    }

    private void Report(SignInsCarried carried)
    {
        if (logger.IsEnabled(LogLevel.Information))
        {
            foreach (var (kind, count) in carried.Owed) logger.LogInformation("restore access: {Kind}: {Count} taken away since the backup, the sign-in service is asked to take them away again", kind, count);
        }
        if (!carried.Whole) logger.LogError("restore access: could not be read from the sign-in service's databases and stands as the backup had it: {Kinds}", string.Join(", ", carried.Unread));
    }
}
