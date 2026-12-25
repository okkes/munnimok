using Connector.Kit.Normalization;

namespace ShopConnector.Adapters.Support;

/// shops state a discount either way round; the record wants it negative, so a receipt sums without asking which
internal static class DiscountSign
{
    public static Money Negative(Money stated) => stated.Abs().Negated();
}
