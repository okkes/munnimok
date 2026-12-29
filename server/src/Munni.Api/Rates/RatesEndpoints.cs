using System.Globalization;
using Munni.Api.Data;

namespace Munni.Api.Rates;

// ECB reference rates, EUR-based; never for bookkeeping: raw amounts keep their currency, the client converts at render.
// Every answer comes from the rates table (RatesFetchService fills it): the ECB out of reach fails nothing the table holds
public static class RatesEndpoints
{
    public const string EcbClientName = "ecb";
    private const int MaxRangeDays = 1100;
    private const int MaxCurrencies = 40;

    public sealed record DayRates(string Date, string Base, IReadOnlyDictionary<string, decimal> Rates);

    public sealed record RangeRates(string Source, string Base, string From, string To, IReadOnlyList<RangeDay> Days);

    public sealed record RangeDay(string Date, IReadOnlyDictionary<string, string> Rates);

    private sealed record RangeAsk(DateOnly From, DateOnly To, IReadOnlyList<string> Currencies);

    public static IServiceCollection AddRates(this IServiceCollection services, IConfiguration config)
    {
        services.AddHttpClient(EcbClientName, client =>
        {
            client.BaseAddress = new Uri("https://www.ecb.europa.eu"); // NOSONAR(S1075) vendor API base
            // the full-history file is a few MB — allow it time on slow links
            client.Timeout = TimeSpan.FromSeconds(30);
        });
        // the rates table is filled in the background; a test host starts it only by hand (Rates:Fetch)
        if (RatesFetchService.Enabled(config)) services.AddHostedService<RatesFetchService>();
        return services;
    }

    public static void MapRates(this IEndpointRouteBuilder app)
    {
        // builds already installed read this shape: numbers, EUR at 1, the fixing's own date
        app.MapGet("/rates", DayAsync).RequireAuthorization();
        app.MapGet("/rates/range", RangeAsync).RequireAuthorization();
    }

    /// <summary>The newest fixing day held, as the health answer names it; null before the first fetch, and while the database
    /// is out of reach: Docker and the apps ask /health, which works without one.</summary>
    public static async Task<string?> NewestDayTextAsync(AppDbContext db, CancellationToken ct)
    {
        try
        {
            return await RateBook.NewestDayAsync(db, ct) is { } day ? Iso(day) : null;
        }
        // slow or silent, the day is left unsaid alike: the statement's own line tells a slow one
        catch (Exception ex) when (DatabaseOutage.KindOf(ex) is not null || DatabaseOutage.IsUnanswered(ex))
        {
            return null;
        }
    }

    private static async Task<IResult> DayAsync(string? date, AppDbContext db, TimeProvider time, CancellationToken ct)
    {
        var day = default(DateOnly);
        if (date is not null && !TryDay(date, out day)) return Results.BadRequest();
        // nothing fetched yet: the answer the ECB out of reach always gave
        if (await RateBook.NewestDayAsync(db, ct) is not { } newest) return Results.StatusCode(StatusCodes.Status502BadGateway);
        // a client clock ahead of the server's must not lose its answer
        var today = DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime);
        var asked = date is null ? newest : Earlier(day, today);
        var fixing = await RateBook.OnAsync(db, asked, ct);
        if (fixing is null) return Results.NotFound();
        var rates = fixing.PerEur.ToDictionary(r => r.Key, r => RateBook.Trimmed(r.Value), StringComparer.Ordinal);
        rates["EUR"] = 1m;
        return Results.Ok(new DayRates(Iso(fixing.Date), "EUR", rates));
    }

    private static async Task<IResult> RangeAsync(string? from, string? to, string? currencies, AppDbContext db, CancellationToken ct)
    {
        if (Read(from, to, currencies) is not { } ask) return Results.BadRequest();
        if (await RateBook.NewestDayAsync(db, ct) is null)
            return Results.Json(new { error = "no rates fetched yet" }, statusCode: StatusCodes.Status503ServiceUnavailable);
        var days = await RateBook.RangeAsync(db, ask.From, ask.To, ask.Currencies, ct);
        var eur = ask.Currencies.Contains("EUR");
        var answer = days.Select(d => new RangeDay(Iso(d.Date), Texts(d.PerEur, eur))).ToList();
        return Results.Ok(new RangeRates(ExchangeRate.Ecb, "EUR", Iso(ask.From), Iso(ask.To), answer));
    }

    private static RangeAsk? Read(string? from, string? to, string? currencies)
    {
        if (!TryDay(from, out var first) || !TryDay(to, out var last)) return null;
        if (last < first || last.DayNumber - first.DayNumber >= MaxRangeDays) return null;
        var codes = (currencies ?? string.Empty).Split(',');
        if (codes.Length > MaxCurrencies || !codes.All(EcbFeed.IsCode)) return null;
        return new RangeAsk(first, last, codes.Distinct(StringComparer.Ordinal).ToList());
    }

    private static Dictionary<string, string> Texts(IReadOnlyDictionary<string, decimal> perEur, bool eur)
    {
        var texts = perEur.ToDictionary(r => r.Key, r => RateBook.Text(r.Value), StringComparer.Ordinal);
        if (eur) texts["EUR"] = "1";
        return texts;
    }

    private static DateOnly Earlier(DateOnly a, DateOnly b) => a < b ? a : b;

    private static bool TryDay(string? text, out DateOnly day) =>
        DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out day);

    private static string Iso(DateOnly day) => day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
}
