namespace Connector.Kit.Agent.Execution;

// a browser call takes no cancellation token and may never answer: whatever must end is waited for through here
internal static class Bounded
{
    /// <summary>False when the limit passed first. The work then goes on with nobody waiting for it.</summary>
    public static async Task<bool> CameBackAsync(Task work, TimeSpan within, TimeProvider time)
    {
        ArgumentNullException.ThrowIfNull(work);
        ArgumentNullException.ThrowIfNull(time);

        if (work.IsCompleted) return true;

        using var settled = new CancellationTokenSource();
        var limit = Task.Delay(within, time, settled.Token);

        await Task.WhenAny(work, limit).ConfigureAwait(false);
        await settled.CancelAsync().ConfigureAwait(false);

        if (work.IsCompleted) return true;

        // nobody awaits it any more: a late fault must not surface as an unobserved task exception
        _ = work.ContinueWith(
            static abandoned => _ = abandoned.Exception,
            CancellationToken.None,
            TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);

        return false;
    }
}
