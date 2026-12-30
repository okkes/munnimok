using System.Globalization;
using Connector.Kit.Normalization;
using Munni.Currency;
using Xunit;

namespace Connector.Kit.Tests;

// a litre or a kilo is quoted finer than a cent: the price keeps every digit, and only what so many units cost is rounded
public sealed class ExactPriceTests
{
    [Theory]
    [InlineData("1.859", "EUR", "1.859")]
    [InlineData("1.8590", "EUR", "1.859")]
    [InlineData("-0.125", "EUR", "-0.125")]
    [InlineData("0.0000001", "EUR", "0.0000001")]
    [InlineData("12.5", "JPY", "12.5")]
    [InlineData("1.2345", "KWD", "1.2345")]
    // what the minor units hold needs no text beside them
    [InlineData("1.29", "EUR", null)]
    [InlineData("1.290", "EUR", null)]
    [InlineData("1.859", "KWD", null)]
    [InlineData("12", "JPY", null)]
    // finer or larger than any price is quoted
    [InlineData("0.12345678901", "EUR", null)]
    [InlineData("1000000000000.001", "EUR", null)]
    public void A_price_is_kept_as_text_only_where_minor_units_cannot_hold_it(string major, string currency, string? kept) =>
        Assert.Equal(kept, ExactPrice.Finer(decimal.Parse(major, CultureInfo.InvariantCulture), currency));

    [Theory]
    [InlineData("1.859")]
    [InlineData("12")]
    [InlineData("-0.5")]
    public void A_plain_price_reads_as_written(string text) =>
        Assert.Equal(decimal.Parse(text, CultureInfo.InvariantCulture), ExactPrice.Read(text));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("1,859")]
    [InlineData("€1.859")]
    [InlineData("1.859 per l")]
    [InlineData("1.859\n")]
    [InlineData("1e3")]
    [InlineData(".5")]
    [InlineData("1.234.567")]
    [InlineData("٣.٥")]
    public void Anything_else_is_no_price(string? text) => Assert.Null(ExactPrice.Read(text));

    [Theory]
    // 41.237 l at 1.859 is 76.659…; at the rounded 1.86 it would be 76.70
    [InlineData(186, "1.859", "41.237", "EUR", 7666)]
    [InlineData(186, null, "41.237", "EUR", 7670)]
    // one rounding, half away from zero
    [InlineData(1, "0.005", "1", "EUR", 1)]
    [InlineData(1, "0.005", "-1", "EUR", -1)]
    [InlineData(13, "12.5", "3", "JPY", 38)]
    [InlineData(1235, "1.2345", "2", "KWD", 2469)]
    public void A_worked_out_line_total_is_rounded_once_at_the_end(long unit, string? exact, string quantity, string currency, long total) =>
        Assert.Equal(new Money(total, currency), LineTotal.Times(new Money(unit, currency), exact, decimal.Parse(quantity, CultureInfo.InvariantCulture)));

    [Fact]
    public void A_total_too_large_to_be_an_amount_is_missing() =>
        Assert.Null(LineTotal.Times(Money.Eur(186), "1.859", 1_000_000_000_000_000_000_000_000m));
}
