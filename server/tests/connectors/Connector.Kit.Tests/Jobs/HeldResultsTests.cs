using System.Collections.Concurrent;
using Connector.Kit.Jobs;
using Xunit;

namespace Connector.Kit.Tests.Jobs;

/// a finished run's result outlives a control plane that stands still for minutes: the run is not done again at the party
public sealed class HeldResultsTests : IDisposable
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(20);
    private static readonly HeldResultLimits Quick = new()
    {
        FirstPause = TimeSpan.FromMilliseconds(5),
        LongestPause = TimeSpan.FromMilliseconds(20),
        KeptFor = TimeSpan.FromMinutes(1),
        KeptRefused = TimeSpan.FromMinutes(1),
    };

    private readonly ConcurrentQueue<string> _handed = new();
    private readonly ConcurrentQueue<string> _landed = new();
    private readonly ConcurrentQueue<string> _letGo = new();
    private volatile HandOver _answer = HandOver.Later;
    private HeldResults? _results;

    public void Dispose() => _results?.Dispose();

    private readonly ConcurrentQueue<HeldNews> _news = new();

    private HeldResults Results(HeldResultLimits limits) => _results = new HeldResults(TimeProvider.System, _news.Enqueue, limits);

    private HeldOffer Offer(string jobId) => new(
        (payload, _) =>
        {
            _handed.Enqueue($"{jobId}:{payload.Length}");
            return Task.FromResult(_answer);
        },
        () => _landed.Enqueue(jobId),
        () =>
        {
            _letGo.Enqueue(jobId);
            return Task.CompletedTask;
        });

    private static async Task UntilAsync(Func<bool> so)
    {
        var until = DateTime.UtcNow + Patience;
        while (!so())
        {
            Assert.True(DateTime.UtcNow < until, "it did not come to that in time");
            await Task.Delay(5);
        }
    }

    [Fact]
    public async Task A_result_that_is_taken_at_once_is_not_kept()
    {
        _answer = HandOver.Taken;
        var results = Results(Quick);

        Assert.True(await results.OfferAsync("job_1", new byte[3], Offer("job_1")));

        Assert.Equal((0, 1), (results.Count, _landed.Count));
    }

    [Fact]
    public async Task A_result_is_offered_until_the_control_plane_has_it_and_lands_once()
    {
        var results = Results(Quick);

        Assert.False(await results.OfferAsync("job_1", new byte[3], Offer("job_1")));
        // past the five tries that used to be all there were
        await UntilAsync(() => _handed.Count > 8);
        Assert.Equal(1, results.Count);

        _answer = HandOver.Taken;
        await UntilAsync(() => !_landed.IsEmpty);

        Assert.Equal(0, results.Count);
        Assert.Equal(["job_1"], _landed);
        Assert.Empty(_letGo);
        Assert.All(_handed, h => Assert.Equal("job_1:3", h));
    }

    [Fact]
    public async Task A_job_that_comes_round_again_gets_the_result_it_already_has()
    {
        var results = Results(Quick);
        _answer = HandOver.Refused;
        await results.OfferAsync("job_1", new byte[3], Offer("job_1"));

        // refused: it waits for the job, and is not offered over and over
        await Task.Delay(Quick.LongestPause * 3);
        Assert.Single(_handed);

        _answer = HandOver.Taken;
        Assert.True(await results.OfferAgainAsync("job_1").WaitAsync(Patience));
        Assert.Equal(["job_1"], _landed);

        Assert.False(await results.OfferAgainAsync("job_1"));
        Assert.False(await results.OfferAgainAsync("job_2"));
    }

    [Fact]
    public async Task A_result_refused_with_the_job_in_hand_is_given_up_and_the_job_is_run()
    {
        var results = Results(Quick);
        _answer = HandOver.Refused;
        await results.OfferAsync("job_1", new byte[3], Offer("job_1"));

        Assert.False(await results.OfferAgainAsync("job_1").WaitAsync(Patience));
        Assert.Equal(0, results.Count);
    }

    [Fact]
    public async Task A_result_nobody_took_in_time_is_let_go_and_says_so()
    {
        var results = Results(Quick with { KeptFor = TimeSpan.FromMilliseconds(60) });

        await results.OfferAsync("job_1", new byte[3], Offer("job_1"));
        await UntilAsync(() => !_letGo.IsEmpty);

        Assert.Equal((0, 0), (results.Count, _landed.Count));
        Assert.Equal(["job_1"], _letGo);
        Assert.Equal("job_1", Assert.Single(_news, n => n.Lost).JobId);
    }

    [Fact]
    public async Task What_is_kept_is_bounded_in_number_and_in_size_and_the_oldest_goes_first()
    {
        var results = Results(Quick with { MaxHeld = 2, MaxBytes = 10 });

        await results.OfferAsync("job_1", new byte[1], Offer("job_1"));
        await results.OfferAsync("job_2", new byte[1], Offer("job_2"));
        await results.OfferAsync("job_3", new byte[1], Offer("job_3"));
        Assert.Equal(["job_1"], _letGo);

        // larger than all the room there is: it is the only one left, not the one that goes
        await results.OfferAsync("job_4", new byte[50], Offer("job_4"));
        Assert.Equal(["job_1", "job_2", "job_3"], _letGo);
        Assert.Equal(1, results.Count);
    }

    [Fact]
    public async Task An_agent_that_stops_offers_once_more_and_one_that_was_given_up_offers_nothing()
    {
        var results = Results(Quick with { FirstPause = TimeSpan.FromMinutes(1), LongestPause = TimeSpan.FromMinutes(1) });
        await results.OfferAsync("job_1", new byte[3], Offer("job_1"));
        _answer = HandOver.Taken;
        await results.FlushAsync(Patience);
        Assert.Equal(["job_1"], _landed);

        _answer = HandOver.Later;
        await results.OfferAsync("job_2", new byte[3], Offer("job_2"));
        results.Clear();
        Assert.Equal(0, results.Count);
        Assert.False(await results.OfferAgainAsync("job_2"));
        Assert.Empty(_letGo);
    }
}
