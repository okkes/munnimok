using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;
using Npgsql;

namespace Munni.Api.Tests;

internal static class TestOutage
{
    public static readonly Exception Refused = new NpgsqlException("Failed to connect to 192.0.2.1:5432", new SocketException((int)SocketError.ConnectionRefused));

    /// <summary>The driver's words for a statement that was sent and not answered within its time.</summary>
    public static readonly Exception Unanswered = new NpgsqlException("Exception while reading from stream", new TimeoutException("Timeout during reading attempt"));

    public static DatabaseOutage Quiet() => new("test", TimeProvider.System, NullLogger<DatabaseOutage>.Instance);

    /// <summary>An outage that asks a server which answers, or one that says nothing.</summary>
    public static DatabaseOutage Asking(bool answers) => new("test", TimeProvider.System, NullLogger<DatabaseOutage>.Instance, () => answers);

    /// <summary>Every save is sent and never answered.</summary>
    public sealed class NoAnswer : SaveChangesInterceptor
    {
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default) =>
            throw Unanswered;
    }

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

    [Theory]
    [InlineData("GET", "GET:-")]
    [InlineData("delete", "DELETE:-")]
    [InlineData("BREW", "OTHER:-")]
    [InlineData("POST\tforged=1", "OTHER:-")]
    public void A_requests_work_names_a_method_munni_knows_and_never_the_clients_own_text(string method, string work)
    {
        var http = new DefaultHttpContext();
        http.Request.Method = method;

        Assert.Equal(work, DatabaseOutage.WorkOf(http));
    }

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

    private sealed class Server(bool answers)
    {
        public bool Answers { get; set; } = answers;

        public int Asked { get; private set; }

        public bool Ask()
        {
            Asked++;
            return Answers;
        }
    }

    private DatabaseOutage Outage(Server server) => new("munni-api", _clock, _log, server.Ask);

    [Fact]
    public void Only_the_drivers_words_for_no_answer_in_time_are_an_unanswered_statement()
    {
        Assert.True(DatabaseOutage.IsUnanswered(TestOutage.Unanswered));
        Assert.True(DatabaseOutage.IsUnanswered(new DbUpdateException("save failed", TestOutage.Unanswered)));
        Assert.False(DatabaseOutage.IsUnanswered(TestOutage.Refused));
        Assert.False(DatabaseOutage.IsUnanswered(new NpgsqlException("The connection pool has been exhausted, either raise 'Max Pool Size'", new TimeoutException())));
        Assert.False(DatabaseOutage.IsUnanswered(new TimeoutException("Timeout during reading attempt")));
        Assert.False(DatabaseOutage.IsUnanswered(null));
    }

    [Fact]
    public void A_statement_left_unanswered_by_a_server_that_says_nothing_else_either_is_the_outage()
    {
        var outage = Outage(new Server(answers: false));

        Assert.True(outage.Note(TestOutage.Unanswered, "device-grants"));

        Assert.Contains("kind=silent work=device-grants", Assert.Single(_log.At(LogLevel.Warning)));
        Assert.Empty(_log.At(LogLevel.Error));
    }

    [Fact]
    public void A_slow_statement_on_a_server_that_answers_stays_the_callers_to_report()
    {
        var outage = Outage(new Server(answers: true));

        Assert.False(outage.Note(TestOutage.Unanswered, "device-grants"));
        Assert.False(outage.IsAway(new DbUpdateException("save failed", TestOutage.Unanswered)));
        // and where there is nobody to ask
        Assert.False(Outage().Note(TestOutage.Unanswered, "device-grants"));

        Assert.Empty(_log.At(LogLevel.Warning));
    }

    [Fact]
    public void The_server_is_asked_once_for_statements_that_run_out_together_and_not_at_all_while_an_outage_goes_on()
    {
        var server = new Server(answers: true);
        var outage = Outage(server);
        for (var i = 0; i < 5; i++) Assert.False(outage.IsAway(TestOutage.Unanswered));
        Assert.Equal(1, server.Asked);

        _clock.Now += TimeSpan.FromSeconds(11);
        server.Answers = false;
        Assert.True(outage.Note(TestOutage.Unanswered, "rates"));
        Assert.Equal(2, server.Asked);

        _clock.Now += TimeSpan.FromSeconds(11);
        server.Answers = true;
        Assert.True(outage.Note(TestOutage.Unanswered, "rates"));
        Assert.Equal(2, server.Asked);

        // a refusal and a fault of ours are told apart without asking anybody
        Assert.True(outage.IsAway(TestOutage.Refused));
        Assert.False(outage.IsAway(new InvalidOperationException("ours")));
        Assert.Equal(2, server.Asked);
    }

    [Theory]
    [InlineData(true, HttpStatusCode.ServiceUnavailable)]
    [InlineData(false, HttpStatusCode.InternalServerError)]
    public async Task A_save_left_unanswered_is_told_later_only_beside_a_server_gone_silent(bool silent, HttpStatusCode answered)
    {
        await using var factory = new AwayApiFactory { Silent = silent };
        var client = factory.Person();
        var spaceId = $"space_{Guid.NewGuid():N}";
        var push = new PushRequest("dev1", [new SyncOpDto(
            Guid.NewGuid().ToString(), spaceId, "category", "c1", new() { ["name"] = JsonSerializer.SerializeToElement("Food") }, "000000100-0000-devA")]);
        factory.Cut.Fault = TestOutage.Unanswered;
        factory.Cut.At = CutOff.Moment.BeforeSave;

        var first = await client.PostAsJsonAsync($"/sync/{spaceId}/push", push);

        Assert.Equal(answered, first.StatusCode);
        Assert.Equal(silent ? 1 : 0, factory.Lines.At(LogLevel.Warning).Count(line => line.Contains("kind=silent work=POST:/sync/{spaceId}/push")));
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsJsonAsync($"/sync/{spaceId}/push", push)).StatusCode);
        Assert.Equal(1, factory.OpsOf(spaceId));
    }

    [Fact]
    public async Task Health_answers_without_what_the_database_adds_beside_a_server_that_accepts_and_says_nothing()
    {
        await using var factory = new AwayApiFactory { Silent = true };
        // far under the two minutes the driver would wait for this server, far over what health may take
        using var patience = new CancellationTokenSource(TimeSpan.FromSeconds(40));

        var health = await factory.CreateClient().GetAsync("/health", patience.Token);

        Assert.Equal(HttpStatusCode.OK, health.StatusCode);
        var said = await health.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(ApiProtocol.Version, said.GetProperty("protocol").GetInt32());
        Assert.Equal(JsonValueKind.Null, said.GetProperty("ratesDay").ValueKind);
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

    [Fact]
    public async Task A_request_is_told_later_files_nothing_and_health_goes_on_answering()
    {
        await using var factory = new AwayApiFactory { Away = true };
        var client = factory.Person();

        var heads = await client.GetAsync("/sync/heads");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, heads.StatusCode);
        Assert.Equal("5", Assert.Single(heads.Headers.GetValues("Retry-After")));
        Assert.Equal("database-unreachable", (await heads.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString());
        Assert.Contains("work=GET:/sync/heads", Assert.Single(factory.Lines.At(LogLevel.Warning)));

        // as Docker, the apps and the cockpit ask: with no identity
        var anyone = factory.CreateClient();
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await anyone.GetAsync("/health/ready")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await anyone.GetAsync("/health")).StatusCode);
        Assert.Empty(factory.Lines.At(LogLevel.Error));

        factory.Away = false;
        // the heads first: the model's first use builds it, longer than readiness waits
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/sync/heads")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await anyone.GetAsync("/health/ready")).StatusCode);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_push_cut_off_at_its_save_is_whole_or_not_there_and_its_second_arrival_is_taken_once(bool afterTheCommit)
    {
        await using var factory = new AwayApiFactory();
        var client = factory.Person();
        var spaceId = $"space_{Guid.NewGuid():N}";
        SyncOpDto Op(string id) => new(
            Guid.NewGuid().ToString(), spaceId, "category", id, new() { ["name"] = JsonSerializer.SerializeToElement("Food") }, "000000100-0000-devA");
        var push = new PushRequest("dev1", [Op("c1"), Op("c2")]);
        factory.Cut.At = afterTheCommit ? CutOff.Moment.AfterSave : CutOff.Moment.BeforeSave;

        var first = await client.PostAsJsonAsync($"/sync/{spaceId}/push", push);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, first.StatusCode);
        Assert.Equal(afterTheCommit ? 2 : 0, factory.OpsOf(spaceId));

        var second = await client.PostAsJsonAsync($"/sync/{spaceId}/push", push);
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        Assert.Equal(afterTheCommit ? 0 : 2, (await second.Content.ReadFromJsonAsync<PushResponse>())!.Accepted);
        Assert.Equal(2, factory.OpsOf(spaceId));
    }

    /// <summary>Loses the connection at the save that carries a push: before it, or with the commit's answer on its way.</summary>
    public sealed class CutOff : SaveChangesInterceptor
    {
        public enum Moment { Never, BeforeSave, AfterSave }

        public Moment At { get; set; }

        public Exception Fault { get; set; } = TestOutage.Refused;

        private bool Takes(DbContextEventData data, Moment moment)
        {
            if (At != moment) return false;
            // after the save the rows are no longer "added": the push's own are still tracked
            if (!data.Context!.ChangeTracker.Entries<SyncOpRow>().Any()) return false;
            At = Moment.Never;
            return true;
        }

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default) =>
            Takes(eventData, Moment.BeforeSave) ? throw Fault : ValueTask.FromResult(result);

        public override ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default) =>
            Takes(eventData, Moment.AfterSave) ? throw Fault : ValueTask.FromResult(result);
    }

    private sealed class AwayApiFactory : SyncApiFactory
    {
        private readonly string _name = $"away-{Guid.NewGuid():N}";

        public bool Away { get; set; }

        /// <summary>The server readiness asks accepts and then says nothing, as one that froze does; the data stays in memory.</summary>
        public bool Silent { get; init; }

        private TcpListener? _silent;
        private ServiceProvider? _elsewhere;

        public CutOff Cut { get; } = new();

        public LevelLines<DatabaseOutage> Lines { get; } = new();

        public HttpClient Person()
        {
            var client = CreateClient();
            client.DefaultRequestHeaders.Add("X-User-Sub", "alice");
            client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
            return client;
        }

        public int OpsOf(string spaceId)
        {
            using var scope = Services.CreateScope();
            return scope.ServiceProvider.GetRequiredService<AppDbContext>().SyncOps.Count(o => o.SpaceId == spaceId);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);
            builder.ConfigureServices(services =>
            {
                foreach (var d in services.Where(d => d.ServiceType.Name.Contains("IDbContextOptionsConfiguration") || d.ServiceType == typeof(DbContextOptions<AppDbContext>)).ToList()) services.Remove(d);
                foreach (var d in services.Where(d => d.ServiceType == typeof(Microsoft.Extensions.Hosting.IHostedService) && d.ImplementationType?.Assembly == typeof(Program).Assembly).ToList()) services.Remove(d);
                services.AddDbContext<AppDbContext>(o =>
                {
                    if (Away) o.UseNpgsql(TestOutage.Nowhere());
                    else o.UseInMemoryDatabase(_name).AddInterceptors(Cut);
                });
                services.AddSingleton<ILogger<DatabaseOutage>>(Lines);
                if (!Silent) return;
                _silent = new TcpListener(IPAddress.Loopback, 0);
                _silent.Start();
                var port = ((IPEndPoint)_silent.LocalEndpoint).Port;
                _elsewhere = new ServiceCollection()
                    .AddDbContext<AppDbContext>(o => o.UseNpgsql($"Host=127.0.0.1;Port={port};Username=u;Password=p;Database=d;Timeout=120"))
                    .BuildServiceProvider();
                services.AddSingleton(new DatabaseReadiness(_elsewhere.GetRequiredService<IServiceScopeFactory>(), TimeSpan.FromMilliseconds(300)));
            });
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if (!disposing) return;
            _silent?.Dispose();
            _elsewhere?.Dispose();
        }
    }
}
