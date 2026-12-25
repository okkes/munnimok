using Connector.Kit.Normalization;

namespace ShopConnector.Adapters.Support;

/// a line's total worked out from its unit price and count, rounded away from zero as MoneyParser rounds. Null where the
/// product is too large to be an amount: that figure is missing, and the run goes on
internal static class LineTotal
{
    public static Money? Times(Money? unit, decimal quantity)
    {
        if (unit is not { } each) return null;

        try
        {
            return new Money(
                checked((long)decimal.Round(each.Value * quantity, 0, MidpointRounding.AwayFromZero)), each.Currency);
        }
        catch (OverflowException)
        {
            return null;
        }
    }
}
