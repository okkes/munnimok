using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Connectors;

// follows the runs over older receipts to their end, with no device around: which connection has one is on its row, so a
// restart goes on where the last cycle was
public sealed class ConnectorHistoryService(IServiceScopeFactory scopes, DatabaseOutage outage, ILogger<ConnectorHistoryService> logger) : BackgroundService
{
    /// <summary>Between two looks at a run that goes on.</summary>
    internal TimeSpan Pace { get; set; } = TimeSpan.FromSeconds(10);

    /// <summary>With no run to follow; a new one wakes the loop.</summary>
    internal TimeSpan Rest { get; set; } = TimeSpan.FromMinutes(10);

    private readonly SemaphoreSlim _wake = new(0, 1);
    private readonly Lock _wakeGate = new();

    public void Wake()
    {
        lock (_wakeGate)
        {
            if (_wake.CurrentCount == 0) _wake.Release();
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            var again = false;
            try
            {
                again = await RunOnceAsync(stoppingToken) > 0;
            }
            // only the host's own stop may leave the loop: an exception out of it stops the whole api
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                // which runs go on was not learnt: the long rest is for when there are none
                again = outage.Note(ex, "receipt-history");
                if (!again) logger.LogWarning(ex, "the runs over older receipts could not be looked at; they are at the next cycle");
            }
            await _wake.WaitAsync(again ? Pace : Rest, stoppingToken);
        }
    }

    public override void Dispose()
    {
        _wake.Dispose();
        base.Dispose();
    }

    /// <summary>One look at every run; the number that still goes on.</summary>
    internal async Task<int> RunOnceAsync(CancellationToken ct)
    {
        List<string> followed;
        using (var scope = scopes.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            followed = await db.ConnectorSessions.Where(s => s.HistoryJobId != null || s.HistoryRunId != null).Select(s => s.Id).ToListAsync(ct);
        }
        outage.Answered();

        var open = 0;
        foreach (var sessionId in followed)
        {
            if (await FollowAsync(sessionId, ct)) open++;
        }
        return open;
    }

    // a scope of its own: what one connection could not save must not fail the next one's save
    private async Task<bool> FollowAsync(string sessionId, CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        try
        {
            return await scope.ServiceProvider.GetRequiredService<ConnectorHistory>().FollowAsync(sessionId, ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            if (outage.Note(ex, "receipt-history")) return true;
            // a control plane that is away for a deploy would say this at every look
            var level = ConnectorScheduleService.IsTransport(ex) ? LogLevel.Debug : LogLevel.Warning;
            if (logger.IsEnabled(level)) logger.Log(level, ex, "a run over older receipts could not be followed; it is looked at again");
            return true;
        }
    }
}
