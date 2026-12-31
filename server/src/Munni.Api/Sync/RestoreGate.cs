using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Owed;

namespace Munni.Api.Sync;

/// <summary>Marks a route without a sign-in that acts on what a restore put back.</summary>
public sealed class WaitsForRestore
{
    public static readonly WaitsForRestore Mark = new();

    private WaitsForRestore()
    {
    }
}

// a database put back from a backup says who had access that night. Nobody is let in on that until what was taken away since
// is taken away again in munni's own rows; the other services may still be owed their part. Once open it stays open: a
// restore stops the API, so this process never meets another database
public sealed class RestoreGate(ILogger<RestoreGate> logger)
{
    public const string ErrorCode = "restore-settling";

    private const string RetryAfterSeconds = "30";

    // read, and yet not known: these say who may do what today. The rest are doors that open nothing by themselves
    // (invitations, notifications), and a connection nobody can vouch for is on hold
    private static readonly HashSet<string> NotInForce = new(StringComparer.Ordinal)
    {
        AccessKinds.Connections, AccessKinds.Notifications, AccessKinds.Invitations, AccessKinds.SplitInvitations, AccessKinds.Friendships, SignInKinds.Invitations,
    };

    private volatile bool _open;
    private int _said;

    public async ValueTask<bool> IsOpenAsync(AppDbContext db, CancellationToken ct)
    {
        if (_open) return true;
        ArgumentNullException.ThrowIfNull(db);
        if (await MissingAsync(db, ct) is not { } missing)
        {
            _open = true;
            return true;
        }
        if (missing.Length > 0 && Interlocked.Exchange(ref _said, 1) == 0)
        {
            logger.LogError("restore access: {Kinds} could not be read from the database from before the restore — nobody is let in until somebody has looked at it and written the mark restore-open:<id> (deploy/nas/README.md)", missing);
        }
        return false;
    }

    internal static Task RefuseAsync(HttpContext http) => Refusal.LaterAsync(http, ErrorCode, RetryAfterSeconds);

    /// <summary>Null when people may be let in; empty while a pass is still to come; else the kinds no pass can tell.</summary>
    private static async Task<string?> MissingAsync(AppDbContext db, CancellationToken ct)
    {
        var generation = await RestoreGenerations.CurrentAsync(db, ct);
        if (generation == RestoreGenerations.None) return null;
        string[] keys =
        [
            RestoreGenerations.OpenPrefix + generation, RestoreGenerations.BeforePrefix + generation, RestoreGenerations.CarriedPrefix + generation,
            RestoreGenerations.SignInsBeforePrefix + generation, RestoreGenerations.SignInsCarriedPrefix + generation,
        ];
        var rows = await db.AppSettings.AsNoTracking().Where(s => keys.Contains(s.Key)).ToDictionaryAsync(s => s.Key, s => s.Value, ct);
        if (rows.ContainsKey(keys[0])) return null;
        var unread = new List<string>();
        // both are read whatever the first says: each names the kinds it could not read
        var access = Read(rows, keys[1], keys[2], v => JsonSerializer.Deserialize<AccessCarried>(v)!.Unread, unread);
        var signIns = Read(rows, keys[3], keys[4], v => JsonSerializer.Deserialize<SignInsCarried>(v)!.Unread, unread);
        if (access && signIns && unread.Count == 0) return null;
        return await AnsweredSinceAsync(db, generation, ct) ? null : string.Join(", ", unread);
    }

    private static bool Read(Dictionary<string, string> rows, string named, string carried, Func<string, IReadOnlyList<string>> unreadOf, List<string> unread)
    {
        if (!rows.ContainsKey(named)) return true;
        if (!rows.TryGetValue(carried, out var said)) return false;
        unread.AddRange(unreadOf(said).Where(kind => !NotInForce.Contains(kind)));
        return true;
    }

    // a restore people have been working on since, under an API that let them in: shutting them out now would protect nothing.
    // While this gate is shut no device is stamped, and what the night holds was stamped before it
    private static async Task<bool> AnsweredSinceAsync(AppDbContext db, string generation, CancellationToken ct) =>
        RestoreAccessRule.MomentOf(generation) is { } at
        && await db.UserDevices.AsNoTracking().AnyAsync(d => d.RevokedAt == null && d.LastSeenAt > at, ct);
}

/// <summary>The answer after which an app keeps what it has and asks again by itself.</summary>
internal static class Refusal
{
    internal static Task LaterAsync(HttpContext http, string error, string retryAfterSeconds)
    {
        http.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        http.Response.Headers.RetryAfter = retryAfterSeconds;
        return http.Response.WriteAsJsonAsync(new { error });
    }
}

/// <summary>Asks the databases from before again, every minute, while nobody is let in for want of them.</summary>
public sealed class RestoreSettling(IServiceScopeFactory scopes, RestoreGate gate, TimeProvider time, DatabaseOutage outage, ILogger<RestoreSettling> logger)
    : RetryLoop(time, outage, logger, "restore-access")
{
    private readonly ILogger _logger = logger;

    public override async Task<int> RunOnceAsync(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var services = scope.ServiceProvider;
        var db = services.GetRequiredService<AppDbContext>();
        // where nothing is migrated at the start nothing was carried over then either
        if (await gate.IsOpenAsync(db, ct)) return 0;
        await RestoreAccessCarry.RunAsync(services, _logger, again: true, ct);
        await RestoreSignInCarry.RunAsync(services, _logger, again: true, ct);
        if (!await gate.IsOpenAsync(db, ct)) return 0;
        _logger.LogWarning("restore access: the databases from before the restore could be read after all: people are let in again");
        return 1;
    }
}

public static class RestoreGateSetup
{
    public static IServiceCollection AddRestoreGate(this IServiceCollection services)
    {
        services.AddSingleton<RestoreGate>();
        services.AddHostedService<RestoreSettling>();
        return services;
    }
}
