using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Hosting;
using Connector.Kit.Hosting.Challenges;
using Connector.Kit.Hosting.Data;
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
    // what the driver really throws, asked of it below; the words are Npgsql's
    public static TheoryData<Exception, string> Away => new()
    {
        { new NpgsqlException("Name does not resolve", new SocketException((int)SocketError.HostNotFound)), DatabaseOutage.Lookup },
        { new NpgsqlException("Resource temporarily unavailable", new SocketException((int)SocketError.TryAgain)), DatabaseOutage.Lookup },
        { new NpgsqlException("Failed to connect to 192.0.2.1:5432", new SocketException((int)SocketError.ConnectionRefused)), DatabaseOutage.Connect },
        { new NpgsqlException("Failed to connect to 192.0.2.1:5432", new TimeoutException("Timeout during connection attempt")), DatabaseOutage.Timeout },
        { new NpgsqlException("The operation has timed out", new TimeoutException("The operation has timed out.")), DatabaseOutage.Timeout },
        { new NpgsqlException("Exception while reading from stream", new EndOfStreamException()), DatabaseOutage.Lost },
        { new PostgresException("terminating connection due to administrator command", "FATAL", "FATAL", "57P01"), DatabaseOutage.Lost },
        { new PostgresException("the database system is starting up", "FATAL", "FATAL", "57P03"), DatabaseOutage.Lost },
        { new InvalidOperationException("likely due to a transient failure", new NpgsqlException("x", new SocketException((int)SocketError.ConnectionRefused))), DatabaseOutage.Connect },
        { new DbUpdateException("save failed", new NpgsqlException("x", new IOException("broken pipe"))), DatabaseOutage.Lost },
    };

    public static TheoryData<Exception> NotAway =>
    [
        new PostgresException("column does not exist", "ERROR", "ERROR", "42703"),
        new DbUpdateException("save failed", new PostgresException("duplicate key", "ERROR", "ERROR", "23505")),
        new PostgresException("deadlock detected", "ERROR", "ERROR", "40P01"),
        new NpgsqlException("Exception while reading from stream", new TimeoutException("Timeout during reading attempt")),
        new NpgsqlException("The connection pool has been exhausted, either raise 'Max Pool Size'", new TimeoutException()),
        new HttpRequestException("another service", new SocketException((int)SocketError.ConnectionRefused)),
        new TimeoutException("something else"),
        new InvalidOperationException("a fault of ours"),
    ];

    [Theory]
    [MemberData(nameof(Away))]
    public void Each_way_of_being_out_of_reach_has_its_kind(Exception ex, string kind) => Assert.Equal(kind, DatabaseOutage.KindOf(ex));

    [Theory]
    [MemberData(nameof(NotAway))]
    public void A_database_that_answered_and_every_other_fault_are_not_it(Exception ex) => Assert.Null(DatabaseOutage.KindOf(ex));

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
}
