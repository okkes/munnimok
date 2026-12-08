namespace Munni.Api.Tests;

public class KeyedLockTests
{
    [Fact]
    public async Task One_key_is_held_by_one_at_a_time_and_handed_on_when_it_is_let_go()
    {
        var key = $"k-{Guid.NewGuid():N}";
        var first = await KeyedLock.AcquireAsync(key);
        var second = KeyedLock.AcquireAsync(key);
        Assert.False(second.IsCompleted);

        first.Dispose();
        // letting go twice hands the key on once
        first.Dispose();
        using var held = await second.WaitAsync(TimeSpan.FromSeconds(5));

        var third = KeyedLock.AcquireAsync(key);
        Assert.False(third.IsCompleted);
        held.Dispose();
        (await third.WaitAsync(TimeSpan.FromSeconds(5))).Dispose();
    }

    [Fact]
    public async Task Another_key_does_not_wait()
    {
        using var one = await KeyedLock.AcquireAsync($"a-{Guid.NewGuid():N}");
        using var other = await KeyedLock.AcquireAsync($"b-{Guid.NewGuid():N}").WaitAsync(TimeSpan.FromSeconds(5));
        Assert.NotNull(other);
    }

    [Fact]
    public async Task A_wait_that_is_given_up_leaves_the_key_usable()
    {
        var key = $"c-{Guid.NewGuid():N}";
        var holder = await KeyedLock.AcquireAsync(key);
        using var gaveUp = new CancellationTokenSource();
        var waiting = KeyedLock.AcquireAsync(key, gaveUp.Token);
        await gaveUp.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting);

        holder.Dispose();
        (await KeyedLock.AcquireAsync(key).WaitAsync(TimeSpan.FromSeconds(5))).Dispose();
    }

    [Fact]
    public async Task Many_at_once_never_overlap()
    {
        var key = $"d-{Guid.NewGuid():N}";
        var inside = 0;
        var overlapped = false;
        await Task.WhenAll(Enumerable.Range(0, 40).Select(async _ =>
        {
            using var held = await KeyedLock.AcquireAsync(key);
            if (Interlocked.Increment(ref inside) > 1) overlapped = true;
            await Task.Yield();
            Interlocked.Decrement(ref inside);
        }));
        Assert.False(overlapped);
    }
}
