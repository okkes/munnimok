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
