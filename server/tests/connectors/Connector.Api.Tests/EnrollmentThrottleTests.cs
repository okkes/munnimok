using System.Net;
using Connector.Kit.Errors;
using Connector.Kit.Hosting;
using Connector.Kit.Hosting.Auth;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Connector.Api.Tests.Infrastructure;

namespace Connector.Api.Tests;

/// POST /agent/v1/enroll takes nothing but a code: wrong ones are counted for every caller together, since behind the
/// proxy every caller has the same address
[Collection(ShopApiCollection.Name)]
public sealed class EnrollmentThrottleTests(ShopApiFactory factory)
{
    [Fact]
    public async Task Wrong_codes_past_the_budget_pause_every_enrollment_until_the_window_ends()
    {
        var clock = new MovableClock(DateTimeOffset.UtcNow);
        var throttle = Throttle(failures: 2, clock);
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services.AddSingleton(throttle)));
        var code = $"AGNT-THRT-{Guid.NewGuid():N}"[..24];
        using (var scope = host.Services.CreateScope())
        {
            await scope.ServiceProvider.GetRequiredService<AgentAuth>()
                .SeedStandingEnrollmentAsync(code, ConnectorOptions.FleetSubject, "fleet", CancellationToken.None);
        }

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

    [Fact]
    public async Task A_redemption_in_flight_holds_its_share_and_a_redeemed_code_gives_it_back()
    {
        var throttle = Throttle(failures: 1, new MovableClock(DateTimeOffset.UtcNow));
        var checking = new TaskCompletionSource<string>();

        var first = throttle.RedeemAsync(() => checking.Task);
        var refused = await Assert.ThrowsAsync<ConnectorException>(() => throttle.RedeemAsync(() => Task.FromResult("second")));
        Assert.Equal(ErrorCode.RateLimited, refused.Code);

        checking.SetResult("first");
        Assert.Equal("first", await first);
        for (var i = 0; i < 5; i++) Assert.Equal("again", await throttle.RedeemAsync(() => Task.FromResult("again")));

        await Assert.ThrowsAsync<ConnectorException>(() => throttle.RedeemAsync<string>(() => throw ConnectorException.InvalidRequest("unknown code")));
        var spent = await Assert.ThrowsAsync<ConnectorException>(() => throttle.RedeemAsync(() => Task.FromResult("right code")));
        Assert.Equal(ErrorCode.RateLimited, spent.Code);
    }

    [Fact]
    public async Task A_failure_that_is_no_verdict_on_the_code_spends_nothing()
    {
        var throttle = Throttle(failures: 1, new MovableClock(DateTimeOffset.UtcNow));

        await Assert.ThrowsAsync<OperationCanceledException>(() => throttle.RedeemAsync<string>(() => throw new OperationCanceledException()));

        Assert.Equal("redeemed", await throttle.RedeemAsync(() => Task.FromResult("redeemed")));
    }

    private static EnrollmentThrottle Throttle(int failures, TimeProvider clock) =>
        new(Options.Create(new ConnectorOptions { EnrollmentFailuresPerWindow = failures }), clock);

    private static Task<HttpResponseMessage> EnrollAsync(HttpClient http, string code) =>
        http.SendAsync(Wire.Post("/agent/v1/enroll", new
        {
            code,
            name = "throttle probe",
            capabilities = new { providers = Array.Empty<string>(), @class = "byo" },
        }));

    private sealed class MovableClock(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset _now = start;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan by) => _now += by;
    }
}
