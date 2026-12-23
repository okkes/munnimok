using System.Text.Json;
using System.Text.RegularExpressions;

namespace Munni.Api.ImportWatch;

/// <summary>A transaction row an account already holds, as far as recognising a statement entry needs it.</summary>
public sealed record HeldRow(
    string Id,
    string Date,
    long AmountCents,
    string Currency,
    string? Merchant,
    string ImportRef,
    string? Description,
    string? CounterIban)
{
    /// <summary>The row of one account a statement entry could be: a live, booked, imported row; null for any other.</summary>
    public static HeldRow? Of(string id, Dictionary<string, JsonElement> data, string accountId)
    {
        if (Text(data, "accountId") != accountId || Text(data, "importRef") is not { Length: > 0 } importRef) return null;
        if (Flag(data, "pending") || Flag(data, "adjustment")) return null;
        if (Text(data, "date") is not { } date || !data.TryGetValue("amountCents", out var cents) || cents.ValueKind != JsonValueKind.Number) return null;
        return new HeldRow(id, date, cents.GetInt64(), Text(data, "currency") ?? "EUR", Text(data, "merchant"), importRef,
            Text(data, "description"), Text(data, "counterIban"));
    }

    private static bool Flag(Dictionary<string, JsonElement> data, string field) =>
        data.TryGetValue(field, out var mark)
        && (mark.ValueKind == JsonValueKind.True || (mark.ValueKind == JsonValueKind.Number && mark.GetDouble() != 0));

    private static string? Text(Dictionary<string, JsonElement> data, string field) =>
        data.TryGetValue(field, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}

// the rule for "this statement entry is a payment the account already holds under another id": docs/connectors/camt053.md,
// "One payment, two routes"; the TypeScript twin is apps/web/src/lib/camt053/sameEntry.ts
public static partial class SameEntry
{
    [GeneratedRegex(@"^(?:syn-|ing-d-)|^(?:\d{4}-\d{2}-\d{2})?:\d+:", RegexOptions.CultureInvariant)]
    private static partial Regex BuiltPattern();

    /// <summary>References some reader built from content: the connector's, the file readers' and the old placeholder.</summary>
    public static bool IsBuiltRef(string reference) =>
        BuiltPattern().IsMatch(reference) || string.Equals(reference, "NOTPROVIDED", StringComparison.OrdinalIgnoreCase);

    /// <summary>The name a row of this entry shows, as every route writes it.</summary>
    public static string MerchantFace(CamtEntry entry) =>
        entry.CounterpartyName ?? (entry.Description.Length <= 40 ? entry.Description : entry.Description[..40]);

    /// <summary>
    /// The row of <paramref name="rows"/> (one account's) this entry is, when it is not the entry's own id: the first not yet
    /// taken, so identical entries take identical rows one each in the file's order and an entry with no row left becomes a
    /// row of its own. <paramref name="own"/> are the ids the statement's entries map to: those rows are theirs.
    /// </summary>
    public static HeldRow? HeldRowFor(CamtEntry entry, IEnumerable<HeldRow> rows, IReadOnlySet<string> taken, IReadOnlySet<string> own)
    {
        var free = rows.Where(row => !taken.Contains(row.Id) && !own.Contains(row.Id) && SameFacts(entry, row)).ToList();
        return free.Find(row => entry.BankRefs.Contains(row.ImportRef)) ?? free.Find(row => SamePayment(entry, row));
    }

    private static bool SameFacts(CamtEntry entry, HeldRow row) =>
        row.Date == entry.Date && row.AmountCents == entry.AmountCents && row.Currency == entry.Currency;

    // a row two references tell apart is another payment; where either side built its own, the name decides
    private static bool SamePayment(CamtEntry entry, HeldRow row)
    {
        if (entry.BankRefs.Contains(row.ImportRef)) return true;
        if (entry.BankRefs.Count > 0 && !IsBuiltRef(row.ImportRef)) return false;
        return string.Equals(Face(row.Merchant), Face(MerchantFace(entry)), StringComparison.Ordinal);
    }

    private static string Face(string? text) => (text ?? string.Empty).Trim().ToUpperInvariant();
}
