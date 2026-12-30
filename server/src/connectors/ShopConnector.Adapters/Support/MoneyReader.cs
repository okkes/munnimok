using System.Text.Json;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;

namespace ShopConnector.Adapters.Support;

/// no overload inspects the value: providers differ (one is inconsistent between its own endpoints) and a heuristic
/// corrupts money silently. The declared unit governs and Reconciliation checks the result.
internal static class MoneyReader
{
    // a JSON number has one reading; an amount sent as text is read by the format its adapter states, as a page's would be
    public static Money Read(JsonElement element, MoneyUnit unit, MoneyFormat format, string currency, string field) => element.ValueKind switch
    {
        JsonValueKind.Number => element.Decimal() is { } number
            ? new Money(MoneyParser.ToMinor(number, unit, currency, field), currency)
            : throw ConnectorException.ProviderChanged($"{field}: a number no amount can hold"),
        JsonValueKind.String => new Money(MoneyParser.ToMinor(element.GetString(), unit, field, format, currency: currency), currency),
        _ => throw ConnectorException.ProviderChanged($"{field}: expected a money value, got {element.ValueKind}"),
    };

    /// amounts arrive as 12.34, {"amount": 12.34} or nested twice, sometimes across endpoints of one API
    public static Money? Optional(
        JsonElement parent, MoneyUnit unit, MoneyFormat format, string currency, string field, params string[] names)
    {
        if (!JsonAccess.TryProp(parent, out var value, names)) return null;
        return Unwrap(value, unit, format, currency, field);
    }

    // an amount that cannot be read with certainty is left out, never guessed and never a zero: the receipt still imports
    // with the figure missing. The caller decides how many may be missing before the document counts as changed
    public static Money? IfReadable(
        JsonElement parent, MoneyUnit unit, MoneyFormat format, string currency, string field, params string[] names)
    {
        try
        {
            return Optional(parent, unit, format, currency, field, names);
        }
        catch (ConnectorException error) when (error.Code == ErrorCode.ProviderChanged)
        {
            return null;
        }
    }

    /// <summary>The price per unit under these names where it is finer than the currency's smallest coin; null where that
    /// holds it, and where it does not read.</summary>
    public static string? Finer(
        JsonElement parent, MoneyUnit unit, MoneyFormat format, string currency, params string[] names)
    {
        if (!JsonAccess.TryProp(parent, out var value, names) || Innermost(value) is not { } price) return null;

        return price.ValueKind switch
        {
            JsonValueKind.Number => price.Decimal() is { } number ? MoneyParser.Finer(number, unit, currency) : null,
            JsonValueKind.String => MoneyParser.Finer(price.GetString(), unit, format, currency),
            _ => null,
        };
    }

    public static Money Require(
        JsonElement parent, MoneyUnit unit, MoneyFormat format, string currency, string field, params string[] names) =>
        Optional(parent, unit, format, currency, field, names)
        ?? throw ConnectorException.ProviderChanged($"{field}: no amount under any of [{string.Join(", ", names)}]");

    private static Money? Unwrap(JsonElement value, MoneyUnit unit, MoneyFormat format, string currency, string field) =>
        Innermost(value) is { ValueKind: JsonValueKind.Number or JsonValueKind.String } amount
            ? Read(amount, unit, format, currency, field)
            : null;

    private static JsonElement? Innermost(JsonElement value)
    {
        for (var depth = 0; depth < 3 && value.ValueKind == JsonValueKind.Object; depth++)
        {
            if (!JsonAccess.TryProp(value, out var inner, "amount", "value", "gross", "total")) return null;
            value = inner;
        }

        return value;
    }

    /// never inferred from a symbol: "$" is at least four currencies
    public static string Currency(JsonElement parent, string fallback)
    {
        if (!JsonAccess.TryProp(parent, out var value, "currency", "currencyCode", "isoCode")) return fallback;

        var code = value.ValueKind == JsonValueKind.Object
            ? JsonAccess.StrOf(value, "code", "isoCode", "currencyCode")
            : JsonAccess.Str(value);

        return code is { Length: 3 } ? code.ToUpperInvariant() : fallback;
    }
}
