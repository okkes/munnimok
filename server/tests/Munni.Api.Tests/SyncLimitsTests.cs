using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

[Collection(MovesMegabytes.Name)]
public class SyncLimitsTests : IClassFixture<SyncApiFactory>
{
    private static readonly Guid Ann = Guid.NewGuid();
    private static readonly Guid Ben = Guid.NewGuid();
    private readonly SyncApiFactory _factory;

    public SyncLimitsTests(SyncApiFactory factory) => _factory = factory;

    private sealed class Clock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class Lines : ILogger<SyncUsage>
    {
        public readonly List<string> Said = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Said.Add(formatter(state, exception));
    }

    private static SyncLimits Small => new(SpacesTotal: 3, SpacesPerDay: 2, DevicesKept: 2, PushBytesPerDay: 1000, PushRowsPerDay: 10);

    private static async Task<HttpStatusCode> StatusOf(IResult result)
    {
        var http = new DefaultHttpContext { RequestServices = new ServiceCollection().AddLogging().BuildServiceProvider() };
        http.Response.Body = new MemoryStream();
        await result.ExecuteAsync(http);
        return (HttpStatusCode)http.Response.StatusCode;
    }

    [Fact]
    public void Every_limit_has_a_default_and_each_is_read_from_configuration()
    {
        var plain = SyncLimits.From(new ConfigurationBuilder().Build());
        Assert.Equal(new SyncLimits(50, 20, 25, 1024L * 1024 * 1024, 200_000), plain);

        var set = SyncLimits.From(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["SyncLimits:SpacesTotal"] = "7",
            ["SyncLimits:SpacesPerDay"] = "6",
            ["SyncLimits:DevicesKept"] = "5",
            ["SyncLimits:PushBytesPerDay"] = "4000000000",
            ["SyncLimits:PushRowsPerDay"] = "3",
        }).Build());
        Assert.Equal(new SyncLimits(7, 6, 5, 4_000_000_000, 3), set);

        // a test host runs without limits unless a test sets one
        var test = SyncLimits.From(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Auth:TestMode"] = "true",
            ["SyncLimits:PushRowsPerDay"] = "9",
        }).Build());
        Assert.Equal(int.MaxValue, test.SpacesTotal);
        Assert.Equal(9, test.PushRowsPerDay);
    }

    [Fact]
    public async Task A_person_pushes_until_the_day_is_spent_and_another_keeps_their_own_budget()
    {
        var usage = new SyncUsage(Small, new Clock(new DateTimeOffset(2026, 3, 1, 22, 0, 0, TimeSpan.Zero)), new Lines());

        usage.NotePush(Ann, 999, 1);
        Assert.Null(usage.PushRefusal(Ann));
        usage.NotePush(Ann, 1, 1);
        Assert.Equal(HttpStatusCode.TooManyRequests, await StatusOf(usage.PushRefusal(Ann)!));
        Assert.Null(usage.PushRefusal(Ben));

        usage.NotePush(Ben, 0, 9);
        Assert.Null(usage.PushRefusal(Ben));
        usage.NotePush(Ben, 0, 1);
        Assert.NotNull(usage.PushRefusal(Ben));
        Assert.Equal(TimeSpan.FromHours(2), usage.UntilTomorrow());
    }

    [Fact]
    public void A_new_day_starts_every_count_again()
    {
        var clock = new Clock(new DateTimeOffset(2026, 3, 1, 23, 59, 0, TimeSpan.Zero));
        var usage = new SyncUsage(Small, clock, new Lines());
        usage.NotePush(Ann, 1000, 10);
        usage.NoteSpace(Ann);
        usage.NoteSpace(Ann);
        Assert.NotNull(usage.PushRefusal(Ann));
        Assert.NotNull(usage.SpaceRefusal(Ann));

        clock.Now = clock.Now.AddMinutes(1);
        Assert.Null(usage.PushRefusal(Ann));
        Assert.Null(usage.SpaceRefusal(Ann));
    }

    [Fact]
    public void A_limit_is_logged_once_a_day_when_passed_80_percent_and_once_when_hit_without_naming_anyone()
    {
        var lines = new Lines();
        var usage = new SyncUsage(Small, new Clock(new DateTimeOffset(2026, 3, 1, 12, 0, 0, TimeSpan.Zero)), lines);

        usage.NotePush(Ann, 0, 7);
        Assert.Empty(lines.Said);
        usage.NotePush(Ann, 0, 1);
        usage.NotePush(Ann, 0, 1);
        Assert.Equal(["sync limit push-rows-per-day passed 80 %: 8 of 10"], lines.Said);

        usage.NotePush(Ann, 0, 1);
        usage.PushRefusal(Ann);
        usage.PushRefusal(Ann);
        Assert.Equal("sync limit push-rows-per-day reached: 10 of 10", lines.Said[^1]);
        Assert.Equal(2, lines.Said.Count);
        Assert.DoesNotContain(lines.Said, line => line.Contains(Ann.ToString(), StringComparison.Ordinal));
    }

    private static HttpClient ClientFor(WebApplicationFactory<Program> host, string sub)
    {
        var client = host.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private static PushRequest Push(string spaceId, int count = 1) => new("dev1", [.. Enumerable.Range(0, count).Select(i =>
        new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "category", $"cat{i}",
            new() { ["name"] = JsonSerializer.SerializeToElement("Groceries") }, $"00000010{i}-0000-devA"))]);

    private static async Task<JsonElement> Answer(HttpResponseMessage response) =>
        await response.Content.ReadFromJsonAsync<JsonElement>();

    [Fact]
    public async Task A_new_space_past_the_count_is_never_taken_while_the_spaces_a_person_has_go_on()
    {
        using var host = _factory.WithWebHostBuilder(b => b.UseSetting("SyncLimits:SpacesTotal", "2"));
        var ann = ClientFor(host, $"ann_{Guid.NewGuid():N}");
        var first = $"space_{Guid.NewGuid():N}";
        Assert.True((await ann.PostAsJsonAsync($"/sync/{first}/push", Push(first))).IsSuccessStatusCode);
        var second = $"space_{Guid.NewGuid():N}";
        Assert.True((await ann.PostAsJsonAsync($"/sync/{second}/push", Push(second))).IsSuccessStatusCode);

        var third = $"space_{Guid.NewGuid():N}";
        var refused = await ann.PostAsJsonAsync($"/sync/{third}/push", Push(third));
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, refused.StatusCode);
        var body = await Answer(refused);
        Assert.Equal("limit", body.GetProperty("error").GetString());
        Assert.Equal(SyncLimits.CodeSpacesTotal, body.GetProperty("limit").GetString());
        Assert.Equal(2, body.GetProperty("max").GetInt64());
        Assert.Equal(2, body.GetProperty("used").GetInt64());

        Assert.True((await ann.PostAsJsonAsync($"/sync/{first}/push", Push(first))).IsSuccessStatusCode);
        var ben = ClientFor(host, $"ben_{Guid.NewGuid():N}");
        Assert.True((await ben.PostAsJsonAsync($"/sync/{third}/push", Push(third))).IsSuccessStatusCode);
    }

    [Fact]
    public async Task A_new_space_past_the_days_count_waits_for_tomorrow()
    {
        using var host = _factory.WithWebHostBuilder(b => b.UseSetting("SyncLimits:SpacesPerDay", "1"));
        var ann = ClientFor(host, $"ann_{Guid.NewGuid():N}");
        var first = $"space_{Guid.NewGuid():N}";
        Assert.True((await ann.PostAsJsonAsync($"/sync/{first}/push", Push(first))).IsSuccessStatusCode);

        var second = $"space_{Guid.NewGuid():N}";
        var later = await ann.PostAsJsonAsync($"/sync/{second}/push", Push(second));
        Assert.Equal(HttpStatusCode.TooManyRequests, later.StatusCode);
        Assert.True(later.Headers.RetryAfter?.Delta > TimeSpan.Zero);
        Assert.Equal(SyncLimits.CodeSpacesPerDay, (await Answer(later)).GetProperty("limit").GetString());
    }

    [Fact]
    public async Task A_person_whose_days_changes_are_spent_is_asked_to_come_back_tomorrow_and_nothing_is_kept()
    {
        using var host = _factory.WithWebHostBuilder(b => b.UseSetting("SyncLimits:PushRowsPerDay", "3"));
        var ann = ClientFor(host, $"ann_{Guid.NewGuid():N}");
        var space = $"space_{Guid.NewGuid():N}";
        Assert.True((await ann.PostAsJsonAsync($"/sync/{space}/push", Push(space, 2))).IsSuccessStatusCode);
        // under the limit when it starts: the push is taken whole
        Assert.True((await ann.PostAsJsonAsync($"/sync/{space}/push", Push(space, 2))).IsSuccessStatusCode);

        var later = await ann.PostAsJsonAsync($"/sync/{space}/push", Push(space));
        Assert.Equal(HttpStatusCode.TooManyRequests, later.StatusCode);
        var seconds = later.Headers.RetryAfter?.Delta?.TotalSeconds ?? 0;
        Assert.InRange(seconds, 1, 24 * 3600);
        var body = await Answer(later);
        Assert.Equal(SyncLimits.CodePushRowsPerDay, body.GetProperty("limit").GetString());
        Assert.Equal(3, body.GetProperty("max").GetInt64());
        Assert.Equal(4, body.GetProperty("used").GetInt64());

        var pull = await ann.GetFromJsonAsync<PullResponse>($"/sync/{space}/pull?since=0");
        Assert.Equal(4, pull!.Ops.Count);
        var ben = ClientFor(host, $"ben_{Guid.NewGuid():N}");
        var own = $"space_{Guid.NewGuid():N}";
        Assert.True((await ben.PostAsJsonAsync($"/sync/{own}/push", Push(own, 3))).IsSuccessStatusCode);
    }

    [Fact]
    public async Task What_a_push_stores_counts_against_the_days_bytes()
    {
        using var host = _factory.WithWebHostBuilder(b => b.UseSetting("SyncLimits:PushBytesPerDay", "40"));
        var ann = ClientFor(host, $"ann_{Guid.NewGuid():N}");
        var space = $"space_{Guid.NewGuid():N}";
        var push = Push(space);
        Assert.True((await ann.PostAsJsonAsync($"/sync/{space}/push", push)).IsSuccessStatusCode);
        // the same changes again store nothing
        Assert.True((await ann.PostAsJsonAsync($"/sync/{space}/push", push)).IsSuccessStatusCode);
        Assert.True((await ann.PostAsJsonAsync($"/sync/{space}/push", Push(space))).IsSuccessStatusCode);

        var later = await ann.PostAsJsonAsync($"/sync/{space}/push", Push(space));
        Assert.Equal(HttpStatusCode.TooManyRequests, later.StatusCode);
        Assert.Equal(SyncLimits.CodePushBytesPerDay, (await Answer(later)).GetProperty("limit").GetString());
    }
}
