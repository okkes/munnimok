using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Data;
using Munni.Api.Social;
using Xunit;

namespace Munni.Api.Tests;

// this factory sets LOW explicit limits: the other factories run TestMode-unlimited so functional suites never throttle
public class RateLimitTests : IClassFixture<RateLimitedApiFactory>
{
    private readonly RateLimitedApiFactory _factory;

    public RateLimitTests(RateLimitedApiFactory factory) => _factory = factory;

    private static int _lastAddress;

    private HttpClient ClientFor(string sub) => SignedIn(_factory.CreateClient(), sub);

    private static HttpClient SignedIn(HttpClient client, string sub)
    {
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    /// a caller reaching the API through the environment's proxy (or, with peer, straight from that address)
    private HttpClient Behind(string forwardedFor, string peer = RateLimitedApiFactory.Proxy)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add(PeerAddress.Header, peer);
        client.DefaultRequestHeaders.Add("X-Forwarded-For", forwardedFor);
        return client;
    }

    // one address per call from the documentation range: the class shares one host, and so its budgets
    private static string NewAddress() => $"198.51.100.{Interlocked.Increment(ref _lastAddress)}";

    private static async Task<bool> RefusedWithinAsync(HttpClient client, string path, int attempts)
    {
        for (var i = 0; i < attempts; i++)
        {
            if ((await client.GetAsync(path)).StatusCode == HttpStatusCode.TooManyRequests) return true;
        }

        return false;
    }

    [Fact]
    public async Task SocialMutations_throttle_after_the_per_minute_budget()
    {
        var client = ClientFor($"limited_{Guid.NewGuid():N}");

        // budget is 2/min here; the first two may fail functionally (unknown target) but must pass the limiter
        for (var i = 0; i < 2; i++)
        {
            var ok = await client.PostAsJsonAsync("/friends/requests", new SendFriendRequest(Guid.NewGuid()));
            Assert.NotEqual(HttpStatusCode.TooManyRequests, ok.StatusCode);
        }

        var throttled = await client.PostAsJsonAsync("/friends/requests", new SendFriendRequest(Guid.NewGuid()));
        Assert.Equal(HttpStatusCode.TooManyRequests, throttled.StatusCode);
        Assert.True(throttled.Headers.Contains("Retry-After"));
    }

    [Fact]
    public async Task GlobalBucket_throttles_a_hammering_user_without_affecting_others()
    {
        var noisy = ClientFor($"noisy_{Guid.NewGuid():N}");
        var quiet = ClientFor($"quiet_{Guid.NewGuid():N}");

        var sawTooMany = false;
        for (var i = 0; i < 9 && !sawTooMany; i++)
            sawTooMany = (await noisy.GetAsync("/me")).StatusCode == HttpStatusCode.TooManyRequests;
        Assert.True(sawTooMany);

        Assert.NotEqual(HttpStatusCode.TooManyRequests, (await quiet.GetAsync("/me")).StatusCode);
    }

    // the API saw the proxy's address for everybody: one loud caller made every other anonymous call fail
    [Fact]
    public async Task Two_anonymous_callers_behind_the_proxy_do_not_share_a_budget()
    {
        var loud = Behind(NewAddress());
        var quiet = Behind(NewAddress());

        Assert.True(await RefusedWithinAsync(loud, "/health", 5));
        Assert.NotEqual(HttpStatusCode.TooManyRequests, (await quiet.GetAsync("/health")).StatusCode);
    }

    [Fact]
    public async Task A_forwarded_address_the_caller_wrote_buys_no_fresh_budget()
    {
        // from a peer that is not the proxy, the header is the caller's own word, whatever it says each time
        var direct = NewAddress();
        var refused = false;
        for (var i = 0; i < 5 && !refused; i++)
        {
            refused = (await Behind(NewAddress(), peer: direct).GetAsync("/health")).StatusCode == HttpStatusCode.TooManyRequests;
        }

        Assert.True(refused);

        // through the proxy, an address written in front of the one the proxy appended is the caller's word too
        var caller = NewAddress();
        Assert.True(await RefusedWithinAsync(Behind(caller), "/health", 5));
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Behind($"{NewAddress()}, {caller}").GetAsync("/health")).StatusCode);
    }

    [Fact]
    public async Task A_signed_in_persons_budget_follows_them_across_addresses()
    {
        var shared = NewAddress();
        var roaming = $"roaming_{Guid.NewGuid():N}";
        Assert.True(await RefusedWithinAsync(SignedIn(Behind(shared), roaming), "/me", 10));

        // a phone moving from Wi-Fi to mobile data is the same person: no second budget
        Assert.Equal(HttpStatusCode.TooManyRequests, (await SignedIn(Behind(NewAddress()), roaming).GetAsync("/me")).StatusCode);

        // and somebody else behind the same address keeps theirs
        Assert.NotEqual(
            HttpStatusCode.TooManyRequests,
            (await SignedIn(Behind(shared), $"neighbour_{Guid.NewGuid():N}").GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task Machine_callers_are_not_throttled_by_peoples_budgets()
    {
        var address = NewAddress();
        Assert.True(await RefusedWithinAsync(SignedIn(Behind(address), $"busy_{Guid.NewGuid():N}"), "/me", 10));
        Assert.True(await RefusedWithinAsync(Behind(address), "/health", 5));

        // the lab's reader, from the same address, past both of those budgets
        var reader = Behind(address);
        var client = $"lab-reader-{Guid.NewGuid():N}";
        reader.DefaultRequestHeaders.Add("X-User-Sub", client);
        reader.DefaultRequestHeaders.Add("X-User-Client", client);
        for (var i = 0; i < 12; i++)
        {
            Assert.NotEqual(HttpStatusCode.TooManyRequests, (await reader.GetAsync("/health")).StatusCode);
        }
    }

    // a first sync on a new device is a long run of pulls: the person's other calls must never be what stops it
    [Fact]
    public async Task Sync_rides_its_own_budget()
    {
        var person = ClientFor($"syncing_{Guid.NewGuid():N}");
        Assert.True(await RefusedWithinAsync(person, "/me", 10));

        for (var i = 0; i < 12; i++)
        {
            Assert.NotEqual(HttpStatusCode.TooManyRequests, (await person.GetAsync("/sync/heads")).StatusCode);
        }
    }

    [Fact]
    public async Task A_route_that_costs_a_vendor_call_rides_a_small_budget_of_its_own()
    {
        var person = ClientFor($"searching_{Guid.NewGuid():N}");

        Assert.True(await RefusedWithinAsync(person, "/geo", 4));
        Assert.NotEqual(HttpStatusCode.TooManyRequests, (await person.GetAsync("/me")).StatusCode);
    }

    // the live routes' large budget is for the person signing in, never a wider door for somebody unknown
    [Fact]
    public async Task An_anonymous_caller_meets_its_own_budget_on_a_live_route_too()
    {
        Assert.True(await RefusedWithinAsync(
            Behind(NewAddress()), "/connectors/mock-store-simple/login/ses_x/challenges/chl_x/live/frame", 5));
    }

    [Fact]
    public async Task A_refusal_says_how_long_to_wait()
    {
        var loud = Behind(NewAddress());
        HttpResponseMessage? last = null;
        for (var i = 0; i < 5 && last?.StatusCode != HttpStatusCode.TooManyRequests; i++) last = await loud.GetAsync("/health");

        Assert.Equal(HttpStatusCode.TooManyRequests, last?.StatusCode);
        Assert.InRange(int.Parse(Assert.Single(last!.Headers.GetValues("Retry-After")), CultureInfo.InvariantCulture), 1, 10);
    }

    // the streamed login polls a frame per request; in the global bucket a minute of signing in
    // starved sync pulls and dropped keystrokes
    [Fact]
    public async Task Live_view_polls_ride_their_own_bucket_and_leave_the_global_one_alone()
    {
        var client = ClientFor($"live_{Guid.NewGuid():N}");

        for (var i = 0; i < 20; i++)
        {
            var frame = await client.GetAsync("/connectors/mock-store-simple/login/ses_x/challenges/chl_x/live/frame?after=0");
            Assert.NotEqual(HttpStatusCode.TooManyRequests, frame.StatusCode);
        }

        Assert.NotEqual(HttpStatusCode.TooManyRequests, (await client.GetAsync("/me")).StatusCode);
    }

    // #429: one request per login, so only how often one opens is bounded: each open holds a stream to the control plane
    [Fact]
    public async Task Live_view_stream_opens_ride_their_own_small_bucket()
    {
        var client = ClientFor($"livestream_{Guid.NewGuid():N}");
        const string stream = "/connectors/mock-store-simple/login/ses_x/challenges/chl_x/live/stream";

        for (var i = 0; i < 3; i++)
        {
            Assert.NotEqual(HttpStatusCode.TooManyRequests, (await client.GetAsync(stream)).StatusCode);
        }

        var refused = await client.GetAsync(stream);
        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);
        Assert.True(refused.Headers.Contains("Retry-After"));

        Assert.NotEqual(HttpStatusCode.TooManyRequests,
            (await client.GetAsync("/connectors/mock-store-simple/login/ses_x/challenges/chl_x/live/frame?after=0")).StatusCode);
        Assert.NotEqual(HttpStatusCode.TooManyRequests, (await client.GetAsync("/me")).StatusCode);
    }

    // #576: in the global bucket a minute of the lab's live view starved every other lab call and taps were dropped as if sent
    [Fact]
    public async Task The_labs_live_view_rides_the_live_bucket_too()
    {
        var client = ClientFor($"lablive_{Guid.NewGuid():N}");

        for (var i = 0; i < 20; i++)
        {
            var frame = await client.GetAsync("/lab/bench/explore/login/ses_x/challenges/chl_x/live/frame?after=0");
            Assert.NotEqual(HttpStatusCode.TooManyRequests, frame.StatusCode);
            using var input = await client.PostAsJsonAsync("/lab/bench/explore/login/ses_x/challenges/chl_x/live/input", new { events = Array.Empty<object>() });
            Assert.NotEqual(HttpStatusCode.TooManyRequests, input.StatusCode);
        }

        Assert.NotEqual(HttpStatusCode.TooManyRequests, (await client.GetAsync("/me")).StatusCode);
    }

    [Theory]
    [InlineData("/sync/%20/pull?since=0")]
    [InlineData("/sync/sp%3Cscript%3E/pull?since=0")]
    [InlineData("/sync/sp.ace/pull?since=0")]
    public async Task Malformed_spaceIds_are_rejected_with_400(string path)
    {
        var client = ClientFor($"shape_{Guid.NewGuid():N}");
        var response = await client.GetAsync(path);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Overlong_spaceIds_are_rejected_with_400()
    {
        var client = ClientFor($"shape_{Guid.NewGuid():N}");
        var response = await client.GetAsync($"/sync/{new string('a', 65)}/pull?since=0");
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Wellformed_spaceIds_pass_the_shape_filter()
    {
        var client = ClientFor($"shape_{Guid.NewGuid():N}");
        var response = await client.GetAsync($"/sync/space_{Guid.NewGuid():N}/pull?since=0");
        Assert.NotEqual(HttpStatusCode.BadRequest, response.StatusCode);
    }
}

public class RateLimitedApiFactory : WebApplicationFactory<Program>
{
    /// <summary>The environment's own reverse proxy, as the deployed stack names it.</summary>
    public const string Proxy = "10.9.0.1";

    protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
    {
        builder.UseSetting("Auth:TestMode", "true");
        builder.UseSetting("Db:AutoMigrate", "false");
        builder.UseSetting("TrustedProxies:0", Proxy);
        builder.UseSetting("RateLimits:Anonymous:Tokens", "3");
        builder.UseSetting("RateLimits:Anonymous:RefillPer10s", "1");
        builder.UseSetting("RateLimits:Person:Tokens", "8");
        builder.UseSetting("RateLimits:Person:RefillPer10s", "1");
        builder.UseSetting("RateLimits:Sync:Tokens", "20");
        builder.UseSetting("RateLimits:Sync:RefillPer10s", "1");
        builder.UseSetting("RateLimits:Costly:Tokens", "2");
        builder.UseSetting("RateLimits:Costly:RefillPer10s", "1");
        builder.UseSetting("RateLimits:Machine:Tokens", "40");
        builder.UseSetting("RateLimits:Machine:RefillPer10s", "1");
        builder.UseSetting("RateLimits:SocialPerMinute", "2");
        builder.UseSetting("RateLimits:LiveStream:Tokens", "3");
        builder.UseSetting("RateLimits:LiveStream:RefillPer10s", "1");
        builder.ConfigureServices(services =>
        {
            services.AddTransient<Microsoft.AspNetCore.Hosting.IStartupFilter, PeerAddress>();
            // /geo must never reach the real vendor from tests
            services.AddHttpClient("geo").ConfigurePrimaryHttpMessageHandler(() => new FakeGeoLookupHandler());
            foreach (var d in services
                         .Where(d =>
                             d.ServiceType == typeof(DbContextOptions<AppDbContext>) ||
                             d.ServiceType == typeof(DbContextOptions) ||
                             d.ServiceType == typeof(AppDbContext) ||
                             d.ServiceType.Name.Contains("IDbContextOptionsConfiguration"))
                         .ToList())
            {
                services.Remove(d);
            }
            services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase("ratelimit-tests"));
        });
    }
}
