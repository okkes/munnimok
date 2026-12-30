using System.Text.Json;
using System.Text.Json.Nodes;

namespace Munni.Api.Connectors;

/// the exact price of a unit came later than the receipts. One that is stored without it and is fetched again with it is
/// the receipt that is there: its lines stay as they are, so what hangs on them stays, and no figure is worked out again
internal static class ReceiptExactPrices
{
    public const string Field = "unitExact";

    private const string ItemsField = "items";
    private const string UnitCentsField = "unitCents";
    private const string TotalCentsField = "totalCents";
    private const string SureField = "sure";
    private const string TotalSureField = "totalSure";

    /// <summary>The fetched fields, with the stored lines (and the total worked out from them) in place of fetched ones
    /// that differ from them by the exact price alone.</summary>
    public static Dictionary<string, JsonElement> AsHeld(Dictionary<string, JsonElement> fetched, Dictionary<string, JsonElement> held)
    {
        if (LinesOf(fetched) is not { } lines || LinesOf(held) is not { } stored || lines.Count != stored.Count) return fetched;

        var exact = false;
        var workedOut = false;
        for (var i = 0; i < lines.Count; i++)
        {
            if (lines[i] is not JsonObject line || stored[i] is not JsonObject before) return fetched;
            var (same, moved) = Compare(line, before);
            if (!same) return fetched;
            exact |= line.ContainsKey(Field) != before.ContainsKey(Field);
            workedOut |= moved;
        }
        if (!exact) return fetched;

        var kept = new Dictionary<string, JsonElement>(fetched, StringComparer.Ordinal) { [ItemsField] = held[ItemsField] };
        // the receipt's own total moved with the lines only where it is their sum, before and now
        if (workedOut && Estimated(fetched) && Estimated(held) && held.TryGetValue(TotalCentsField, out var total)) kept[TotalCentsField] = total;
        return kept;
    }

    /// <summary>Whether two lines are the same but for an exact price one of them has, and whether a total worked out from
    /// it differs.</summary>
    private static (bool Same, bool Moved) Compare(JsonObject fetched, JsonObject held)
    {
        if (fetched.ContainsKey(Field) == held.ContainsKey(Field)) return (JsonNode.DeepEquals(fetched, held), false);

        var (line, before) = ((JsonObject)fetched.DeepClone(), (JsonObject)held.DeepClone());
        line.Remove(Field);
        before.Remove(Field);
        // a price no minor units were stated for has its rounded one from the exact one
        if (!line.ContainsKey(UnitCentsField) || !before.ContainsKey(UnitCentsField))
        {
            line.Remove(UnitCentsField);
            before.Remove(UnitCentsField);
        }
        if (JsonNode.DeepEquals(line, before)) return (true, false);
        if (line[SureField] is null || before[SureField] is null) return (false, false);

        line.Remove(TotalCentsField);
        before.Remove(TotalCentsField);
        return (JsonNode.DeepEquals(line, before), true);
    }

    private static bool Estimated(Dictionary<string, JsonElement> fields) =>
        fields.TryGetValue(TotalSureField, out var sure) && sure.ValueKind == JsonValueKind.String;

    private static JsonArray? LinesOf(Dictionary<string, JsonElement> fields) =>
        fields.TryGetValue(ItemsField, out var items) && items.ValueKind == JsonValueKind.Array ? JsonArray.Create(items) : null;
}
