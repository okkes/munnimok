using System.Net.Http.Json;
using BankConnector.Adapters;
using Connector.Kit.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Munni.Api.Connectors;
using Munni.Api.Data;
using RegistryConnector.Adapters;
using ShopConnector.Adapters;

namespace Munni.Api.Tests.Connectors;

/// <summary>The real control plane in-process, every pack registered so the catalogue is the shipped one;
/// reached through a TestServer handler.</summary>
public sealed class ControlPlaneHost : IAsyncDisposable
{
    public const string DevKey = "test-connector-key";

    private readonly Func<Task<WebApplication>> _start;
    private readonly string _root;
    private WebApplication _app;

    private ControlPlaneHost(WebApplication app, Func<Task<WebApplication>> start, string root)
    {
        _app = app;
        _start = start;
        _root = root;
    }

    /// <summary>The process ends and another one starts on the same database and keys, as a deploy does it.</summary>
    public async Task RestartAsync()
    {
        await _app.StopAsync();
        await _app.DisposeAsync();
        _app = await _start();
    }

    /// <summary>A backup of its database as it is now.</summary>
    public async Task BackUpAsync()
    {
        File.Delete(Path.Combine(_root, "night.db"));
        await ReadAsync(db => db.Database.ExecuteSqlRawAsync("VACUUM INTO {0}", Path.Combine(_root, "night.db")));
    }

    /// <summary>The backup takes the place of the database while the process is down, and another process starts on it.</summary>
    /// <param name="mark">the id the restore procedure leaves in it; null for one put back by hand</param>
    public async Task PutBackAsync(string? mark)
    {
        await _app.StopAsync();
        await _app.DisposeAsync();
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        var live = Path.Combine(_root, "connector.db");
        foreach (var file in new[] { live, live + "-wal", live + "-shm" }) File.Delete(file);
        File.Copy(Path.Combine(_root, "night.db"), live);
        var options = new DbContextOptionsBuilder<Connector.Kit.Hosting.Data.ConnectorDbContext>().UseSqlite($"Data Source={live}").Options;
        await using (var db = new Connector.Kit.Hosting.Data.ConnectorDbContext(options))
        {
            // a copy does not take this along, and without it a reader and a writer refuse each other
            await db.Database.ExecuteSqlRawAsync("PRAGMA journal_mode=WAL");
            if (mark is not null)
            {
                db.Restores.Add(new Connector.Kit.Hosting.Data.RestoreRow { Id = mark, MarkedAt = DateTimeOffset.UtcNow });
                await db.SaveChangesAsync();
            }
        }
        _app = await _start();
    }

    /// <summary>Until this process takes no new run any more because it is to stop.</summary>
    public Task ToldToStop() => Task.WhenAny(
        _app.Services.GetServices<Microsoft.Extensions.Hosting.IHostedService>().OfType<Connector.Kit.Hosting.Jobs.InlineJobPump>().Single().ExecuteTask!);

    public async Task<T> ReadAsync<T>(Func<Connector.Kit.Hosting.Data.ConnectorDbContext, Task<T>> query)
    {
        using var scope = _app.Services.CreateScope();
        return await query(scope.ServiceProvider.GetRequiredService<Connector.Kit.Hosting.Data.ConnectorDbContext>());
    }

    public TestServer Server => _app.GetTestServer();

    public async Task<string> EnrollPrivateSlotAsync(string name)
    {
        var code = $"AGNT-SLOT-{Guid.NewGuid():N}"[..24];
        using (var scope = _app.Services.CreateScope())
        {
            await scope.ServiceProvider.GetRequiredService<Connector.Kit.Hosting.Auth.AgentAuth>()
                .SeedStandingEnrollmentAsync(code, Connector.Kit.Hosting.ConnectorOptions.PrivateSlotSubject, "private slot", CancellationToken.None);
        }

        using var client = Server.CreateClient();
        using var response = await client.PostAsJsonAsync("/agent/v1/enroll", new
        {
            code,
            name,
            capabilities = new { providers = Array.Empty<string>(), @class = "byo" },
        });
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<System.Text.Json.Nodes.JsonObject>();
        return body!["agent_id"]!.GetValue<string>();
    }

    public async Task BindSlotAsync(string agentId, string subject)
    {
        using var scope = _app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<Connector.Kit.Hosting.Data.ConnectorDbContext>();
        var slot = await db.Agents.SingleAsync(a => a.Id == agentId);
        slot.OwnerSubject = subject;
        slot.BoundAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
    }

    public async Task<string?> SlotOwnerAsync(string agentId)
    {
        using var scope = _app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<Connector.Kit.Hosting.Data.ConnectorDbContext>();
        return (await db.Agents.SingleAsync(a => a.Id == agentId)).OwnerSubject;
    }

    /// <summary>A failed run's pending picture (#441 L1), seeded: the relay under test never writes these,
    /// an agent does.</summary>
    public async Task KeepPendingArtifactsAsync(string jobId, string sessionId, string providerId, byte[] png)
    {
        using var scope = _app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<Connector.Kit.Hosting.Data.ConnectorDbContext>();
        var now = DateTimeOffset.UtcNow;
        db.JobArtifacts.Add(new Connector.Kit.Hosting.Data.JobArtifactRow
        {
            JobId = jobId,
            SessionId = sessionId,
            ProviderId = providerId,
            Status = Connector.Kit.Hosting.Data.ArtifactStatus.Pending,
            Screenshot = png,
            DomDigest = "sha256:seeded",
            CapturedAt = now,
            ExpiresAt = now.AddHours(48),
        });
        await db.SaveChangesAsync();
    }

    public async Task<Connector.Kit.Sessions.SessionState> SessionStateAsync(string sessionId)
    {
        using var scope = _app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<Connector.Kit.Hosting.Data.ConnectorDbContext>();
        return (await db.Sessions.SingleAsync(s => s.Id == sessionId)).State;
    }

    /// <param name="mockRecordCap">The mock banks' per-fetch ceiling, so a pass comes back partial (#460); null keeps the manifest's.</param>
    /// <param name="mockBankClock">The mock banks' clock - the day their ledger and window end on; null is the system's.</param>
    /// <param name="leaseSeconds">How long a run's machine may be silent before the run is taken back; null keeps the shipped one.</param>
    public static async Task<ControlPlaneHost> StartAsync(int fetchWaitSeconds = 1, int? mockRecordCap = null, TimeProvider? mockBankClock = null, IReadOnlyList<Connector.Kit.Adapters.IProviderAdapter>? extra = null, int? leaseSeconds = null)
    {
        var root = Path.Combine(Path.GetTempPath(), "munni-relay-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        // a deployed control plane keeps its keys over a restart
        var key = Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));

        Task<WebApplication> Start() => BuildAsync(root, key, fetchWaitSeconds, new BankAdapterOptions { MockRecordCap = mockRecordCap }, mockBankClock, extra ?? [], leaseSeconds);
        return new ControlPlaneHost(await Start(), Start, root);
    }

    private static async Task<WebApplication> BuildAsync(
        string root, string key, int fetchWaitSeconds, BankAdapterOptions banks, TimeProvider? mockBankClock,
        IReadOnlyList<Connector.Kit.Adapters.IProviderAdapter> extra, int? leaseSeconds)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Development" });
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Connector:Mode"] = "Development",
            ["Connector:Database:Provider"] = "Sqlite",
            ["Connector:Database:ConnectionString"] = $"Data Source={Path.Combine(root, "connector.db")}",
            ["Connector:Auth:SharedSecret"] = DevKey,
            ["Connector:Bundle:CurrentKid"] = "test",
            ["Connector:Bundle:Keys:test"] = key,
            // a loaded CI agent: the wait only makes a 202 deterministic
            ["Connector:Timeouts:LoginWaitSeconds"] = "15",
            // no real party is asked here, so nothing is owed a pause between two requests
            ["Connector:Timeouts:PolitenessMs"] = "1",
            // one second, so the slow mock outruns the window and the job path is exercised.
            // zero for the walk suite, where every fetch becomes a job
            ["Connector:Timeouts:FetchWaitSeconds"] = fetchWaitSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture),
        });
        if (leaseSeconds is { } lease)
        {
            builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Connector:Timeouts:LeaseSeconds"] = lease.ToString(System.Globalization.CultureInfo.InvariantCulture),
                ["Connector:Timeouts:ExpirySweepSeconds"] = "1",
                ["Connector:Timeouts:InlineDrainSeconds"] = "3",
            });
        }
        builder.WebHost.UseTestServer();
        builder.Logging.SetMinimumLevel(LogLevel.Warning);

        builder.Services.AddConnectorPlatform(builder.Configuration, platform =>
        {
            foreach (var adapter in BankAdapters.All(banks, mockBankClock)) platform.AddAdapter(adapter);
            foreach (var adapter in ShopAdapters.All(new ShopAdapterOptions())) platform.AddAdapter(adapter);
            foreach (var adapter in RegistryAdapters.All(new RegistryAdapterOptions())) platform.AddAdapter(adapter);
            foreach (var adapter in extra) platform.AddAdapter(adapter);
        });

        builder.Services.AddHttpClient(Connector.Kit.Hosting.Jobs.InlineJobRunner.HttpClientName)
            .ConfigurePrimaryHttpMessageHandler(() => new Connector.Api.Tests.Infrastructure.ShopDoor());

        var app = builder.Build();
        app.UseConnectorPlatform();
        app.MapConnectorApi();
        app.MapAgentApi();
        await app.StartAsync();
        return app;
    }

    public async ValueTask DisposeAsync()
    {
        await _app.StopAsync();
        await _app.DisposeAsync();
        try
        {
            Directory.Delete(_root, recursive: true);
        }
        catch (IOException)
        {
            // Sqlite may still hold the file; a leftover temp directory is not worth a failed run
        }
        catch (UnauthorizedAccessException)
        {
        }
    }
}

public sealed class RecordingPushSender : Munni.Api.Push.IPushSender
{
    private readonly System.Collections.Concurrent.ConcurrentQueue<(string Endpoint, string Payload)> _sent = new();

    public IReadOnlyList<string> SentTo(string endpoint) => [.. _sent.Where(s => s.Endpoint == endpoint).Select(s => s.Payload)];

    public Task<bool> SendAsync(Munni.Api.Push.PushSubscriptionRow subscription, string payload, CancellationToken ct)
    {
        _sent.Enqueue((subscription.Endpoint, payload));
        return Task.FromResult(true);
    }
}

public class ConnectorApiFactory : MunniApiFactory, IAsyncLifetime
{
    public const string SubjectSalt = "relay-test-salt";
    public const string AgentPublicUrl = "https://api.munni.test/connector/";

    private readonly string _databaseName = $"connector-tests-{Guid.NewGuid():N}";

    public ControlPlaneHost ControlPlane { get; private set; } = null!;

    public RecordingPushSender Pushes { get; } = new();

    /// <summary>What stands between the relay and the control plane: an answer of its own, a throw, or null to let a request through.</summary>
    public Func<HttpRequestMessage, HttpResponseMessage?>? Between { get; set; }

    /// <summary>What the relay meets instead of the answer to a request the control plane did take; null hands the answer over.</summary>
    public Func<HttpRequestMessage, Exception?>? AnswerLost { get; set; }

    private sealed class BetweenHandler(ConnectorApiFactory factory) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (factory.Between?.Invoke(request) is { } answer) return answer;
            // asked for per request: a control plane that restarted has another handler
            using var plane = new HttpMessageInvoker(factory.ControlPlane.Server.CreateHandler(), disposeHandler: false);
            var reply = await plane.SendAsync(request, cancellationToken);
            if (factory.AnswerLost?.Invoke(request) is not { } lost) return reply;
            reply.Dispose();
            throw lost;
        }
    }

    /// <summary>How long the control plane waits for a fetch before it answers 202; a suite overrides it to force the job path.</summary>
    protected virtual int FetchWaitSeconds => 1;

    /// <summary>The mock banks' per-fetch ceiling; a suite sets a small one to make a pass partial (#460).</summary>
    protected virtual int? MockRecordCap => null;

    /// <summary>The mock banks' clock; a suite pins it where its expected rows hang on the day. Null is the system's.</summary>
    protected virtual TimeProvider? MockBankClock => null;

    /// <summary>Parties of a suite's own beside the shipped ones.</summary>
    protected virtual IReadOnlyList<Connector.Kit.Adapters.IProviderAdapter> ExtraAdapters => [];

    /// <summary>Runs a bank allows per account and day.</summary>
    protected virtual int BankRunsPerDay => 1000;

    /// <summary>The control plane's lease; a suite that restarts it sets a short one.</summary>
    protected virtual int? LeaseSeconds => null;

    public async ValueTask InitializeAsync() => ControlPlane = await ControlPlaneHost.StartAsync(FetchWaitSeconds, MockRecordCap, MockBankClock, ExtraAdapters, LeaseSeconds);

    async ValueTask IAsyncDisposable.DisposeAsync()
    {
        await base.DisposeAsync();
        await ControlPlane.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("Auth:TestMode", "true");
        builder.UseSetting("Db:AutoMigrate", "false");
        builder.UseSetting("Connectors:BaseUrl", "http://connector.test/");
        builder.UseSetting("Connectors:DevKey", ControlPlaneHost.DevKey);
        builder.UseSetting("Connectors:SubjectSalt", SubjectSalt);
        builder.UseSetting("Connectors:AgentPublicUrl", AgentPublicUrl);
        builder.UseSetting("Connectors:LoginsPerHour", "1000");
        builder.UseSetting("Connectors:SyncsPerHour", "1000");
        // the stand-in banks hand every test's person the same IBANs, which would share one bank's day;
        // the budget's own tests set the bank's four
        builder.UseSetting("Connectors:BankRunsPerDay", BankRunsPerDay.ToString(System.Globalization.CultureInfo.InvariantCulture));
        // the stand-in parties are how these tests drive the protocol end to end (#526 keeps them from people)
        builder.UseSetting("Connectors:OfferFixtures", "true");
        // the lab's tools for building a connector are tested here; an environment has them only outside production
        builder.UseSetting("Connectors:LabAuthoring", "true");
        builder.ConfigureServices(services =>
        {
            foreach (var d in services
                         .Where(d =>
                             d.ServiceType == typeof(DbContextOptions<AppDbContext>) ||
                             d.ServiceType == typeof(DbContextOptions) ||
                             d.ServiceType == typeof(AppDbContext) ||
                             d.ServiceType.Name.Contains("IDbContextOptionsConfiguration"))
                         .ToList())
            {
                services.Remove(d);
            }
            services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(_databaseName));
            services.AddSingleton<Munni.Api.Push.IPushSender>(Pushes);

            services.AddHttpClient<ConnectorClient>()
                .ConfigurePrimaryHttpMessageHandler(() => new BetweenHandler(this));
        });
    }

    public HttpClient ClientFor(string sub, string? platform = null, string? scope = null)
    {
        var client = CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", $"device-{sub}");
        if (platform is not null) client.DefaultRequestHeaders.Add("X-Munni-Platform", platform);
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }

    /// <summary>A machine's client (#635): the application's id is subject and client alike, and it names no device.</summary>
    public HttpClient MachineFor(string appId, string? scope = null)
    {
        var client = CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", appId);
        client.DefaultRequestHeaders.Add("X-User-Client", appId);
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }

    public T Read<T>(Func<AppDbContext, T> query)
    {
        using var scope = Services.CreateScope();
        return query(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    /// <summary>
    /// A session's stored state once it reads <paramref name="wanted"/>. The row is written by whichever of the
    /// app's poll and the event bridge sees a change first, so it settles a moment after the caller was answered:
    /// read until it does, never straight away.
    /// </summary>
    public async Task<string> SessionStateAsync(string sessionId, string wanted)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            var seen = Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId).State);
            if (seen == wanted || clock.Elapsed > TimeSpan.FromSeconds(10)) return seen;
            await Task.Delay(100);
        }
    }

    /// <summary>Puts a row into a state only the relay's own scheduler would reach, through a fresh scope.</summary>
    public void Write(Action<AppDbContext> change)
    {
        using var scope = Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        change(db);
        db.SaveChanges();
    }
}
