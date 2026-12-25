using Connector.Kit.Normalization;
using Xunit;

namespace Connector.Kit.Tests;

// a receipt's figures are stated, worked out or missing: a missing one is never a zero, a worked-out one says so
public sealed class ReceiptFiguresTests
{
    [Fact]
    public void Lines_that_all_have_a_price_sum_to_a_worked_out_total_with_their_discounts()
    {
        var sum = ReceiptFigures.SumOfLines([Make.Item("Kaas", 1_000, discountMinorUnits: -100), Make.Item("Melk", 238)]);

        Assert.Equal(Money.Eur(1_138), sum);
    }

    // a sum that leaves out a line it cannot price would be a figure nobody stated and nobody can check
    [Fact]
    public void Lines_with_a_missing_price_or_no_lines_at_all_give_no_sum()
    {
        Assert.Null(ReceiptFigures.SumOfLines([Make.Item("Kaas", 1_000), Make.Item("Tas", 0) with { Total = null }]));
        Assert.Null(ReceiptFigures.SumOfLines([]));
    }

    [Fact]
    public void The_currency_of_a_receipt_is_its_total_s_else_the_one_it_states()
    {
        var stated = Make.Rcp(1_000);
        var missing = stated with { Total = null, Currency = "SEK" };
        var unknown = stated with { Total = null };

        Assert.Equal("EUR", ReceiptFigures.CurrencyOf(stated));
        Assert.Equal("SEK", ReceiptFigures.CurrencyOf(missing));
        Assert.Null(ReceiptFigures.CurrencyOf(unknown));
    }

    // the total is the figure a payment is matched against, so where a stated currency contradicts it, the total's wins
    [Fact]
    public void A_stated_currency_always_agrees_with_the_total()
    {
        var contradicting = Make.Rcp(1_000) with { Currency = "USD" };
        var agreeing = Make.Rcp(1_000) with { Currency = "eur" };
        var missing = Make.Rcp(1_000) with { Total = null, Currency = "USD" };

        Assert.Equal("EUR", contradicting.Agreed().Currency);
        Assert.Same(agreeing, agreeing.Agreed());
        Assert.Same(missing, missing.Agreed());
    }
}
