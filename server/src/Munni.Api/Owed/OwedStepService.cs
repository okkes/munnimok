using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Owed;

/// <summary>Offers every owed step again until it is done: all of them once at a start, then each at its own pace.</summary>
public sealed class OwedStepService(IServiceScopeFactory scopes, TimeProvider time, DatabaseOutage outage, ILogger<OwedStepService> logger)
    : RetryLoop(time, outage, logger, "owed-steps")
{
    // a deploy or a night's restart of the other service is over long before this
    internal static readonly TimeSpan ReportAfter = TimeSpan.FromDays(1);

    private readonly TimeProvider _time = time;
    private readonly HashSet<string> _reported = new(StringComparer.Ordinal);
    private bool _started;

    public override async Task<int> RunOnceAsync(CancellationToken ct)
    {
        List<OwedStep> open;
        HashSet<string> able;
        using (var scope = scopes.CreateScope())
        {
            open = await scope.ServiceProvider.GetRequiredService<AppDbContext>().OwedSteps.AsNoTracking().ToListAsync(ct);
            able = scope.ServiceProvider.GetServices<IOwedStepHandler>().Select(h => h.Kind).ToHashSet(StringComparer.Ordinal);
        }
        var now = _time.GetUtcNow();
        var all = !_started;
        var done = 0;
        foreach (var kind in open.Where(s => able.Contains(s.Kind)).GroupBy(s => s.Kind, StringComparer.Ordinal))
        {
            done += await RunKindAsync([.. kind.Where(s => all || s.NextAttemptAt <= now).OrderBy(s => s.CreatedAt)], ct);
        }
        _started = true;
        await ReportAsync(now, able, ct);
        return done;
    }

    private async Task<int> RunKindAsync(List<OwedStep> due, CancellationToken ct)
    {
        var done = 0;
        var away = false;
        foreach (var step in due)
        {
            // a scope each: what one could not save must not fail the next one's save
            using var scope = scopes.CreateScope();
            var steps = scope.ServiceProvider.GetRequiredService<OwedSteps>();
            if (away)
            {
                await steps.PostponeAsync(step.Kind, step.Key, ct);
                continue;
            }
            var answer = await steps.SettleAsync(step.Kind, step.Key, ct);
            if (answer.End == StepEnd.Done) done++;
            away = answer.End == StepEnd.Away;
        }
        return done;
    }

    // each try is a line in the log; what stays undone for a day is one error, not one per try
    private async Task ReportAsync(DateTimeOffset now, HashSet<string> able, CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var left = await scope.ServiceProvider.GetRequiredService<AppDbContext>().OwedSteps.AsNoTracking()
            .Select(s => new { s.Kind, s.CreatedAt }).ToListAsync(ct);
        foreach (var kind in able)
        {
            var late = left.Where(s => s.Kind == kind && now - s.CreatedAt >= ReportAfter).ToList();
            if (late.Count == 0)
            {
                _reported.Remove(kind);
            }
            else if (_reported.Add(kind))
            {
                logger.LogError("{Count} step(s) of {Kind} have waited since {Since}: the service they are for does not answer or refuses them; they are tried on", late.Count, kind, late.Min(s => s.CreatedAt));
            }
        }
    }
}

public static class OwedStepSetup
{
    public static IServiceCollection AddOwedSteps(this IServiceCollection services)
    {
        services.AddScoped<OwedSteps>();
        services.AddScoped<IOwedStepHandler, Auth.SignInEnds>();
        services.AddHostedService<OwedStepService>();
        return services;
    }
}
