using System.Text.Json;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Hosting.Infrastructure;
using Connector.Kit.Hosting.Staging;
using Connector.Kit.Normalization;
using Xunit;

namespace Connector.Api.Tests;

// pins the leg after RecordsReachTheWireTests: a fetch that stages nothing answers "complete" with an empty list,
// which on a page about what somebody owes reads as "you owe nothing"
public sealed class StagingCoverageTests
{
    private const string Session = "ses_staging_fixture";

    [Fact]
    public void A_student_debt_is_staged_with_its_own_id_prefix()
    {
        var result = new JobResultRequest { Debts = [Debt()] };

        var staged = Assert.Single(ResultService.Enumerate(result, Session));

        Assert.Equal("student-debt", staged.ExternalId);
        Assert.StartsWith("sdt_", staged.Id, StringComparison.Ordinal);
        Assert.StartsWith("sha256:", staged.ContentHash, StringComparison.Ordinal);

        Assert.Contains("\"total\"", staged.PayloadJson, StringComparison.Ordinal);
        Assert.Contains("1243477", staged.PayloadJson, StringComparison.Ordinal);
    }

    // ids and hashes are minted by the platform: an adapter's own would break the pipeline's idempotency
    [Fact]
    public void The_platform_overwrites_whatever_the_adapter_put_in_the_id()
    {
        var result = new JobResultRequest
        {
            Debts = [Debt() with { Id = "nonsense", ContentHash = "nonsense" }],
        };

        var staged = Assert.Single(ResultService.Enumerate(result, Session));

        Assert.NotEqual("nonsense", staged.Id);
        Assert.NotEqual("nonsense", staged.ContentHash);
    }

    [Fact]
    public void Every_list_on_the_wire_is_staged_by_something()
    {
        // a list added to the wire without a loop in Enumerate is the gap that shipped
        var result = new JobResultRequest
        {
            Accounts =
            [
                new Account
                {
                    Id = "x", ExternalId = "acc-1", Type = AccountType.Current,
                    DisplayName = "Fixture", Currency = "EUR",
                },
            ],
            Transactions =
            [
                new Transaction
                {
                    Id = "x", ExternalId = "txn-1", AccountId = "acc-1",
                    BookedAt = new DateOnly(2026, 8, 10), Amount = Money.Eur(-100),
                },
            ],
            Receipts =
            [
                new Receipt
                {
                    Id = "x", ExternalId = "rcp-1",
                    Merchant = new Merchant { Id = "m", Name = "Fixture" },
                    PurchasedAt = new DateTimeOffset(2026, 8, 10, 12, 0, 0, TimeSpan.Zero),
                    Total = Money.Eur(100),
                },
            ],
            Registrations =
            [
                new CreditRegistration
                {
                    Id = "x", ExternalId = "crd-1", Creditor = "Fixture",
                    Kind = CreditKind.Instalment, Amount = Money.Eur(100), Status = CreditStatus.Running,
                },
            ],
            Debts = [Debt()],
        };

        Assert.Equal(5, ResultService.Enumerate(result, Session).Count());
    }

    // an older agent counted hundredths in every currency and states no decimals: the stored copy must not gain the mark,
    // or the api would read those hundredths as yen
    [Theory]
    [InlineData("{\"value\":-123400,\"currency\":\"JPY\"}")]
    [InlineData("{\"value\":-123,\"currency\":\"KWD\"}")]
    [InlineData("{\"value\":-1234,\"currency\":\"JPY\",\"minor_units\":0}")]
    [InlineData("{\"value\":-1234,\"currency\":\"KWD\",\"minor_units\":3}")]
    [InlineData("{\"value\":-1234,\"currency\":\"EUR\"}")]
    public void A_staged_amount_keeps_exactly_the_decimals_its_agent_stated(string amount)
    {
        var wire = $$"""{"transactions":[{"id":"x","external_id":"t-1","account_id":"acc_x","booked_at":"2026-07-19","amount":{{amount}}}]}""";
        var result = JsonSerializer.Deserialize<JobResultRequest>(wire, ConnectorJson.Options)!;

        var staged = Assert.Single(ResultService.Enumerate(result, Session));

        Assert.Contains($"\"amount\":{amount}", staged.PayloadJson, StringComparison.Ordinal);
    }

    // a receipt whose figures are partly missing is staged as it came, with no verdict nobody could have reached
    [Fact]
    public void A_receipt_without_a_total_is_staged_with_its_currency_and_no_verdict()
    {
        const string wire =
            """{"receipts":[{"id":"x","external_id":"r-1","merchant":{"id":"m","name":"Winkel"},"purchased_at":"2026-07-19T17:42:00+02:00","currency":"EUR","reconciled":true,"items":[{"name":"Kaas"},{"name":"Melk","total":{"value":238,"currency":"EUR"}}]}]}""";
        var result = JsonSerializer.Deserialize<JobResultRequest>(wire, ConnectorJson.Options)!;

        var staged = Assert.Single(ResultService.Enumerate(result, Session));
        using var payload = JsonDocument.Parse(staged.PayloadJson);
        var receipt = payload.RootElement;

        Assert.False(receipt.TryGetProperty("total", out _));
        Assert.False(receipt.TryGetProperty("reconciled", out _));
        Assert.Equal("EUR", receipt.GetProperty("currency").GetString());
        Assert.False(receipt.GetProperty("items")[0].TryGetProperty("total", out _));
    }

    [Fact]
    public void A_receipt_s_stated_currency_is_staged_as_its_total_s()
    {
        var receipt = new Receipt
        {
            Id = "x", ExternalId = "rcp-1",
            Merchant = new Merchant { Id = "m", Name = "Fixture" },
            PurchasedAt = new DateTimeOffset(2026, 8, 10, 12, 0, 0, TimeSpan.Zero),
            Total = Money.Eur(100),
            Currency = "USD",
        };

        var staged = Assert.Single(ResultService.Enumerate(new JobResultRequest { Receipts = [receipt] }, Session));

        Assert.Contains("\"currency\":\"EUR\"", staged.PayloadJson, StringComparison.Ordinal);
        Assert.DoesNotContain("USD", staged.PayloadJson, StringComparison.Ordinal);
    }

    private static StudentDebt Debt() => new()
    {
        Id = "x",
        ExternalId = "student-debt",
        Total = Money.Eur(1_243_477),
        TotalIsDerived = true,
        Phase = StudentDebtPhase.Repaying,
        Components =
        [
            new StudentDebtComponent
            {
                Kind = StudentDebtKind.Loan,
                SourceField = "schuldbedragLening",
                Amount = Money.Eur(1_243_477),
            },
        ],
    };
}
