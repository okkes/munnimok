using System.Globalization;
using Munni.Api.Data;
using Npgsql;
using Sentry;
using Sentry.AspNetCore;

namespace Munni.Api;

// mutes the events of DELIBERATE insert races: parallel first requests provision one row, the unique index picks a winner,
// yet EF logs the loser at Error; only the exact raced tables are muted, every other database failure keeps reporting
public static class SentryNoise
{
    private static readonly string[] RacedTables = ["\"Users\"", "\"UserDevices\"", "\"SpaceAccountLinks\"", "\"FeedSpaces\""];

    public static void Configure(SentryAspNetCoreOptions options, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(configuration);
        // explicit empty string = SDK disabled (unset would throw at boot)
        options.Dsn = configuration["Sentry:Dsn"] ?? string.Empty;
        options.SendDefaultPii = false;
        // performance tracing (docs/observability.md): health probes and the SSE stream never count,
        // and a trace the web app started keeps its decision
        var tracesSampleRate = TracesSampleRate(configuration["Sentry:TracesSampleRate"]);
        options.TracesSampler = context => SampleTrace(context.TransactionContext, tracesSampleRate);
        // trace headers travel only to the connector control plane, never to a third party
        options.TracePropagationTargets.Clear();
        if (configuration["Connectors:BaseUrl"] is { Length: > 0 } relay) options.TracePropagationTargets.Add(relay);
        // deliberate insert races are handled, not incidents (GlitchTip 66–74); a database that did not answer is one incident
        options.SetBeforeSend((sentryEvent, _) => Quiet(sentryEvent));
        // upstream 5xx are retried by the fetch loop; real failures still surface as exceptions and LogError
        options.CaptureFailedRequests = false;
    }

    // the sync push retries a unique violation on these up to 3 times; only the LOG line of a retried attempt is muted
    // the exception thrown once the retries are spent still reports
    private static readonly string[] RetriedTables = ["\"EntityRows\"", "\"SyncOps\""];

    public static bool IsHandledRace(SentryEvent sentryEvent)
    {
        if (IsUniqueViolationOn(sentryEvent, RacedTables)) return true;

        if (sentryEvent.Logger?.StartsWith("Microsoft.EntityFrameworkCore") == true)
        {
            var text = sentryEvent.Message?.Formatted ?? sentryEvent.Message?.Message ?? string.Empty;
            if (text.Contains("INSERT INTO") && RacedTables.Concat(RetriedTables).Any(text.Contains)) return true;
            // the save-failed line names no table: only its attached duplicate key on a retried table marks it as a
            // handled attempt, any other save failure reports
            if (sentryEvent.Logger.StartsWith("Microsoft.EntityFrameworkCore.Update") &&
                text.Contains("An error occurred while saving the entity changes") &&
                IsUniqueViolationOn(sentryEvent, RetriedTables))
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsUniqueViolationOn(SentryEvent sentryEvent, string[] tables) =>
        (sentryEvent.SentryExceptions ?? []).Any(ex =>
            ex.Type?.Contains("PostgresException") == true &&
            ex.Value?.Contains(PostgresErrorCodes.UniqueViolation) == true &&
            tables.Any(t => ex.Value.Contains(t.Trim('"'))));

    public static SentryEvent? Quiet(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        if (IsHandledRace(sentryEvent) || IsConnectionLogLine(sentryEvent) || IsOutageEcho(sentryEvent)) return null;
        if (IsDatabaseUnreachable(sentryEvent)) sentryEvent.SetFingerprint(UnreachableFingerprint);
        else if (IsSlowStatement(sentryEvent)) sentryEvent.SetFingerprint(SlowFingerprint);
        else if (FailedStatement(sentryEvent) is { } statement) sentryEvent.SetFingerprint(StatementFingerprint, statement);
        return sentryEvent;
    }

    public const string SlowFingerprint = "database-slow";

    // a statement that ran past its time throws wherever it was awaited, and every request worded an issue of its own: a
    // slow spell of the database read as a dozen faults. One issue counts the spell, apart from an outage; which query it
    // was is told by that statement's own line (FailedStatement)
    public static bool IsSlowStatement(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        return sentryEvent.SentryExceptions?.Any(ex => ex.Value?.Contains(SlowStatement, StringComparison.Ordinal) == true) == true;
    }

    public const string StatementFingerprint = "statement-failed";

    // EF's line for a failed statement opens with the time the attempt took, so every failure was an issue of its own:
    // under the statement's first line one query's failures are one issue whose count says how often
    public static string? FailedStatement(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        if (sentryEvent.Logger?.StartsWith("Microsoft.EntityFrameworkCore.Database.Command", StringComparison.Ordinal) != true) return null;
        var lines = (sentryEvent.Message?.Formatted ?? sentryEvent.Message?.Message ?? string.Empty).Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        return lines.Length > 1 && lines[0].StartsWith("Failed executing DbCommand", StringComparison.Ordinal) ? lines[1] : null;
    }

    internal const string UnreachableFingerprint = "database-unreachable";

    // the database did not answer (restart, deploy): under one fingerprint the outage's many wordings are one issue
    // whose count is its size; a refused statement (PostgresException) or one that ran past its time is not this
    public static bool IsDatabaseUnreachable(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        var chain = sentryEvent.SentryExceptions?.ToList() ?? [];
        if (chain.Exists(ex => ex.Value?.Contains(SlowStatement, StringComparison.Ordinal) == true)) return false;
        return chain.Exists(ex =>
            ex.Type == "Npgsql.NpgsqlException" ||
            ex.Value?.Contains("likely due to a transient failure", StringComparison.Ordinal) == true);
    }

    /// <summary>Npgsql's words for a statement that was sent and did not come back within its command timeout.</summary>
    private const string SlowStatement = "Timeout during reading attempt";

    /// <summary>EF's own "An error occurred using the connection" line: the exception it announces reports by itself.</summary>
    public static bool IsConnectionLogLine(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        return sentryEvent.Logger?.StartsWith("Microsoft.EntityFrameworkCore.Database.Connection", StringComparison.Ordinal) == true;
    }

    // EF writes an error line of its own for every query and save an outage cut short; the outage itself is told once, when
    // it lasts (DatabaseOutage)
    public static bool IsOutageEcho(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        return sentryEvent.Logger?.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) == true
            && DatabaseOutage.KindOf(sentryEvent.Exception) is not null;
    }

    // the share of requests that become transactions, 0..1; unset or unreadable is the default 0.2, 0 means errors only
    public static double TracesSampleRate(string? configured, double fallback = 0.2) =>
        double.TryParse(configured, NumberStyles.Float, CultureInfo.InvariantCulture, out var rate) && rate is >= 0 and <= 1
            ? rate
            : fallback;

    // never a transaction: health probes, SSE streams (they would read as the slowest request) and agent heartbeats
    private static readonly string[] HeartbeatPaths = ["/health", "/sync/events", "/live/stream", "/heartbeat"];

    public static bool IsHeartbeat(string? transactionName) =>
        transactionName is not null && HeartbeatPaths.Any(p => transactionName.Contains(p, StringComparison.OrdinalIgnoreCase));

    // heartbeats never; a trace the web app started keeps its decision (a slow Confirm shows its sync push end to end)
    public static double SampleTrace(ITransactionContext context, double rate)
    {
        if (rate <= 0 || IsHeartbeat(context.Name)) return 0;
        if (context.IsParentSampled is { } parentSampled) return parentSampled ? 1 : 0;
        return rate;
    }
}
