using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Munni.Api.Sync;

namespace Munni.Api.Events;

/// what the members of the other spaces read of a payment: the claim's own facts and its card, nothing beside them, and
/// never an account number (an IBAN, a card number, a long account number), not even inside a text
public static partial class EventClaimCard
{
    /// <summary>What stands where an account number stood. The app's card builder masks the same way, so the card it
    /// compares with what it wrote is the stored one.</summary>
    public const string Mask = "••••";

    // a real IBAN carries at least this many digits; prose that only starts like one does not
    private const int IbanDigits = 10;

    private interface IShape { }

    // a value that names rows: kept as it came, a mask would break the id it is part of
    private sealed record Id : IShape;

    private sealed record Value : IShape;

    private sealed record Fields(IReadOnlyDictionary<string, IShape> ByName) : IShape;

    private sealed record Many(IShape Item) : IShape;

    private static readonly Id AnId = new();
    private static readonly Value AValue = new();

    private static Fields Of(params (string Name, IShape Shape)[] fields) =>
        new(fields.ToDictionary(f => f.Name, f => f.Shape, StringComparer.Ordinal));

    private static Fields Values(params string[] names) => Of([.. names.Select(name => (name, (IShape)AValue))]);

    private static readonly Fields Category = Values("name", "nameKey", "icon", "color");

    private static readonly Fields Card = Of(
        ("account", AValue), ("description", AValue), ("counterparty", AValue), ("notes", AValue),
        ("category", Category),
        ("parts", new Many(Of(("absCents", AValue), ("note", AValue), ("inEvent", AValue), ("category", Category)))),
        ("receipts", new Many(Of(
            ("merchant", AValue), ("date", AValue), ("totalCents", AValue), ("totalSure", AValue), ("currency", AValue),
            ("items", new Many(Values("name", "qty", "unit", "cents", "sure"))),
            ("fileIds", new Many(AnId))))),
        ("reimbursements", new Many(Values("label", "cents", "currency", "date", "settled"))),
        ("loan", Values("name", "cents")));

    // a field the app adds to a claim later needs its line here: whatever is not listed never reaches another space
    private static readonly Fields Claim = Of(
        ("eventId", AnId), ("txId", AnId), ("key", AnId), ("claimSpaceId", AnId), ("home", AnId),
        ("txAbsCents", AValue), ("absCents", AValue), ("at", AValue), ("title", AValue), ("date", AValue),
        ("amountCents", AValue), ("currency", AValue), ("txType", AValue), ("spentCents", AValue), ("receivedCents", AValue),
        ("minorUnits", AValue), ("card", Card));

    /// <summary>The claim as the other spaces may read it: fields outside its shape left out, account numbers masked.</summary>
    public static SyncOpDto Cleaned(SyncOpDto op)
    {
        var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        foreach (var (name, value) in op.Fields)
        {
            if (Claim.ByName.TryGetValue(name, out var shape) && Clean(value, shape) is (true, var node))
                fields[name] = JsonSerializer.SerializeToElement(node);
        }
        return op with { Fields = fields };
    }

    private static (bool Kept, JsonNode? Node) Clean(JsonElement value, IShape shape) => (value.ValueKind, shape) switch
    {
        (JsonValueKind.Null, _) => (true, null),
        (JsonValueKind.String, Value) => (true, JsonValue.Create(Masked(value.GetString()!))),
        (JsonValueKind.String or JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False, Id or Value) => (true, JsonNode.Parse(value.GetRawText())),
        (JsonValueKind.Object, Fields fields) => (true, CleanObject(value, fields)),
        (JsonValueKind.Array, Many many) => (true, CleanArray(value, many)),
        _ => (false, null),
    };

    private static JsonObject CleanObject(JsonElement value, Fields fields)
    {
        var cleaned = new JsonObject();
        foreach (var property in value.EnumerateObject())
        {
            if (fields.ByName.TryGetValue(property.Name, out var shape) && Clean(property.Value, shape) is (true, var node))
                cleaned[property.Name] = node;
        }
        return cleaned;
    }

    private static JsonArray CleanArray(JsonElement value, Many many)
    {
        var cleaned = new JsonArray();
        foreach (var item in value.EnumerateArray())
        {
            if (Clean(item, many.Item) is (true, var node)) cleaned.Add(node);
        }
        return cleaned;
    }

    /// <summary>The text with every IBAN and every run of thirteen digits or more (a card number, a foreign account
    /// number) replaced by <see cref="Mask"/>.</summary>
    public static string Masked(string text)
    {
        try
        {
            var withoutIbans = IbanShape().Replace(text, match => match.Value.Count(char.IsAsciiDigit) >= IbanDigits ? Mask : match.Value);
            return DigitRun().Replace(withoutIbans, Mask);
        }
        catch (RegexMatchTimeoutException)
        {
            // a text too long to read through in time is not passed on at all
            return Mask;
        }
    }

    // compact or in groups of four
    [GeneratedRegex("(?<![A-Za-z0-9])[A-Za-z]{2}[0-9]{2}(?: ?[A-Za-z0-9]{4}){2,7}(?: ?[A-Za-z0-9]{1,4})?(?![0-9])", RegexOptions.None, 250)]
    private static partial Regex IbanShape();

    [GeneratedRegex("(?<![0-9])[0-9](?:[ -]?[0-9]){12,}(?![0-9])", RegexOptions.None, 250)]
    private static partial Regex DigitRun();
}
