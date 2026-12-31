using Connector.Kit.Errors;
using Connector.Kit.Hosting;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Hosting.Sessions;
using Connector.Kit.Jobs;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace Connector.Api.Tests;

// the suites run on Sqlite, which takes EnsureCreated: only a real Postgres runs the migrations production runs
public sealed class PostgresMigrationTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// MUNNI_TEST_POSTGRES names a server (Host=…;Username=…;Password=…): each test migrates a database of its own.
    /// Without it there is no engine to migrate, and the test says so
    private static ConnectorDbContext Db()
    {
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        Assert.SkipWhen(string.IsNullOrEmpty(server), "needs MUNNI_TEST_POSTGRES");
        var builder = new DbContextOptionsBuilder<ConnectorDbContext>();
        ConnectorDbContext.Configure(builder, new ConnectorDatabaseOptions
        {
            Provider = ConnectorDatabaseProvider.Postgres,
            ConnectionString = $"{server};Database=connector_mig_{Guid.NewGuid():N}",
        });
        return new ConnectorDbContext(builder.Options);
    }

    [Fact]
    public async Task Every_migration_applies_from_nothing_and_the_model_asks_for_no_further_one()
    {
        await using var db = Db();

        await db.EnsureCreatedOrMigrateAsync(Ct);

        Assert.Empty(await db.Database.GetPendingMigrationsAsync(Ct));
        Assert.False(db.Database.HasPendingModelChanges());
        Assert.Null(await Record.ExceptionAsync(() => db.EnsureCreatedOrMigrateAsync(Ct)));
    }

    // what deploy/nas/restore.sh writes into a night, one from before the table included: the statements are that script's own
    [Fact]
    public async Task A_night_the_restore_procedure_marked_migrates_and_holds_its_connections_until_it_is_released()
    {
        await using var db = Db();
        await db.GetService<IMigrator>().MigrateAsync("HistoryRunIds", Ct);
        await db.Database.ExecuteSqlRawAsync(
            """
            create table if not exists restores ("Id" character varying(128) not null, "MarkedAt" character varying(28) not null, "ReleasedAt" character varying(28), constraint "PK_restores" primary key ("Id"));
            insert into restores ("Id", "MarkedAt") values (to_char(now() at time zone 'utc', 'YYYYMMDD"T"HH24MISS"Z"') || '-run1', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '0Z')
            """, Ct);

        await db.EnsureCreatedOrMigrateAsync(Ct);
        // the night's rows are written once the tables are today's: today's model names columns a night's tables lack
        var night = DateTimeOffset.UtcNow.AddHours(-9);
        db.Sessions.Add(new SessionRow { Id = "ses_night", ProviderId = "mock-store", Subject = "u_1", State = SessionState.Active, ExpiresAt = night.AddDays(30), CreatedAt = night, UpdatedAt = night });
        db.Jobs.Add(new JobRow { Id = "job_night", SessionId = "ses_night", ProviderId = "mock-store", Kind = JobKind.Fetch, State = JobState.Queued, MaterialJson = "sealed", CreatedAt = night, UpdatedAt = night });
        await db.SaveChangesAsync(Ct);
        db.ChangeTracker.Clear();

        Assert.False(db.Database.HasPendingModelChanges());
        var guard = new RestoreGuard(db, new ConnectorSignals(), TimeProvider.System, NullLogger<RestoreGuard>.Instance);
        var restore = await guard.OpenAsync(Ct);
        Assert.InRange(restore!.MarkedAt, DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddMinutes(5));
        await guard.EndJobsOfTheNightAsync(Ct);
        var job = await db.Jobs.AsNoTracking().SingleAsync(Ct);
        Assert.Equal((JobState.Failed, ErrorCode.WorkHeld, null), (job.State, job.ErrorCode, job.MaterialJson));
        Assert.True(await guard.HoldsAsync("ses_night", Ct));

        Assert.True(await guard.ReleaseAsync(restore.Id, Ct));
        Assert.False(await guard.HoldsAsync("ses_night", Ct));
    }

    [Fact]
    public async Task A_step_of_a_history_run_is_kept_and_found_as_a_run_looks_for_it()
    {
        await using var db = Db();
        await db.EnsureCreatedOrMigrateAsync(Ct);
        var now = DateTimeOffset.UtcNow;
        db.Jobs.Add(new JobRow
        {
            Id = "job-step-1",
            SessionId = "session-1",
            ProviderId = "mock-store",
            Kind = JobKind.Fetch,
            State = JobState.Succeeded,
            Trigger = JobRow.HistoryTrigger,
            HistoryFloor = new DateOnly(2025, 12, 27),
            HistoryReached = new DateOnly(2026, 8, 29),
            HistoryStep = 1,
            HistoryRunId = "hr_1",
            NextJobId = "job-step-2",
            CreatedAt = now,
            UpdatedAt = now,
        });
        db.Jobs.Add(new JobRow
        {
            Id = "job-step-2",
            SessionId = "session-1",
            ProviderId = "mock-store",
            Kind = JobKind.Fetch,
            State = JobState.Queued,
            Trigger = JobRow.HistoryTrigger,
            HistoryFloor = new DateOnly(2025, 12, 27),
            HistoryStep = 2,
            MaterialJson = "sealed",
            CreatedAt = now,
            UpdatedAt = now,
        });
        await db.SaveChangesAsync(Ct);
        db.ChangeTracker.Clear();

        var done = await db.Jobs.SingleAsync(j => j.Id == "job-step-1", Ct);
        var waiting = await db.Jobs
            .Where(j => j.SessionId == done.SessionId && j.Id != done.Id && j.State == JobState.Queued && j.MaterialJson != null)
            .ToListAsync(Ct);
        var steps = await db.Jobs.Where(j => j.HistoryFloor != null).OrderBy(j => j.HistoryStep).Select(j => j.Id).ToListAsync(Ct);

        Assert.Equal(new DateOnly(2026, 8, 29), done.HistoryReached);
        Assert.Equal("job-step-2", done.NextJobId);
        Assert.Equal("job-step-2", Assert.Single(waiting).Id);
        Assert.Equal(["job-step-1", "job-step-2"], steps);

        // rows without a run id never meet each other in its unique index; a second run under one id is refused
        Assert.Null(waiting[0].HistoryRunId);
        db.Jobs.Add(new JobRow { Id = "job-step-3", SessionId = "session-1", ProviderId = "mock-store", HistoryRunId = "hr_1", CreatedAt = now, UpdatedAt = now });
        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync(Ct));
        db.ChangeTracker.Clear();
        db.Jobs.Add(new JobRow { Id = "job-step-4", SessionId = "session-1", ProviderId = "mock-store", CreatedAt = now, UpdatedAt = now });
        await db.SaveChangesAsync(Ct);
    }

    [Fact]
    public async Task A_run_is_found_by_its_id_from_its_first_step_and_a_waiting_bundle_goes_once_it_is_stored_or_too_old()
    {
        await using var db = Db();
        await db.EnsureCreatedOrMigrateAsync(Ct);
        var now = DateTimeOffset.UtcNow;
        db.Sessions.Add(new SessionRow { Id = "session-1", ProviderId = "mock-store", Subject = "u_1", State = SessionState.Active, PendingBundle = "sealed", PendingBundleAt = now, BundleNumber = 2, ExpiresAt = now.AddDays(1), CreatedAt = now, UpdatedAt = now });
        db.Sessions.Add(new SessionRow { Id = "session-2", ProviderId = "mock-store", Subject = "u_1", State = SessionState.Active, PendingBundle = "old", PendingBundleAt = now.AddDays(-31), BundleNumber = 4, ExpiresAt = now.AddDays(1), CreatedAt = now, UpdatedAt = now });
        db.Jobs.Add(new JobRow { Id = "job-1", SessionId = "session-1", ProviderId = "mock-store", HistoryRunId = "hr_1", NextJobId = "job-2", CreatedAt = now, UpdatedAt = now });
        db.Jobs.Add(new JobRow { Id = "job-2", SessionId = "session-1", ProviderId = "mock-store", HistoryStep = 1, CreatedAt = now, UpdatedAt = now });
        await db.SaveChangesAsync(Ct);
        var runs = new HistoryRunService(db, null!, null!, TimeProvider.System, NullLogger<HistoryRunService>.Instance);
        var sessions = new SessionService(db, null!, null!, null!, null!, Options.Create(new ConnectorOptions()), TimeProvider.System);

        Assert.Equal("job-1", (await runs.FindAsync("mock-store", "u_1", "hr_1", Ct))?.Id);
        Assert.Null(await runs.FindAsync("mock-store", "u_2", "hr_1", Ct));
        Assert.Equal("job-1", (await runs.FirstStepAsync(await db.Jobs.SingleAsync(j => j.Id == "job-2", Ct), Ct)).Id);
        Assert.Equal(1, await sessions.ExpireWaitingAsync(Ct));
        Assert.Null(await sessions.WaitingAsync("session-2", Ct));
        await sessions.StoredAsync("session-1", 1, Ct);
        Assert.Equal(new WaitingSignIn("sealed", 2, null), await sessions.WaitingAsync("session-1", Ct));
        await sessions.StoredAsync("session-1", 2, Ct);
        Assert.Null(await sessions.WaitingAsync("session-1", Ct));
    }
}
