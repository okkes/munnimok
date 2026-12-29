using Microsoft.Extensions.Configuration;
using Munni.Api;
using Sentry;
using Sentry.Protocol;

namespace Munni.Api.Tests;

public class SentryNoiseTests
{
    private static SentryEvent LogEvent(string logger, string message)
    {
        return new SentryEvent
        {
            Logger = logger,
            Message = new SentryMessage { Formatted = message },
        };
    }

    [Fact]
    public void MutesHandledInsertRaceCommandLogs()
    {
        var ev = LogEvent(
            "Microsoft.EntityFrameworkCore.Database.Command",
            "Failed executing DbCommand (771ms) [Parameters=[...]]\nINSERT INTO \"UserDevices\" (\"Id\", \"UserId\") VALUES (@p0, @p1);");
        Assert.True(SentryNoise.IsHandledRace(ev));

        var attach = LogEvent(
            "Microsoft.EntityFrameworkCore.Database.Command",
            "Failed executing DbCommand (238ms)\nINSERT INTO \"SpaceAccountLinks\" (\"Id\") VALUES (@p0);");
        Assert.True(SentryNoise.IsHandledRace(attach));
    }

    [Fact]
    public void MutesThePushesRetriedInsertRaceLogLineButNotItsSpentRetriesException()
    {
        // GlitchTip 10 (2026-10-05): a push racing another device's push on the same new row retries — the failed attempt's log line is noise
        var rows = LogEvent(
            "Microsoft.EntityFrameworkCore.Database.Command",
            "Failed executing DbCommand (674ms) [Parameters=[@p0='?']]\nINSERT INTO \"EntityRows\" (\"SpaceId\", \"Entity\", \"EntityId\") VALUES (@p0, @p1, @p2);");
        Assert.True(SentryNoise.IsHandledRace(rows));
        var ops = LogEvent(
            "Microsoft.EntityFrameworkCore.Database.Command",
            "Failed executing DbCommand (12ms)\nINSERT INTO \"SyncOps\" (\"SpaceId\", \"Seq\") VALUES (@p0, @p1);");
        Assert.True(SentryNoise.IsHandledRace(ops));
        // the exception the push throws once its retries are spent still reports: only the Users/UserDevices/links races are swallowed for good
        var spent = new SentryEvent();
        spent.SentryExceptions = new[]
        {
            new SentryException { Type = "Npgsql.PostgresException", Value = "23505: duplicate key value violates unique constraint \"PK_EntityRows\"" },
        };
        Assert.False(SentryNoise.IsHandledRace(spent));
    }

    private static SentryEvent SaveFailed(string? constraint)
    {
        var ev = LogEvent(
            "Microsoft.EntityFrameworkCore.Update",
            "An error occurred while saving the entity changes. See the inner exception for details.");
        if (constraint is not null)
        {
            ev.SentryExceptions = new[]
            {
                new SentryException { Type = "Microsoft.EntityFrameworkCore.DbUpdateException", Value = "An error occurred while saving the entity changes." },
                new SentryException { Type = "Npgsql.PostgresException", Value = $"23505: duplicate key value violates unique constraint \"{constraint}\"" },
            };
        }
        return ev;
    }

    [Fact]
    public void DropsEfsLineForAQueryAnOutageCutShortAndKeepsTheOutagesOwnReport()
    {
        SentryEvent By(string logger, Exception ex) => new(ex) { Logger = logger };
        Assert.Null(SentryNoise.Quiet(By("Microsoft.EntityFrameworkCore.Query", TestOutage.Refused)));
        Assert.NotNull(SentryNoise.Quiet(By("Munni.Api.Data.DatabaseOutage", TestOutage.Refused)));
        Assert.NotNull(SentryNoise.Quiet(By("Microsoft.EntityFrameworkCore.Query", new InvalidOperationException("a wrong query"))));
    }

    [Fact]
    public void MutesTheSaveChangesLogLineOnlyForAHandledDuplicateKey()
    {
        Assert.True(SentryNoise.IsHandledRace(SaveFailed("PK_UserDevices")));
        Assert.True(SentryNoise.IsHandledRace(SaveFailed("PK_FeedSpaces")));
        Assert.True(SentryNoise.IsHandledRace(SaveFailed("PK_EntityRows")));
        Assert.False(SentryNoise.IsHandledRace(SaveFailed("IX_Receipts_Something")));
        Assert.False(SentryNoise.IsHandledRace(SaveFailed(null)));

        var deadlock = SaveFailed(null);
        deadlock.SentryExceptions = new[]
        {
            new SentryException { Type = "Npgsql.PostgresException", Value = "40P01: deadlock detected on \"UserDevices\"" },
        };
        Assert.False(SentryNoise.IsHandledRace(deadlock));
    }

    [Fact]
    public void KeepsEveryOtherDatabaseFailure()
    {
        var other = LogEvent(
            "Microsoft.EntityFrameworkCore.Database.Command",
            "Failed executing DbCommand (100ms)\nINSERT INTO \"Transactions\" (\"Id\") VALUES (@p0);");
        Assert.False(SentryNoise.IsHandledRace(other));

        var timeout = LogEvent(
            "Microsoft.EntityFrameworkCore.Database.Command",
            "Failed executing DbCommand (30000ms)\nSELECT * FROM \"Spaces\";");
        Assert.False(SentryNoise.IsHandledRace(timeout));

        var app = LogEvent("Munni.Api.Banking", "INSERT INTO \"UserDevices\" mentioned in text");
        Assert.False(SentryNoise.IsHandledRace(app));
    }

    [Fact]
    public void MutesTheCaughtUniqueViolationExceptionChain()
    {
        var ev = new SentryEvent();
        ev.SentryExceptions = new[]
        {
            new SentryException
            {
                Type = "Npgsql.PostgresException",
                Value = "23505: duplicate key value violates unique constraint \"IX_SpaceAccountLinks_SpaceId_FeedSpaceId_AccountId\"",
            },
        };
        Assert.True(SentryNoise.IsHandledRace(ev));

        var unrelated = new SentryEvent();
        unrelated.SentryExceptions = new[]
        {
            new SentryException { Type = "Npgsql.PostgresException", Value = "23505: duplicate key value violates unique constraint \"IX_Receipts_Something\"" },
        };
        Assert.False(SentryNoise.IsHandledRace(unrelated));
    }

    private static SentryEvent Thrown(params (string Type, string Value)[] chain)
    {
        var ev = new SentryEvent();
        ev.SentryExceptions = chain.Select(c => new SentryException { Type = c.Type, Value = c.Value }).ToArray();
        return ev;
    }

    [Fact]
    public void ADatabaseThatDidNotAnswerIsOneIssueWhoeverNoticed()
    {
        // the schedule's cycle and a request of the same minutes: different words, one outage
        var cycle = Thrown(
            ("System.Net.Sockets.SocketException", "Name does not resolve"),
            ("Npgsql.NpgsqlException", "Name does not resolve"),
            ("System.InvalidOperationException", "An exception has been raised that is likely due to a transient failure."));
        var request = Thrown(
            ("System.TimeoutException", "Timeout during connection attempt"),
            ("Npgsql.NpgsqlException", "Failed to connect to 172.31.0.9:5432"));

        Assert.Equal([SentryNoise.UnreachableFingerprint], SentryNoise.Quiet(cycle)!.Fingerprint);
        Assert.Equal([SentryNoise.UnreachableFingerprint], SentryNoise.Quiet(request)!.Fingerprint);
    }

    [Fact]
    public void EfsOwnConnectionLineNeverReportsBesideItsException()
    {
        var line = LogEvent(
            "Microsoft.EntityFrameworkCore.Database.Connection",
            "An error occurred using the connection to database 'munni' on server 'tcp://postgres:5432'.");
        Assert.Null(SentryNoise.Quiet(line));
    }

    [Fact]
    public void AStatementTheServerRefusedKeepsItsOwnIssue()
    {
        var refused = Thrown(("Npgsql.PostgresException", "42703: column \"Nope\" does not exist"));
        Assert.Empty(SentryNoise.Quiet(refused)!.Fingerprint);

        var slow = Thrown(
            ("System.TimeoutException", "Timeout during reading attempt"),
            ("Npgsql.NpgsqlException", "Exception while reading from stream"),
            ("System.InvalidOperationException", "An exception has been raised that is likely due to a transient failure."));
        // past its time is neither refused nor an outage: the spell is one issue of its own
        Assert.Equal([SentryNoise.SlowFingerprint], SentryNoise.Quiet(slow)!.Fingerprint);
        var elsewhere = Thrown(
            ("System.TimeoutException", "Timeout during reading attempt"),
            ("Microsoft.EntityFrameworkCore.DbUpdateException", "An error occurred while saving the entity changes."));
        Assert.Equal(SentryNoise.Quiet(slow)!.Fingerprint, SentryNoise.Quiet(elsewhere)!.Fingerprint);

        var race = LogEvent("Microsoft.EntityFrameworkCore.Database.Command", "Failed executing DbCommand (5ms)\nINSERT INTO \"UserDevices\" (\"Id\") VALUES (@p0);");
        Assert.Null(SentryNoise.Quiet(race));
    }

    [Fact]
    public void AStatementThatFailedIsOneIssueHoweverLongEachAttemptTook()
    {
        const string Logger = "Microsoft.EntityFrameworkCore.Database.Command";
        var first = LogEvent(Logger, "Failed executing DbCommand (31,096ms) [Parameters=[@p1='?', @p0='?' (DbType = DateTime)], CommandType='Text', CommandTimeout='30']\nUPDATE \"Budgets\" SET \"Seen\" = @p0\nWHERE \"Id\" = @p1;");
        var second = LogEvent(Logger, "Failed executing DbCommand (31,457ms) [Parameters=[@p1='?', @p0='?' (DbType = DateTime)], CommandType='Text', CommandTimeout='30']\nUPDATE \"Budgets\" SET \"Seen\" = @p0\nWHERE \"Id\" = @p1;");
        var other = LogEvent(Logger, "Failed executing DbCommand (100ms) [Parameters=[]]\nSELECT * FROM \"Spaces\";");

        Assert.Equal([SentryNoise.StatementFingerprint, "UPDATE \"Budgets\" SET \"Seen\" = @p0"], SentryNoise.Quiet(first)!.Fingerprint);
        Assert.Equal(SentryNoise.Quiet(first)!.Fingerprint, SentryNoise.Quiet(second)!.Fingerprint);
        Assert.Equal([SentryNoise.StatementFingerprint, "SELECT * FROM \"Spaces\";"], SentryNoise.Quiet(other)!.Fingerprint);
        // a statement that ran fine, or another logger's words, is grouped as before
        Assert.Empty(SentryNoise.Quiet(LogEvent(Logger, "Executed DbCommand (3ms)\nSELECT 1;"))!.Fingerprint);
        Assert.Empty(SentryNoise.Quiet(LogEvent("Munni.Api.Banking", "Failed executing DbCommand (3ms)\nSELECT 1;"))!.Fingerprint);
    }

    [Theory]
    [InlineData(null, 0.2)]
    [InlineData("", 0.2)]
    [InlineData("0.5", 0.5)]
    [InlineData("0,5", 0.2)]
    [InlineData("1", 1.0)]
    [InlineData("0", 0.0)]
    [InlineData("7", 0.2)]
    [InlineData("-1", 0.2)]
    [InlineData("all", 0.2)]
    public void ReadsTheTracesSampleRateInvariantlyWithinTheShare(string? configured, double expected)
    {
        Assert.Equal(expected, SentryNoise.TracesSampleRate(configured));
    }

    [Fact]
    public void HeartbeatsAreNeverATransaction()
    {
        Assert.True(SentryNoise.IsHeartbeat("GET /health"));
        Assert.True(SentryNoise.IsHeartbeat("GET /v1/health"));
        Assert.True(SentryNoise.IsHeartbeat("GET /sync/events"));
        Assert.True(SentryNoise.IsHeartbeat("GET /connectors/{provider}/login/{sessionId}/challenges/{challengeId}/live/stream"));
        Assert.True(SentryNoise.IsHeartbeat("POST /v1/agents/{agentId}/heartbeat"));
        Assert.False(SentryNoise.IsHeartbeat("POST /sync/{spaceId}/push"));
        Assert.False(SentryNoise.IsHeartbeat("POST /connectors/{provider}/login/{sessionId}/challenges/{challengeId}/live/input"));
        Assert.False(SentryNoise.IsHeartbeat(null));
    }

    [Fact]
    public void SamplesAtTheRateExceptHeartbeatsAndKeepsTheWebAppsDecision()
    {
        Assert.Equal(0.2, SentryNoise.SampleTrace(new TransactionContext("POST /sync/{spaceId}/push", "http.server"), 0.2));
        Assert.Equal(0, SentryNoise.SampleTrace(new TransactionContext("GET /health", "http.server"), 0.2));
        Assert.Equal(0, SentryNoise.SampleTrace(new TransactionContext("GET /sync/events", "http.server"), 0.2));
        // the live view's stream is open for a whole login: never a transaction, even under a sampled web trace
        Assert.Equal(0, SentryNoise.SampleTrace(new TransactionContext(
            "GET /connectors/{provider}/login/{sessionId}/challenges/{challengeId}/live/stream", "http.server", isParentSampled: true), 0.2));
        // the sync push of a traced Confirm shows end to end; an unsampled web trace stays unsampled here too
        Assert.Equal(1, SentryNoise.SampleTrace(new TransactionContext("POST /sync/{spaceId}/push", "http.server", isParentSampled: true), 0.2));
        Assert.Equal(0, SentryNoise.SampleTrace(new TransactionContext("POST /sync/{spaceId}/push", "http.server", isParentSampled: false), 0.2));
        Assert.Equal(0, SentryNoise.SampleTrace(new TransactionContext("POST /sync/{spaceId}/push", "http.server", isParentSampled: true), 0));
    }

    [Fact]
    public void Configure_keeps_the_sdk_off_without_a_dsn_and_sends_trace_headers_only_to_the_relay()
    {
        var off = new Sentry.AspNetCore.SentryAspNetCoreOptions();
        SentryNoise.Configure(off, new ConfigurationBuilder().Build());
        Assert.Equal(string.Empty, off.Dsn);
        Assert.Empty(off.TracePropagationTargets);
        Assert.False(off.CaptureFailedRequests);
        Assert.False(off.SendDefaultPii);

        var on = new Sentry.AspNetCore.SentryAspNetCoreOptions();
        SentryNoise.Configure(on, new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Sentry:Dsn"] = "https://k@glitchtip.example/1", ["Connectors:BaseUrl"] = "http://connector:8080" })
            .Build());
        Assert.Equal("https://k@glitchtip.example/1", on.Dsn);
        Assert.Equal("http://connector:8080", Assert.Single(on.TracePropagationTargets).ToString());
    }
}
