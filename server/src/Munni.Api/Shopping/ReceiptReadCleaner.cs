using Munni.Api.Data;

namespace Munni.Api.Shopping;

/// removes what finished reads left behind once its time is over, with nobody reading anything: a photo's reading after a
/// day, the answers for a receipt's lines after a month
public sealed class ReceiptReadCleaner(IServiceScopeFactory scopes, TimeProvider time, DatabaseOutage outage, ILogger<ReceiptReadCleaner> logger) : BackgroundService
{
    internal static readonly TimeSpan Poll = TimeSpan.FromHours(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await RunOnceAsync(stoppingToken);
                outage.Answered();
            }
            // only the host's own stop may leave the loop: an exception out of it stops the whole api
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                if (!outage.Note(ex, "receipt-read-cleaner")) logger.LogWarning(ex, "old receipt readings could not be removed; the next cycle tries again");
            }
            await Task.Delay(Poll, time, stoppingToken);
        }
    }

    internal async Task RunOnceAsync(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var now = time.GetUtcNow();
        await PhotoReads.ForgetOldAsync(db, now, ct);
        await ReceiptReadOutcomes.ForgetOldAsync(db, now, ct);
    }
}
