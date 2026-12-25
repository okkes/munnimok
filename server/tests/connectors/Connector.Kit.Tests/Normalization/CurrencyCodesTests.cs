using Munni.Currency;
using Xunit;

namespace Connector.Kit.Tests;

public sealed class CurrencyCodesTests
{
    [Theory]
    [InlineData(" eur ", "EUR")]
    [InlineData("USD", "USD")]
    [InlineData("XXX", "")]
    [InlineData("xxx", "")]
    [InlineData("", "")]
    [InlineData("  ", "")]
    [InlineData(null, "")]
    public void A_code_is_named_in_capitals_and_the_code_for_no_currency_names_none(string? stated, string named) =>
        Assert.Equal(named, CurrencyCodes.Named(stated));

    [Theory]
    [InlineData("EUR", "eur", true)]
    [InlineData("EUR", "USD", false)]
    [InlineData("XXX", "USD", true)]
    [InlineData("EUR", "XXX", true)]
    [InlineData(null, "EUR", true)]
    [InlineData("EUR", "", true)]
    public void Two_amounts_read_as_one_currency_when_the_codes_agree_or_one_names_none(string? one, string? other, bool asOne) =>
        Assert.Equal(asOne, CurrencyCodes.ReadAsOne(one, other));
}
