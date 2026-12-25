using System.Text.Json;
using System.Text.Json.Nodes;
using Munni.Currency;

namespace Munni.Api.Sync;

/// <summary>Where each synced row keeps amounts and which currency they are in: the same table as the web's
/// domain/minorUnitFields.ts, path for path. "a[]" is every element of an array, "a{}" every value of an object.</summary>
public static class MinorUnitFields
{
    /// on a row whose amounts are minor units of a currency without two decimals
    public const string Marker = "minorUnits";

    // what an amount stood in before minor units: hundredths of the major unit, read as a code without a minor unit of its own
    private const string LegacyScale = "XXX";

    private const string Transaction = "transaction";
    private const string AmountField = "amountCents";
    private const string Parts = "splits";

    public enum CurrencyFrom
    {
        /// the row's own currency field
        Own,
        /// the currency of the transaction the row's txId names
        Transaction,
        /// the currency of the holding the row's holdingId names
        Holding,
    }

    public sealed record Rule(CurrencyFrom From, IReadOnlyList<string> Paths)
    {
        /// the top-level fields the paths start in, in the order a digest names them
        public IReadOnlyList<string> Fields { get; } = [.. Paths.Select(p => p.Split('.')[0].TrimEnd('[', ']', '{', '}')).Distinct().Order(StringComparer.Ordinal)];
    }

    // rows in the space's currency (budget, goal, recurring, plan, event, activity) are absent: every currency a space can
    // have has two decimals, and a receipt without a currency of its own is one of them. A recurring cost or a card's
    // receipt that names a currency of its own is written only by a build past this move, already in minor units
    public static readonly IReadOnlyDictionary<string, Rule> ByEntity = new Dictionary<string, Rule>(StringComparer.Ordinal)
    {
        ["account"] = new(CurrencyFrom.Own, ["balanceCents", "openingCents", "originalCents", "paymentCents", "bankTerms.originalCents", "bankTerms.paymentCents"]),
        // a link's creditCents is left out on purpose: only a build past this move writes it, already in minor units
        [Transaction] = new(CurrencyFrom.Own, [AmountField, "splits[].amountCents", "splits[].cats[].amountCents", "cats[].amountCents", "reimbursements[].amountCents"]),
        ["txMeta"] = new(CurrencyFrom.Transaction, ["splits[].amountCents", "splits[].cats[].amountCents", "cats[].amountCents", "reimbursements[].amountCents"]),
        ["receipt"] = new(CurrencyFrom.Own, ["totalCents", "items[].unitCents", "items[].totalCents", "items[].discountCents"]),
        ["receiptLink"] = new(CurrencyFrom.Transaction, ["picks{}[].amountCents"]),
        ["eventTx"] = new(CurrencyFrom.Own,
        [
            "txAbsCents", "absCents", AmountField, "spentCents", "receivedCents",
            "card.parts[].absCents", "card.receipts[].totalCents", "card.receipts[].items[].cents", "card.reimbursements[].cents", "card.loan.cents",
        ]),
        ["holding"] = new(CurrencyFrom.Own, ["manualPriceCents"]),
        ["lot"] = new(CurrencyFrom.Holding, ["priceCents", "totalCents"]),
    };

    /// the rows whose currency another row holds come first: their parent's marker is what says they still need it
    public static readonly IReadOnlyList<string> Order = ["txMeta", "receiptLink", "lot", "account", Transaction, "receipt", "eventTx", "holding"];

    // the largest whole number a device holds exactly: past it a device leaves the amount as it is, so the server does too
    private const long Safe = 9_007_199_254_740_991;

    /// <summary>An amount stored in hundredths as minor units of the currency: half away from zero where it has fewer
    /// decimals, exact where it has more; null where either is past what a device holds exactly.</summary>
    public static long? Rescaled(long hundredths, string currency)
    {
        if (Math.Abs((decimal)hundredths) > Safe) return null;
        var minor = CurrencyMinorUnits.ConvertMinor(hundredths, LegacyScale, currency, 1m, 1m);
        return Math.Abs(minor) > Safe ? null : minor;
    }

    /// <summary>Every amount the rule's paths reach inside <paramref name="fields"/>, rescaled in place; answers how many
    /// held a fraction of a minor unit that was rounded away.</summary>
    public static int Rescale(JsonObject fields, Rule rule, string currency)
    {
        ArgumentNullException.ThrowIfNull(fields);
        ArgumentNullException.ThrowIfNull(rule);
        return rule.Paths.Sum(path => Walk(fields, path.Split('.'), "", currency, null, null));
    }

    /// <summary>Parts that added up to their whole before still do: rounded one by one they can miss it by a unit, and
    /// the largest part (the first of equals) takes the difference. A transaction's own parts, and a part's categories.</summary>
    public static void KeepPartsWhole(string entity, JsonObject before, JsonObject after)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(after);
        if (entity == Transaction)
        {
            var wholeBefore = Math.Abs(Amount(before[AmountField]));
            var whole = Math.Abs(Amount(after[AmountField]));
            Fit(before["cats"] as JsonArray, after["cats"] as JsonArray, wholeBefore, whole);
            Fit(before[Parts] as JsonArray, after[Parts] as JsonArray, wholeBefore, whole);
        }
        if (entity is not (Transaction or "txMeta") || before[Parts] is not JsonArray partsBefore || after[Parts] is not JsonArray parts) return;
        for (var i = 0; i < Math.Min(partsBefore.Count, parts.Count); i++)
        {
            if (partsBefore[i] is JsonObject partBefore && parts[i] is JsonObject part)
            {
                Fit(partBefore["cats"] as JsonArray, part["cats"] as JsonArray, Amount(partBefore[AmountField]), Amount(part[AmountField]));
            }
        }
    }

    private static void Fit(JsonArray? before, JsonArray? after, long wholeBefore, long whole)
    {
        if (before is null || after is null || after.Count == 0 || before.Count != after.Count) return;
        if (before.Sum(p => Amount(p?[AmountField])) != wholeBefore) return;
        var gap = whole - after.Sum(p => Amount(p?[AmountField]));
        if (gap == 0) return;
        var at = 0;
        for (var i = 1; i < after.Count; i++)
        {
            if (Amount(after[i]?[AmountField]) > Amount(after[at]?[AmountField])) at = i;
        }
        if (after[at] is JsonObject largest) largest[AmountField] = Amount(largest[AmountField]) + gap;
    }

    private static long Amount(JsonNode? node) => Whole(node) ?? 0;

    /// a whole number however the node holds it: one read from JSON and one a fold put there answer alike
    public static long? Whole(JsonNode? node) =>
        node is JsonValue value && value.GetValueKind() == JsonValueKind.Number && JsonSerializer.SerializeToElement(value).TryGetInt64(out var whole) ? whole : null;

    private static int Walk(JsonNode? node, string[] rest, string each, string currency, JsonObject? owner, string? name)
    {
        if (node is null) return 0;
        if (each.Length > 0)
        {
            var spread = each[0] == '[' ? (node as JsonArray)?.ToList() : (node as JsonObject)?.Select(p => p.Value).ToList();
            return (spread ?? []).Sum(item => Walk(item, rest, each[2..], currency, null, null));
        }
        if (rest.Length > 0)
        {
            var step = rest[0];
            var key = step.TrimEnd('[', ']', '{', '}');
            return node is JsonObject obj ? Walk(obj[key], rest[1..], Each(step), currency, obj, key) : 0;
        }
        return owner is null || name is null ? 0 : RescaleValue(owner, name, currency);
    }

    private static int RescaleValue(JsonObject owner, string name, string currency)
    {
        if (Whole(owner[name]) is not { } hundredths || Rescaled(hundredths, currency) is not { } minor) return 0;
        owner[name] = minor;
        return CurrencyMinorUnits.LegacyHundredths(minor, currency) == hundredths ? 0 : 1;
    }

    private static string Each(string step)
    {
        var mark = step.IndexOfAny(['[', '{']);
        return mark < 0 ? "" : step[mark..];
    }
}
