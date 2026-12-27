using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Munni.Api.Data;
using Munni.Api.Rates;

namespace Munni.Api.Tests;

/// <summary>a test host whose rates table is filled once by the fetch, started by hand; the ECB is out of reach after that,
/// so every answer below comes from the table</summary>
public class RatesApiFactory : MunniApiFactory
{
    private readonly string _database = $"rates-endpoint-tests-{Guid.NewGuid():N}";
    private readonly Lazy<Task> _filled;

    internal EcbFiles Ecb { get; } = new();

    public RatesApiFactory()
    {
        Ecb.Bodies[EcbFile.Full] = RateBookTests.History;
        _filled = new Lazy<Task>(FillAsync);
    }

    public Task EnsureFilledAsync() => _filled.Value;

    protected virtual bool Fills => true;

    private async Task FillAsync()
    {
        if (!Fills) return;
        var fetch = new RatesFetchService(
            Services.GetRequiredService<IServiceScopeFactory>(), Services.GetRequiredService<IHttpClientFactory>(),
            TimeProvider.System, TestOutage.Quiet(), new LineLogger<RatesFetchService>());
        await fetch.RunOnceAsync(CancellationToken.None);
        Ecb.Unreachable = true;
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("Auth:TestMode", "true");
        builder.UseSetting("Db:AutoMigrate", "false");
        builder.ConfigureServices(services =>
        {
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
            services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(_database));
            services.AddHttpClient(RatesEndpoints.EcbClientName).ConfigurePrimaryHttpMessageHandler(() => Ecb);
        });
    }
}

/// <summary>the first start with the ECB out of reach: nothing was ever fetched</summary>
public class EmptyRatesApiFactory : RatesApiFactory
{
    protected override bool Fills => false;
}

public class RatesEndpointsTests : IClassFixture<RatesApiFactory>
{
    private static readonly string[] DayAnswer = ["date", "base", "rates"];
    private static readonly string[] RangeAnswer = ["source", "base", "from", "to", "days"];
    private static readonly string[] RangeDay = ["date", "rates"];

    private readonly RatesApiFactory _factory;

    public RatesEndpointsTests(RatesApiFactory factory) => _factory = factory;

    private async Task<HttpClient> ClientAsync()
    {
        await _factory.EnsureFilledAsync();
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", "converter");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private static string[] Names(JsonElement element) => element.EnumerateObject().Select(p => p.Name).ToArray();

    [Fact]
    public async Task Rates_require_auth_and_a_wellformed_date()
    {
        var client = await ClientAsync();
        Assert.Equal(HttpStatusCode.Unauthorized, (await _factory.CreateClient().GetAsync("/rates")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _factory.CreateClient().GetAsync("/rates/range?from=2026-07-01&to=2026-07-22&currencies=USD")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/rates?date=22-07-2026")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/rates?date=not-a-date")).StatusCode);
    }

    [Fact]
    public async Task Latest_rates_keep_their_shape_and_include_the_eur_identity()
    {
        var payload = await (await ClientAsync()).GetFromJsonAsync<JsonElement>("/rates");

        Assert.Equal(DayAnswer, Names(payload));
        Assert.Equal("2026-07-22", payload.GetProperty("date").GetString());
        Assert.Equal("EUR", payload.GetProperty("base").GetString());
        var rates = payload.GetProperty("rates");
        Assert.All(rates.EnumerateObject(), p => Assert.Equal(JsonValueKind.Number, p.Value.ValueKind));
        Assert.Equal(1.0850m, rates.GetProperty("USD").GetDecimal());
        Assert.Equal("37.5012", rates.GetProperty("TRY").GetRawText());
        Assert.Equal(162.45m, rates.GetProperty("JPY").GetDecimal());
        // EUR rides along at 1.0 so the client converts any pair EUR-based
        Assert.Equal(1m, rates.GetProperty("EUR").GetDecimal());
        // published last on the 10th: twelve days before the newest fixing
        Assert.False(rates.TryGetProperty("RUB", out _));
    }

    [Fact]
    public async Task Weekend_dates_resolve_to_the_previous_fixing()
    {
        var payload = await (await ClientAsync()).GetFromJsonAsync<JsonElement>("/rates?date=2026-07-18");

        Assert.Equal("2026-07-17", payload.GetProperty("date").GetString());
        Assert.Equal(1.0800m, payload.GetProperty("rates").GetProperty("USD").GetDecimal());
    }

    [Fact]
    public async Task A_currency_the_ecb_stopped_drops_out_after_seven_days()
    {
        var client = await ClientAsync();

        var seventh = await client.GetFromJsonAsync<JsonElement>("/rates?date=2026-07-17");
        var eighth = await client.GetFromJsonAsync<JsonElement>("/rates?date=2026-07-18");

        Assert.Equal(95.1234m, seventh.GetProperty("rates").GetProperty("RUB").GetDecimal());
        Assert.False(eighth.GetProperty("rates").TryGetProperty("RUB", out _));
    }

    [Fact]
    public async Task Old_dates_read_the_full_history_within_seven_days_and_nothing_further()
    {
        var client = await ClientAsync();

        var payload = await client.GetFromJsonAsync<JsonElement>("/rates?date=2024-03-04");

        Assert.Equal("2024-03-01", payload.GetProperty("date").GetString());
        Assert.Equal(32.000m, payload.GetProperty("rates").GetProperty("TRY").GetDecimal());
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/rates?date=2024-03-15")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/rates?date=1998-01-01")).StatusCode);
    }

    [Fact]
    public async Task A_range_answers_every_fixing_day_as_decimal_text_led_by_the_one_before_its_first_day()
    {
        var payload = await (await ClientAsync()).GetFromJsonAsync<JsonElement>(
            "/rates/range?from=2026-07-19&to=2026-07-25&currencies=USD,TRY,JPY,XYZ");

        Assert.Equal(RangeAnswer, Names(payload));
        Assert.Equal("ECB", payload.GetProperty("source").GetString());
        Assert.Equal("EUR", payload.GetProperty("base").GetString());
        Assert.Equal("2026-07-19", payload.GetProperty("from").GetString());
        Assert.Equal("2026-07-25", payload.GetProperty("to").GetString());
        var days = payload.GetProperty("days").EnumerateArray().ToList();
        Assert.Equal(["2026-07-17", "2026-07-22"], days.Select(d => d.GetProperty("date").GetString()));
        Assert.All(days, d => Assert.Equal(RangeDay, Names(d)));
        var last = days[^1].GetProperty("rates");
        Assert.Equal(["JPY", "TRY", "USD"], Names(last).Order(StringComparer.Ordinal));
        Assert.Equal("1.085", last.GetProperty("USD").GetString());
        Assert.Equal("37.5012", last.GetProperty("TRY").GetString());
        Assert.Equal("162.45", last.GetProperty("JPY").GetString());
        Assert.Equal("37.1", days[0].GetProperty("rates").GetProperty("TRY").GetString());
    }

    [Fact]
    public async Task A_range_from_a_fixing_day_starts_on_it()
    {
        var payload = await (await ClientAsync()).GetFromJsonAsync<JsonElement>(
            "/rates/range?from=2026-07-17&to=2026-07-17&currencies=USD");

        var day = Assert.Single(payload.GetProperty("days").EnumerateArray());
        Assert.Equal("2026-07-17", day.GetProperty("date").GetString());
    }

    [Theory]
    [InlineData("from=2026-07-01&to=2026-07-22")]
    [InlineData("from=2026-07-01&to=2026-07-22&currencies=")]
    [InlineData("from=2026-07-01&to=2026-07-22&currencies=usd")]
    [InlineData("from=2026-07-01&to=2026-07-22&currencies=USD,US")]
    [InlineData("from=2026-07-01&to=2026-07-22&currencies=USDX")]
    [InlineData("from=2026-07-01&to=2026-07-22&currencies=USD,,TRY")]
    [InlineData("from=01-07-2026&to=2026-07-22&currencies=USD")]
    [InlineData("to=2026-07-22&currencies=USD")]
    [InlineData("from=2026-07-01&currencies=USD")]
    [InlineData("from=2026-07-22&to=2026-07-01&currencies=USD")]
    [InlineData("from=2024-01-01&to=2027-01-05&currencies=USD")]
    public async Task A_range_that_cannot_be_answered_as_asked_is_refused(string query)
    {
        var response = await (await ClientAsync()).GetAsync("/rates/range?" + query);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task A_range_takes_up_to_1100_days_and_40_currencies()
    {
        var client = await ClientAsync();
        var forty = string.Join(',', Enumerable.Range(0, 40).Select(i => $"{(char)('A' + (i / 26))}{(char)('A' + (i % 26))}X"));
        var fortyOne = forty + ",ZZZ";

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/rates/range?from=2024-01-01&to=2027-01-04&currencies=USD")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/rates/range?from=2026-07-01&to=2026-07-22&currencies=" + forty)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/rates/range?from=2026-07-01&to=2026-07-22&currencies=" + fortyOne)).StatusCode);
    }

    [Fact]
    public void A_range_spends_from_the_same_budget_as_the_day_rates()
    {
        var day = new DefaultHttpContext();
        day.Request.Path = "/rates";
        var range = new DefaultHttpContext();
        range.Request.Path = "/rates/range";

        Assert.Equal(RouteKind.Ordinary, ApiRateLimits.RouteOf(day.Request));
        Assert.Equal(RouteKind.Ordinary, ApiRateLimits.RouteOf(range.Request));
    }

    [Fact]
    public async Task The_health_answer_names_the_newest_rate_day_held()
    {
        await _factory.EnsureFilledAsync();

        var health = await _factory.CreateClient().GetFromJsonAsync<JsonElement>("/health");

        Assert.Equal("2026-07-22", health.GetProperty("ratesDay").GetString());
    }

    [Fact]
    public async Task The_test_host_never_fetches_by_itself()
    {
        await ClientAsync();

        Assert.Empty(_factory.Services.GetServices<IHostedService>().OfType<RatesFetchService>());
    }
}

public class RatesEmptyTableTests : IClassFixture<EmptyRatesApiFactory>
{
    private readonly EmptyRatesApiFactory _factory;

    public RatesEmptyTableTests(EmptyRatesApiFactory factory) => _factory = factory;

    private HttpClient Client()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", "converter-empty");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    [Fact]
    public async Task Before_the_first_fetch_the_old_routes_answer_502_as_when_the_ecb_was_out_of_reach()
    {
        Assert.Equal(HttpStatusCode.BadGateway, (await Client().GetAsync("/rates")).StatusCode);
        Assert.Equal(HttpStatusCode.BadGateway, (await Client().GetAsync("/rates?date=2026-07-20")).StatusCode);
    }

    [Fact]
    public async Task Before_the_first_fetch_the_health_answer_names_no_rate_day()
    {
        var health = await _factory.CreateClient().GetFromJsonAsync<JsonElement>("/health");

        Assert.Equal(JsonValueKind.Null, health.GetProperty("ratesDay").ValueKind);
    }

    [Fact]
    public async Task Before_the_first_fetch_a_range_answers_503_with_a_reason()
    {
        using var response = await Client().GetAsync("/rates/range?from=2026-07-01&to=2026-07-22&currencies=USD");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(JsonValueKind.String, body.GetProperty("error").ValueKind);
        Assert.Equal(HttpStatusCode.BadRequest, (await Client().GetAsync("/rates/range?from=2026-07-01&to=2026-07-22")).StatusCode);
    }
}
