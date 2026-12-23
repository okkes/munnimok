using System.Globalization;
using System.Text.RegularExpressions;
using Connector.Kit.Errors;
using ShopConnector.Adapters.Support;

namespace ShopConnector.Adapters.Amazon;

/// the reference's dateutil fuzzy parse knows only English months, so "12 mei 2026" silently loses its date: both are
/// read (the rendered language is settled by a live run, see AmazonOptions.LanguageOverride). Amazon states a day, no
/// time: midnight Europe/Amsterdam, as purchased_at needs a real offset and the agent's zone could land on the wrong day.
internal static partial class AmazonDate
{
    /// <summary>"12 mei 2026", "12 May 2026", "12 mei. 2026".</summary>
    [GeneratedRegex(@"(\d{1,2})\s+([\p{L}\.]+)\s+(\d{4})")]
    private static partial Regex DayMonthYear { get; }

    /// <summary>"May 12, 2026" - the shape a forced English locale renders.</summary>
    [GeneratedRegex(@"([\p{L}\.]+)\s+(\d{1,2}),?\s+(\d{4})")]
    private static partial Regex MonthDayYear { get; }

    /// <summary>"2026-05-12" and "12-05-2026" / "12/05/2026".</summary>
    [GeneratedRegex(@"(\d{4})-(\d{2})-(\d{2})")]
    private static partial Regex IsoDate { get; }

    [GeneratedRegex(@"(\d{1,2})[-/](\d{1,2})[-/](\d{4})")]
    private static partial Regex NumericDate { get; }

    public static DateTimeOffset Parse(string? raw, TimeZoneInfo zone, string field)
    {
        if (TryParse(raw, zone, field, out var parsed)) return parsed;

        throw ConnectorException.ProviderChanged(
            $"{AmazonAdapter.ProviderId}: cannot read {field} from a text shaped '{TextShape.Of(raw)}'; " +
            "no Dutch or English date was recognised");
    }

    public static bool TryParse(string? raw, TimeZoneInfo zone, string field, out DateTimeOffset parsed)
    {
        parsed = default;
        if (string.IsNullOrWhiteSpace(raw)) return false;

        var text = HtmlText.Normalize(raw);
        if (Day(text) is not { } day) return false;

        // reused: the fold rule and the Windows zone fallback live in ReceiptTime.
        // DateOnly refuses a format carrying a time, so midnight is appended: the day is Amazon's, the time of day is ours to state
        parsed = ReceiptTime.Parse(
            day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) + "T00:00:00",
            zone,
            AmazonAdapter.ProviderId,
            field);

        return true;
    }

    private static DateOnly? Day(string text)
    {
        if (IsoDate.Match(text) is { Success: true } iso)
        {
            return Build(Number(iso.Groups[3].Value), Number(iso.Groups[2].Value), Number(iso.Groups[1].Value));
        }

        if (DayMonthYear.Match(text) is { Success: true } dmy && MonthNames.Of(dmy.Groups[2].Value) is { } dmyMonth)
        {
            return Build(Number(dmy.Groups[1].Value), dmyMonth, Number(dmy.Groups[3].Value));
        }

        if (MonthDayYear.Match(text) is { Success: true } mdy && MonthNames.Of(mdy.Groups[1].Value) is { } mdyMonth)
        {
            return Build(Number(mdy.Groups[2].Value), mdyMonth, Number(mdy.Groups[3].Value));
        }

        // last: d-m-Y is the Dutch numeric order but m/d/Y the American one, indistinguishable for the first twelve days of a month
        if (NumericDate.Match(text) is { Success: true } numeric)
        {
            return Build(Number(numeric.Groups[1].Value), Number(numeric.Groups[2].Value),
                Number(numeric.Groups[3].Value));
        }

        return null;
    }

    private static DateOnly? Build(int day, int month, int year)
    {
        if (year is < 1900 or > 2999 || month is < 1 or > 12) return null;
        if (day < 1 || day > DateTime.DaysInMonth(year, month)) return null;

        return new DateOnly(year, month, day);
    }

    private static int Number(string token) => int.Parse(token, CultureInfo.InvariantCulture);
}
