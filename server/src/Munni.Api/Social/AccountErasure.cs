using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Social;

/// <summary>One deleted account and the steps its deletion still owes. Kept until every step succeeded, so a step that
/// failed is tried again by <see cref="AccountErasureService"/> without the person's device.</summary>
public sealed class AccountErasure
{
    public Guid Id { get; set; }

    public Guid UserId { get; set; }

    public string Sub { get; set; } = string.Empty;

    public bool DeleteIdentity { get; set; }

    public bool DataDone { get; set; }

    public bool ControlPlaneDone { get; set; }

    public bool IdentityDone { get; set; }

    public int Attempts { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset NextAttemptAt { get; set; }

    public DateTimeOffset? FinishedAt { get; set; }

    public bool Done => DataDone && ControlPlaneDone && IdentityDone;
}

public sealed class AccountErasureService(IServiceScopeFactory scopes, TimeProvider time, DatabaseOutage outage, ILogger<AccountErasureService> logger) : BackgroundService
{
    internal static readonly TimeSpan Poll = TimeSpan.FromMinutes(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await RunOnceAsync(stoppingToken);
                outage.Answered();
            }
            // only the host's own stop may leave the loop: anything else is tried again next cycle
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                if (!outage.Note(ex, "account-erasure")) logger.LogError(ex, "account erasure: cycle failed");
            }
            await Task.Delay(Poll, time, stoppingToken);
        }
    }

    public async Task<int> RunOnceAsync(CancellationToken ct)
    {
        List<AccountErasure> open;
        using (var scope = scopes.CreateScope())
        {
            // compared here, not in SQL: Sqlite cannot order DateTimeOffset, and only unfinished rows are read
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            open = await db.AccountErasures.AsNoTracking().Where(e => e.FinishedAt == null).ToListAsync(ct);
        }

        var now = time.GetUtcNow();
        var finished = 0;
        foreach (var erasure in open.Where(e => e.NextAttemptAt <= now))
        {
            using var scope = scopes.CreateScope();
            var deletion = scope.ServiceProvider.GetRequiredService<AccountDeletion>();
            if (await deletion.ContinueAsync(erasure.Id, ct)) finished++;
        }
        return finished;
    }
}
