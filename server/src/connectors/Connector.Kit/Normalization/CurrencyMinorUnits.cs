using System.Collections.Frozen;

namespace Connector.Kit.Normalization;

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
}
