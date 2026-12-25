using Connector.Kit.Errors;
using ShopConnector.Adapters.Amazon;
using ShopConnector.Adapters.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// an error's detail is logged, kept on the job and sent back to the caller: it shows how a page's text was built,
// never what somebody paid or when
public sealed class TextShapeTests
{
    [Theory]
    [InlineData("€ 1.234,56", "€ 9.999,99")]
    [InlineData("USD 12.99", "aaa 99.99")]
    [InlineData("12 maart 2026", "99 aaaaa 9999")]
    [InlineData("2026-03-04T11:20", "9999-99-99a99:99")]
    [InlineData("line\none", "aaaa aaa")]
    [InlineData("", "(nothing)")]
    [InlineData(null, "(nothing)")]
    public void A_text_keeps_its_build_and_loses_its_content(string? text, string shape) =>
        Assert.Equal(shape, TextShape.Of(text));

    [Fact]
    public void A_long_text_is_cut_and_says_how_long_it_was()
    {
        var shape = TextShape.Of(new string('7', 61));

        Assert.Equal($"{new string('9', 60)}… (61 characters)", shape);
    }

    [Fact]
    public void A_date_that_cannot_be_read_is_reported_without_the_date()
    {
        var error = Assert.Throws<ConnectorException>(
            () => AmazonDate.Parse("31 Smarch 2026", RetailZones.Dutch, "order date"));

        Assert.Contains("'99 aaaaaa 9999'", error.Detail, StringComparison.Ordinal);
        Assert.DoesNotContain("2026", error.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public void A_timestamp_that_cannot_be_read_is_reported_without_the_moment()
    {
        var error = Assert.Throws<ConnectorException>(
            () => ReceiptTime.Parse("the 4th at 11:20", RetailZones.Dutch, "shop", "purchased_at"));

        Assert.Contains("'aaa 9aa aa 99:99'", error.Detail, StringComparison.Ordinal);
    }
}
