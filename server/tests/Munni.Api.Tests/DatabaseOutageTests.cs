using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Auth;
using Munni.Api.Data;
using Npgsql;

namespace Munni.Api.Tests;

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

    /// <summary>A context whose every question is refused at the door, by the real driver.</summary>
    public static IServiceCollection AddAwayDatabase(this IServiceCollection services) =>
        services.AddDbContext<AppDbContext>(o => o.UseNpgsql(Nowhere()));
}

internal sealed class OutageClock : TimeProvider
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

    [Fact]
    public async Task The_driver_itself_is_read_right()
    {
        await using var services = new ServiceCollection().AddAwayDatabase().BuildServiceProvider();
        var db = services.GetRequiredService<AppDbContext>();
        db.Spaces.Add(new Space { Id = "space_x" });

        Assert.Equal(DatabaseOutage.Connect, DatabaseOutage.KindOf(await Record.ExceptionAsync(() => db.Users.CountAsync())));
        Assert.Equal(DatabaseOutage.Connect, DatabaseOutage.KindOf(await Record.ExceptionAsync(() => db.SaveChangesAsync())));
    }

    private readonly OutageClock _clock = new();
    private readonly LevelLines<DatabaseOutage> _log = new();

    private DatabaseOutage Outage() => new("munni-api", _clock, _log);

    [Fact]
    public void A_miss_is_one_warning_in_a_fixed_form_and_the_first_answer_says_how_long_it_was()
    {
        var outage = Outage();
        Assert.True(outage.Note(TestOutage.Refused, "device-grants"));
        _clock.Now += TimeSpan.FromSeconds(12);
        outage.Answered();
        outage.Answered();

        Assert.Equal(
            [
                "database out of reach: at=2026-01-02T03:04:05.678Z service=munni-api kind=connect work=device-grants since=2026-01-02T03:04:05.678Z misses=1",
                "database answers again: at=2026-01-02T03:04:17.678Z service=munni-api since=2026-01-02T03:04:05.678Z last_miss=2026-01-02T03:04:05.678Z away_seconds=12 misses=1",
            ],
            _log.At(LogLevel.Warning));
        Assert.Empty(_log.At(LogLevel.Error));
    }

    [Fact]
    public void Another_fault_is_left_to_the_caller()
    {
        Assert.False(Outage().Note(new InvalidOperationException("ours"), "device-grants"));
        Assert.Empty(_log.At(LogLevel.Warning));
    }

    [Fact]
    public void An_outage_that_lasts_is_one_error_and_the_next_one_is_told_again()
    {
        var outage = Outage();
        void AwayFor(int minutes)
        {
            for (var minute = 0; minute <= minutes; minute++)
            {
                outage.Note(TestOutage.Refused, "account-erasure");
                _clock.Now += TimeSpan.FromMinutes(1);
            }
        }

        AwayFor(4);
        Assert.Empty(_log.At(LogLevel.Error));
        AwayFor(10);
        var told = Assert.Single(_log.At(LogLevel.Error));
        Assert.Equal("the database has been out of reach since 2026-01-02T03:04:05.678Z: 6 attempts failed, the last on connect at 2026-01-02T03:09:05.678Z (munni-api)", told);

        outage.Answered();
        AwayFor(6);
        Assert.Equal(2, _log.At(LogLevel.Error).Count);
    }

    [Fact]
    public void Two_misses_far_apart_are_no_outage_that_lasted()
    {
        var outage = Outage();
        outage.Note(TestOutage.Refused, "rates");
        _clock.Now += TimeSpan.FromMinutes(30);
        outage.Note(TestOutage.Refused, "rates");
        Assert.Empty(_log.At(LogLevel.Error));
    }

    [Fact]
    public void Short_ones_that_keep_coming_back_are_told_once_an_hour_at_most()
    {
        var outage = Outage();
        for (var i = 0; i < 15; i++)
        {
            outage.Note(TestOutage.Refused, "rates");
            outage.Answered();
            _clock.Now += TimeSpan.FromMinutes(3);
        }
        Assert.Contains("10 times since", Assert.Single(_log.At(LogLevel.Error)));
    }

    [Fact]
    public async Task A_round_that_finds_it_away_is_quiet_and_runs_again()
    {
        var name = $"outage-{Guid.NewGuid():N}";
        var away = true;
        await using var services = new ServiceCollection()
            .AddDbContext<AppDbContext>(o => { if (away) o.UseNpgsql(TestOutage.Nowhere()); else o.UseInMemoryDatabase(name); })
            .AddSingleton<GrantRevoker>().AddSingleton<ILogtoManagement>(new NoLogto()).AddSingleton<TimeProvider>(_clock).AddLogging()
            .BuildServiceProvider();
        var lines = new LevelLines<GrantRevocationService>();
        var service = new GrantRevocationService(services.GetRequiredService<IServiceScopeFactory>(), new GrantRevocationSignal(), Outage(), lines);

        await service.CycleAsync(CancellationToken.None);
        Assert.Contains("work=device-grants", Assert.Single(_log.At(LogLevel.Warning)));

        away = false;
        await service.CycleAsync(CancellationToken.None);
        Assert.StartsWith("database answers again", _log.At(LogLevel.Warning)[1]);
        Assert.Empty(lines.At(LogLevel.Error));
        Assert.Empty(_log.At(LogLevel.Error));
    }

    private sealed class NoLogto : ILogtoManagement
    {
        public Task<LogtoSession?> ConnectAsync(CancellationToken ct) => Task.FromResult<LogtoSession?>(null);

        public void Forget()
        {
            // holds nothing
        }
    }
}
