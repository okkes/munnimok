using ShopConnector.Adapters.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

public sealed class MonthNamesTests
{
    [Theory]
    [InlineData("januari", 1)]
    [InlineData("MRT", 3)]
    [InlineData("mei", 5)]
    [InlineData("May", 5)]
    [InlineData(" sept. ", 9)]
    [InlineData("okt", 10)]
    [InlineData("December", 12)]
    public void A_dutch_or_english_month_is_known_by_its_name_or_short_form(string token, int month)
    {
        Assert.Equal(month, MonthNames.Of(token));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("13")]
    [InlineData("Smarch")]
    public void Anything_else_is_no_month(string? token)
    {
        Assert.Null(MonthNames.Of(token));
    }
}
