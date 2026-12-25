using Connector.Kit.Normalization;
using ShopConnector.Adapters.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

public sealed class DiscountSignTests
{
    [Theory]
    [InlineData(250, -250)]
    [InlineData(-250, -250)]
    [InlineData(0, 0)]
    public void A_discount_comes_out_negative_whichever_sign_the_shop_stated(long stated, long expected)
    {
        Assert.Equal(new Money(expected, "EUR"), DiscountSign.Negative(new Money(stated, "EUR")));
    }
}
