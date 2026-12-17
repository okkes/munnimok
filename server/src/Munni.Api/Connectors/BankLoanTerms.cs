using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Munni.Api.Connectors;

/// <summary>A loan's terms as its bank states them (#780), laid over the account row. A value the person typed stays:
/// the row keeps what the bank stated last (<c>bankTerms</c>), so a field that is empty or still says that is the bank's.</summary>
internal static class BankLoanTerms
{
    internal const string StatedField = "bankTerms";

    private const string Interest = "interestPctYear";
    private const string Original = "originalCents";
    private const string Payment = "paymentCents";
    private const string Every = "paymentEvery";
    private const string EveryN = "paymentEveryN";
    private const string Day = "paymentDay";
    private const string Monthly = "month";

    // a payment day in a weekend is debited up to three days earlier, which is no new payment day
    private const int WeekendShift = 3;

    public static void Apply(Dictionary<string, JsonElement> fields, JsonObject row, JsonObject loan)
    {
        var before = row[StatedField] as JsonObject ?? [];
        var now = Stated(loan, Number(before[Day]));
        if (now.Count == 0) return;

        Fill(Interest);
        Fill(Original);
        if (now.ContainsKey(Payment) && IsMonthly(row) && IsBanks(Payment))
        {
            Fill(Payment);
            if (row[Every] is null) fields[Every] = JsonSerializer.SerializeToElement(Monthly);
            Fill(Day);
        }

        // a term left out of one answer is still the bank's, so what it stated before stays known
        var known = (JsonObject)before.DeepClone();
        foreach (var (name, value) in now) known[name] = value;
        if (!JsonNode.DeepEquals(known, before)) fields[StatedField] = JsonSerializer.SerializeToElement(known);

        void Fill(string name)
        {
            if (now.TryGetValue(name, out var value) && IsBanks(name) && Number(row[name]) != value) fields[name] = JsonSerializer.SerializeToElement(value);
        }

        bool IsBanks(string name) => Number(row[name]) is not { } current || current == Number(before[name]) || current == now.GetValueOrDefault(name, -1);
    }

    private static Dictionary<string, decimal> Stated(JsonObject loan, decimal? dayBefore)
    {
        var stated = new Dictionary<string, decimal>(StringComparer.Ordinal);
        if (Number(loan["interest_rate"]) is { } rate) stated[Interest] = rate;
        if (Number(loan["original_amount"]?["value"]) is > 0 and { } lent) stated[Original] = lent;
        if (Number(loan["monthly_amount"]?["value"]) is > 0 and { } monthly) stated[Payment] = monthly;
        if (DateOnly.TryParseExact(loan["next_payment_due"]?.GetValue<string>(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var due))
        {
            stated[Day] = dayBefore is { } day && (day - due.Day + 31) % 31 <= WeekendShift ? day : due.Day;
        }
        return stated;
    }

    private static bool IsMonthly(JsonObject row) =>
        (row[Every] is null || row[Every]!.GetValue<string>() == Monthly) && Number(row[EveryN]) is null or <= 1;

    private static decimal? Number(JsonNode? node) =>
        node is JsonValue value && value.GetValueKind() == JsonValueKind.Number ? value.GetValue<decimal>() : null;
}
