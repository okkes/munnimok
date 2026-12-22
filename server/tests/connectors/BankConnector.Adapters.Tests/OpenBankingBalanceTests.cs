using BankConnector.Adapters.OpenBanking;
using Xunit;

namespace BankConnector.Adapters.Tests;

// a bank states several balances of one account; the one shown as "the balance" is what is booked, never what the
// day opened with or what could be spent with a credit line
public sealed class OpenBankingBalanceTests
{
    private static readonly DateOnly Today = new(2026, 12, 22);

    private static (string Type, string Amount, string Currency, string? Date) Stated(string type, string amount) =>
        (type, amount, "EUR", "2026-12-21");

    private static long? Picked(params (string Type, string Amount, string Currency, string? Date)[] balances) =>
        OpenBankingRecords.PickBalance(balances, Today)?.Amount.Value;

    [Fact]
    public void What_is_booked_comes_before_everything_else_whatever_the_order_stated()
    {
        Assert.Equal(10_000, Picked(Stated("interimAvailable", "1100.00"), Stated("interimBooked", "90.00"), Stated("closingBooked", "100.00")));
        Assert.Equal(9_000, Picked(Stated("expected", "95.00"), Stated("interimAvailable", "1100.00"), Stated("interimBooked", "90.00")));
    }

    [Fact]
    public void What_is_expected_comes_before_what_is_available()
    {
        Assert.Equal(9_500, Picked(Stated("interimAvailable", "1100.00"), Stated("expected", "95.00")));
    }

    [Fact]
    public void An_available_balance_is_the_last_one_taken()
    {
        Assert.Equal(110_000, Picked(Stated("openingBooked", "5.00"), Stated("interimAvailable", "1100.00")));
        Assert.Equal(-2_550, Picked(Stated("closingAvailable", "-25.50")));
    }

    [Theory]
    [InlineData("openingBooked")]
    [InlineData("openingAvailable")]
    [InlineData("previouslyClosedBooked")]
    [InlineData("forwardAvailable")]
    [InlineData("nonInvoiced")]
    public void What_the_day_opened_with_or_what_is_still_to_come_is_no_balance(string type)
    {
        Assert.Null(Picked(Stated(type, "5.00")));
        // and it never stands in front of a kind this reader does not know
        Assert.Equal(700, Picked(Stated(type, "5.00"), Stated("somethingNew", "7.00")));
    }

    [Fact]
    public void A_kind_this_reader_does_not_know_is_taken_last()
    {
        Assert.Equal(700, Picked(Stated("somethingNew", "7.00")));
        Assert.Equal(110_000, Picked(Stated("somethingNew", "7.00"), Stated("interimAvailable", "1100.00")));
    }

    [Fact]
    public void No_balance_stated_is_none()
    {
        Assert.Null(Picked());
    }

    [Theory]
    [InlineData("0.00", 0)]
    [InlineData("-0.01", -1)]
    [InlineData("99999999999.99", 9_999_999_999_999)]
    public void The_amount_is_read_to_the_cent(string amount, long cents)
    {
        Assert.Equal(cents, Picked(Stated("closingBooked", amount)));
    }

    [Theory]
    [InlineData("CLBD", "closingBooked")]
    [InlineData("itbd", "interimBooked")]
    [InlineData("XPCD", "expected")]
    [InlineData("ITAV", "interimAvailable")]
    [InlineData("CLAV", "closingAvailable")]
    [InlineData("OPBD", "openingBooked")]
    [InlineData("OPAV", "openingAvailable")]
    [InlineData("PRCD", "previouslyClosedBooked")]
    [InlineData("FWAV", "forwardAvailable")]
    [InlineData("INFO", "INFO")]
    [InlineData(null, "")]
    public void Enable_Bankings_codes_are_named_like_the_other_aggregators(string? code, string name)
    {
        Assert.Equal(name, EnableBankingClient.MapBalanceType(code));
    }
}
