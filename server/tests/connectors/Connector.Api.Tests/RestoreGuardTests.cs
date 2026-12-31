using Connector.Api.Tests.Infrastructure;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Errors;
using Connector.Kit.Hosting;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Hosting.Sessions;
using Connector.Kit.Jobs;
using Connector.Kit.Sessions;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Connector.Api.Tests;

/// a database that was put back, in a platform of its own: a restore holds every connection of the shared one
public sealed class RestoreGuardTests : IAsyncLifetime
{
    private const string Provider = HistoryStoreAdapter.ProviderId;
    private const string Night = "ses_night";
    private const string Since = "ses_since";

    private static readonly DateTimeOffset Marked = DateTimeOffset.UtcNow.AddMinutes(-10);
    private static readonly JobKind[] EveryKind = [JobKind.Login, JobKind.Fetch, JobKind.Refresh, JobKind.Logout];

    private readonly string _root = Path.Combine(Path.GetTempPath(), "restore-guard-tests", Guid.NewGuid().ToString("N"));
    private ServiceProvider _services = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        Directory.CreateDirectory(_root);
        // on the server that is named, where there is one: what holds a connection back is part of the queue's own query
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Connector:Mode"] = "Development",
            ["Connector:Database:Provider"] = string.IsNullOrEmpty(server) ? "Sqlite" : "Postgres",
            ["Connector:Database:ConnectionString"] = string.IsNullOrEmpty(server)
                ? $"Data Source={Path.Combine(_root, "connector.db")}"
                : $"{server};Database=restore_guard_{Guid.NewGuid():N}",
        }).Build();
        var services = new ServiceCollection();
        services.AddConnectorPlatform(config, platform => platform.AddAdapter(new HistoryStoreAdapter()));
        _services = services.BuildServiceProvider();
        await InAsync(async scope =>
        {
            var db = scope.GetRequiredService<ConnectorDbContext>();
            await db.EnsureCreatedOrMigrateAsync(Ct);
            db.Sessions.Add(Session(Night, Marked.AddDays(-1)));
            db.Sessions.Add(Session(Since, Marked.AddMinutes(5)));
            await db.SaveChangesAsync(Ct);
        });
    }

    public async ValueTask DisposeAsync()
    {
        await _services.DisposeAsync();
        SqliteConnection.ClearAllPools();
        Directory.Delete(_root, recursive: true);
    }

    [Fact]
    public async Task A_start_ends_every_job_of_the_night_and_leaves_what_began_since()
    {
        await SeedAsync(
            Job("queued", Night, JobState.Queued, Marked.AddHours(-9)),
            Job("running", Night, JobState.Running, Marked.AddHours(-9)),
            Job("asking", Night, JobState.AwaitingInput, Marked.AddHours(-9)),
            Job("signing-out", Night, JobState.Queued, Marked.AddHours(-9), JobKind.Logout),
            Job("done", Night, JobState.Succeeded, Marked.AddHours(-9)),
            // a connection that ended while the restore waits is signed out all the same
            Job("signing-out-since", Night, JobState.Queued, Marked.AddMinutes(1), JobKind.Logout),
            Job("since", Since, JobState.Queued, Marked.AddMinutes(6)));
        await MarkAsync("r1", Marked);

        await StartAsync();
        await StartAsync();

        Assert.Equal(["asking", "queued", "running", "signing-out"], await InAsync(s => s.GetRequiredService<ConnectorDbContext>().Jobs
            .Where(j => j.State == JobState.Failed && j.ErrorCode == ErrorCode.WorkHeld && j.MaterialJson == null).OrderBy(j => j.Id).Select(j => j.Id).ToListAsync(Ct)));
        Assert.Equal(["signing-out-since", "since"], await InAsync(s => RunEnds.Open(s.GetRequiredService<ConnectorDbContext>().Jobs).OrderBy(j => j.Id).Select(j => j.Id).ToListAsync(Ct)));
        Assert.Equal("done", await InAsync(s => s.GetRequiredService<ConnectorDbContext>().Jobs.Where(j => j.State == JobState.Succeeded).Select(j => j.Id).SingleAsync(Ct)));
    }

    [Fact]
    public async Task A_database_that_was_not_put_back_goes_on_with_its_jobs()
    {
        await SeedAsync(Job("queued", Night, JobState.Queued, Marked.AddHours(-9)));

        await StartAsync();

        Assert.Equal("queued", (await LeaseAsync())?.JobId);
    }

    [Fact]
    public async Task Until_the_restore_is_released_nothing_is_queued_or_taken_for_a_connection_of_the_night()
    {
        await MarkAsync("r1", Marked);

        var refused = await Assert.ThrowsAsync<ConnectorException>(() => EnqueueAsync(Night));
        Assert.Equal(ErrorCode.WorkHeld, refused.Code);
        // one that was let in just before the mark
        await SeedAsync(Job("slipped-in", Night, JobState.Queued, DateTimeOffset.UtcNow));
        Assert.Null(await LeaseAsync());
        var since = await EnqueueAsync(Since);
        Assert.Equal(since, (await LeaseAsync())?.JobId);
        await EnqueueAsync(Night, JobKind.Logout);

        Assert.True(await InAsync(s => s.GetRequiredService<RestoreGuard>().ReleaseAsync("r1", Ct)));
        // released twice it is released
        Assert.True(await InAsync(s => s.GetRequiredService<RestoreGuard>().ReleaseAsync("r1", Ct)));
        Assert.Equal("slipped-in", (await LeaseAsync())?.JobId);
        await EnqueueAsync(Night);
    }

    [Fact]
    public async Task A_release_covers_the_restores_before_it_and_none_after_it()
    {
        // a night made while an earlier restore still waited brings that mark along
        await MarkAsync("r1", Marked.AddMinutes(-3));
        await MarkAsync("r2", Marked);

        Assert.False(await InAsync(s => s.GetRequiredService<RestoreGuard>().ReleaseAsync("r3", Ct)));
        Assert.True(await InAsync(s => s.GetRequiredService<RestoreGuard>().ReleaseAsync("r1", Ct)));
        Assert.Equal("r2", (await InAsync(s => s.GetRequiredService<RestoreGuard>().OpenAsync(Ct)))?.Id);
        await Assert.ThrowsAsync<ConnectorException>(() => EnqueueAsync(Night));

        await MarkAsync("r0", Marked.AddMinutes(-5));
        Assert.True(await InAsync(s => s.GetRequiredService<RestoreGuard>().ReleaseAsync("r2", Ct)));
        Assert.Null(await InAsync(s => s.GetRequiredService<RestoreGuard>().OpenAsync(Ct)));
    }

    private Task StartAsync() => InAsync(s => s.GetRequiredService<RestoreGuard>().EndJobsOfTheNightAsync(Ct));

    private Task MarkAsync(string id, DateTimeOffset at) => InAsync(async s =>
    {
        var db = s.GetRequiredService<ConnectorDbContext>();
        db.Restores.Add(new RestoreRow { Id = id, MarkedAt = at });
        await db.SaveChangesAsync(Ct);
    });

    private Task SeedAsync(params JobRow[] jobs) => InAsync(async s =>
    {
        var db = s.GetRequiredService<ConnectorDbContext>();
        db.Jobs.AddRange(jobs);
        await db.SaveChangesAsync(Ct);
    });

    private Task<string> EnqueueAsync(string sessionId, JobKind kind = JobKind.Fetch) => InAsync(async s =>
        (await s.GetRequiredService<ILeasedJobQueue>().EnqueueAsync(new NewJob { SessionId = sessionId, ProviderId = Provider, Kind = kind }, Ct)).Id);

    private Task<LeasedJob?> LeaseAsync() => InAsync(s => s.GetRequiredService<ILeasedJobQueue>().TryLeaseAsync(
        InlineJobRunner.AgentId, null, s.GetRequiredService<IInlineJobRunner>().Capabilities, EveryKind, TimeSpan.FromMinutes(1), Ct));

    private async Task InAsync(Func<IServiceProvider, Task> act)
    {
        using var scope = _services.CreateScope();
        await act(scope.ServiceProvider);
    }

    private async Task<T> InAsync<T>(Func<IServiceProvider, Task<T>> act)
    {
        using var scope = _services.CreateScope();
        return await act(scope.ServiceProvider);
    }

    private static SessionRow Session(string id, DateTimeOffset at) => new()
    {
        Id = id, ProviderId = Provider, Subject = $"u_{id}", State = SessionState.Active, ExpiresAt = DateTimeOffset.UtcNow.AddDays(30), CreatedAt = at, UpdatedAt = at,
    };

    private static JobRow Job(string id, string sessionId, JobState state, DateTimeOffset at, JobKind kind = JobKind.Fetch) => new()
    {
        Id = id, SessionId = sessionId, ProviderId = Provider, Kind = kind, State = state, CreatedAt = at, UpdatedAt = at,
    };
}
