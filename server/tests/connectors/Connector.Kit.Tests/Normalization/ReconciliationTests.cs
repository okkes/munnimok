using Connector.Kit.Normalization;
using Xunit;

namespace Connector.Kit.Tests;

// items restate the total; checking catches a misread separator or dropped discount line that looks plausible
public sealed class ReconciliationTests
{
    [Fact]
    public void Items_and_discounts_sum_to_the_stated_total()
    {
        // worked example from connector-api-spec.md §4: two cartons at 1.19 with a "2e halve prijs" discount, plus one more line
        var receipt = Make.Rcp(1_208, Make.Item("Melk halfvol 1L", 238, discountMinorUnits: -30), Make.Item("Kaas", 1_000));

        Assert.True(Reconciliation.ItemsReconcile(receipt));
    }

    [Fact]
    public void A_discount_that_was_not_negated_breaks_the_sum()
    {
        // a provider states discounts positive and an adapter forgets to negate them
        var receipt = Make.Rcp(1_208, Make.Item("Melk halfvol 1L", 238, discountMinorUnits: 30), Make.Item("Kaas", 1_000));

        Assert.False(Reconciliation.ItemsReconcile(receipt));
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(1, true)]        // the provider's own rounding
    [InlineData(-1, true)]
    [InlineData(2, false)]
    [InlineData(-2, false)]
    public void Tolerates_exactly_one_cent(long drift, bool reconciles)
    {
        var receipt = Make.Rcp(1_000 + drift, Make.Item("Kaas", 1_000));

        Assert.Equal(reconciles, Reconciliation.ItemsReconcile(receipt));
    }

    [Fact]
    public void The_tolerance_is_one_cent_and_stated_as_such()
    {
        Assert.Equal(1L, Reconciliation.ToleranceMinorUnits);
    }

    [Fact]
    public void A_receipt_with_no_items_has_nothing_to_check_against()
    {
        // a list-only fetch has no line items yet; flagging it would mark every summary record suspect
        Assert.True(Reconciliation.ItemsReconcile(Make.Rcp(4_231)));
    }

    [Fact]
    public void A_receipt_that_does_not_reconcile_is_flagged_and_not_dropped()
    {
        var receipt = Make.Rcp(9_999, Make.Item("Kaas", 1_000));

        var stamped = receipt.WithReconciliation();

        // dropping would hide a real purchase; trusting silently would hand over a total that contradicts its contents
        Assert.False(stamped.Reconciled);
        Assert.Equal(receipt.ExternalId, stamped.ExternalId);
        Assert.Equal(receipt.Total, stamped.Total);
        Assert.Equal(receipt.Items.Count, stamped.Items.Count);
    }

    // the derived line keeps the total the merchant's while showing the gap; it is an estimate, so the lines still did not add up
    [Fact]
    public void A_gap_closed_by_a_derived_line_still_reads_as_not_reconciled()
    {
        var receipt = Make.Rcp(46_300, Make.Item("Testmerk Koelkast", 39_900))
            .WithUnattributedLine("receipt.line.unattributed");

        var remainder = receipt.Items[^1];
        Assert.Equal(ReceiptLineKind.Unattributed, remainder.Kind);
        Assert.Equal(6_400, remainder.Total?.Value);
        Assert.Equal(46_300, receipt.Total?.Value);
        Assert.False(receipt.Reconciled);
    }

    [Fact]
    public void Lines_that_add_up_get_no_derived_line_and_read_as_reconciled()
    {
        var receipt = Make.Rcp(1_000, Make.Item("Kaas", 1_000)).WithUnattributedLine("receipt.line.unattributed");

        Assert.Single(receipt.Items);
        Assert.True(receipt.Reconciled);
    }

    [Fact]
    public void A_receipt_that_reconciles_is_stamped_true()
    {
        var stamped = Make.Rcp(1_000, Make.Item("Kaas", 1_000)).WithReconciliation();

        Assert.True(stamped.Reconciled);
    }

    // nothing checked yet is no verdict either way: the platform stamps it (ResultService), an adapter through its factory
    [Fact]
    public void A_receipt_that_was_never_checked_states_no_verdict()
    {
        Assert.Null(Make.Rcp(4_231).Reconciled);
    }

    // an estimated or missing figure leaves nothing a stated total could be checked against: not passed, not failed
    [Fact]
    public void A_worked_out_total_is_not_checked()
    {
        var receipt = Make.Rcp(1_000, Make.Item("Kaas", 1_000)) with { TotalIsDerived = true };

        Assert.Null(Reconciliation.ItemsReconcile(receipt));
        Assert.Null(receipt.WithReconciliation().Reconciled);
    }

    [Fact]
    public void A_missing_total_is_not_checked()
    {
        var receipt = Make.Rcp(1_000, Make.Item("Kaas", 1_000)) with { Total = null, Currency = "EUR" };

        Assert.Null(receipt.WithReconciliation().Reconciled);
    }

    [Fact]
    public void A_line_without_a_price_leaves_the_stated_total_unchecked()
    {
        var receipt = Make.Rcp(1_000, Make.Item("Kaas", 600), Make.Item("Melk", 0) with { Total = null });

        Assert.Null(receipt.WithReconciliation().Reconciled);
    }

    // a worked-out line total is the shop's own unit price times its quantity, so a stated total is still checked against it
    [Fact]
    public void A_worked_out_line_total_still_takes_part_in_the_check()
    {
        var receipt = Make.Rcp(1_000, Make.Item("Kaas", 990) with { TotalIsDerived = true });

        Assert.False(Reconciliation.ItemsReconcile(receipt));
    }

    // a remainder line would put a figure where none is known: the gap of a sum with an unknown part is unknown
    [Fact]
    public void No_remainder_line_is_made_up_when_a_figure_is_missing_or_worked_out()
    {
        var missingLine = Make.Rcp(46_300, Make.Item("Testmerk Koelkast", 39_900), Make.Item("Bezorging", 0) with { Total = null });
        var workedOut = Make.Rcp(46_300, Make.Item("Testmerk Koelkast", 39_900)) with { TotalIsDerived = true };
        var missingTotal = Make.Rcp(0, Make.Item("Testmerk Koelkast", 39_900)) with { Total = null };

        foreach (var receipt in new[] { missingLine, workedOut, missingTotal })
        {
            var closed = receipt.WithUnattributedLine("receipt.line.unattributed");

            Assert.Equal(receipt.Items.Count, closed.Items.Count);
            Assert.Equal(0, Reconciliation.Unattributed(receipt));
            Assert.Null(closed.Reconciled);
        }
    }

    [Fact]
    public void Rejects_a_null_receipt_rather_than_reporting_success()
    {
        Assert.Throws<ArgumentNullException>(() => Reconciliation.ItemsReconcile(null!));
    }

    [Fact]
    public void A_negative_total_still_reconciles_against_negative_items()
    {
        // a refund receipt: the check is arithmetic, not a sign convention
        var refund = Make.Rcp(-1_238, Make.Item("Retour kaas", -1_000), Make.Item("Retour melk", -238));

        Assert.True(Reconciliation.ItemsReconcile(refund));
    }

    [Fact]
    public void Every_item_discount_participates()
    {
        // two discount lines catch a loop that only reads the first
        var receipt = Make.Rcp(940, Make.Item("A", 500, -30), Make.Item("B", 500, -30));

        Assert.True(Reconciliation.ItemsReconcile(receipt));
    }
}
