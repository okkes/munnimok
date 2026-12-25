using System.Collections.Frozen;
using System.Numerics;

namespace Munni.Currency;

// ISO 4217 minor units, not a culture's: .NET and CLDR give HUF and IQD no decimals where ISO gives two and three.
// The web app holds the same table in apps/web/src/domain/currency.ts, and the two must agree
public static class CurrencyMinorUnits
{
    private static readonly FrozenDictionary<string, int> Digits = new[]
        {
            "BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF",
        }
        .Select(code => KeyValuePair.Create(code, 0))
        .Concat(new[] { "BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND" }.Select(code => KeyValuePair.Create(code, 3)))
        .Concat(new[] { KeyValuePair.Create("CLF", 4), KeyValuePair.Create("UYW", 4) })
        .ToFrozenDictionary(StringComparer.Ordinal);

    private static readonly decimal[] Factors = [1m, 10m, 100m, 1000m, 10000m];

    /// <summary>How many decimals the currency's minor unit has; two for no code, XXX or an unknown one.</summary>
    public static int Of(string? currency) =>
        string.IsNullOrWhiteSpace(currency) ? 2 : Digits.GetValueOrDefault(currency.Trim().ToUpperInvariant(), 2);

    /// <summary>How many minor units make one major unit: 100 for EUR, 1 for JPY, 1000 for KWD.</summary>
    public static decimal Factor(string? currency) => Factors[Of(currency)];

    /// <summary>A major amount in minor units, rounded half away from zero; decimal arithmetic, so 0.285 EUR is 29 cents.</summary>
    public static long ToMinor(decimal major, string? currency) =>
        checked((long)decimal.Round(major * Factor(currency), 0, MidpointRounding.AwayFromZero));

    /// <summary>Minor units as an exact major amount.</summary>
    public static decimal ToMajor(long minor, string? currency) => minor / Factor(currency);

    /// <summary>
    /// An amount in the minor units of another currency, each rate counting its currency per euro; a direct rate r from one
    /// currency to the other is the pair (1, r). Exact, with one rounding half away from zero at the end.
    /// </summary>
    public static long ConvertMinor(long minor, string? from, string? to, decimal ratePerEurFrom, decimal ratePerEurTo)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(ratePerEurFrom);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(ratePerEurTo);

        // a decimal quotient of two rates is cut at 28 digits, which can move a result that sits on a half
        var (fromUnits, fromScale) = Unscaled(ratePerEurFrom);
        var (toUnits, toScale) = Unscaled(ratePerEurTo);
        var numerator = minor * toUnits * BigInteger.Pow(10, fromScale + Of(to));
        var denominator = fromUnits * BigInteger.Pow(10, toScale + Of(from));
        return (long)DivideHalfAwayFromZero(numerator, denominator);
    }

    /// <summary>
    /// The amount in hundredths of its major unit, the scale every currency was stored in before minor units. Identities made
    /// from an amount (statement references, import ids) keep reading it, so a statement imported again finds its earlier rows.
    /// </summary>
    public static long LegacyHundredths(long minor, string? currency) =>
        (long)decimal.Round(minor * 100m / Factor(currency), 0, MidpointRounding.AwayFromZero);

    private static (BigInteger Units, int Scale) Unscaled(decimal positive)
    {
        Span<int> bits = stackalloc int[4];
        _ = decimal.GetBits(positive, bits);
        var units = new BigInteger((uint)bits[0]) | (new BigInteger((uint)bits[1]) << 32) | (new BigInteger((uint)bits[2]) << 64);
        return (units, positive.Scale);
    }

    private static BigInteger DivideHalfAwayFromZero(BigInteger numerator, BigInteger positiveDenominator)
    {
        var quotient = BigInteger.DivRem(numerator, positiveDenominator, out var remainder);
        return BigInteger.Abs(remainder) * 2 >= positiveDenominator ? quotient + numerator.Sign : quotient;
    }
}
