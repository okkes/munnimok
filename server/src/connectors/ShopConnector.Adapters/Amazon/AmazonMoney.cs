using System.Text.RegularExpressions;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using ShopConnector.Adapters.Support;

namespace ShopConnector.Adapters.Amazon;

// unit and currency are declared by the caller, never sniffed; amazon-orders strips commas and treats '.' as decimal,
// so "€ 12,50" becomes 1250.0 without throwing: never port that regex
internal static partial class AmazonMoney
{
    [GeneratedRegex(@"^[0-9.,]+$")]
    private static partial Regex DigitsAndSeparators { get; }

    // currency alternation is wider than the accepted tokens on purpose:
    // a dollar amount must read as "not euros", not as "no total on the card"
    [GeneratedRegex(@"(?:EUR|USD|GBP|CHF|SEK|PLN|[€$£¥₹])\s*-?\s*[0-9][0-9.,]*"
                    + @"|-?\s*[0-9][0-9.,]*\s*(?:EUR|USD|GBP|CHF|SEK|PLN|[€$£¥₹])")]
    private static partial Regex AmountInText { get; }

    public static Money Parse(string? raw, MoneyUnit unit, string currency, string field, AmazonOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);

        if (string.IsNullOrWhiteSpace(raw))
        {
            throw ConnectorException.ProviderChanged($"{AmazonAdapter.ProviderId}: {field} is empty");
        }

        var text = HtmlText.Normalize(raw);
        var negative = IsNegative(text);
        var digits = StripCurrency(text, field, options);

        return new Money(MoneyParser.ToMinor(digits, unit, field, Format(options)) * (negative ? -1 : 1), currency);
    }

    public static Money? Find(string? raw, MoneyUnit unit, string currency, string field, AmazonOptions options)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;

        var text = HtmlText.Normalize(raw);
        var match = AmountInText.Match(text);
        if (!match.Success) return null;

        var negative = IsNegativeAt(text, match);
        var digits = StripCurrency(match.Value, field, options);
        var value = MoneyParser.ToMinor(digits, unit, field, Format(options));

        return new Money(negative ? -value : value, currency);
    }

    // the label is everything before the amount, so a row survives one cell, two cells or a definition list
    public static (string Label, Money? Amount) Row(
        string? raw, MoneyUnit unit, string currency, string field, AmazonOptions options)
    {
        if (string.IsNullOrWhiteSpace(raw)) return (string.Empty, null);

        var text = HtmlText.Normalize(raw);
        var match = AmountInText.Match(text);
        if (!match.Success) return (text, null);

        // "Actiekorting: -€ 9,99" leaves "Actiekorting: -" behind, which must not end up in an item name
        var label = text[..match.Index].Trim().TrimEnd(':', '-', '−', ' ');
        var negative = IsNegativeAt(text, match);
        var value = MoneyParser.ToMinor(StripCurrency(match.Value, field, options), unit, field, Format(options));

        return (label, new Money(negative ? -value : value, currency));
    }

    private static bool IsNegative(string text) =>
        text.Contains('-', StringComparison.Ordinal)
        || text.Contains('−', StringComparison.Ordinal)     // minus sign
        || (text.Contains('(', StringComparison.Ordinal) && text.Contains(')', StringComparison.Ordinal));

    // judged from the token and the char just before it, never the whole line: "Btw-bedrag" would read as a credit.
    // A minus must touch the digits or the currency sign: "Verzendkosten - EUR 4,99" is a label, a dash and a charge
    private static bool IsNegativeAt(string text, Match match)
    {
        if (MinusOnDigits.IsMatch(match.Value)) return true;
        if (match.Index > 0 && text[match.Index - 1] is '-' or '−') return true;

        var i = match.Index - 1;
        while (i >= 0 && char.IsWhiteSpace(text[i])) i--;

        var after = text.AsSpan(match.Index + match.Length).TrimStart();
        return i >= 0 && text[i] == '(' && after.Length > 0 && after[0] == ')';
    }

    [GeneratedRegex(@"[-−][0-9]")]
    private static partial Regex MinusOnDigits { get; }

    // refuses tokens outside CurrencyTokens so a non-euro order is never recorded as euros; a symbol never names a currency
    private static string StripCurrency(string text, string field, AmazonOptions options)
    {
        var stripped = text;
        foreach (var token in options.CurrencyTokens)
        {
            stripped = stripped.Replace(token, string.Empty, StringComparison.OrdinalIgnoreCase);
        }

        stripped = stripped
            .Replace(" ", string.Empty, StringComparison.Ordinal)
            .Replace("(", string.Empty, StringComparison.Ordinal)
            .Replace(")", string.Empty, StringComparison.Ordinal)
            .Replace("+", string.Empty, StringComparison.Ordinal)
            .Replace("-", string.Empty, StringComparison.Ordinal)
            .Replace("−", string.Empty, StringComparison.Ordinal);

        if (!DigitsAndSeparators.IsMatch(stripped))
        {
            throw ConnectorException.ProviderChanged(
                $"{AmazonAdapter.ProviderId}: {field}, a text shaped '{TextShape.Of(text)}', is not an amount in " +
                $"[{string.Join(", ", options.CurrencyTokens)}]; " +
                "an amount in another currency must not be recorded as one in this one");
        }

        return stripped;
    }

    // the page's language decides which mark is the decimal point: "€ 1.234" is 1234 on a Dutch page, 1.234 on an English one
    private static MoneyFormat Format(AmazonOptions options) =>
        options.LanguageOverride?.StartsWith("en", StringComparison.OrdinalIgnoreCase) == true
            ? MoneyFormat.DecimalPoint
            : options.AmountFormat;
}
