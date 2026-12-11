using Connector.Kit.Normalization;

namespace ShopConnector.Adapters.Support;

// a unit says the quantity IS the weight or volume; stated only when quantity x unit price gives the line's total
// within a cent, since a quantity of 1 for a weighed article would read as one kilo
internal static class WeighedLine
{
    public static bool QuantityIsTheMeasure(decimal? quantity, Money? unitPrice, Money total) =>
        quantity is > 0m
        && unitPrice is { } price
        && string.Equals(price.Currency, total.Currency, StringComparison.Ordinal)
        && Math.Abs(quantity.Value * price.Value - total.Value) <= Reconciliation.ToleranceMinorUnits;
}
