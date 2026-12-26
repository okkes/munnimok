using Connector.Kit;
using Connector.Kit.Jobs;
using Connector.Kit.Normalization;

namespace ShopConnector.Adapters.Support;

/// a derived total is our sum of the lines, which can never be reconciled against itself
internal readonly record struct ReceiptTotal(Money Amount, bool IsDerived = false);

/// the total, or with none the currency alone: a missing total is never a zero, and the receipt then names its currency
internal readonly record struct ReceiptAmount(ReceiptTotal? Total, string Currency);

/// the single construction point: no adapter can forget the reconciliation verdict and the content hash
internal static class ReceiptFactory
{
    public static Receipt Build(
        string sessionId,
        string externalId,
        Merchant merchant,
        DateTimeOffset purchasedAt,
        Money total,
        ReceiptPayment payment,
        IReadOnlyList<ReceiptItem> items) =>
        Build(sessionId, externalId, merchant, purchasedAt, new ReceiptTotal(total), payment, items);

    public static Receipt Build(
        string sessionId,
        string externalId,
        Merchant merchant,
        DateTimeOffset purchasedAt,
        ReceiptTotal total,
        ReceiptPayment payment,
        IReadOnlyList<ReceiptItem> items) =>
        Build(sessionId, externalId, merchant, purchasedAt, new ReceiptAmount(total, total.Amount.Currency), payment, items);

    public static Receipt Build(
        string sessionId,
        string externalId,
        Merchant merchant,
        DateTimeOffset purchasedAt,
        ReceiptAmount amount,
        ReceiptPayment payment,
        IReadOnlyList<ReceiptItem> items)
    {
        var total = amount.Total;
        // derivation travels WITH the total: the verdict is computed from it, and `with { TotalIsDerived = true }`
        // on a finished receipt would leave Reconciled lying
        var receipt = new Receipt
        {
            Id = Ids.ForRecord(Ids.Receipt, sessionId, externalId),
            ExternalId = externalId,
            Merchant = merchant,
            PurchasedAt = purchasedAt,
            Total = total?.Amount,
            Currency = total is null ? amount.Currency : null,
            Payment = payment,
            Items = items,
            TotalIsDerived = total?.IsDerived ?? false,
        }.WithReconciliation();

        return receipt with { ContentHash = ContentHash.Of(receipt) };
    }

    /// for a shop that states where an order stands; the state is part of the content, so the hash is taken again
    public static Receipt InState(Receipt receipt, string orderState)
    {
        var stated = receipt with { OrderState = orderState };
        return stated with { ContentHash = ContentHash.Of(stated) };
    }

    // the party's total, else the sum of lines that all have a price, as an estimate; else none
    public static ReceiptTotal? Worked(Money? stated, IReadOnlyList<ReceiptItem> items)
    {
        if (stated is { } total) return new ReceiptTotal(total);
        return ReceiptFigures.SumOfLines(items) is { } sum ? new ReceiptTotal(sum, IsDerived: true) : null;
    }

    /// every field stated, nulls included: the consumer matches on the payment tail,
    /// and an explicit null says the match is weaker
    public static ReceiptPayment Payment(string? method = null, string? cardLast4 = null, string? ibanTail = null) =>
        new() { Method = method, CardLast4 = cardLast4, IbanTail = ibanTail };

    /// the platform already widened a caller's since by the provider's settlement lag,
    /// so this compares against the request as given
    public static bool InWindow(DateTimeOffset purchasedAt, ResourceRequest request)
    {
        var day = DateOnly.FromDateTime(purchasedAt.Date);
        if (request.Since is { } since && day < since) return false;
        if (request.Until is { } until && day > until) return false;
        return true;
    }
}
