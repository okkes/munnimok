using System.Globalization;
using System.Text.Json;
using Connector.Kit.Normalization;

namespace BankConnector.Adapters.Ing;

/// <summary>Where ING's own loan page reads a loan: <paramref name="Terms"/> is the agreement's link to its terms,
/// <paramref name="Own"/> the agreement itself, which states that link or the terms when the list does not.</summary>
internal sealed record IngLoanLinks(string? Terms, string? Own);

// ING states a loan's terms in none of its lists. The links and names here are those ING's own loan page reads, taken
// from that page's public code and not from a live answer: whatever this reader misses is noted with the shape
internal static class IngLoan
{
    private const string TermsRelation = "details_v2";

    private const string Instalment = "PERSONAL";

    private const string InstalmentSubType = "PL";

    public static IngLoanLinks Links(JsonElement agreement) =>
        new(
            IngAccounts.Link(agreement, TermsRelation),
            IngAccounts.Link(agreement, "expensiveDetails")
            ?? IngAccounts.Link(agreement, "details")
            ?? IngAccounts.Link(agreement, "self"));

    public static LoanTerms? Read(JsonElement answer, string currency)
    {
        var nested = answer.Child("additionalData");
        var stated = nested.ValueKind == JsonValueKind.Object ? nested : answer;
        var payment = stated.Child("nextPayment");

        // a revolving credit states a limit under the same name, which is not an amount that was lent
        var lent = Amount(stated.Child("totalDisbursementAmount"), currency)
                   ?? (IsInstalmentLoan(answer, stated) ? Amount(stated.Child("creditLimit"), currency) : null);

        var terms = new LoanTerms
        {
            InterestRate = Rate(stated.Child("interest")),
            OriginalAmount = lent,
            MonthlyAmount = Amount(payment.Child("amount"), currency),
            NextPaymentDue = Day(payment.Text("date")),
        };

        return terms == new LoanTerms() ? null : terms;
    }

    /// <summary>What ING left out of the terms, in words for a note; empty when it stated them all.</summary>
    public static string Missing(LoanTerms? terms) =>
        string.Join(", ", new[]
        {
            terms?.InterestRate is null ? "interest" : null,
            terms?.OriginalAmount is null ? "amount lent" : null,
            terms?.MonthlyAmount is null ? "monthly amount" : null,
            terms?.NextPaymentDue is null ? "payment date" : null,
        }.OfType<string>());

    private static bool IsInstalmentLoan(JsonElement answer, JsonElement stated) =>
        string.Equals(stated.Text("loanType"), Instalment, StringComparison.OrdinalIgnoreCase)
        || string.Equals(answer.Text("subType"), InstalmentSubType, StringComparison.OrdinalIgnoreCase);

    // the order ING's page reads them in
    private static decimal? Rate(JsonElement interest) =>
        Percentage(interest.Child("nominalRate"))
        ?? Percentage(interest.Child("annualPercentageRate"))
        ?? Percentage(interest.Child("percentage"));

    private static decimal? Percentage(JsonElement value)
    {
        var rate = value.Decimal()
                   ?? (decimal.TryParse(value.Text()?.Replace(',', '.'), NumberStyles.Number, CultureInfo.InvariantCulture, out var read)
                       ? read
                       : null);

        return rate is >= 0m and <= 100m ? rate : null;
    }

    private static Money? Amount(JsonElement stated, string currency)
    {
        var code = stated.Text("currency")?.ToUpperInvariant() ?? currency;
        var minor = Minor(stated.Child("value"), code);

        return minor == 0 ? null : new Money(Math.Abs(minor), code);
    }

    private static long Minor(JsonElement value, string currency)
    {
        if (value.Decimal() is { } number) return MoneyParser.ToMinor(number, MoneyUnit.MajorDecimal, currency);

        return value.Text() is { } text
            ? MoneyParser.ToMinor(text, MoneyUnit.MajorString, "loan amount", MoneyFormat.Machine, currency: currency)
            : 0;
    }

    private static DateOnly? Day(string? stated)
    {
        if (DateOnly.TryParseExact(stated, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)) return day;

        // a moment is read on the Dutch calendar: midnight there is still the day before in UTC
        return DateTimeOffset.TryParse(stated, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var moment)
            ? DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(moment, DutchClock.Zone).DateTime)
            : null;
    }
}
