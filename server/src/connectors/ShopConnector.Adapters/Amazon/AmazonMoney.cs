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

    public static Money? Find(string? raw, MoneyUnit unit, string currency, string field, AmazonOptions options)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;

        var text = HtmlText.Normalize(raw);
        var match = AmountInText.Match(text);
        if (!match.Success) return null;

        var negative = IsNegativeAt(text, match);
        var digits = StripCurrency(match.Value, field, options);
        var value = MoneyParser.ToMinor(digits, unit, field, Format(options), currency: currency);

        return new Money(negative ? -value : value, currency);
    }

    // one amount that cannot be read is the figure missing, never the run over and never euros by assumption;
    // the caller decides when none readable means the page changed
    public static Money? IfReadable(string? raw, MoneyUnit unit, string currency, string field, AmazonOptions options)
    {
        try
        {
            return Find(raw, unit, currency, field, options);
        }
        catch (ConnectorException error) when (error.Code == ErrorCode.ProviderChanged)
        {
            return null;
        }
    }

    /// <summary>The price per unit in the text where it is finer than the currency's smallest coin; null where that holds
    /// it, and where it does not read.</summary>
    public static string? Finer(string? raw, MoneyUnit unit, string currency, AmazonOptions options)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;

        var text = HtmlText.Normalize(raw);
        var match = AmountInText.Match(text);
        // a credit has its sign outside the figure, and no price per piece is one
        if (!match.Success || IsNegativeAt(text, match)) return null;

        try
        {
            return MoneyParser.Finer(StripCurrency(match.Value, "unit price", options), unit, Format(options), currency);
        }
        catch (ConnectorException error) when (error.Code == ErrorCode.ProviderChanged)
        {
            return null;
        }
    }

    // tells a price that is there and unreadable from a header or a spacer, which holds no amount at all
    public static bool States(string? raw) =>
        !string.IsNullOrWhiteSpace(raw) && AmountInText.IsMatch(HtmlText.Normalize(raw));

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
        var value = MoneyParser.ToMinor(StripCurrency(match.Value, field, options), unit, field, Format(options), currency: currency);

        return (label, new Money(negative ? -value : value, currency));
    }

    public static (string Label, Money? Amount) RowIfReadable(
        string? raw, MoneyUnit unit, string currency, string field, AmazonOptions options)
    {
        try
        {
            return Row(raw, unit, currency, field, options);
        }
        catch (ConnectorException error) when (error.Code == ErrorCode.ProviderChanged)
        {
            return (string.Empty, null);
        }
    }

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
