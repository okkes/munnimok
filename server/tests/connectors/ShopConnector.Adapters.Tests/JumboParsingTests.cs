using System.Text.Json.Nodes;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using ShopConnector.Adapters.Jumbo;
using ShopConnector.Adapters.Support;
using ShopConnector.Adapters.Tests.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// confirmed from vghoost360/Jumbo-API; the wrong money unit is asserted beside the right one so it cannot be inverted again
public sealed class JumboParsingTests
{
    private const string ListFixture = "jumbo/orders-and-receipts.json";

    private static readonly JumboOptions Options = new();

    private static TimeZoneInfo Dutch => RetailZones.For("NL");

    // the order total is decimal euros (app.js parseFloat, no division) while d.price.price is divided by 100
    // the adapter once declared it minor units, making every total a hundredth of the truth
    [Fact]
    public void An_order_total_is_decimal_euros_and_the_inverted_reading_is_a_hundredth_of_it()
    {
        using var document = Fixture.Doc(ListFixture);
        var row = JumboOrders.Rows(document.RootElement, Options)[0];

        var correct = JumboOrders.ParseSummary(row, Options, Dutch);
        Assert.NotNull(correct);

        Assert.Equal(3113, correct.Total?.Value);
        Assert.Equal("EUR", correct.Total?.Currency);

        // the old default: a silent hundredth is a wrong number no reviewer spots
        var inverted = JumboOrders.ParseSummary(row, Options with { OrderTotalUnit = MoneyUnit.Minor }, Dutch);
        Assert.NotNull(inverted);
        Assert.Equal(31, inverted.Total?.Value);
    }

    // the unit price only informs: unreadable, it is left out and the line keeps the total it states
    [Fact]
    public void A_unit_price_that_cannot_be_read_is_left_out_and_the_line_is_kept()
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            FixtureCatalog.Read("jumbo/order-detail.json")
                .Replace("\"amount\": \"1.29\"", "\"amount\": \"1,29\"", StringComparison.Ordinal));

        var milk = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211").Items[0];

        Assert.Null(milk.UnitPrice);
        Assert.Equal(258, milk.Total?.Value);
    }

    // a decimal comma would make the same text 1250 euros
    [Fact]
    public void An_order_total_written_as_text_is_read_with_a_decimal_point()
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            FixtureCatalog.Read(ListFixture).Replace("\"31.13\"", "\"1.250\"", StringComparison.Ordinal));
        var row = JumboOrders.Rows(document.RootElement, Options)[0];

        Assert.Equal(125, JumboOrders.ParseSummary(row, Options, Dutch)!.Total?.Value);
        Assert.Equal(
            125_000, JumboOrders.ParseSummary(row, Options with { OrderAmountFormat = MoneyFormat.DecimalComma }, Dutch)!.Total?.Value);
    }

    // orders are euros, the catalogue is cents; "correcting" the first from the second was the mistake made once
    [Fact]
    public void Order_amounts_are_declared_in_euros_and_not_in_the_cents_of_the_catalogue()
    {
        var options = new JumboOptions();

        Assert.Equal(MoneyUnit.MajorString, options.OrderTotalUnit);
        Assert.Equal(MoneyUnit.MajorString, options.OrderLineUnit);
        Assert.Equal(MoneyUnit.MajorString, options.StoreReceiptUnit);
    }

    [Fact]
    public void The_two_result_sets_are_read_from_their_confirmed_aliases()
    {
        var options = new JumboOptions();

        Assert.Equal("data.onlineOrders.orders", options.OnlineOrdersPath);
        Assert.Equal("data.storeReceipts.receipts", options.StoreReceiptsPath);

        using var document = Fixture.Doc(ListFixture);

        Assert.Equal(2, JumboOrders.Rows(document.RootElement, options).Count);
        Assert.Equal(2, JumboStoreReceipts.Rows(document.RootElement, options).Count);

        // receiptOverview states a count, so the receipt walk ends on a number
        // rather than on a guess about repeated pages.
        Assert.Equal(2, JumboOrders.TotalCount(document.RootElement, options));
        Assert.Equal(2, JumboStoreReceipts.TotalResults(document.RootElement, options));
    }

    [Fact]
    public void A_response_missing_the_orders_alias_raises_provider_changed_not_an_empty_list()
    {
        using var document = Fixture.Reparse(new JsonObject
        {
            ["data"] = new JsonObject { ["somethingWeHaveNeverSeen"] = new JsonArray() },
        });

        var error = Assert.Throws<ConnectorException>(() => JumboOrders.Rows(document.RootElement, Options));

        // "You have never shopped at Jumbo" is a worse lie than an outage.
        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("data.onlineOrders.orders", error.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public void An_order_carries_its_id_branch_and_a_dated_offset()
    {
        using var document = Fixture.Doc(ListFixture);
        var summary = JumboOrders.ParseSummary(JumboOrders.Rows(document.RootElement, Options)[0], Options, Dutch);

        Assert.NotNull(summary);
        Assert.Equal("90211", summary.OrderId);
        Assert.Equal("Jumbo Utrecht Amsterdamsestraatweg", summary.StoreName);

        // deliveryDate states no offset, so it is read in Europe/Amsterdam
        // rather than in whatever zone the agent runs in.
        Assert.Equal(TimeSpan.FromHours(2), summary.PurchasedAt.Offset);
        Assert.Equal(new DateOnly(2026, 7, 20), DateOnly.FromDateTime(summary.PurchasedAt.Date));
    }

    [Fact]
    public void An_order_with_no_id_is_skipped_because_it_cannot_be_deduped()
    {
        var root = JumboFixtures.OrdersFixture();
        JumboFixtures.Orders(root)[0]!.AsObject().Remove("orderId");

        using var document = Fixture.Reparse(root);

        Assert.Null(JumboOrders.ParseSummary(JumboOrders.Rows(document.RootElement, Options)[0], Options, Dutch));
    }

    // the order is still a purchase on a day: it is kept, and its total is missing instead of the whole page failing
    [Fact]
    public void An_order_that_states_no_total_is_kept_without_one()
    {
        var root = JumboFixtures.OrdersFixture();
        JumboFixtures.Orders(root)[0]!.AsObject().Remove("totalToPayMoneyType");

        using var document = Fixture.Reparse(root);
        var row = JumboOrders.Rows(document.RootElement, Options)[0];

        var summary = JumboOrders.ParseSummary(row, Options, Dutch);

        Assert.NotNull(summary);
        Assert.Equal("90211", summary.OrderId);
        Assert.Null(summary.Total);
    }

    [Fact]
    public void An_order_with_no_delivery_date_raises_provider_changed()
    {
        var root = JumboFixtures.OrdersFixture();
        JumboFixtures.Orders(root)[0]!.AsObject().Remove("deliveryDate");

        using var document = Fixture.Reparse(root);
        var row = JumboOrders.Rows(document.RootElement, Options)[0];

        var error = Assert.Throws<ConnectorException>(() => JumboOrders.ParseSummary(row, Options, Dutch));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("deliveryDate", error.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public void An_order_total_that_cannot_be_read_is_missing_and_never_a_guess()
    {
        var root = JumboFixtures.OrdersFixture();
        JumboFixtures.Orders(root)[0]!["totalToPayMoneyType"]!.AsObject()["amount"] = "31,1,3";

        using var document = Fixture.Reparse(root);
        var row = JumboOrders.Rows(document.RootElement, Options)[0];

        var summary = JumboOrders.ParseSummary(row, Options, Dutch);

        Assert.NotNull(summary);
        Assert.Null(summary.Total);
    }

    [Fact]
    public void An_unexpected_extra_field_is_tolerated()
    {
        var root = JumboFixtures.OrdersFixture();
        var order = JumboFixtures.Orders(root)[0]!.AsObject();
        order["fulfilmentPromise"] = new JsonObject { ["slot"] = "18:00-19:00" };
        order["__typename"] = "Order";

        using var document = Fixture.Reparse(root);
        var summary = JumboOrders.ParseSummary(JumboOrders.Rows(document.RootElement, Options)[0], Options, Dutch);

        Assert.NotNull(summary);
        Assert.Equal(3113, summary.Total?.Value);
    }

    [Fact]
    public void Order_lines_deposits_and_surcharges_all_reach_the_receipt()
    {
        using var document = Fixture.Doc("jumbo/order-detail.json");
        var detail = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211");

        // seven products, one deposit, one surcharge: leaving the last two out leaves the order short
        Assert.Equal(9, detail.Items.Count);
        Assert.Contains(detail.Items, i => i.Name == "Statiegeld fles");
        Assert.Contains(detail.Items, i => i.Name == "SMALL_ORDER_FEE");

        var milk = Assert.Single(detail.Items, i => i.Name == "Jumbo Halfvolle Melk 1L");
        Assert.Equal(258, milk.Total?.Value);
        Assert.Equal(2m, milk.Quantity);
        Assert.Equal(129, milk.UnitPrice?.Value);

        var deposit = Assert.Single(detail.Items, i => i.Name == "Statiegeld fles");
        Assert.Equal(30, deposit.Total?.Value);          // 2 x 0.15

        Assert.Equal("ideal", detail.Payment.Method);

        // no card or IBAN tail in the document: an explicit null tells the consumer its match is weaker
        Assert.Null(detail.Payment.CardLast4);
        Assert.Null(detail.Payment.IbanTail);
    }

    // what the order paid beside its products says what it is: a deposit is handed back, a fee is no product
    [Fact]
    public void A_deposit_is_a_deposit_line_and_a_surcharge_a_fee_line()
    {
        using var document = Fixture.Doc("jumbo/order-detail.json");
        var detail = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211");

        Assert.Equal(ReceiptLineKind.Deposit, Assert.Single(detail.Items, i => i.Name == "Statiegeld fles").Kind);
        Assert.Equal(ReceiptLineKind.Fee, Assert.Single(detail.Items, i => i.Name == "SMALL_ORDER_FEE").Kind);
        Assert.Equal(7, detail.Items.Count(i => i.Kind == ReceiptLineKind.Product));
    }

    // totals.orderDiscounts comes off the whole order, not off one line; left out, the lines stay above the stated total
    [Fact]
    public void An_order_wide_discount_is_a_discount_line_and_the_lines_meet_the_stated_total()
    {
        using var document = Fixture.Doc("jumbo/order-detail-90305.json");
        var detail = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90305");

        var discount = Assert.Single(detail.Items, i => i.Kind == ReceiptLineKind.Discount);
        Assert.Equal(new Money(-250, "EUR"), discount.Total);
        Assert.Equal("receipt.line.order_discount", discount.Name);

        var receipt = ReceiptFactory.Build(
            "ses_test", "order-90305", JumboReceipts.Merchant(null),
            DateTimeOffset.Parse("2026-07-27T00:00:00+02:00", System.Globalization.CultureInfo.InvariantCulture),
            new Money(1547, "EUR"), detail.Payment, detail.Items);
        Assert.True(receipt.Reconciled);
    }

    [Fact]
    public void No_order_wide_discount_adds_no_line()
    {
        using var document = Fixture.Doc("jumbo/order-detail-90118.json");

        Assert.DoesNotContain(
            JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90118").Items,
            i => i.Kind == ReceiptLineKind.Discount);
    }

    [Theory]
    [InlineData("2,50")]
    [InlineData("about two")]
    public void An_order_wide_discount_that_cannot_be_read_is_left_out_and_the_order_still_imports(string stated)
    {
        var root = Fixture.Object("jumbo/order-detail-90305.json");
        root["data"]!["order"]!["totals"]!["orderDiscounts"]!["amount"] = stated;

        using var document = Fixture.Reparse(root);
        var detail = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90305");

        Assert.DoesNotContain(detail.Items, i => i.Kind == ReceiptLineKind.Discount);
        Assert.Equal(2, detail.Items.Count);
    }

    // a discount is the gap between the two stated prices; promotions[].discount would add a third number to agree with them
    [Fact]
    public void A_line_discount_is_the_gap_between_the_two_stated_prices_and_is_negative()
    {
        using var document = Fixture.Doc("jumbo/order-detail.json");
        var detail = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211");

        var discounted = Assert.Single(detail.Items, i => i.Discount is not null);
        Assert.Equal("Jumbo Kipfilet 500g", discounted.Name);

        // 7.99 before, 6.99 after.
        Assert.Equal(799, discounted.Total?.Value);
        Assert.Equal(-100, discounted.Discount!.Amount.Value);
        Assert.Equal("2e halve prijs", discounted.Discount.Label);

        // every other line states the same price twice: a zero gap is no discount
        Assert.Equal(8, detail.Items.Count(i => i.Discount is null));
    }

    // lineId restarts at 1 in every order (milk is line 1 of both, two different milks), so it names a place, not a
    // product; the sku is what the line's own product details repeat
    [Fact]
    public void An_order_line_names_its_product_by_sku_and_never_by_its_line_number()
    {
        using var first = Fixture.Doc("jumbo/order-detail.json");
        using var second = Fixture.Doc("jumbo/order-detail-90118.json");

        var july20 = JumboOrders.ParseDetail(first.RootElement, Options, "EUR", "90211").Items;
        var july13 = JumboOrders.ParseDetail(second.RootElement, Options, "EUR", "90118").Items;

        Assert.Equal("108234", july20[0].ProductId);
        Assert.Equal("108231", july13[0].ProductId);
        Assert.Equal(
            ["108234", "112901", "130445", "140012", "150778", "160221", "170998"],
            july20.Where(i => i.ProductId is not null).Select(i => i.ProductId));

        // the deposit and the fee are no product of the order
        Assert.Null(Assert.Single(july20, i => i.Name == "Statiegeld fles").ProductId);
        Assert.Null(Assert.Single(july20, i => i.Name == "SMALL_ORDER_FEE").ProductId);
    }

    [Fact]
    public void A_sku_outside_the_id_rule_leaves_the_line_without_a_product()
    {
        var root = Fixture.Object("jumbo/order-detail.json");
        root["data"]!["order"]!["items"]![0]!["sku"] = "108 234";

        using var document = Fixture.Reparse(root);
        var milk = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211").Items[0];

        Assert.Null(milk.ProductId);
        Assert.Equal(258, milk.Total?.Value);
    }

    [Fact]
    public void A_line_sold_by_the_kilo_states_kg_with_the_weight_as_its_quantity()
    {
        using var document = Fixture.Doc("jumbo/order-detail-90118.json");
        var items = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90118").Items;

        var apples = Assert.Single(items, i => i.Name == "Jumbo Elstar Appels 1kg");
        Assert.Equal(QuantityUnits.Kilogram, apples.QuantityUnit);
        Assert.Equal(1m, apples.Quantity);
        Assert.Equal(950, apples.UnitPrice?.Value);

        // PIECE is a count, which is no unit at all
        Assert.Null(Assert.Single(items, i => i.Name == "Jumbo Volle Melk 1L").QuantityUnit);
    }

    // the weight must be the quantity itself: 1.25 kg at 9,50 is not the 9,50 charged, so the line says nothing
    [Fact]
    public void A_kilo_line_whose_quantity_does_not_give_its_total_states_no_unit()
    {
        var root = Fixture.Object("jumbo/order-detail-90118.json");
        root["data"]!["order"]!["items"]![1]!["quantity"] = 1.25;

        using var document = Fixture.Reparse(root);
        var apples = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90118").Items[1];

        Assert.Equal(1.25m, apples.Quantity);
        Assert.Null(apples.QuantityUnit);
    }

    [Fact]
    public void The_order_lines_reconcile_against_the_list_s_stated_total()
    {
        using var listDocument = Fixture.Doc(ListFixture);
        var summary = JumboOrders.ParseSummary(
            JumboOrders.Rows(listDocument.RootElement, Options)[0], Options, Dutch);
        Assert.NotNull(summary);

        using var detailDocument = Fixture.Doc("jumbo/order-detail.json");
        var detail = JumboOrders.ParseDetail(detailDocument.RootElement, Options, "EUR", "90211");

        var receipt = ReceiptFactory.Build(
            "ses_test", "order-90211", JumboReceipts.Merchant(summary.StoreName),
            summary.PurchasedAt, new ReceiptAmount(ReceiptFactory.Worked(summary.Total, detail.Items), summary.Currency),
            detail.Payment, detail.Items);

        // 32.13 in lines less a 1.00 promotion is the stated 31.13; total from the list, lines from the detail, so a real pair
        Assert.Equal(3213, detail.Items.Sum(i => i.Total?.Value));
        Assert.Equal(3113, receipt.Total?.Value);
        Assert.True(receipt.Reconciled);
    }

    // one line without a readable price is a line whose price is missing, kept for its name; never a zero
    [Theory]
    [InlineData("absent")]
    [InlineData("unreadable")]
    public void A_line_whose_price_cannot_be_read_is_kept_with_the_price_missing(string how)
    {
        var root = Fixture.Object("jumbo/order-detail.json");
        var line = root["data"]!["order"]!["items"]![0]!.AsObject();
        foreach (var field in new[] { "linePriceExDiscount", "linePriceIncDiscount" })
        {
            if (how == "absent") line.Remove(field);
            else line[field] = new JsonObject { ["amount"] = "1.234,5x", ["currency"] = "EUR" };
        }

        using var document = Fixture.Reparse(root);
        var detail = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211");

        var milk = Assert.Single(detail.Items, i => i.Name == "Jumbo Halfvolle Melk 1L");
        Assert.Equal(((Money?)null, (ReceiptDiscount?)null), (milk.Total, milk.Discount));
        Assert.Equal(7, detail.Items.Count(i => i.Kind == ReceiptLineKind.Product));
    }

    // no line of the order states a price: that is the document moving, not a basket of unknown prices
    [Fact]
    public void An_order_none_of_whose_lines_states_a_price_raises_provider_changed()
    {
        var root = Fixture.Object("jumbo/order-detail.json");
        foreach (var line in root["data"]!["order"]!["items"]!.AsArray().OfType<JsonObject>())
        {
            line.Remove("linePriceExDiscount");
            line.Remove("linePriceIncDiscount");
        }

        using var document = Fixture.Reparse(root);

        var error = Assert.Throws<ConnectorException>(
            () => JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211"));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("linePriceExDiscount", error.Detail, StringComparison.Ordinal);
    }

    // a deposit states a unit price and a count, no line total: the multiplied total says it is worked out; a deposit or a
    // surcharge whose amount cannot be read keeps its name with the price missing
    [Fact]
    public void A_deposit_s_total_is_worked_out_and_an_unreadable_charge_keeps_its_name()
    {
        var root = Fixture.Object("jumbo/order-detail.json");
        var items = root["data"]!["order"]!["items"]!.AsArray();
        var unread = new JsonObject { ["amount"] = "1.234,5x", ["currency"] = "EUR" };
        items[1]!["deposits"] = new JsonArray(new JsonObject { ["quantity"] = 1, ["unitPrice"] = unread.DeepClone(), ["description"] = "Statiegeld krat" });
        items[1]!["surcharges"] = new JsonArray(new JsonObject { ["type"] = "BAG_FEE", ["value"] = unread.DeepClone() });

        using var document = Fixture.Reparse(root);
        var detail = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211");

        var bottle = Assert.Single(detail.Items, i => i.Name == "Statiegeld fles");
        Assert.Equal((30L, true), (bottle.Total?.Value ?? 0, bottle.TotalIsDerived));
        Assert.Null(Assert.Single(detail.Items, i => i.Name == "Statiegeld krat").Total);
        Assert.Null(Assert.Single(detail.Items, i => i.Name == "BAG_FEE").Total);
    }

    // made-up price: no recording states one finer than a cent
    [Fact]
    public void A_price_per_kilo_finer_than_a_cent_keeps_every_digit_and_the_line_total_is_jumbo_s_own()
    {
        var root = Fixture.Object("jumbo/order-detail-90118.json");
        var line = root["data"]!["order"]!["items"]!.AsArray().Single(i => i!["pricePerUnit"]!["unit"]!.GetValue<string>() == "KG")!;
        line["pricePerUnit"]!["price"]!["amount"] = "9.505";

        using var document = Fixture.Reparse(root);
        var items = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90118").Items;

        var apples = Assert.Single(items, i => i.UnitPriceExact is not null);
        Assert.Equal(("Jumbo Elstar Appels 1kg", "9.505", 950L), (apples.Name, apples.UnitPriceExact, apples.Total!.Value.Value));
    }

    // made-up count: no recording holds a deposit this large
    [Fact]
    public void A_deposit_whose_worked_out_total_is_too_large_to_be_an_amount_keeps_its_name_without_one()
    {
        var root = Fixture.Object("jumbo/order-detail.json");
        var items = root["data"]!["order"]!["items"]!.AsArray();
        items[1]!["deposits"] = new JsonArray(new JsonObject
        {
            ["quantity"] = 1000000000000000000L,
            ["unitPrice"] = new JsonObject { ["amount"] = "0.25", ["currency"] = "EUR" },
            ["description"] = "Statiegeld krat",
        });

        using var document = Fixture.Reparse(root);
        var detail = JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211");

        var crate = Assert.Single(detail.Items, i => i.Name == "Statiegeld krat");
        Assert.Null(crate.Total);
        Assert.False(crate.TotalIsDerived);
        Assert.Equal(25, crate.UnitPrice?.Value);
    }

    [Fact]
    public void A_detail_document_with_nothing_at_the_confirmed_path_raises_provider_changed()
    {
        using var document = Fixture.Reparse(new JsonObject { ["data"] = new JsonObject() });

        var error = Assert.Throws<ConnectorException>(
            () => JumboOrders.ParseDetail(document.RootElement, Options, "EUR", "90211"));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("data.order", error.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public void A_store_receipt_summary_states_a_moment_a_shop_and_no_total_at_all()
    {
        using var document = Fixture.Doc(ListFixture);
        var rows = JumboStoreReceipts.Rows(document.RootElement, Options);

        var till = JumboStoreReceipts.ParseSummary(rows[1], Options, Dutch);
        Assert.NotNull(till);

        Assert.Equal("TX-2026-07-19-778812", till.TransactionId);
        Assert.Equal("STORE", till.Source);
        Assert.Equal("Jumbo Utrecht Amsterdamsestraatweg", till.StoreName);
        Assert.Equal(TimeSpan.FromHours(2), till.PurchasedAt.Offset);

        Assert.Null(till.OrderId);
    }

    // an ONLINE receipt is the till record of an order already returned; its transaction id begins with the order id
    // recognising it keeps one shop from being counted twice
    [Fact]
    public void An_online_receipt_carries_the_order_id_it_belongs_to()
    {
        using var document = Fixture.Doc(ListFixture);
        var rows = JumboStoreReceipts.Rows(document.RootElement, Options);

        var online = JumboStoreReceipts.ParseSummary(rows[0], Options, Dutch);
        Assert.NotNull(online);

        Assert.Equal("ONLINE", online.Source);
        Assert.Equal("90211", online.OrderId);
    }

    [Fact]
    public void A_receipt_with_no_transaction_id_is_skipped()
    {
        var root = JumboFixtures.OrdersFixture();
        JumboFixtures.StoreReceipts(root)[0]!.AsObject().Remove("transactionId");

        using var document = Fixture.Reparse(root);
        var rows = JumboStoreReceipts.Rows(document.RootElement, Options);

        Assert.Null(JumboStoreReceipts.ParseSummary(rows[0], Options, Dutch));
    }

    [Fact]
    public void A_receipt_detail_with_no_receipt_image_raises_provider_changed()
    {
        var root = Fixture.Object("jumbo/digital-receipt.json");
        root["data"]!["receipt"]!.AsObject().Remove("receiptImage");

        using var document = Fixture.Reparse(root);

        var error = Assert.Throws<ConnectorException>(
            () => JumboStoreReceipts.Layout(document.RootElement, Options, "TX-1"));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("receiptImage", error.Detail, StringComparison.Ordinal);
    }

    // a receipt rendered as a picture is a real answer, not a shape change: report "nothing to parse" and let the adapter decide
    [Fact]
    public void A_receipt_image_that_is_not_the_json_layout_yields_nothing_to_parse()
    {
        using var document = Fixture.Doc("jumbo/digital-receipt-image-only.json");

        Assert.Null(JumboStoreReceipts.Layout(document.RootElement, Options, "TX-1"));
    }
}
