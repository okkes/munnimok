using System.Globalization;
using System.Net.Sockets;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Npgsql;

// one file for the API and the control plane, a type of its own in each: the API's tests load both assemblies
#if CONNECTOR_HOST
namespace Connector.Kit.Hosting.Data;
#else
namespace Munni.Api.Data;
#endif

/// <summary>
/// The one answer to "is the database out of reach for the moment", and this process's memory of how long it has been.
/// A miss is a warning line and nothing more: the round or the caller comes again. Only an outage that lasts is an
/// error, once, and the first answer after it ends it.
/// </summary>
public sealed class DatabaseOutage(string service, TimeProvider time, ILogger<DatabaseOutage> logger)
{
    /// <summary>The word a refused request carries, in the shape of the API's other outage answers.</summary>
    public const string ErrorCode = "database-unreachable";

    /// <summary>What a refused caller is asked to wait: the stalls seen last seconds.</summary>
    public const int RetryAfterSeconds = 5;

    // a deploy restarts a database in well under a minute; what lasts longer than this needs a person
    public static readonly TimeSpan ReportAfter = TimeSpan.FromMinutes(5);

    // two misses far apart with no round between them are no proof that it was away all the while
    public const int MissesBeforeReport = 3;

    // short ones that keep coming back never last long enough to be told, and are trouble all the same
    public static readonly TimeSpan RecurringWithin = TimeSpan.FromHours(1);
    public const int OutagesBeforeReport = 10;

    public const string Lookup = "lookup";
    public const string Connect = "connect";
    public const string Timeout = "timeout";
    public const string Lost = "lost";

    private readonly Lock _gate = new();
    private readonly Queue<DateTimeOffset> _starts = new();
    private DateTimeOffset _since;
    private DateTimeOffset _last;
    private int _misses;
    private bool _reported;

    /// <summary>
    /// How the database could not be reached; null when it could: a refused statement, a statement that ran past its
    /// time and a pool with no room left are faults of their own.
    /// </summary>
    public static string? KindOf(Exception? exception)
    {
        for (var ex = exception; ex is not null; ex = ex.InnerException)
        {
            if (ex is PostgresException answered) return IsGoingOrComing(answered.SqlState) ? Lost : null;
            if (ex is NpgsqlException driver) return KindOf(driver);
        }
        return null;
    }

    // a server that shuts down or starts up says so to whoever is connected (57P01-57P03, class 08)
    private static bool IsGoingOrComing(string sqlState) =>
        sqlState is PostgresErrorCodes.AdminShutdown or PostgresErrorCodes.CrashShutdown or PostgresErrorCodes.CannotConnectNow
        || sqlState.StartsWith("08", StringComparison.Ordinal);

    // Npgsql has no codes for these: the cause it wraps tells them apart, and its own words the two that are ours
    private static string? KindOf(NpgsqlException driver) => driver.InnerException switch
    {
        TimeoutException slow when slow.Message.StartsWith(SlowStatement, StringComparison.Ordinal) => null,
        TimeoutException when driver.Message.StartsWith(PoolExhausted, StringComparison.Ordinal) => null,
        TimeoutException => Timeout,
        SocketException { SocketErrorCode: SocketError.HostNotFound or SocketError.TryAgain or SocketError.NoData or SocketError.NoRecovery } => Lookup,
        SocketException { SocketErrorCode: SocketError.TimedOut } => Timeout,
        SocketException => Connect,
        IOException => Lost,
        _ => null,
    };

    private const string SlowStatement = "Timeout during reading attempt";
    private const string PoolExhausted = "The connection pool has been exhausted";

    /// <summary>True when <paramref name="exception"/> is the outage: it is told here and the caller has nothing to report.</summary>
    /// <param name="exception">what the work ended on</param>
    /// <param name="work">what was being done, one word per round or a route's pattern: never an id</param>
    public bool Note(Exception exception, string work)
    {
        if (KindOf(exception) is not { } kind) return false;

        lock (_gate)
        {
            var now = time.GetUtcNow();
            if (_misses == 0)
            {
                _since = now;
                NoteStart(exception, now);
            }
            _last = now;
            _misses++;
            // the trace once per outage: a loop that asks every two seconds would bury everything else under it
            logger.LogWarning(
                _misses == 1 ? exception : null,
                "database out of reach: at={At} service={Service} kind={Kind} work={Work} since={Since} misses={Misses}",
                Utc(now), service, kind, work, Utc(_since), _misses);

            if (_reported || _misses < MissesBeforeReport || now - _since < ReportAfter) return true;
            _reported = true;
            logger.LogError(
                exception,
                "the database has been out of reach since {Since}: {Misses} attempts failed, the last on {Kind} at {At} ({Service})",
                Utc(_since), _misses, kind, Utc(now), service);
        }
        return true;
    }

    private void NoteStart(Exception exception, DateTimeOffset now)
    {
        while (_starts.TryPeek(out var first) && now - first > RecurringWithin) _starts.Dequeue();
        _starts.Enqueue(now);
        if (_starts.Count < OutagesBeforeReport) return;
        logger.LogError(
            exception, "the database keeps going out of reach: {Outages} times since {Since}, now at {At} ({Service})",
            _starts.Count, Utc(_starts.Peek()), Utc(now), service);
        _starts.Clear();
    }

    /// <summary>The database answered: ends an outage and says how long it was; nothing when there was none.</summary>
    public void Answered()
    {
        if (Volatile.Read(ref _misses) == 0) return;
        lock (_gate)
        {
            if (_misses == 0) return;
            var now = time.GetUtcNow();
            // a warning too: a log kept at that level would otherwise show the start of an outage and never its end
            logger.LogWarning(
                "database answers again: at={At} service={Service} since={Since} last_miss={Last} away_seconds={Seconds} misses={Misses}",
                Utc(now), service, Utc(_since), Utc(_last), (long)(now - _since).TotalSeconds, _misses);
            _misses = 0;
            _reported = false;
        }
    }

    /// <summary>A request's work: its method and the route's pattern, so no id of a person's is written down.</summary>
    public static string WorkOf(HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        return $"{http.Request.Method}:{(http.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText ?? "-"}";
    }

    // laid beside the NAS's own record of what it was doing, so to the millisecond and always UTC
    private static string Utc(DateTimeOffset at) => at.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture);
}

public static class DatabaseOutageSetup
{
    /// <summary>One memory per process: whichever round or request notices, it is the same database that is away.</summary>
    public static IServiceCollection AddDatabaseOutage(this IServiceCollection services, string service)
    {
        services.TryAddSingleton(TimeProvider.System);
        return services.AddSingleton(sp => new DatabaseOutage(
            service, sp.GetRequiredService<TimeProvider>(), sp.GetRequiredService<ILogger<DatabaseOutage>>()));
    }
}
