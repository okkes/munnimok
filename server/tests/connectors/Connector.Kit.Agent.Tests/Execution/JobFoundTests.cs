using Connector.Kit.Jobs;

namespace Connector.Kit.Agent.Tests;

public class JobFoundTests
{
    [Fact]
    public async Task The_count_an_adapter_reports_rides_the_progress_post_under_its_step()
    {
        using var rig = new TestRig(new ScriptedAdapter((ctx, _) =>
        {
            ctx.Progress(JobStep.Downloading);
            ctx.Found(12);
            ctx.Found(40);
            ctx.Progress(JobStep.Parsing);
            return Task.CompletedTask;
        }));

        await rig.RunAsync(TestRig.Login(budgetSeconds: 30)).WaitAsync(TimeSpan.FromSeconds(30));

        var posts = rig.Control.Progress;

        Assert.Contains(posts, p => p.Step == JobStep.Downloading && p.Found == 12);
        Assert.Contains(posts, p => p.Step == JobStep.Downloading && p.Found == 40);
        Assert.Contains(posts, p => p.Step == JobStep.Parsing && p.Found == 40);
        Assert.All(posts.TakeWhile(p => p.Step != JobStep.Downloading || p.Found is null), p => Assert.Null(p.Found));
    }

    [Fact]
    public async Task Every_post_carries_all_the_lines_so_far()
    {
        using var rig = new TestRig(new ScriptedAdapter((ctx, _) =>
        {
            ctx.Fetching(account: null, new DateOnly(2026, 9, 1), new DateOnly(2026, 9, 30));
            ctx.Fetched(account: null, 12);
            return Task.CompletedTask;
        }));

        await rig.RunAsync(TestRig.Login(budgetSeconds: 30)).WaitAsync(TimeSpan.FromSeconds(30));

        var last = rig.Control.Progress[^1].Log;

        Assert.Equal([JobLogKind.Opening, JobLogKind.Fetching, JobLogKind.Fetched], last.Select(line => line.Kind));
        Assert.Equal(12, last[2].Count);
    }

    [Fact]
    public async Task An_adapter_that_never_counted_posts_no_count()
    {
        using var rig = new TestRig(new ScriptedAdapter((ctx, _) =>
        {
            ctx.Progress(JobStep.Downloading);
            return Task.CompletedTask;
        }));

        await rig.RunAsync(TestRig.Login(budgetSeconds: 30)).WaitAsync(TimeSpan.FromSeconds(30));

        Assert.NotEmpty(rig.Control.Progress);
        Assert.All(rig.Control.Progress, p => Assert.Null(p.Found));
    }
}
