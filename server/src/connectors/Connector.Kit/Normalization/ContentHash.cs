using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Connector.Kit.Normalization;

// must not change when a provider reorders its JSON or adds an ignored field, and must change on any meaningful value:
// that makes re-fetch overlap free, so adapters can widen their window for late-settling rows
public static class ContentHash
{
    // ASCII unit separator as a numeric escape, so the source carries no invisible control characters
    private const char Separator = (char)0x1F;

    public static string Of(Transaction tx)
    {
        ArgumentNullException.ThrowIfNull(tx);
        return Compute(
            tx.ExternalId,
            tx.AccountId,
            tx.BookedAt.ToString("O", CultureInfo.InvariantCulture),
            tx.Amount.Value.ToString(CultureInfo.InvariantCulture),
            tx.Amount.Currency,
            tx.Description ?? string.Empty,
            tx.Counterparty?.Name ?? string.Empty,
            tx.Counterparty?.Iban ?? string.Empty);
    }

    public static string Of(Receipt receipt)
    {
        ArgumentNullException.ThrowIfNull(receipt);
        receipt = OnRoundedPrices(receipt);
        var parts = new List<string>
        {
            receipt.ExternalId,
            receipt.Merchant.Id,
            receipt.PurchasedAt.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture),
            receipt.Total?.Value.ToString(CultureInfo.InvariantCulture) ?? string.Empty,
            receipt.Total?.Currency ?? receipt.Currency ?? string.Empty,
            receipt.Items.Count.ToString(CultureInfo.InvariantCulture),
        };

        // items participate so a later detail fetch that fills them in produces a different hash
        foreach (var item in receipt.Items)
        {
            parts.Add(item.Name);
            parts.Add(item.Total?.Value.ToString(CultureInfo.InvariantCulture) ?? string.Empty);
            parts.Add((item.Quantity ?? 0m).ToString(CultureInfo.InvariantCulture));
        }

        // a tail only when a line names a product or a unit: a receipt from an agent that states neither keeps its old hash,
        // and the item count above fixes the tail's length, so no shape can pass for another
        if (receipt.Items.Any(item => item.ProductId is not null || item.QuantityUnit is not null))
        {
            foreach (var item in receipt.Items)
            {
                parts.Add(item.ProductId ?? string.Empty);
                parts.Add(item.QuantityUnit ?? string.Empty);
            }
        }

        // the same rule for what a line says beside its total: plain product lines keep their old hash, and a tail of four
        // parts a line cannot pass for the two-part tail above
        if (receipt.Items.Any(item => item.Kind != ReceiptLineKind.Product || item.UnitPrice is not null || item.Discount is not null))
        {
            foreach (var item in receipt.Items)
            {
                parts.Add(item.Kind.ToString());
                parts.Add(item.UnitPrice?.Value.ToString(CultureInfo.InvariantCulture) ?? string.Empty);
                parts.Add(item.Discount?.Amount.Value.ToString(CultureInfo.InvariantCulture) ?? string.Empty);
                parts.Add(item.Discount?.Label ?? string.Empty);
            }
        }

        // what each figure is, only when one is not stated: a receipt of stated figures keeps its old hash, and a figure that
        // becomes known or turns from worked out to stated moves it. The leading word keeps this tail apart from the others
        if (receipt.Total is null || receipt.TotalIsDerived || receipt.Items.Any(item => item.Total is null || item.TotalIsDerived))
        {
            parts.Add("figures");
            parts.Add(FigureState(receipt.Total, receipt.TotalIsDerived));
            parts.AddRange(receipt.Items.Select(item => FigureState(item.Total, item.TotalIsDerived)));
        }

        // confirmed and absent say the same, so a completed order keeps its old hash; any other state moves it
        if (receipt.OrderState is { } state and not ReceiptOrderStates.Confirmed)
        {
            parts.Add("order");
            parts.Add(state);
        }

        return Compute([.. parts]);
    }

    // the exact price beside a rounded one is no new content, and neither is a total worked out from it: each such total
    // enters as the rounded price gives it, so a receipt fetched before the exact price was kept reads as the same one
    private static Receipt OnRoundedPrices(Receipt receipt)
    {
        if (!receipt.Items.Any(WorkedOutExactly)) return receipt;

        var moved = 0L;
        var items = new List<ReceiptItem>(receipt.Items.Count);
        foreach (var item in receipt.Items)
        {
            if (!WorkedOutExactly(item) || LineTotal.Times(item.UnitPrice, null, item.Quantity ?? 1m) is not { } rounded)
            {
                items.Add(item);
                continue;
            }

            moved += rounded.Value - item.Total!.Value.Value;
            items.Add(item with { Total = rounded });
        }

        return receipt with
        {
            Items = items,
            Total = receipt is { TotalIsDerived: true, Total: { } sum } ? sum with { Value = sum.Value + moved } : receipt.Total,
        };
    }

    private static bool WorkedOutExactly(ReceiptItem item) =>
        item is { TotalIsDerived: true, Total: not null, UnitPrice: not null, UnitPriceExact: not null };

    // status participates, unlike a receipt's reconciliation verdict: running -> ended is the registry saying something new
    public static string Of(CreditRegistration credit)
    {
        ArgumentNullException.ThrowIfNull(credit);
        return Compute(
            credit.ExternalId,
            credit.Creditor,
            credit.Kind.ToString(),
            credit.Amount.Value.ToString(CultureInfo.InvariantCulture),
            credit.Amount.Currency,
            credit.Status.ToString(),
            credit.StartedOn?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty,
            credit.EndsOn?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty,
            credit.MonthlyAmount?.Value.ToString(CultureInfo.InvariantCulture) ?? string.Empty,
            credit.ArrearsCode ?? string.Empty);
    }

    // components participate, not just the total: positions can sum equal yet differ (an unstopped ov-schuld). Nothing dated
    // participates, so a sync finding the same figures hashes the same, as wanted for a standing position
    public static string Of(StudentDebt debt)
    {
        ArgumentNullException.ThrowIfNull(debt);

        var parts = new List<string>
        {
            debt.ExternalId,
            debt.Total.Value.ToString(CultureInfo.InvariantCulture),
            debt.Total.Currency,
            debt.TotalIsDerived ? "derived" : "stated",
            debt.Phase.ToString(),
            debt.InterestRate?.ToString(CultureInfo.InvariantCulture) ?? string.Empty,
            debt.InterestRegime ?? string.Empty,
            debt.PaymentHolidayMonthsRemaining?.ToString(CultureInfo.InvariantCulture) ?? string.Empty,

            // the as-of date participates: a balance recalculated to a new date is new from the provider even at an identical figure
            debt.AsOf?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty,
            debt.RepaymentMonthsRemaining?.ToString(CultureInfo.InvariantCulture) ?? string.Empty,
        };

        // stated history participates: a year closing or a restated start-of-repayment changes the record though the balance did not
        foreach (var stated in debt.History)
        {
            parts.Add(stated.Kind.ToString());
            parts.Add(stated.Year?.ToString(CultureInfo.InvariantCulture) ?? string.Empty);
            parts.Add(stated.On?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty);
            parts.Add(stated.Amount.Value.ToString(CultureInfo.InvariantCulture));
            parts.Add(stated.Label ?? string.Empty);
        }

        foreach (var component in debt.Components)
        {
            parts.Add(component.Kind.ToString());
            parts.Add(component.SourceField);
            parts.Add(component.Amount.Value.ToString(CultureInfo.InvariantCulture));
        }

        return Compute([.. parts]);
    }

    public static string Of(Account account)
    {
        ArgumentNullException.ThrowIfNull(account);

        var parts = new List<string>
        {
            account.ExternalId,
            account.Type.ToString(),
            account.DisplayName,
            account.Iban ?? string.Empty,
            account.Currency,
            account.Balance?.Amount.Value.ToString(CultureInfo.InvariantCulture) ?? string.Empty,
        };

        // only when stated, so every other account keeps the hash it has
        if (account.Loan is { } loan)
        {
            parts.Add(loan.InterestRate?.ToString("G29", CultureInfo.InvariantCulture) ?? string.Empty);
            parts.Add(loan.OriginalAmount?.Value.ToString(CultureInfo.InvariantCulture) ?? string.Empty);
            parts.Add(loan.MonthlyAmount?.Value.ToString(CultureInfo.InvariantCulture) ?? string.Empty);
            parts.Add(loan.NextPaymentDue?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty);
        }

        return Compute([.. parts]);
    }

    private static string FigureState(Money? figure, bool derived) => (figure, derived) switch
    {
        (null, _) => "none",
        (_, true) => "derived",
        _ => "stated",
    };

    // length-prefixed so ("ab","c") and ("a","bc") cannot collide
    private static string Compute(params string[] parts)
    {
        var sb = new StringBuilder();
        foreach (var part in parts)
        {
            sb.Append(part.Length.ToString(CultureInfo.InvariantCulture))
                .Append(':')
                .Append(part)
                .Append(Separator);
        }

        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(sb.ToString()));
        return "sha256:" + Convert.ToHexStringLower(digest);
    }
}
