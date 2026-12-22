using System.Net;
using Connector.Kit.Errors;
using Connector.Kit.Hosting;
using Connector.Kit.Hosting.Auth;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Connector.Api.Tests.Infrastructure;

namespace Connector.Api.Tests;

/// POST /agent/v1/enroll takes nothing but a code: wrong ones are counted per caller, by the address the environment's
/// own proxy saw; every caller together is only watched
[Collection(ShopApiCollection.Name)]
public sealed class EnrollmentThrottleTests(ShopApiFactory factory)
{
    /// <summary>The environment's own reverse proxy, as the deployed stack names it.</summary>
    private const string Proxy = "10.9.0.1";

    [Fact]
    public async Task Wrong_codes_past_the_budget_pause_every_enrollment_until_the_window_ends()
    {
        var clock = new MovableClock(DateTimeOffset.UtcNow);
        var throttle = Throttle(failures: 2, clock);
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services.AddSingleton(throttle)));
        var code = await SeedCodeAsync(host);

        using var http = host.CreateClient();
        using (var wrong = await EnrollAsync(http, "AGNT-WRNG-0001")) Assert.Equal(HttpStatusCode.BadRequest, wrong.StatusCode);
        using (var wrong = await EnrollAsync(http, "AGNT-WRNG-0002")) Assert.Equal(HttpStatusCode.BadRequest, wrong.StatusCode);

        // the right code too: telling it apart would be the very check the pause is there to stop
        using var paused = await EnrollAsync(http, code);
        var error = await ErrorEnvelope.AssertAsync(paused, HttpStatusCode.TooManyRequests, "rate_limited");
        Assert.InRange(error.GetProperty("retry_after_seconds").GetInt32(), 1, 60);

        clock.Advance(TimeSpan.FromSeconds(60));
        using var enrolled = await EnrollAsync(http, code);
        Assert.Equal(HttpStatusCode.OK, enrolled.StatusCode);
    }

    // behind the proxy every caller once had its address: one guesser paused every agent's enrollment
    [Fact]
    public async Task One_guesser_behind_the_proxy_pauses_only_itself()
    {
        using var host = Behind(Proxy, Throttle(failures: 2, new MovableClock(DateTimeOffset.UtcNow)));
        var code = await SeedCodeAsync(host);

        Assert.Equal(StatusCodes.Status400BadRequest, await EnrollAsync(host, "AGNT-WRNG-0003", Proxy, "198.51.100.7"));
        Assert.Equal(StatusCodes.Status400BadRequest, await EnrollAsync(host, "AGNT-WRNG-0004", Proxy, "198.51.100.7"));
        Assert.Equal(StatusCodes.Status429TooManyRequests, await EnrollAsync(host, "AGNT-WRNG-0005", Proxy, "198.51.100.7"));

        Assert.Equal(StatusCodes.Status200OK, await EnrollAsync(host, code, Proxy, "198.51.100.8"));
    }

    [Fact]
    public async Task A_forwarded_address_from_a_peer_that_is_not_the_proxy_buys_no_fresh_budget()
    {
        using var host = Behind(Proxy, Throttle(failures: 2, new MovableClock(DateTimeOffset.UtcNow)));
        const string direct = "203.0.113.20";

        Assert.Equal(StatusCodes.Status400BadRequest, await EnrollAsync(host, "AGNT-WRNG-0006", direct, "198.51.100.11"));
        Assert.Equal(StatusCodes.Status400BadRequest, await EnrollAsync(host, "AGNT-WRNG-0007", direct, "198.51.100.12"));
        Assert.Equal(StatusCodes.Status429TooManyRequests, await EnrollAsync(host, "AGNT-WRNG-0008", direct, "198.51.100.13"));

        // through the proxy, an address written in front of the one the proxy appended is the caller's word too
        Assert.Equal(StatusCodes.Status400BadRequest, await EnrollAsync(host, "AGNT-WRNG-0009", Proxy, "198.51.100.21"));
        Assert.Equal(StatusCodes.Status400BadRequest, await EnrollAsync(host, "AGNT-WRNG-0010", Proxy, "198.51.100.21"));
        Assert.Equal(
            StatusCodes.Status429TooManyRequests,
            await EnrollAsync(host, "AGNT-WRNG-0011", Proxy, "198.51.100.22, 198.51.100.21"));
    }

    // a ceiling for every caller together would let anyone's guessing refuse every agent's enrollment
    [Fact]
    public async Task Many_callers_guessing_together_are_reported_and_a_right_code_is_still_taken()
    {
        var logger = new Recorded();
        var throttle = new EnrollmentThrottle(
            Options.Create(new ConnectorOptions { EnrollmentFailuresPerWindow = 10, EnrollmentFailuresPerWindowEveryone = 3 }),
            new MovableClock(DateTimeOffset.UtcNow),
            logger);

        for (var i = 1; i <= 4; i++)
        {
            var wrong = await Assert.ThrowsAsync<ConnectorException>(() => throttle.RedeemAsync<string>(
                IPAddress.Parse($"198.51.100.{30 + i}"), () => throw ConnectorException.InvalidRequest("unknown code")));
            Assert.Equal(ErrorCode.InvalidRequest, wrong.Code);
        }

        Assert.Equal("right code", await throttle.RedeemAsync(IPAddress.Parse("198.51.100.40"), () => Task.FromResult("right code")));
        Assert.Equal(1, logger.Warnings);
    }

    [Fact]
    public async Task A_redemption_in_flight_holds_its_share_and_a_redeemed_code_gives_it_back()
    {
        var throttle = Throttle(failures: 1, new MovableClock(DateTimeOffset.UtcNow));
        var checking = new TaskCompletionSource<string>();

        var first = throttle.RedeemAsync(null, () => checking.Task);
        var refused = await Assert.ThrowsAsync<ConnectorException>(() => throttle.RedeemAsync(null, () => Task.FromResult("second")));
        Assert.Equal(ErrorCode.RateLimited, refused.Code);

        checking.SetResult("first");
        Assert.Equal("first", await first);
        for (var i = 0; i < 5; i++) Assert.Equal("again", await throttle.RedeemAsync(null, () => Task.FromResult("again")));

        await Assert.ThrowsAsync<ConnectorException>(() => throttle.RedeemAsync<string>(null, () => throw ConnectorException.InvalidRequest("unknown code")));
        var spent = await Assert.ThrowsAsync<ConnectorException>(() => throttle.RedeemAsync(null, () => Task.FromResult("right code")));
        Assert.Equal(ErrorCode.RateLimited, spent.Code);
    }

    [Fact]
    public async Task A_failure_that_is_no_verdict_on_the_code_spends_nothing()
    {
        var throttle = Throttle(failures: 1, new MovableClock(DateTimeOffset.UtcNow));

        await Assert.ThrowsAsync<OperationCanceledException>(() => throttle.RedeemAsync<string>(null, () => throw new OperationCanceledException()));

        Assert.Equal("redeemed", await throttle.RedeemAsync(null, () => Task.FromResult("redeemed")));
    }

    private static EnrollmentThrottle Throttle(int failures, TimeProvider clock) =>
        new(Options.Create(new ConnectorOptions { EnrollmentFailuresPerWindow = failures }), clock, NullLogger<EnrollmentThrottle>.Instance);

    private WebApplicationFactory<Program> Behind(string proxy, EnrollmentThrottle throttle) =>
        factory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("TrustedProxies:0", proxy);
            builder.ConfigureTestServices(services =>
            {
                services.AddSingleton(throttle);
                services.AddTransient<IStartupFilter, Peer>();
            });
        });

    private static async Task<string> SeedCodeAsync(WebApplicationFactory<Program> host)
    {
        var code = $"AGNT-THRT-{Guid.NewGuid():N}"[..24];
        using var scope = host.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<AgentAuth>()
            .SeedStandingEnrollmentAsync(code, ConnectorOptions.FleetSubject, "fleet", CancellationToken.None);
        return code;
    }

    private static Task<HttpResponseMessage> EnrollAsync(HttpClient http, string code) =>
        http.SendAsync(Wire.Post("/agent/v1/enroll", Body(code)));

    private static async Task<int> EnrollAsync(WebApplicationFactory<Program> host, string code, string peer, string forwardedFor)
    {
        using var http = host.CreateClient();
        using var request = Wire.Post("/agent/v1/enroll", Body(code));
        request.AddHeader(Peer.Header, peer);
        request.AddHeader("X-Forwarded-For", forwardedFor);
        using var answered = await http.SendAsync(request);
        return (int)answered.StatusCode;
    }

    private static object Body(string code) => new
    {
        code,
        name = "throttle probe",
        capabilities = new { providers = Array.Empty<string>(), @class = "byo" },
    };

    /// the test server leaves the connection's address empty, and the forwarded-headers step believes any header from an
    /// unknown peer: a test names the peer the way a socket would
    private sealed class Peer : IStartupFilter
    {
        public const string Header = "X-Test-Peer";

        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((http, after) =>
            {
                if (http.Request.Headers.TryGetValue(Header, out var peer)) http.Connection.RemoteIpAddress = IPAddress.Parse(peer.ToString());
                return after(http);
            });
            next(app);
        };
    }

    private sealed class Recorded : ILogger<EnrollmentThrottle>
    {
        public int Warnings { get; private set; }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (logLevel == LogLevel.Warning) Warnings++;
        }
    }

    private sealed class MovableClock(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset _now = start;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan by) => _now += by;
    }
}
