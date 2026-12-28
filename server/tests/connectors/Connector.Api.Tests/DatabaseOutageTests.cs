using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Hosting;
using Connector.Kit.Hosting.Challenges;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Endpoints;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Connector.Api.Tests;

internal static class TestOutage
{
    public static readonly Exception Refused = new NpgsqlException("Failed to connect to 192.0.2.1:5432", new SocketException((int)SocketError.ConnectionRefused));

    /// <summary>The driver's words for a statement that was sent and not answered within its time.</summary>
    public static readonly Exception Unanswered = new NpgsqlException("Exception while reading from stream", new TimeoutException("Timeout during reading attempt"));

    public static DatabaseOutage Quiet() => new("test", TimeProvider.System, NullLogger<DatabaseOutage>.Instance);

    /// <summary>A port that was free a moment ago: whoever connects is refused.</summary>
    public static int ClosedPort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    public static string Nowhere() => $"Host=127.0.0.1;Port={ClosedPort()};Username=u;Password=p;Database=d;Timeout=5;Pooling=false";
}

internal sealed class HandClock : TimeProvider
{
    public DateTimeOffset Now { get; set; } = new(2026, 1, 2, 3, 4, 5, 678, TimeSpan.Zero);

    public override DateTimeOffset GetUtcNow() => Now;
}

internal sealed class LevelLines<T> : ILogger<T>
{
    private readonly ConcurrentQueue<(LogLevel Level, string Text)> _lines = new();

    public IReadOnlyList<string> At(LogLevel level) => [.. _lines.Where(l => l.Level == level).Select(l => l.Text)];

    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
        _lines.Enqueue((logLevel, formatter(state, exception)));
}

public class DatabaseOutageTests
{
    // what the driver really throws, asked of it below; the words are Npgsql's. A theory's rows are the names: an
    // exception is no plain data, and the test explorer could not list the rows one by one
    private static readonly (string Name, Exception Fault, string Kind)[] AwayFaults =
    [
        ("a name that does not resolve", new NpgsqlException("Name does not resolve", new SocketException((int)SocketError.HostNotFound)), DatabaseOutage.Lookup),
        ("a lookup that says try again", new NpgsqlException("Resource temporarily unavailable", new SocketException((int)SocketError.TryAgain)), DatabaseOutage.Lookup),
        ("a refused connection", new NpgsqlException("Failed to connect to 192.0.2.1:5432", new SocketException((int)SocketError.ConnectionRefused)), DatabaseOutage.Connect),
        ("a connection that takes too long", new NpgsqlException("Failed to connect to 192.0.2.1:5432", new TimeoutException("Timeout during connection attempt")), DatabaseOutage.Timeout),
        ("an opening that takes too long", new NpgsqlException("The operation has timed out", new TimeoutException("The operation has timed out.")), DatabaseOutage.Timeout),
        ("a stream that ends", new NpgsqlException("Exception while reading from stream", new EndOfStreamException()), DatabaseOutage.Lost),
        ("a server shutting down", new PostgresException("terminating connection due to administrator command", "FATAL", "FATAL", "57P01"), DatabaseOutage.Lost),
        ("a server starting up", new PostgresException("the database system is starting up", "FATAL", "FATAL", "57P03"), DatabaseOutage.Lost),
        ("a refusal inside the retry wrapper", new InvalidOperationException("likely due to a transient failure", new NpgsqlException("x", new SocketException((int)SocketError.ConnectionRefused))), DatabaseOutage.Connect),
        ("a broken pipe inside a save", new DbUpdateException("save failed", new NpgsqlException("x", new IOException("broken pipe"))), DatabaseOutage.Lost),
    ];

    private static readonly (string Name, Exception Fault)[] OtherFaults =
    [
        ("an unknown column", new PostgresException("column does not exist", "ERROR", "ERROR", "42703")),
        ("a duplicate key inside a save", new DbUpdateException("save failed", new PostgresException("duplicate key", "ERROR", "ERROR", "23505"))),
        ("a deadlock", new PostgresException("deadlock detected", "ERROR", "ERROR", "40P01")),
        ("a statement out of time", new NpgsqlException("Exception while reading from stream", new TimeoutException("Timeout during reading attempt"))),
        ("a full pool", new NpgsqlException("The connection pool has been exhausted, either raise 'Max Pool Size'", new TimeoutException())),
        ("another service refusing", new HttpRequestException("another service", new SocketException((int)SocketError.ConnectionRefused))),
        ("another timeout", new TimeoutException("something else")),
        ("a fault of ours", new InvalidOperationException("a fault of ours")),
    ];

    public static TheoryData<string> Away => [.. AwayFaults.Select(f => f.Name)];

    public static TheoryData<string> NotAway => [.. OtherFaults.Select(f => f.Name)];

    [Theory]
    [MemberData(nameof(Away))]
    public void Each_way_of_being_out_of_reach_has_its_kind(string name)
    {
        var (_, fault, kind) = AwayFaults.Single(f => f.Name == name);
        Assert.Equal(kind, DatabaseOutage.KindOf(fault));
    }

    [Theory]
    [MemberData(nameof(NotAway))]
    public void A_database_that_answered_and_every_other_fault_are_not_it(string name) =>
        Assert.Null(DatabaseOutage.KindOf(OtherFaults.Single(f => f.Name == name).Fault));

    [Fact]
    public void A_statement_left_unanswered_is_the_outage_only_beside_a_server_that_says_nothing_else_either()
    {
        var clock = new HandClock();
        var told = new LevelLines<DatabaseOutage>();
        var asked = 0;
        var answers = true;
        var outage = new DatabaseOutage("connector-api", clock, told, () => { asked++; return answers; });

        // a slow statement on a server that answers stays the caller's to report, and a burst of them asks once
        Assert.False(outage.Note(TestOutage.Unanswered, "expiry-sweep"));
        Assert.False(outage.IsAway(new DbUpdateException("save failed", TestOutage.Unanswered)));
        Assert.Equal(1, asked);
        Assert.Empty(told.At(LogLevel.Warning));

        clock.Now += TimeSpan.FromSeconds(11);
        answers = false;
        Assert.True(outage.Note(TestOutage.Unanswered, "expiry-sweep"));
        Assert.Contains("service=connector-api kind=silent work=expiry-sweep", Assert.Single(told.At(LogLevel.Warning)));

        // while it goes on nobody is asked again, and a refusal never is a question
        clock.Now += TimeSpan.FromSeconds(11);
        Assert.True(outage.IsAway(TestOutage.Unanswered));
        Assert.True(outage.IsAway(TestOutage.Refused));
        Assert.Equal(2, asked);
        Assert.False(TestOutage.Quiet().Note(TestOutage.Unanswered, "expiry-sweep"));
        Assert.False(DatabaseOutage.IsUnanswered(TestOutage.Refused));
        Assert.False(DatabaseOutage.IsUnanswered(new PostgresException("column does not exist", "ERROR", "ERROR", "42703")));
    }

    /// <summary>Every scope finds the database gone, until it is told to stop doing so.</summary>
    private sealed class AwayScopes : IServiceScopeFactory
    {
        private readonly TaskCompletionSource _twice = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _asked;

        public Task AskedTwice => _twice.Task;

        public IServiceScope CreateScope()
        {
            if (Interlocked.Increment(ref _asked) >= 2) _twice.TrySetResult();
            throw new InvalidOperationException("likely due to a transient failure", TestOutage.Refused);
        }
    }

    [Fact]
    public async Task The_expiry_sweep_finds_it_away_quietly_and_comes_back()
    {
        var scopes = new AwayScopes();
        var options = Options.Create(new ConnectorOptions());
        options.Value.Timeouts.ExpirySweepSeconds = 1;
        var told = new LevelLines<DatabaseOutage>();
        var lines = new LevelLines<ExpiryService>();
        using var sweeps = new ExpiryService(
            scopes, null!, null!, null!, options, TimeProvider.System, new DatabaseOutage("connector-api", TimeProvider.System, told), lines);

        await sweeps.StartAsync(CancellationToken.None);
        await scopes.AskedTwice.WaitAsync(TimeSpan.FromSeconds(30));
        await sweeps.StopAsync(CancellationToken.None);

        Assert.Empty(lines.At(LogLevel.Error));
        Assert.Empty(told.At(LogLevel.Error));
        Assert.Contains("service=connector-api kind=connect work=expiry-sweep", told.At(LogLevel.Warning)[0]);
    }

    [Fact]
    public async Task An_agents_poll_is_told_later_in_the_envelope_and_nothing_is_reported()
    {
        var clock = new HandClock();
        var told = new LevelLines<DatabaseOutage>();
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddSingleton<TimeProvider>(clock).AddDatabaseOutage("connector-api").AddSingleton<ConnectorExceptionFilter>();
        builder.Services.AddSingleton<ILogger<DatabaseOutage>>(told);
        builder.Services.AddDbContext<ConnectorDbContext>(o => o.UseNpgsql(TestOutage.Nowhere()));
        await using var app = builder.Build();
        app.MapPost("/agent/v1/jobs/{jobId}/renew", async (string jobId, ConnectorDbContext db) => Results.Ok(await db.Jobs.AnyAsync(j => j.Id == jobId)))
            .AddEndpointFilter<ConnectorExceptionFilter>();
        await app.StartAsync();

        var answer = await app.GetTestClient().PostAsync("/agent/v1/jobs/job_1/renew", null);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, answer.StatusCode);
        Assert.Equal("5", Assert.Single(answer.Headers.GetValues("Retry-After")));
        var error = JsonDocument.Parse(await answer.Content.ReadAsStringAsync()).RootElement.GetProperty("error");
        Assert.Equal("provider_unavailable", error.GetProperty("code").GetString());
        Assert.True(error.GetProperty("retriable").GetBoolean());
        Assert.Equal(5, error.GetProperty("retry_after_seconds").GetInt32());
        Assert.Contains("work=POST:/agent/v1/jobs/{jobId}/renew", Assert.Single(told.At(LogLevel.Warning)));
        Assert.Empty(told.At(LogLevel.Error));
    }
}
