using System.Globalization;
using System.Text.Json;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using Xunit;

namespace Connector.Kit.Tests;

// guessing cents vs euros corrupts silently: the unit is always declared, only the separator is inferred, where unambiguous
public sealed class MoneyParserTests
{
    private static decimal Dec(string raw) => decimal.Parse(raw, CultureInfo.InvariantCulture);

    // a number no purchase or balance can be is a changed payload: thrown as anything else, the job retries it for ever
    [Theory]
    [InlineData("99999999999999999999")]
    [InlineData("79228162514264337593543950335")]
    public void An_amount_too_large_to_be_one_is_a_changed_payload_and_its_digits_stay_out_of_the_error(string raw)
    {
        var text = Assert.Throws<ConnectorException>(
            () => MoneyParser.ToMinor(raw, MoneyUnit.MajorString, "total", MoneyFormat.Machine));
        var number = Assert.Throws<ConnectorException>(() => MoneyParser.ToMinor(Dec(raw), MoneyUnit.MajorDecimal, "EUR", "total"));
        var minor = Assert.Throws<ConnectorException>(() => MoneyParser.ToMinor(Dec(raw), MoneyUnit.Minor));

        Assert.All(new[] { text, number, minor }, error => Assert.Equal(ErrorCode.ProviderChanged, error.Code));
        Assert.All(new[] { text, number, minor }, error => Assert.DoesNotContain(raw, error.Detail, StringComparison.Ordinal));
        Assert.Contains("total", number.Detail, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("1234", 1234L)]
    [InlineData("0", 0L)]
    [InlineData("-4231", -4231L)]
    public void Minor_units_pass_through_untouched(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.Minor));
        Assert.Equal(expected, MoneyParser.ToMinor(Dec(raw), MoneyUnit.Minor));
    }

    [Theory]
    [InlineData("12.34", 1234L)]
    [InlineData("12,34", 1234L)]
    [InlineData("0.05", 5L)]
    [InlineData("0,05", 5L)]
    [InlineData("-12,34", -1234L)]
    [InlineData("-12.34", -1234L)]
    [InlineData("+12.34", 1234L)]
    [InlineData("100", 10_000L)]
    public void Major_units_accept_either_decimal_separator(string raw, long expected)
    {
        // Dutch providers use both, sometimes within one account.
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString));
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorDecimal));
    }

    [Theory]
    [InlineData("1.234,56", 123_456L)]
    [InlineData("1,234.56", 123_456L)]
    [InlineData("1.234.567,89", 123_456_789L)]
    [InlineData("1,234,567.89", 123_456_789L)]
    [InlineData("-1.234,56", -123_456L)]
    [InlineData("1 234,56", 123_456L)]
    [InlineData("1\u00A0234,56", 123_456L)]
    public void A_mixed_pair_resolves_by_whichever_separator_comes_last(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString));
    }

    [Theory]
    [InlineData("€12,34")]
    [InlineData("€ 12,34")]
    [InlineData("12,34 €")]
    [InlineData("  12,34  ")]
    [InlineData("\u00A012,34\u00A0")]
    public void Currency_symbols_and_whitespace_are_stripped(string raw)
    {
        Assert.Equal(1234L, MoneyParser.ToMinor(raw, MoneyUnit.MajorString));
    }

    // "€ 463,-" is whole euros; the comma became a dot and NumberStyles.Number's AllowTrailingSign read "463.-" as a minus,
    // returning -46300 with no error, which would reach a user as a shop that refunds everything it sells
    [Theory]
    [InlineData("463,-", 46_300L)]
    [InlineData("€ 463,-", 46_300L)]
    [InlineData("€463,-", 46_300L)]
    [InlineData("1.234,-", 123_400L)]
    [InlineData("463.-", 46_300L)]
    [InlineData("0,-", 0L)]
    public void A_dutch_whole_euro_amount_is_positive(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString));
    }

    // a trailing sign is no longer accepted, so "463-" fails loudly instead of becoming minus 463
    [Theory]
    [InlineData("463-")]
    [InlineData("12,34-")]
    [InlineData("1.234,56-")]
    public void A_trailing_sign_is_not_a_number_this_parser_knows(string raw)
    {
        Assert.Equal(
            ErrorCode.ProviderChanged,
            Assert.Throws<ConnectorException>(() => MoneyParser.ToMinor(raw, MoneyUnit.MajorString)).Code);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("abc")]
    [InlineData("12.34.56")]                     // two dots, no comma to disambiguate
    [InlineData("1,234,567")]                    // group separators with no decimal at all
    [InlineData("$12.34")]
    [InlineData("12,34 EUR")]
    [InlineData("--12,34")]
    [InlineData("1.2e3")]
    public void Refuses_an_unparseable_value_as_provider_changed(string? raw)
    {
        var ex = Assert.Throws<ConnectorException>(() => MoneyParser.ToMinor(raw, MoneyUnit.MajorString));

        // ProviderChanged, not Internal: the provider's shape moved; that is the signal that pages an operator
        Assert.Equal(ErrorCode.ProviderChanged, ex.Code);
        Assert.False(ex.Retriable);
    }

    // the refusal names field and shape, never the value: a ConnectorException's detail goes into notes that are logged,
    // written to the job row and returned to the caller, and the value is a bank amount
    [Fact]
    public void The_refusal_names_the_field_and_the_shape_but_never_the_value()
    {
        var ex = Assert.Throws<ConnectorException>(
            () => MoneyParser.ToMinor("1.730,01 EUR", MoneyUnit.MajorString, field: "receipt.total"));

        Assert.Contains("receipt.total", ex.Message, StringComparison.Ordinal);
        Assert.Contains("12 character", ex.Message, StringComparison.Ordinal);
        Assert.Contains("MajorString", ex.Message, StringComparison.Ordinal);

        Assert.DoesNotContain("1.730,01", ex.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("1730", ex.Message, StringComparison.Ordinal);
    }

    // with no format stated a lone separator before exactly three digits reads two ways, so it is refused, never guessed:
    // read as a decimal point, a Dutch whole-euro "€ 1.299" became 1.30 and an English "1,234" became 1.23, with no error
    [Theory]
    [InlineData("1.234")]
    [InlineData("1,234")]
    [InlineData("2,000")]
    [InlineData("-1.234")]
    [InlineData("€ 1.299")]
    [InlineData("0.005")]
    [InlineData("12.345")]
    public void An_unstated_format_refuses_a_value_that_reads_two_ways(string raw)
    {
        var ex = Assert.Throws<ConnectorException>(() => MoneyParser.ToMinor(raw, MoneyUnit.MajorString));

        Assert.Equal(ErrorCode.ProviderChanged, ex.Code);
    }

    [Theory]
    [InlineData("1.234,00", 123_400L)]
    [InlineData("1,234.00", 123_400L)]
    [InlineData("1.2", 120L)]
    [InlineData("1,5", 150L)]
    [InlineData("1234", 123_400L)]
    [InlineData("0", 0L)]
    [InlineData("0,00", 0L)]
    [InlineData("9.999.999.999,99", 999_999_999_999L)]
    public void An_unstated_format_still_reads_what_has_one_meaning(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString));
    }

    // a third decimal was rounded away silently; only a price per kilo or litre may carry one, and its caller says so
    [Theory]
    [InlineData("1.2345", MoneyFormat.Unstated)]
    [InlineData("12,3456", MoneyFormat.Unstated)]
    [InlineData("12.345", MoneyFormat.Machine)]
    [InlineData("12,345", MoneyFormat.DecimalComma)]
    [InlineData("12.345", MoneyFormat.DecimalPoint)]
    public void A_third_decimal_is_refused_unless_the_caller_allows_it(string raw, MoneyFormat format)
    {
        var ex = Assert.Throws<ConnectorException>(() => MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: format));

        Assert.Equal(ErrorCode.ProviderChanged, ex.Code);
        Assert.Contains("more than two decimals", ex.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("12.345", MoneyFormat.Machine, 1235L)]
    [InlineData("-12.345", MoneyFormat.Machine, -1235L)]
    [InlineData("12.344", MoneyFormat.Machine, 1234L)]
    [InlineData("0,005", MoneyFormat.DecimalComma, 1L)]
    [InlineData("1,2345", MoneyFormat.Unstated, 123L)]
    public void An_allowed_third_decimal_rounds_half_away_from_zero(string raw, MoneyFormat format, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: format, allowSubCent: true));
    }

    [Theory]
    [InlineData("12.340", 1234L)]
    [InlineData("12.5", 1250L)]
    [InlineData("1234.56", 123_456L)]
    [InlineData("-0.01", -1L)]
    [InlineData("0", 0L)]
    [InlineData("99999999999.99", 9_999_999_999_999L)]
    public void The_machine_format_reads_a_decimal_point_and_nothing_else(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: MoneyFormat.Machine));
    }

    [Theory]
    [InlineData("12,34")]
    [InlineData("1,234.56")]
    [InlineData("1.234,56")]
    public void The_machine_format_refuses_a_comma(string raw)
    {
        Assert.Throws<ConnectorException>(() => MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: MoneyFormat.Machine));
    }

    [Theory]
    [InlineData("1.299", 129_900L)]
    [InlineData("€ 1.299", 129_900L)]
    [InlineData("€ 1.299,-", 129_900L)]
    [InlineData("2.000", 200_000L)]
    [InlineData("12,5", 1250L)]
    [InlineData("12,50", 1250L)]
    [InlineData("1.234.567,89", 123_456_789L)]
    [InlineData("-5,00", -500L)]
    [InlineData("463,-", 46_300L)]
    [InlineData("0", 0L)]
    [InlineData("1234,56", 123_456L)]
    public void The_decimal_comma_format_reads_dots_as_thousands(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: MoneyFormat.DecimalComma));
    }

    [Theory]
    [InlineData("1,299", 129_900L)]
    [InlineData("12.5", 1250L)]
    [InlineData("1,234,567.89", 123_456_789L)]
    [InlineData("-5.00", -500L)]
    public void The_decimal_point_format_reads_commas_as_thousands(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: MoneyFormat.DecimalPoint));
    }

    [Theory]
    [InlineData("12.50", MoneyFormat.DecimalComma)]
    [InlineData("1.2,34", MoneyFormat.DecimalComma)]
    [InlineData("12.34.5", MoneyFormat.DecimalComma)]
    [InlineData("1,23,4", MoneyFormat.DecimalComma)]
    [InlineData("12,50", MoneyFormat.DecimalPoint)]
    [InlineData("1,2.34", MoneyFormat.DecimalPoint)]
    [InlineData("1.2,34", MoneyFormat.Unstated)]
    public void A_stated_format_refuses_what_its_rules_do_not_allow(string raw, MoneyFormat format)
    {
        Assert.Throws<ConnectorException>(() => MoneyParser.ToMinor(raw, MoneyUnit.MajorString, format: format));
    }

    [Theory]
    [InlineData("12.345", 1235L)]
    [InlineData("-12.345", -1235L)]
    [InlineData("12.344", 1234L)]
    [InlineData("0.005", 1L)]
    public void A_decimal_rounds_half_away_from_zero(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(Dec(raw), MoneyUnit.MajorDecimal));
    }

    [Theory]
    [InlineData("12.34", 1234L)]
    [InlineData("-12.34", -1234L)]
    [InlineData("0.1", 10L)]
    [InlineData("1234.0", 123_400L)]
    public void A_decimal_in_major_units_scales_by_a_hundred(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(Dec(raw), MoneyUnit.MajorDecimal));
        Assert.Equal(expected, MoneyParser.ToMinor(Dec(raw), MoneyUnit.MajorString));
    }

    [Theory]
    [InlineData("1234.0", 1234L)]
    [InlineData("1234.9", 1234L)]
    [InlineData("-1234.9", -1234L)]
    public void A_decimal_in_minor_units_truncates(string raw, long expected)
    {
        Assert.Equal(expected, MoneyParser.ToMinor(Dec(raw), MoneyUnit.Minor));
    }

    [Fact]
    public void There_is_no_guess_it_unit()
    {
        // the absence is the feature: a fourth member would weaken "declare the unit per field" to a suggestion
        Assert.Equal(
            new[] { MoneyUnit.Minor, MoneyUnit.MajorDecimal, MoneyUnit.MajorString },
            Enum.GetValues<MoneyUnit>());
    }

    [Fact]
    public void An_undeclared_unit_throws_rather_than_defaulting()
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => MoneyParser.ToMinor(1m, (MoneyUnit)42));
    }

    [Fact]
    public void The_same_digits_under_two_units_are_two_different_amounts()
    {
        Assert.NotEqual(
            MoneyParser.ToMinor("1234", MoneyUnit.Minor),
            MoneyParser.ToMinor("1234", MoneyUnit.MajorString));
    }

    [Fact]
    public void Money_arithmetic_refuses_to_mix_currencies()
    {
        var eur = Money.Eur(1000);
        var usd = new Money(1000, "USD");

        Assert.Throws<InvalidOperationException>(() => eur + usd);
        Assert.Throws<InvalidOperationException>(() => eur - usd);
        Assert.Equal(Money.Eur(2000), eur + Money.Eur(1000));
        Assert.Equal(Money.Eur(-1000), Money.Zero() - eur);
        Assert.Equal(Money.Eur(1000), Money.Eur(-1000).Abs());
        Assert.Equal(Money.Eur(-1000), eur.Negated());
    }

    // the api tells a value already in its currency's own minor units from an older agent's hundredths by this mark alone,
    // so a euro amount writes exactly what it always wrote
    [Theory]
    [InlineData("EUR", "{\"value\":1234,\"currency\":\"EUR\"}")]
    [InlineData("JPY", "{\"value\":1234,\"currency\":\"JPY\",\"minor_units\":0}")]
    [InlineData("KWD", "{\"value\":1234,\"currency\":\"KWD\",\"minor_units\":3}")]
    public void An_amount_states_its_decimals_only_when_they_are_not_two(string currency, string json)
    {
        var amount = new Money(1234, currency);

        Assert.Equal(json, JsonSerializer.Serialize(amount, ConnectorWireJson.Options));
        Assert.Equal(json, JsonSerializer.Serialize(amount.Negated().Abs() + new Money(0, currency), ConnectorWireJson.Options));
    }

    [Theory]
    [InlineData("{\"value\":123400,\"currency\":\"JPY\"}")]
    [InlineData("{\"value\":123,\"currency\":\"KWD\"}")]
    [InlineData("{\"value\":1234,\"currency\":\"JPY\",\"minor_units\":0}")]
    [InlineData("{\"value\":1234,\"currency\":\"KWD\",\"minor_units\":3}")]
    [InlineData("{\"value\":1234,\"currency\":\"EUR\"}")]
    public void An_amount_read_back_keeps_the_mark_it_was_written_with_and_gains_none(string json)
    {
        var read = JsonSerializer.Deserialize<Money>(json, ConnectorWireJson.Options);

        Assert.Equal(json, JsonSerializer.Serialize(read, ConnectorWireJson.Options));
    }
}
