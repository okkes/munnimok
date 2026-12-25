using System.Globalization;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using Munni.Currency;
using Xunit;

namespace Connector.Kit.Tests;

public sealed class CurrencyMinorUnitsTests
{
    private static decimal Dec(string raw) => decimal.Parse(raw, CultureInfo.InvariantCulture);

    [Theory]
    [InlineData("EUR", 2)]
    [InlineData("USD", 2)]
    [InlineData("HUF", 2)]
    [InlineData("JPY", 0)]
    [InlineData("KRW", 0)]
    [InlineData("ISK", 0)]
    [InlineData("KWD", 3)]
    [InlineData("BHD", 3)]
    [InlineData("IQD", 3)]
    [InlineData("CLF", 4)]
    [InlineData("jpy", 0)]
    [InlineData(" kwd ", 3)]
    [InlineData("XXX", 2)]
    [InlineData("ABC", 2)]
    [InlineData("", 2)]
    [InlineData(null, 2)]
    public void Each_currency_has_its_ISO_4217_decimals(string? currency, int expected) =>
        Assert.Equal(expected, CurrencyMinorUnits.Of(currency));

    [Theory]
    [InlineData("12.34", "EUR", 1234L)]
    [InlineData("0.285", "EUR", 29L)]
    [InlineData("-0.005", "EUR", -1L)]
    [InlineData("1234", "JPY", 1234L)]
    [InlineData("1.5", "JPY", 2L)]
    [InlineData("-1.5", "JPY", -2L)]
    [InlineData("1.234", "KWD", 1234L)]
    [InlineData("1.2345", "KWD", 1235L)]
    [InlineData("-1.2345", "KWD", -1235L)]
    [InlineData("0.0001", "CLF", 1L)]
    public void A_major_amount_is_scaled_by_its_currency_and_rounded_half_away_from_zero(string major, string currency, long expected)
    {
        Assert.Equal(expected, CurrencyMinorUnits.ToMinor(Dec(major), currency));
        Assert.Equal(expected, MoneyParser.ToMinor(Dec(major), MoneyUnit.MajorDecimal, currency));
    }

    [Theory]
    [InlineData(1234L, "EUR", "12.34")]
    [InlineData(1234L, "JPY", "1234")]
    [InlineData(-1234L, "KWD", "-1.234")]
    public void Minor_units_read_back_as_the_exact_major_amount(long minor, string currency, string expected) =>
        Assert.Equal(Dec(expected), CurrencyMinorUnits.ToMajor(minor, currency));

    [Theory]
    [InlineData(1000L, "EUR", "USD", "1", "1.0850", 1085L)]
    [InlineData(1000L, "EUR", "JPY", "1", "162.35", 1624L)]
    [InlineData(-1000L, "EUR", "JPY", "1", "162.35", -1624L)]
    [InlineData(1624L, "JPY", "EUR", "162.35", "1", 1000L)]
    [InlineData(1000L, "EUR", "KWD", "1", "0.3345", 3345L)]
    [InlineData(3345L, "KWD", "JPY", "0.3345", "162.35", 1624L)]
    [InlineData(100000L, "EUR", "CLF", "1", "0.0281", 281000L)]
    [InlineData(281000L, "CLF", "EUR", "0.0281", "1", 100000L)]
    [InlineData(1000L, "XXX", "EUR", "1", "1", 1000L)]
    public void An_amount_converts_at_the_rates_into_the_minor_units_of_the_other_currency(
        long minor, string from, string to, string ratePerEurFrom, string ratePerEurTo, long expected) =>
        Assert.Equal(expected, CurrencyMinorUnits.ConvertMinor(minor, from, to, Dec(ratePerEurFrom), Dec(ratePerEurTo)));

    [Theory]
    [InlineData(1L, "EUR", "USD", "1", "1.5", 2L)]
    [InlineData(-1L, "EUR", "USD", "1", "1.5", -2L)]
    [InlineData(1L, "EUR", "USD", "1", "1.4999", 1L)]
    [InlineData(-1L, "EUR", "USD", "1", "1.5001", -2L)]
    [InlineData(3L, "USD", "EUR", "6", "1", 1L)]
    [InlineData(-3L, "USD", "EUR", "6", "1", -1L)]
    [InlineData(1L, "USD", "EUR", "3", "1", 0L)]
    [InlineData(250L, "EUR", "JPY", "1", "1", 3L)]
    [InlineData(-250L, "EUR", "JPY", "1", "1", -3L)]
    [InlineData(249L, "EUR", "JPY", "1", "1", 2L)]
    [InlineData(5L, "JPY", "EUR", "1", "1", 500L)]
    [InlineData(1235L, "KWD", "EUR", "1", "1", 124L)]
    [InlineData(-1235L, "KWD", "EUR", "1", "1", -124L)]
    [InlineData(1234L, "KWD", "EUR", "1", "1", 123L)]
    [InlineData(12350L, "CLF", "EUR", "1", "1", 124L)]
    [InlineData(12349L, "CLF", "EUR", "1", "1", 123L)]
    [InlineData(5L, "EUR", "CLF", "1", "1", 500L)]
    public void A_conversion_rounds_half_away_from_zero_once_on_the_exact_result(
        long minor, string from, string to, string ratePerEurFrom, string ratePerEurTo, long expected) =>
        Assert.Equal(expected, CurrencyMinorUnits.ConvertMinor(minor, from, to, Dec(ratePerEurFrom), Dec(ratePerEurTo)));

    [Fact]
    public void A_conversion_beyond_the_range_of_an_amount_is_refused() =>
        Assert.Throws<OverflowException>(() => CurrencyMinorUnits.ConvertMinor(long.MaxValue, "JPY", "EUR", 1m, 1m));

    [Theory]
    [InlineData("0", "1")]
    [InlineData("1", "0")]
    [InlineData("-1", "1")]
    public void A_rate_that_is_not_positive_is_refused(string ratePerEurFrom, string ratePerEurTo) =>
        Assert.Throws<ArgumentOutOfRangeException>(
            () => CurrencyMinorUnits.ConvertMinor(100L, "EUR", "USD", Dec(ratePerEurFrom), Dec(ratePerEurTo)));

    [Theory]
    [InlineData(1234L, "EUR", 1234L)]
    [InlineData(-1234L, null, -1234L)]
    [InlineData(12L, "JPY", 1200L)]
    [InlineData(-12L, "JPY", -1200L)]
    [InlineData(1235L, "KWD", 124L)]
    [InlineData(-1235L, "KWD", -124L)]
    [InlineData(1234L, "KWD", 123L)]
    [InlineData(12350L, "CLF", 124L)]
    [InlineData(12349L, "CLF", 123L)]
    public void An_amount_reads_in_the_hundredths_that_identities_were_made_from(long minor, string? currency, long expected) =>
        Assert.Equal(expected, CurrencyMinorUnits.LegacyHundredths(minor, currency));

    [Fact]
    public void Hundredths_beyond_the_range_of_an_amount_are_refused() =>
        Assert.Throws<OverflowException>(() => CurrencyMinorUnits.LegacyHundredths(long.MaxValue, "JPY"));

    [Theory]
    [InlineData("1.234", MoneyFormat.Machine, "KWD", 1234L)]
    [InlineData("1.234,5", MoneyFormat.DecimalComma, "KWD", 1234500L)]
    [InlineData("-0,005", MoneyFormat.DecimalComma, "KWD", -5L)]
    [InlineData("1234", MoneyFormat.Machine, "JPY", 1234L)]
    [InlineData("1.234", MoneyFormat.DecimalComma, "JPY", 1234L)]
    [InlineData("12.34", MoneyFormat.Machine, "EUR", 1234L)]
    [InlineData("12.34", MoneyFormat.Machine, null, 1234L)]
    public void Typed_text_is_read_in_the_currency_minor_units(string raw, MoneyFormat format, string? currency, long expected) =>
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: format, currency: currency));

    [Theory]
    [InlineData("12.5", "JPY", "zero")]
    [InlineData("1.2345", "KWD", "three")]
    [InlineData("12.345", "EUR", "two")]
    public void A_decimal_the_currency_does_not_have_is_refused(string raw, string currency, string allowed)
    {
        var ex = Assert.Throws<ConnectorException>(
            () => MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: MoneyFormat.Machine, currency: currency));

        Assert.Equal(ErrorCode.ProviderChanged, ex.Code);
        Assert.Contains($"more than {allowed} decimals", ex.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(123456L, "EUR", "1234.56 EUR")]
    [InlineData(-5L, "EUR", "-0.05 EUR")]
    [InlineData(123456L, "JPY", "123456 JPY")]
    [InlineData(1234567L, "KWD", "1234.567 KWD")]
    public void Money_prints_every_decimal_its_currency_has(long value, string currency, string expected) =>
        Assert.Equal(expected, new Money(value, currency).ToString());
}
