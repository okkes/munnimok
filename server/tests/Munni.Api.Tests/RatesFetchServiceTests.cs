using System.Net;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Munni.Api.Data;
using Munni.Api.Rates;

namespace Munni.Api.Tests;

/// <summary>the ECB stand-in for the fetch: each file answers what a test gives it, and counts how often it was asked</summary>
internal sealed class EcbFiles : HttpMessageHandler
{
    public Dictionary<EcbFile, string> Bodies { get; } = [];
    public Dictionary<EcbFile, int> Calls { get; } = new() { [EcbFile.Daily] = 0, [EcbFile.Recent] = 0, [EcbFile.Full] = 0 };
    public HttpStatusCode Status { get; set; } = HttpStatusCode.OK;
    public bool Unreachable { get; set; }

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var file = Enum.GetValues<EcbFile>().Single(f => EcbFeed.PathOf(f) == request.RequestUri!.AbsolutePath);
        Calls[file]++;
        if (Unreachable) throw new HttpRequestException("no route to the vendor");
        if (Status != HttpStatusCode.OK || !Bodies.TryGetValue(file, out var body))
            return Task.FromResult(new HttpResponseMessage(Status == HttpStatusCode.OK ? HttpStatusCode.NotFound : Status));
        return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/xml"),
        });
    }
}

internal sealed class StoppedClock(DateTimeOffset now) : TimeProvider
{
    public override DateTimeOffset GetUtcNow() => now;
}

internal sealed class LineLogger<T> : ILogger<T>
{
    public List<string> Lines { get; } = [];

    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
    {
        Lines.Add(formatter(state, exception) + (exception is null ? string.Empty : " +exception"));
    }
}

public sealed class RatesFetchServiceTests : IDisposable
{
    // Fri 24 July 2026 at 17:45 in Frankfurt: the day's fixing is out
    private static readonly DateTimeOffset Friday = new(2026, 7, 24, 15, 45, 0, TimeSpan.Zero);

    private readonly EcbFiles _ecb = new();
    private readonly ServiceProvider _services;

    public RatesFetchServiceTests()
    {
        var name = $"rates-fetch-{Guid.NewGuid():N}";
        var services = new ServiceCollection();
        services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(name));
        services.AddHttpClient(RatesEndpoints.EcbClientName, c => c.BaseAddress = new Uri("https://ecb.test"))
            .ConfigurePrimaryHttpMessageHandler(() => _ecb);
        _services = services.BuildServiceProvider();
        _ecb.Bodies[EcbFile.Full] = RateBookTests.History;
        _ecb.Bodies[EcbFile.Recent] = RateBookTests.Envelope("""
            <Cube time="2026-07-23"><Cube currency="USD" rate="1.0860"/><Cube currency="TRY" rate="37.6000"/></Cube>
            <Cube time="2026-07-22"><Cube currency="USD" rate="1.0850"/><Cube currency="TRY" rate="37.5012"/><Cube currency="JPY" rate="162.45"/></Cube>
            """);
        _ecb.Bodies[EcbFile.Daily] = RateBookTests.Envelope("""
            <Cube time="2026-07-24"><Cube currency="USD" rate="1.0870"/><Cube currency="TRY" rate="37.7000"/></Cube>
            """);
    }

    public void Dispose() => _services.Dispose();

    private RatesFetchService Service(LineLogger<RatesFetchService>? logger = null) => new(
        _services.GetRequiredService<IServiceScopeFactory>(),
        _services.GetRequiredService<IHttpClientFactory>(),
        new StoppedClock(Friday),
        TestOutage.Quiet(),
        logger ?? new LineLogger<RatesFetchService>());

    private async Task<List<ExchangeRate>> StoredAsync()
    {
        using var scope = _services.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<AppDbContext>().ExchangeRates.AsNoTracking().ToListAsync();
    }

    [Fact]
    public async Task An_empty_table_is_filled_from_the_full_history()
    {
        var cycle = await Service().RunOnceAsync(CancellationToken.None);

        Assert.False(cycle.Failed);
        Assert.Equal(9, cycle.Written);
        Assert.Equal(new DateOnly(2026, 7, 22), cycle.Newest);
        Assert.Equal(1, _ecb.Calls[EcbFile.Full]);
        Assert.Equal(9, (await StoredAsync()).Count);
    }

    [Fact]
    public async Task A_restart_reads_the_90_days_once_and_writes_only_what_it_lacked()
    {
        await Service().RunOnceAsync(CancellationToken.None);

        var restarted = await Service().RunOnceAsync(CancellationToken.None);
        var again = await Service().RunOnceAsync(CancellationToken.None);

        Assert.Equal(2, restarted.Written);
        Assert.Equal(0, again.Written);
        Assert.Equal(1, _ecb.Calls[EcbFile.Full]);
        Assert.Equal(2, _ecb.Calls[EcbFile.Recent]);
        Assert.Equal(11, (await StoredAsync()).Count);
    }

    [Fact]
    public async Task The_daily_file_follows_and_a_skipped_day_brings_the_90_days_back()
    {
        var service = Service();
        await service.RunOnceAsync(CancellationToken.None);

        var daily = await service.RunOnceAsync(CancellationToken.None);
        var next = await service.RunOnceAsync(CancellationToken.None);

        Assert.Equal(4, daily.Written);
        Assert.Equal(new DateOnly(2026, 7, 24), daily.Newest);
        Assert.Equal(0, next.Written);
        Assert.Equal(2, _ecb.Calls[EcbFile.Daily]);
        Assert.Equal(1, _ecb.Calls[EcbFile.Recent]);
        Assert.Contains(await StoredAsync(), r => r.Day == new DateOnly(2026, 7, 23) && r.Currency == "USD" && r.PerEur == 1.0860m);
    }

    [Fact]
    public async Task An_ecb_out_of_reach_writes_nothing_and_says_so_in_one_line()
    {
        var logger = new LineLogger<RatesFetchService>();
        _ecb.Unreachable = true;

        var cycle = await Service(logger).RunOnceAsync(CancellationToken.None);

        Assert.True(cycle.Failed);
        Assert.Empty(await StoredAsync());
        var line = Assert.Single(logger.Lines);
        Assert.DoesNotContain("exception", line);
        Assert.DoesNotContain("://", line);
        Assert.DoesNotContain("ecb.test", line);
    }

    [Fact]
    public async Task An_ecb_that_answers_an_error_or_half_a_file_writes_nothing()
    {
        _ecb.Status = HttpStatusCode.ServiceUnavailable;
        Assert.True((await Service().RunOnceAsync(CancellationToken.None)).Failed);

        _ecb.Status = HttpStatusCode.OK;
        _ecb.Bodies[EcbFile.Full] = RateBookTests.History[..(RateBookTests.History.Length / 2)];
        Assert.True((await Service().RunOnceAsync(CancellationToken.None)).Failed);

        Assert.Empty(await StoredAsync());
    }

    [Fact]
    public async Task An_ecb_out_of_reach_keeps_what_the_table_already_holds()
    {
        await Service().RunOnceAsync(CancellationToken.None);
        _ecb.Unreachable = true;

        var cycle = await Service().RunOnceAsync(CancellationToken.None);

        Assert.True(cycle.Failed);
        Assert.Equal(new DateOnly(2026, 7, 22), cycle.Newest);
        Assert.Equal(9, (await StoredAsync()).Count);
    }

    public static TheoryData<string, string?, bool, string> Schedule => new()
    {
        // Thursday 10:00 in Frankfurt, Wednesday's fixing held: wait for today's at 16:30
        { "2026-12-17T09:00:00Z", "2026-12-16", false, "2026-12-17T15:30:00Z" },
        // Thursday 17:00 and today's fixing not out yet: again in half an hour
        { "2026-12-17T16:00:00Z", "2026-12-16", false, "2026-12-17T16:30:00Z" },
        // Friday's fixing held: Monday at 16:30
        { "2026-12-18T16:00:00Z", "2026-12-18", false, "2026-12-21T15:30:00Z" },
        // Saturday: no fixing until Monday
        { "2026-12-19T10:00:00Z", "2026-12-18", false, "2026-12-21T15:30:00Z" },
        // a failed attempt: again in half an hour, whatever the hour
        { "2026-12-17T09:00:00Z", "2026-12-16", true, "2026-12-17T09:30:00Z" },
        // summer time: 16:30 in Frankfurt is 14:30 UTC
        { "2026-07-23T08:00:00Z", "2026-07-22", false, "2026-07-23T14:30:00Z" },
        // an empty table after a cycle that did not fail still waits for the next fixing
        { "2026-12-17T09:00:00Z", null, false, "2026-12-17T15:30:00Z" },
    };

    [Theory]
    [MemberData(nameof(Schedule))]
    public void The_next_attempt_follows_the_ecbs_publication(string now, string? newest, bool failed, string expected)
    {
        var next = RatesFetchService.NextRun(
            DateTimeOffset.Parse(now, System.Globalization.CultureInfo.InvariantCulture),
            newest is null ? null : DateOnly.Parse(newest, System.Globalization.CultureInfo.InvariantCulture),
            failed);

        Assert.Equal(DateTimeOffset.Parse(expected, System.Globalization.CultureInfo.InvariantCulture), next);
    }

    [Theory]
    [InlineData(null, null, true)]
    [InlineData("true", null, false)]
    [InlineData("true", "true", true)]
    [InlineData(null, "false", false)]
    public void The_fetch_runs_by_itself_everywhere_but_a_test_host(string? testMode, string? fetch, bool runs)
    {
        var settings = new Dictionary<string, string?> { ["Auth:TestMode"] = testMode, ["Rates:Fetch"] = fetch };
        var config = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();

        Assert.Equal(runs, RatesFetchService.Enabled(config));
    }
}
