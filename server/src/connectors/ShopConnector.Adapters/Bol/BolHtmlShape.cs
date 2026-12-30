using System.Globalization;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using ShopConnector.Adapters.Support;

namespace ShopConnector.Adapters.Bol;

// nobody has seen the page (it needs an account): every hook is a candidate list in BolOptions and a miss names its list
// a matched block missing its id, date or total is ProviderChanged, not a skipped row: dropped orders would go unnoticed
internal sealed class BolHtmlShape : IBolOrdersShape
{
    private const string ProviderId = BolAdapter.ProviderId;

    public string Name => "html";

    public string Accept => "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

    public string ConfigHint =>
        "if bol serves this page's orders as JSON, set BolOptions.OrdersShape to Json and " +
        "BolOptions.JsonOrdersUrlTemplate to the endpoint devtools names";

    public string Url(BolOptions options, int page)
    {
        ArgumentNullException.ThrowIfNull(options);

        return options.HtmlOrdersUrlTemplate
            .Replace("{page}", page.ToString(CultureInfo.InvariantCulture), StringComparison.Ordinal);
    }

    public IReadOnlyList<BolOrder> Parse(string body, BolOptions options, TimeZoneInfo zone, bool keepRaw = false, Action<string>? warn = null)
    {
        ArgumentNullException.ThrowIfNull(body);
        ArgumentNullException.ThrowIfNull(options);

        var blocks = BolHtml.All(body, options.OrderBlockSelectors);

        if (blocks.Count == 0)
        {
            // "the page changed" and "never ordered" both show no blocks but need opposite answers; only the page can tell them apart
            if (IsEmptyState(body, options)) return [];

            throw ConnectorException.ProviderChanged(
                $"{ProviderId}: the orders page was read as the '{Name}' shape and no order block matched; " +
                $"tried [{string.Join(", ", options.OrderBlockSelectors)}]. {ConfigHint}");
        }

        var orders = new List<BolOrder>(blocks.Count);
        foreach (var block in blocks) orders.Add(ParseOrder(block, options, zone));

        if (ChangedDocument.NoneReadable(orders, order => order.Total is not null))
        {
            // several orders and no total among them is the page's markup moving, not a history of unknown totals: said as
            // the first order's
            _ = Amount(
                BolHtml.TextOf(blocks[0].Inner, options.OrderTotalSelectors),
                options.HtmlAmountUnit, options.Currency, $"order[{orders[0].Id}].total", options.OrderTotalSelectors);
        }

        return orders;
    }

    private static bool IsEmptyState(string body, BolOptions options)
    {
        if (BolHtml.First(body, options.EmptyStateSelectors) is not null) return true;

        return options.EmptyStateMarkers.Any(marker => body.Contains(marker, StringComparison.OrdinalIgnoreCase));
    }

    private static BolOrder ParseOrder(HtmlElement block, BolOptions options, TimeZoneInfo zone)
    {
        var id = OrderId(block, options);

        return new BolOrder
        {
            Id = id,
            PlacedAt = BolDate.Parse(OrderDate(block, options), zone, $"order[{id}].date"),
            // one order's total that is not on the page or is no amount leaves it missing, and the order is kept
            Total = IfReadable(
                BolHtml.TextOf(block.Inner, options.OrderTotalSelectors),
                options.HtmlAmountUnit, options.Currency, $"order[{id}].total"),
            SellerName = Blank(BolHtml.TextOf(block.Inner, options.OrderSellerSelectors)),
            Payment = ReceiptFactory.Payment(
                BolNormalize.Method(BolHtml.TextOf(block.Inner, options.OrderPaymentSelectors))),
            Items = ParseItems(block, options, id),
        };
    }

    private static string OrderId(HtmlElement block, BolOptions options)
    {
        // the block's own attribute first: it survives a restyle that a rendered label does not
        if (BolHtml.Attribute(block.OpenTag, options.OrderIdAttributes) is { Length: > 0 } attribute)
        {
            return attribute;
        }

        var rendered = Blank(BolHtml.TextOf(block.Inner, options.OrderIdSelectors));
        if (rendered is not null) return rendered;

        throw ConnectorException.ProviderChanged(
            $"{ProviderId}: an order block carries no order number; tried attributes " +
            $"[{string.Join(", ", options.OrderIdAttributes)}] and " +
            $"[{string.Join(", ", options.OrderIdSelectors)}]. The external id is what makes a re-run " +
            "idempotent, so an order without one cannot be emitted");
    }

    private static string? OrderDate(HtmlElement block, BolOptions options)
    {
        if (BolHtml.First(block.Inner, options.OrderDateSelectors) is not { } element)
        {
            throw ConnectorException.ProviderChanged(
                $"{ProviderId}: an order block carries no date; tried " +
                $"[{string.Join(", ", options.OrderDateSelectors)}]");
        }

        // a machine-readable attribute (on the element or a time inside) beats rendered Dutch: it states its offset
        return BolHtml.Attribute(element.OpenTag, options.DateAttributes)
               ?? BolHtml.AttributeWithin(element.Inner, options.DateAttributes)
               ?? BolHtml.Text(element.Inner);
    }

    private static List<ReceiptItem> ParseItems(HtmlElement block, BolOptions options, string orderId)
    {
        var lines = BolHtml.All(block.Inner, options.ItemBlockSelectors);
        if (lines.Count == 0) return [];

        var items = new List<ReceiptItem>(lines.Count);

        foreach (var line in lines)
        {
            var name = Blank(BolHtml.TextOf(line.Inner, options.ItemNameSelectors));
            if (name is null) continue;

            var field = $"order[{orderId}].item[{name}]";

            var totalText = BolHtml.TextOf(line.Inner, options.ItemTotalSelectors);
            var unitText = BolHtml.TextOf(line.Inner, options.ItemUnitPriceSelectors);

            // a name with no price on its row is a shipping note or status label, not a purchase
            if (string.IsNullOrWhiteSpace(totalText) && string.IsNullOrWhiteSpace(unitText)) continue;

            // a price that is there and is no amount leaves the line's price missing, never a zero and never a dropped line
            var total = IfReadable(totalText, options.HtmlAmountUnit, options.Currency, field + ".total");
            var unit = IfReadable(unitText, options.HtmlAmountUnit, options.Currency, field + ".unitPrice");

            var quantity = BolHtml.Number(BolHtml.TextOf(line.Inner, options.ItemQuantitySelectors));

            var exact = MoneyParser.Finer(BolHtml.MoneyText(unitText), options.HtmlAmountUnit, MoneyFormat.DecimalComma, options.Currency);
            var extended = total is null && unit is { } each ? BolNormalize.Extended(each, exact, quantity) : null;

            items.Add(new ReceiptItem
            {
                Name = name,
                Quantity = quantity,
                UnitPrice = unit,
                UnitPriceExact = exact,
                Total = total ?? extended,
                // the unit price times a count above one is worked out, not stated
                TotalIsDerived = extended is not null && quantity is > 0 and not 1m,
                Discount = Discount(line, options, field),
            });
        }

        return items;
    }
    private static ReceiptDiscount? Discount(HtmlElement line, BolOptions options, string field)
    {
        var text = BolHtml.TextOf(line.Inner, options.ItemDiscountSelectors);
        if (IfReadable(text, options.HtmlAmountUnit, options.Currency, field + ".discount") is not { } amount)
        {
            return null;
        }

        if (amount.Value == 0) return null;

        // providers state a discount with either sign; the schema requires negative so summing for reconciliation is unconditional
        return new ReceiptDiscount
        {
            Amount = DiscountSign.Negative(amount),
            Label = BolHtml.WithoutPrice(text),
        };
    }

    private static Money Amount(
        string? text, MoneyUnit unit, string currency, string field, IReadOnlyList<string> selectors) =>
        Optional(text, unit, currency, field)
        ?? throw ConnectorException.ProviderChanged(
            $"{ProviderId}: no amount for {field}; tried [{string.Join(", ", selectors)}]" +
            (text is null ? string.Empty : $" and found a text shaped '{TextShape.Of(text)}'"));

    // the unit is the caller's, never inferred: a wrong guess corrupts money silently and reconciliation cannot catch it
    private static Money? Optional(string? text, MoneyUnit unit, string currency, string field)
    {
        if (BolHtml.MoneyText(text) is not { } number) return null;
        return new Money(MoneyParser.ToMinor(number, unit, field, MoneyFormat.DecimalComma, currency: currency), currency);
    }

    // an amount that cannot be read with certainty is left out, never guessed and never a zero
    private static Money? IfReadable(string? text, MoneyUnit unit, string currency, string field)
    {
        try
        {
            return Optional(text, unit, currency, field);
        }
        catch (ConnectorException error) when (error.Code == ErrorCode.ProviderChanged)
        {
            return null;
        }
    }

    private static string? Blank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
