namespace Munni.Currency;

// "XXX" is ISO 4217's own code for no currency: what a bank states for a wallet that has none of its own. The web app
// holds the same rule as namedCurrency in apps/web/src/domain/currency.ts, and the two must agree
public static class CurrencyCodes
{
    private const string NoCurrency = "XXX";

    /// <summary>The currency a row or an account names, in capitals; empty where it names none.</summary>
    public static string Named(string? currency)
    {
        var code = (currency ?? string.Empty).Trim().ToUpperInvariant();
        return code == NoCurrency ? string.Empty : code;
    }

    /// <summary>Whether two amounts may be read as one currency: the same code, or one of the two naming none.</summary>
    public static bool ReadAsOne(string? one, string? other)
    {
        var (a, b) = (Named(one), Named(other));
        return a.Length == 0 || b.Length == 0 || string.Equals(a, b, StringComparison.Ordinal);
    }
}
