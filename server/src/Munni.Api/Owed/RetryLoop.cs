using Munni.Api.Data;

namespace Munni.Api.Owed;

/// <summary>How long a step that failed waits for its next try: longer after each, never more than six hours.</summary>
public static class RetryPace
{
    internal static readonly TimeSpan LongestWait = TimeSpan.FromHours(6);

    /// <param name="attempts">the tries so far, the one that just failed among them</param>
    /// <param name="now">the moment it failed</param>
    public static DateTimeOffset Next(int attempts, DateTimeOffset now)
    {
        var wait = TimeSpan.FromMinutes(Math.Pow(2, Math.Min(attempts, 10)));
        return now + (wait < LongestWait ? wait : LongestWait);
    }
}

/// <summary>Looks every minute at what is written down as still to be done, from the moment the API starts.</summary>
public abstract class RetryLoop(TimeProvider time, DatabaseOutage outage, ILogger logger, string work) : BackgroundService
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
                if (!outage.Note(ex, work)) logger.LogError(ex, "{Work}: cycle failed", work);
            }
            await Task.Delay(Poll, time, stoppingToken);
        }
    }

    /// <returns>how many were finished</returns>
    public abstract Task<int> RunOnceAsync(CancellationToken ct);
}
