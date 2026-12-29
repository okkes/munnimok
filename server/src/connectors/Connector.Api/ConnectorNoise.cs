using Connector.Kit.Hosting.Data;
using Sentry;

namespace Connector.Api;

public static class ConnectorNoise
{
    public const string UnreachableFingerprint = "database-unreachable";

    public static SentryEvent? Quiet(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        if (IsConnectionLogLine(sentryEvent) || IsOutageEcho(sentryEvent)) return null;
        sentryEvent.SetTag("role", "control-plane");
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

    // the database did not answer (restart, deploy, overloaded host): sweeps, pump and requests each worded it differently and
    // opened their own issue; one fingerprint makes the count the outage's size. A refused statement (PostgresException) or a
    // timed-out query (a slow query is its own fault) is not this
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

    // EF writes an error line of its own for every query and save an outage cut short; the outage itself is told once, when
    // it lasts (DatabaseOutage)
    public static bool IsOutageEcho(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        return sentryEvent.Logger?.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) == true
            && DatabaseOutage.KindOf(sentryEvent.Exception) is not null;
    }

    /// <summary>EF's own "An error occurred using the connection" line: the exception it announces reports by itself.</summary>
    public static bool IsConnectionLogLine(SentryEvent sentryEvent)
    {
        ArgumentNullException.ThrowIfNull(sentryEvent);
        return sentryEvent.Logger?.StartsWith("Microsoft.EntityFrameworkCore.Database.Connection", StringComparison.Ordinal) == true;
    }
}
