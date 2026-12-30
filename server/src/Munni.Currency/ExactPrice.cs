using System.Globalization;
using System.Text.RegularExpressions;

namespace Munni.Currency;

// what one litre or one kilo costs is no sum of money: it is quoted finer than the currency's smallest coin. It is kept as
// decimal text in major units beside its rounded minor units, and only where those cannot hold it, as the web app keeps
// the price of a holding (apps/web/src/domain/unitPrice.ts)
public static partial class ExactPrice
{
    private const int MostDecimals = 10;
    private const decimal TooLarge = 1_000_000_000_000m;

    [GeneratedRegex(@"^-?[0-9]{1,12}(\.[0-9]{1,10})?\z")]
    private static partial Regex Plain { get; }

    /// <summary>The price as text when the currency's minor units cannot hold it; null when they can.</summary>
    public static string? Finer(decimal major, string? currency)
    {
        if (Math.Abs(major) >= TooLarge || decimal.Round(major, MostDecimals) != major) return null;
        var minor = major * CurrencyMinorUnits.Factor(currency);
        return decimal.Truncate(minor) == minor ? null : major.ToString("0.##########", CultureInfo.InvariantCulture);
    }

    /// <summary>A price written plainly: digits with a point before the decimals, no currency and no grouping. Anything
    /// else is no price, never a guess.</summary>
    public static decimal? Read(string? text) =>
        text is not null && Plain.IsMatch(text) ? decimal.Parse(text, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture) : null;

    /// <summary>What so many units cost in minor units, rounded once, at the end; null when that is too large to be an amount.</summary>
    public static long? Times(decimal price, decimal quantity, string? currency)
    {
        try
        {
            return CurrencyMinorUnits.ToMinor(price * quantity, currency);
        }
        catch (OverflowException)
        {
            return null;
        }
    }
}
