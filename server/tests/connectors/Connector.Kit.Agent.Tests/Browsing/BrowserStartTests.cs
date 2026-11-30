using System.Reflection;
using Connector.Kit.Agent.Browsing;
using Connector.Kit.Errors;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Playwright;

namespace Connector.Kit.Agent.Tests;

// the driver's start has no timeout of its own and takes no token: a start that never answered kept its job for hours
public class BrowserStartTests
{
    [Fact]
    public async Task A_browser_that_does_not_come_up_fails_the_run_instead_of_keeping_it()
    {
        await using var lease = Lease(NeverStarts, TimeSpan.FromMilliseconds(200));

        var refused = await Assert.ThrowsAsync<ConnectorException>(
            () => lease.PageAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(30)));

        // ours, not the provider's: nothing was ever sent to it
        Assert.Equal(ErrorCode.Internal, refused.Code);
        Assert.False(lease.Started);
    }

    [Fact]
    public async Task A_run_told_to_stop_does_not_wait_for_a_start_that_never_answers()
    {
        await using var lease = Lease(NeverStarts, TimeSpan.FromMinutes(10));
        using var stop = new CancellationTokenSource(TimeSpan.FromMilliseconds(200));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => lease.PageAsync(stop.Token).WaitAsync(TimeSpan.FromSeconds(30)));
    }

    [Fact]
    public async Task A_driver_that_comes_up_after_its_lease_is_gone_is_ended()
    {
        var late = new TaskCompletionSource<IPlaywright>(TaskCreationOptions.RunContinuationsAsynchronously);
        var lease = Lease(() => late.Task, TimeSpan.FromMilliseconds(200));

        await Assert.ThrowsAsync<ConnectorException>(
            () => lease.PageAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(30)));
        await lease.DisposeAsync();

        var driver = DispatchProxy.Create<IPlaywright, RecordedDriver>();
        late.SetResult(driver);

        // nobody else holds it any more: left alone it would launch a browser that nothing ever closes
        await ((RecordedDriver)(object)driver).Ended.Task.WaitAsync(TimeSpan.FromSeconds(30));
    }

    private static Task<IPlaywright> NeverStarts() => new TaskCompletionSource<IPlaywright>().Task;

    private static BrowserLease Lease(Func<Task<IPlaywright>> create, TimeSpan startTimeout) => new(
        new BrowserLeaseOptions { StartTimeout = startTimeout },
        new ScreenshotRedactor(TestRig.Manifest, NullLogger.Instance),
        NullLogger.Instance,
        TimeProvider.System,
        create);

    // IPlaywright has dozens of members; the only one a late start may touch is Dispose
    public class RecordedDriver : DispatchProxy
    {
        public TaskCompletionSource Ended { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name == nameof(IDisposable.Dispose))
            {
                Ended.TrySetResult();
                return null;
            }

            throw new InvalidOperationException($"a start whose lease is gone called {targetMethod?.Name}");
        }
    }
}
