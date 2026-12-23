using System.Globalization;
using System.Xml;
using System.Xml.Linq;

namespace Munni.Api.Rates;

/// <summary>The ECB's three files of the same shape: the day's fixing, the last 90 days, and every day since 1999.</summary>
public enum EcbFile
{
    Daily,
    Recent,
    Full,
}

/// <summary>One fixing day, whole: every figure of it could be read.</summary>
public sealed record EcbDay(DateOnly Day, IReadOnlyDictionary<string, decimal> PerEur);

public static class EcbFeed
{
    // what a numeric(20,10) column holds
    private const decimal Ceiling = 10_000_000_000m;
    private const int Scale = 10;

    public static string PathOf(EcbFile file) => file switch
    {
        EcbFile.Daily => "/stats/eurofxref/eurofxref-daily.xml",
        EcbFile.Recent => "/stats/eurofxref/eurofxref-hist-90d.xml",
        _ => "/stats/eurofxref/eurofxref-hist.xml",
    };

    /// <summary>The file's days, oldest first; null when the ECB answered nothing readable.</summary>
    public static async Task<List<EcbDay>?> FetchAsync(IHttpClientFactory http, EcbFile file, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(http);
        using var client = http.CreateClient(RatesEndpoints.EcbClientName);
        using var response = await client.GetAsync(PathOf(file), ct);
        if (!response.IsSuccessStatusCode) return null;
        await using var body = await response.Content.ReadAsStreamAsync(ct);
        return await ParseAsync(body, ct);
    }

    public static async Task<List<EcbDay>?> ParseAsync(Stream xml, CancellationToken ct)
    {
        var settings = new XmlReaderSettings { Async = true, DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null };
        try
        {
            using var reader = XmlReader.Create(xml, settings);
            var doc = await XDocument.LoadAsync(reader, LoadOptions.None, ct);
            // namespace-agnostic: <Cube time="…"><Cube currency="…" rate="…"/></Cube>
            var days = doc.Descendants()
                .Where(e => e.Name.LocalName == "Cube" && e.Attribute("time") is not null)
                .Select(ParseDay)
                .OfType<EcbDay>()
                .DistinctBy(d => d.Day)
                .OrderBy(d => d.Day)
                .ToList();
            return days.Count > 0 ? days : null;
        }
        catch (XmlException)
        {
            return null;
        }
    }

    public static bool IsCode(string? text) => text is { Length: 3 } && text.All(char.IsAsciiLetterUpper);

    // a day with one figure that cannot be read is left out whole: half a day would answer some currencies and not others
    private static EcbDay? ParseDay(XElement dayCube)
    {
        if (!DateOnly.TryParseExact(dayCube.Attribute("time")!.Value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
            return null;
        var rates = new Dictionary<string, decimal>(StringComparer.Ordinal);
        foreach (var rateCube in dayCube.Elements().Where(e => e.Name.LocalName == "Cube"))
        {
            if (!TryRead(rateCube, out var currency, out var perEur) || !rates.TryAdd(currency, perEur)) return null;
        }
        return rates.Count > 0 ? new EcbDay(day, rates) : null;
    }

    private static bool TryRead(XElement rateCube, out string currency, out decimal perEur)
    {
        currency = rateCube.Attribute("currency")?.Value ?? string.Empty;
        perEur = 0m;
        if (!IsCode(currency) || currency == "EUR") return false;
        if (!decimal.TryParse(rateCube.Attribute("rate")?.Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var parsed))
            return false;
        perEur = Math.Round(parsed, Scale);
        return perEur > 0m && perEur < Ceiling;
    }
}
