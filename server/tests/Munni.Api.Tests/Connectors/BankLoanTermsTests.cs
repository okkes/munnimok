using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Connectors;

namespace Munni.Api.Tests.Connectors;

/// <summary>#780: a bank loan lands with the rate, the instalment, its day and the amount lent, and what the person
/// typed themselves is never written over.</summary>
public class BankLoanTermsTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string Sub = "bank-borrower";

    private static JsonObject Loan(string terms) => JsonNode.Parse(terms)!.AsObject();

    private static readonly JsonObject Stated = Loan("""
        {"interest_rate":7.40,"original_amount":{"value":500000,"currency":"EUR"},
         "monthly_amount":{"value":12345,"currency":"EUR"},"next_payment_due":"2026-10-24"}
        """);

    /// <summary>The row after one fetch that states these terms.</summary>
    private static JsonObject After(JsonObject row, JsonObject loan)
    {
        var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        // read back from text, as the ingest reads a stored row
        var next = Loan(row.ToJsonString());
        BankLoanTerms.Apply(fields, next, loan);
        foreach (var (name, value) in fields) next[name] = JsonNode.Parse(value.GetRawText());
        return next;
    }

    private static decimal? Number(JsonObject row, string name) => row[name]?.GetValue<decimal>();

    [Fact]
    public async Task A_bank_loan_lands_with_the_terms_its_bank_states()
    {
        using var client = factory.ClientFor(Sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);   // provisions the user
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == Sub).Id);
        var account = Loan("""
            {"id":"acc_loan1","external_id":"700000000009","type":"loan","display_name":"700000000009","currency":"EUR",
             "balance":{"amount":{"value":-450000,"currency":"EUR"},"as_of":"2026-10-01T00:00:00+00:00"}}
            """);
        account["loan"] = Stated.DeepClone();

        using (var scope = factory.Services.CreateScope())
        {
            var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
            await ingest.IngestAsync(userId, "ing-nl", "ING", "conn-ing", "account", [account], CancellationToken.None);
        }

        var feedId = ImportIds.PersonalFeedSpaceId("CONN:ing-nl:700000000009", Sub);
        var row = JsonNode.Parse(factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.Entity == "account")).DataJson)!.AsObject();
        Assert.Equal("loan", row["type"]!.GetValue<string>());
        Assert.Equal(7.4m, Number(row, "interestPctYear"));
        Assert.Equal(500_000, Number(row, "originalCents"));
        Assert.Equal(12_345, Number(row, "paymentCents"));
        Assert.Equal("month", row["paymentEvery"]!.GetValue<string>());
        Assert.Equal(24, Number(row, "paymentDay"));
        Assert.Equal(7.4m, Number(row["bankTerms"]!.AsObject(), "interestPctYear"));
    }

    [Fact]
    public void The_banks_new_rate_and_instalment_replace_its_old_ones_and_nothing_is_written_twice()
    {
        var first = After([], Stated);

        var again = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        BankLoanTerms.Apply(again, first, Stated);
        Assert.Empty(again);

        var later = After(first, Loan("""{"interest_rate":6.9,"monthly_amount":{"value":12000,"currency":"EUR"},"next_payment_due":"2026-12-01"}"""));
        Assert.Equal(6.9m, Number(later, "interestPctYear"));
        Assert.Equal(12_000, Number(later, "paymentCents"));
        Assert.Equal(1, Number(later, "paymentDay"));
        // left out of this answer, so the last one still counts
        Assert.Equal(500_000, Number(later, "originalCents"));
        Assert.Equal(500_000, Number(later["bankTerms"]!.AsObject(), "originalCents"));
    }

    [Fact]
    public void What_the_person_typed_stays_and_an_emptied_field_is_filled_again()
    {
        var row = After([], Stated);
        row["interestPctYear"] = 5;
        row["paymentCents"] = 20_000;
        row["originalCents"] = null;

        var next = After(row, Loan("""
            {"interest_rate":6.9,"original_amount":{"value":500000,"currency":"EUR"},
             "monthly_amount":{"value":12000,"currency":"EUR"},"next_payment_due":"2026-12-10"}
            """));

        Assert.Equal(5, Number(next, "interestPctYear"));
        Assert.Equal(20_000, Number(next, "paymentCents"));
        Assert.Equal(24, Number(next, "paymentDay"));
        Assert.Equal(500_000, Number(next, "originalCents"));
    }

    [Theory]
    [InlineData("""{"paymentCents":0}""")]                               // "no fixed payment", the person's own answer
    [InlineData("""{"paymentCents":12345,"paymentEvery":"year"}""")]
    [InlineData("""{"paymentCents":12345,"paymentEvery":"month","paymentEveryN":3}""")]
    public void A_plan_of_another_kind_is_left_alone(string plan)
    {
        var row = Loan(plan);

        var next = After(row, Stated);

        Assert.Equal(Number(row, "paymentCents"), Number(next, "paymentCents"));
        Assert.Equal(row["paymentEvery"]?.ToJsonString(), next["paymentEvery"]?.ToJsonString());
        Assert.Null(next["paymentDay"]);
    }

    /// <summary>a day typed beside the same instalment is the person's; a missing one is filled</summary>
    [Theory]
    [InlineData("""{"paymentCents":12345,"paymentEvery":"month"}""", 24)]
    [InlineData("""{"paymentCents":12345,"paymentEvery":"month","paymentDay":28}""", 28)]
    public void An_instalment_typed_as_the_bank_states_it_gets_its_day(string plan, int day) =>
        Assert.Equal(day, Number(After(Loan(plan), Stated), "paymentDay"));

    [Theory]
    [InlineData(24, "2026-10-23", 24)]   // the 24th is a Saturday
    [InlineData(1, "2026-10-30", 1)]     // the 1st is a Sunday
    [InlineData(22, "2026-06-24", 24)]   // first read in a month that started on the shifted day
    [InlineData(24, "2026-11-12", 12)]
    public void A_weekend_does_not_move_the_payment_day(int before, string due, int day)
    {
        var row = After([], Stated);
        row["paymentDay"] = before;
        row["bankTerms"]!["paymentDay"] = before;
        var loan = Stated.DeepClone().AsObject();
        loan["next_payment_due"] = due;

        Assert.Equal(day, Number(After(row, loan), "paymentDay"));
    }
}
