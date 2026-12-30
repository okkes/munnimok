namespace Connector.Kit.Normalization;

/// a line's total worked out from its unit price and count, rounded away from zero as MoneyParser rounds. Null where the
/// product is too large to be an amount: that figure is missing, and the run goes on
public static class LineTotal
{
    /// <param name="exact">The price as the shop states it where that is finer than <paramref name="unit"/> holds
    /// (<see cref="ReceiptItem.UnitPriceExact"/>); the rounding then falls once, on the total.</param>
    public static Money? Times(Money? unit, string? exact, decimal quantity)
    {
        if (unit is not { } each) return null;
        if (ExactPrice.Read(exact) is { } price)
        {
            return ExactPrice.Times(price, quantity, each.Currency) is { } worked ? new Money(worked, each.Currency) : null;
        }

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
