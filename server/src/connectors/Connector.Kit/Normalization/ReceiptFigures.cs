namespace Connector.Kit.Normalization;

// a receipt's money figure is stated by the party, worked out by the connector (TotalIsDerived) or missing (null):
// a consumer must tell them apart, so a missing figure is never a zero and a worked-out one never passes for stated
public static class ReceiptFigures
{
    /// <summary>The currency the receipt is in: its total's when there is one, else the one it states; null when unknown.</summary>
    public static string? CurrencyOf(Receipt receipt)
    {
        ArgumentNullException.ThrowIfNull(receipt);
        return receipt.Total?.Currency ?? receipt.Currency;
    }

    // the total is the figure a payment is matched against, so a stated currency that contradicts it gives way
    public static Receipt Agreed(this Receipt receipt)
    {
        ArgumentNullException.ThrowIfNull(receipt);
        if (receipt.Total is not { } total || receipt.Currency is not { } currency) return receipt;

        return string.Equals(total.Currency, currency, StringComparison.OrdinalIgnoreCase)
            ? receipt
            : receipt with { Currency = total.Currency };
    }

    // null unless every line has a price: a sum that leaves out a line it cannot price is a figure nobody stated
    public static Money? SumOfLines(IReadOnlyList<ReceiptItem> items)
    {
        ArgumentNullException.ThrowIfNull(items);
        if (items.Count == 0) return null;

        Money? sum = null;
        foreach (var item in items)
        {
            if (item.Total is not { } line) return null;
            var net = item.Discount is { } discount ? line + discount.Amount : line;
            sum = sum is { } running ? running + net : net;
        }

        return sum;
    }
}
