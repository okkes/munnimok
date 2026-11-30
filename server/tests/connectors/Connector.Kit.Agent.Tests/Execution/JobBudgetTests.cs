using Connector.Kit.Agent.Execution;

namespace Connector.Kit.Agent.Tests;

public class JobBudgetTests
{
    private static readonly TimeSpan Budget = TimeSpan.FromMilliseconds(300);

    // a challenge still open: the park is ended by its scope, never by the expiry
    private static readonly DateTimeOffset Far = DateTimeOffset.UtcNow.AddHours(1);

    // a wait that hangs after its challenge ran out (a live view that will not close) would hold the budget still for good
    [Fact]
    public async Task A_park_does_not_outlast_the_challenge_it_waits_on()
    {
        using var budget = new JobBudget(Budget, TimeProvider.System);
        using var stop = new CancellationTokenSource();
        var watching = budget.WatchAsync(stop.Token);

        var expiry = DateTimeOffset.UtcNow + (Budget * 2);
        using var neverLeft = budget.Park(expiry);

        await watching.WaitAsync(TimeSpan.FromSeconds(10));

        Assert.True(budget.Expired);
        Assert.True(DateTimeOffset.UtcNow >= expiry, "the budget ran out while the challenge was still open");
        Assert.True(budget.HumanWait <= Budget * 2, $"the wait counted past the expiry: {budget.HumanWait}");
    }

    [Fact]
    public async Task A_job_that_only_works_dies_when_its_budget_runs_out()
    {
        using var budget = new JobBudget(Budget, TimeProvider.System);
        using var stop = new CancellationTokenSource();
        var watching = budget.WatchAsync(stop.Token);

        await watching.WaitAsync(TimeSpan.FromSeconds(10));

        Assert.True(budget.Expired);
        Assert.Equal(TimeSpan.Zero, budget.HumanWait);
    }

    [Fact]
    public async Task Time_parked_on_a_human_does_not_count_against_the_budget()
    {
        using var budget = new JobBudget(Budget, TimeProvider.System);
        using var stop = new CancellationTokenSource();
        var watching = budget.WatchAsync(stop.Token);

        using (budget.Park(Far))
        {
            await Task.Delay(Budget * 4);
            Assert.False(budget.Expired);
        }

        await watching.WaitAsync(TimeSpan.FromSeconds(10));

        Assert.True(budget.Expired);
        Assert.True(budget.HumanWait >= Budget * 3, $"human wait was only {budget.HumanWait}");
    }

    [Fact]
    public async Task The_budget_resumes_the_moment_the_answer_arrives()
    {
        using var budget = new JobBudget(TimeSpan.FromSeconds(30), TimeProvider.System);
        using var stop = new CancellationTokenSource();
        var watching = budget.WatchAsync(stop.Token);

        using (budget.Park(Far)) await Task.Delay(200);

        var afterPark = budget.HumanWait;
        await Task.Delay(200);

        Assert.False(budget.Expired);
        Assert.Equal(afterPark, budget.HumanWait);

        await stop.CancelAsync();
        await watching.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.False(budget.Expired);
    }

    [Fact]
    public async Task Overlapping_parks_cannot_leave_the_budget_suspended()
    {
        using var budget = new JobBudget(Budget, TimeProvider.System);
        using var stop = new CancellationTokenSource();
        var watching = budget.WatchAsync(stop.Token);

        var outer = budget.Park(Far);
        var inner = budget.Park(Far);
        inner.Dispose();

        await Task.Delay(Budget * 2);
        Assert.False(budget.Expired);

        outer.Dispose();
        await watching.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.True(budget.Expired);
    }

    [Fact]
    public async Task A_job_that_ends_first_is_never_reported_as_a_timeout()
    {
        using var budget = new JobBudget(TimeSpan.FromSeconds(30), TimeProvider.System);
        using var stop = new CancellationTokenSource();
        var watching = budget.WatchAsync(stop.Token);

        await stop.CancelAsync();
        await watching.WaitAsync(TimeSpan.FromSeconds(10));

        Assert.False(budget.Expired);
    }
}
