using System.Text.Json;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;

namespace ShopConnector.Adapters.Support;

/// no overload inspects the value: providers differ (one is inconsistent between its own endpoints) and a heuristic
/// corrupts money silently. The declared unit governs and Reconciliation checks the result.
internal static class MoneyReader
{
    // an amount a decimal holds but minor units in a long do not is a changed payload: as an overflow it would leave the job
    // as an internal error to retry, and IfReadable could not leave the figure out
    public static Money Read(JsonElement element, MoneyUnit unit, MoneyFormat format, string currency, string field)
    {
        try
        {
            return ReadChecked(element, unit, format, currency, field);
        }
        catch (OverflowException)
        {
            throw ConnectorException.ProviderChanged($"{field}: an amount too large for minor units");
        }
    }

    // a JSON number has one reading; an amount sent as text is read by the format its adapter states, as a page's would be
    private static Money ReadChecked(JsonElement element, MoneyUnit unit, MoneyFormat format, string currency, string field) => element.ValueKind switch
    {
        JsonValueKind.Number => element.Decimal() is { } number
            ? new Money(MoneyParser.ToMinor(number, unit, currency), currency)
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

    // for a figure that only informs (a unit price, a tender's size): one that cannot be read with certainty is left out, so
    // the receipt still imports with it missing rather than guessed. An amount the receipt adds up never comes through here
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

    public static Money Require(
        JsonElement parent, MoneyUnit unit, MoneyFormat format, string currency, string field, params string[] names) =>
        Optional(parent, unit, format, currency, field, names)
        ?? throw ConnectorException.ProviderChanged($"{field}: no amount under any of [{string.Join(", ", names)}]");

    private static Money? Unwrap(JsonElement value, MoneyUnit unit, MoneyFormat format, string currency, string field)
    {
        for (var depth = 0; depth < 3 && value.ValueKind == JsonValueKind.Object; depth++)
        {
            if (!JsonAccess.TryProp(value, out var inner, "amount", "value", "gross", "total")) return null;
            value = inner;
        }

        return value.ValueKind is JsonValueKind.Number or JsonValueKind.String
            ? Read(value, unit, format, currency, field)
            : null;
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
