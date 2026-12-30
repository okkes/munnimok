using System.Text.Json;
using System.Text.Json.Nodes;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using ShopConnector.Adapters.MediaMarkt;
using ShopConnector.Adapters.Tests.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// four identities held on a live capture (2026-08-11, 13 orders, 0 mismatches): line price = unitOriginal*qty - valued
// adjustments = unit*qty; billing.total = sum(item totals) = subtotal + shipping = sum(payments). Figures are invented
// a drift is silent: a receipt one cent light looks right everywhere
public sealed class MediaMarktOrdersTests
{
    private static readonly MediaMarktOptions Options = new();

    private static IReadOnlyList<MediaMarktOrder> Read(bool raw = false)
    {
        using var document = Fixture.Doc("mediamarkt/orders-page.json");
        return MediaMarktOrders.Read(document, Options, raw);
    }

    private static MediaMarktOrder Order(string id) => Read().Single(order => order.Id == id);

    [Fact]
    public void The_page_carries_every_order_on_it()
    {
        var orders = Read();

        Assert.Equal(3, orders.Count);
        Assert.Equal(["90000001", "90000002", "90000003"], orders.Select(order => order.Id));
    }

    // never GetDouble: 4.02 * 100 = 401.99999999999994 truncates to 401; the fixture's 40.05, 20.06, 4.02 all truncate low,
    // round numbers let a double-reading mutant survive
    [Fact]
    public void A_total_is_read_to_the_exact_cent()
    {
        Assert.Equal(new Money(11_715, "EUR"), Order("90000001").Total);
        Assert.Equal(new Money(2_006, "EUR"), Order("90000002").Total);
        Assert.Equal(new Money(1_206, "EUR"), Order("90000003").Total);
    }

    // one washing machine shipped in two parcels carries productId 90000001.1 and 90000001.2: the order number and a line
    // number, so a line's id, and a line's id must never pass for the product's
    [Fact]
    public void A_line_names_no_product_because_the_payload_s_product_id_is_the_line_s()
    {
        using var document = Fixture.Doc("mediamarkt/orders-page.json");
        var stated = document.RootElement.GetProperty("data").GetProperty("getCombinedOrders")[0]
            .GetProperty("items")[0].GetProperty("fulfillments").EnumerateArray()
            .Select(parcel => parcel.GetProperty("products")[0].GetProperty("productId").GetString())
            .ToList();
        Assert.Equal(["90000001.1", "90000001.2"], stated);

        var parcels = Order("90000001").Items;
        Assert.Equal(parcels[0].Name, parcels[1].Name);

        Assert.All(Read().SelectMany(order => order.Items), line =>
        {
            Assert.Null(line.ProductId);
            Assert.Null(line.QuantityUnit);
        });
    }

    [Fact]
    public void The_currency_comes_from_the_payload_rather_than_being_assumed()
    {
        Assert.All(Read(), order => Assert.Equal("EUR", order.Total?.Currency));
    }

    // identity (1): the line total is the pre-coupon price, the coupon a negative discount; else the coupon counts twice
    [Fact]
    public void A_discounted_line_states_its_full_price_and_its_coupon_separately()
    {
        var line = Order("90000001").Items[0];

        Assert.Equal("VOORBEELD Wasmachine 8kg Wit", line.Name);
        Assert.Equal(2, line.Quantity);
        Assert.Equal(new Money(4_005, "EUR"), line.UnitPrice);
        Assert.Equal(new Money(8_010, "EUR"), line.Total);
        Assert.NotNull(line.Discount);
        Assert.Equal(new Money(-200, "EUR"), line.Discount!.Amount);
        Assert.Equal("Jubilee coupon", line.Discount.Label);
    }

    // COUPON states an amount, PROMOTION null; "Gratis verzending" explains free delivery and is not money credited
    [Fact]
    public void A_promotion_with_no_amount_is_not_a_discount()
    {
        var adjustments = Fixture.Object("mediamarkt/orders-page.json")["data"]!["getCombinedOrders"]![0]!
            ["items"]![0]!["fulfillments"]![0]!["products"]![0]!["prices"]!["adjustments"]!.AsArray();

        Assert.Contains(adjustments, a => a!["type"]!.GetValue<string>() == "PROMOTION");
        Assert.Contains(adjustments, a => a!["type"]!.GetValue<string>() == "COUPON");
        Assert.Contains(adjustments, a => a!["value"] is null);

        Assert.Equal(new Money(-200, "EUR"), Order("90000001").Items[0].Discount!.Amount);
    }

    // made-up sign: the recording states the coupon positive; one stated negative is still money off, never money added
    [Fact]
    public void A_coupon_stated_as_a_negative_amount_is_still_a_negative_discount()
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        var coupon = payload["data"]!["getCombinedOrders"]![0]!["items"]![0]!["fulfillments"]![0]!["products"]![0]!
            ["prices"]!["adjustments"]!.AsArray().Single(a => a!["type"]!.GetValue<string>() == "COUPON")!;
        coupon["value"]!["amount"] = -2;

        using var document = Fixture.Reparse(payload);

        Assert.Equal(new Money(-200, "EUR"), MediaMarktOrders.Read(document, Options)[0].Items[0].Discount!.Amount);
    }

    // made-up price: no recording states one finer than a cent. The line's price stays the one it always was
    [Fact]
    public void A_list_price_finer_than_a_cent_keeps_every_digit()
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        payload["data"]!["getCombinedOrders"]![0]!["items"]![0]!["fulfillments"]![0]!["products"]![0]!["prices"]!["unitOriginal"]!["amount"] = 40.054m;

        using var document = Fixture.Reparse(payload);
        var line = MediaMarktOrders.Read(document, Options)[0].Items[0];

        Assert.Equal(("40.054", 4_005L, 8_010L), (line.UnitPriceExact, line.UnitPrice!.Value.Value, line.Total!.Value.Value));
        Assert.All(Read().SelectMany(order => order.Items), item => Assert.Null(item.UnitPriceExact));
    }

    [Fact]
    public void A_line_with_nothing_taken_off_carries_no_discount()
    {
        var line = Order("90000003").Items.Single();

        Assert.Null(line.Discount);
        Assert.Equal(3, line.Quantity);
        Assert.Equal(new Money(402, "EUR"), line.UnitPrice);
        Assert.Equal(new Money(1_206, "EUR"), line.Total);
    }

    [Theory]
    [InlineData("90000001", 11_715)]
    [InlineData("90000002", 2_006)]
    [InlineData("90000003", 1_206)]
    public void The_lines_net_of_discounts_sum_to_the_stated_total(string id, long expected)
    {
        var order = Order(id);

        var sum = order.Items.Sum(item => item.Total?.Value + (item.Discount?.Amount.Value ?? 0));

        Assert.Equal(expected, sum);
        Assert.Equal(expected, order.Total?.Value);
    }

    // identity (3): subtotal + shipping = total. The charge is the order's, stated once in billing; the per-item copies
    // would count it again
    [Fact]
    public void A_delivery_charge_is_a_fee_line_beside_the_products()
    {
        var order = ShippingOrder(Fixture.Object("mediamarkt/orders-shipping.json"));

        var fee = Assert.Single(order.Items, item => item.Kind == ReceiptLineKind.Fee);
        Assert.Equal(new Money(499, "EUR"), fee.Total);
        Assert.Equal("receipt.line.shipping", fee.Name);
        Assert.Equal(new Money(5_199, "EUR"), order.Total);
        Assert.Equal(order.Total?.Value, order.Items.Sum(item => item.Total?.Value + (item.Discount?.Amount.Value ?? 0)));
    }

    [Fact]
    public void Free_delivery_adds_no_line()
    {
        Assert.All(Read().SelectMany(order => order.Items), item => Assert.Equal(ReceiptLineKind.Product, item.Kind));
    }

    [Theory]
    [InlineData("amount", "4,99")]
    [InlineData("currency", "euro")]
    public void A_delivery_charge_that_cannot_be_read_is_left_out_and_the_order_still_imports(string field, string value)
    {
        var payload = Fixture.Object("mediamarkt/orders-shipping.json");
        payload["data"]!["getCombinedOrders"]![0]!["billing"]!["shipping"]![field] = value;

        var order = ShippingOrder(payload);

        Assert.DoesNotContain(order.Items, item => item.Kind == ReceiptLineKind.Fee);
        Assert.Equal(new Money(5_199, "EUR"), order.Total);
    }

    private static MediaMarktOrder ShippingOrder(JsonNode payload)
    {
        using var document = Fixture.Reparse(payload);
        return MediaMarktOrders.Read(document, Options).Single();
    }

    // a two-parcel order states the same product once per fulfilment; reading only the first loses half the order silently
    [Fact]
    public void An_order_split_across_two_parcels_keeps_both_of_them()
    {
        var order = Order("90000001");

        Assert.Equal(2, order.Items.Count);
        Assert.Equal(new Money(8_010, "EUR"), order.Items[0].Total);
        Assert.Equal(new Money(4_005, "EUR"), order.Items[1].Total);
    }

    [Fact]
    public void The_purchase_time_keeps_its_offset()
    {
        // meta.created, not meta.updated: updated moves when a parcel ships,
        // which would make an old purchase reappear as recent.
        Assert.Equal(
            new DateTimeOffset(2026, 3, 4, 11, 20, 0, TimeSpan.Zero),
            Order("90000001").PurchasedAt);
    }

    /// <summary>the shop states the moment in UTC; the day a receipt is filed under is the day it was in the shop.</summary>
    [Theory]
    [InlineData("2026-03-31T22:30:00Z", "2026-04-01T00:30:00+02:00")]
    [InlineData("2026-12-31T23:10:00Z", "2027-01-01T00:10:00+01:00")]
    [InlineData("2026-06-15T12:00:00+02:00", "2026-06-15T12:00:00+02:00")]
    public void An_order_placed_just_after_midnight_is_dated_by_the_shops_own_day(string stated, string expected)
    {
        var body = """{"data":{"getCombinedOrders":[{"id":"90000009","state":"COMPLETED","meta":{"created":"STAMP"},"billing":{"total":{"amount":10.00,"currency":"EUR"}}}]}}"""
            .Replace("STAMP", stated, StringComparison.Ordinal);
        using var document = JsonDocument.Parse(body);

        var order = Assert.Single(MediaMarktOrders.Read(document, Options, false));

        Assert.Equal(expected, order.PurchasedAt.ToString("yyyy-MM-ddTHH:mm:sszzz", System.Globalization.CultureInfo.InvariantCulture));
    }

    private static MediaMarktOrder OrderWithTotal(string total, MediaMarktOptions options)
    {
        var body = """{"data":{"getCombinedOrders":[{"id":"90000009","state":"COMPLETED","meta":{"created":"2026-06-15T12:00:00Z"},"billing":{"total":TOTAL}}]}}"""
            .Replace("TOTAL", total, StringComparison.Ordinal);
        using var document = JsonDocument.Parse(body);

        return Assert.Single(MediaMarktOrders.Read(document, options, false));
    }

    // a shop that leaves the currency out sells in the one it is configured for, not in a currency written into the code
    [Theory]
    [InlineData("""{"amount":10.00}""")]
    [InlineData("""{"amount":10.00,"currency":null}""")]
    public void A_missing_currency_is_the_shop_s_configured_one(string total)
    {
        var order = OrderWithTotal(total, new MediaMarktOptions { Currency = "CHF" });

        Assert.Equal(new Money(1_000, "CHF"), order.Total);
    }

    // a stated currency that is no currency code leaves that figure missing: reading it as the shop's would misstate the
    // amount, and one odd figure must not end the run
    [Theory]
    [InlineData("""{"amount":10.00,"currency":"Euro"}""")]
    [InlineData("""{"amount":10.00,"currency":"€"}""")]
    [InlineData("""{"amount":10.00,"currency":978}""")]
    public void A_stated_currency_that_is_no_code_leaves_the_total_missing(string total)
    {
        var order = OrderWithTotal(total, Options);

        Assert.Null(order.Total);
        Assert.Equal("90000009", order.Id);
    }

    // made-up list price: no recording holds a product this large, which no long of cents can hold twice
    [Fact]
    public void A_line_total_too_large_to_be_an_amount_is_missing_and_never_a_wrapped_figure()
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        var product = payload["data"]!["getCombinedOrders"]![0]!["items"]![0]!["fulfillments"]![0]!["products"]![0]!;
        product["prices"]!["unitOriginal"]!["amount"] = JsonNode.Parse("92233720368547758.07");

        using var document = Fixture.Reparse(payload);
        var line = MediaMarktOrders.Read(document, Options)[0].Items[0];

        Assert.Equal(2, line.Quantity);
        Assert.Null(line.Total);
    }

    [Fact]
    public void A_product_price_in_a_currency_that_is_no_code_keeps_the_line_without_a_price()
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        var product = payload["data"]!["getCombinedOrders"]![0]!["items"]![0]!["fulfillments"]![0]!["products"]![0]!;
        foreach (var price in product["prices"]!.AsObject().Select(pair => pair.Value).OfType<JsonObject>())
        {
            if (price.ContainsKey("amount")) price["currency"] = "Euro";
        }

        using var document = Fixture.Reparse(payload);
        var order = MediaMarktOrders.Read(document, Options)[0];

        Assert.Null(order.Items[0].Total);
        Assert.False(string.IsNullOrWhiteSpace(order.Items[0].Name));
        Assert.NotNull(order.Total);
    }

    [Fact]
    public void The_state_is_carried_through_verbatim()
    {
        Assert.Equal("COMPLETED", Order("90000001").State);
        Assert.Equal("IN_PROGRESS", Order("90000002").State);
        Assert.Equal("CREATED", Order("90000003").State);
    }

    // the first three are recorded; the cancelled and refunded words are assumed, no recording holds one
    [Theory]
    [InlineData("COMPLETED", ReceiptOrderStates.Confirmed)]
    [InlineData("IN_PROGRESS", ReceiptOrderStates.Pending)]
    [InlineData("CREATED", ReceiptOrderStates.Pending)]
    [InlineData("CANCELLED", ReceiptOrderStates.Cancelled)]
    [InlineData("CANCELED", ReceiptOrderStates.Cancelled)]
    [InlineData("REFUNDED", ReceiptOrderStates.Refunded)]
    [InlineData("RETURNED", ReceiptOrderStates.Refunded)]
    [InlineData("completed", ReceiptOrderStates.Confirmed)]
    [InlineData("PARTIALLY_SHIPPED", ReceiptOrderStates.Unknown)]
    [InlineData("", ReceiptOrderStates.Unknown)]
    [InlineData(null, ReceiptOrderStates.Unknown)]
    public void The_shop_s_word_for_an_order_s_state_is_mapped_to_the_platform_s(string? word, string expected)
    {
        Assert.Equal(expected, Options.OrderState(word));
    }

    [Fact]
    public void The_state_table_maps_into_the_closed_list_only()
    {
        Assert.All(Options.OrderStates.Values, state => Assert.Contains(state, ReceiptOrderStates.All));
    }

    [Fact]
    public void A_single_payment_is_mapped_to_the_platforms_vocabulary()
    {
        Assert.Equal("ideal", Order("90000001").Payment.Method);
        Assert.Equal("card", Order("90000003").Payment.Method);
    }

    // the card is what reaches a bank statement, so matching works from it; the first payment depends on MediaMarkt's ordering
    [Fact]
    public void A_split_payment_reports_the_largest_part()
    {
        // GICA 5.00 is listed first, CRECA 15.06 second: "largest" and "first" differ (a first-payment mutant passed otherwise)
        Assert.Equal("card", Order("90000002").Payment.Method);
    }

    [Fact]
    public void No_card_tail_is_invented()
    {
        Assert.All(Read(), order =>
        {
            Assert.Null(order.Payment.CardLast4);
            Assert.Null(order.Payment.IbanTail);
        });
    }

    [Fact]
    public void An_unknown_payment_code_becomes_other_rather_than_being_passed_through()
    {
        Assert.Equal("other", Options.PaymentMethod("KLARNA"));
        Assert.Equal("card", Options.PaymentMethod("creca"));
        Assert.Null(Options.PaymentMethod(null));
        Assert.Null(Options.PaymentMethod("  "));
    }

    [Fact]
    public void A_payload_with_no_order_array_is_a_changed_provider()
    {
        using var document = JsonDocument.Parse("""{"data":{"somethingElse":[]}}""");

        var error = Assert.Throws<ConnectorException>(() => MediaMarktOrders.Read(document, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("getCombinedOrders", error.Message, StringComparison.Ordinal);
    }

    // a GraphQL error payload has no data and must not read as an account with no orders
    [Fact]
    public void An_errors_payload_is_not_read_as_an_empty_history()
    {
        using var document = JsonDocument.Parse("""{"errors":[{"message":"PersistedQueryNotFound"}]}""");

        Assert.Throws<ConnectorException>(() => MediaMarktOrders.Read(document, Options));
    }

    [Fact]
    public void An_empty_history_is_an_empty_list_rather_than_an_error()
    {
        using var document = JsonDocument.Parse("""{"data":{"getCombinedOrders":[]}}""");

        Assert.Empty(MediaMarktOrders.Read(document, Options));
    }

    // the order still proves the purchase by its id and its day: kept with its lines, its total missing. A decimal holds
    // the too-large one, minor units in a long do not, which is as unreadable as no total
    [Theory]
    [InlineData(null)]
    [InlineData("100000000000000000000")]
    [InlineData("\"20,06\"")]
    public void An_order_without_a_readable_total_is_kept_without_one(string? sent)
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        var billing = payload["data"]!["getCombinedOrders"]![1]!["billing"]!.AsObject();
        if (sent is null) billing.Remove("total");
        else billing["total"]!["amount"] = JsonNode.Parse(sent);

        using var document = Fixture.Reparse(payload);
        var orders = MediaMarktOrders.Read(document, Options);

        Assert.Equal(3, orders.Count);
        var order = orders.Single(o => o.Id == "90000002");
        Assert.Null(order.Total);
        Assert.Equal("EUR", order.Currency);
        Assert.NotEmpty(order.Items);
        Assert.All(orders.Where(o => o.Id != "90000002"), o => Assert.NotNull(o.Total));
    }

    // every order without a total is the answer's shape moving, not a history of unknown totals
    [Fact]
    public void A_page_on_which_no_order_states_a_total_is_a_changed_provider()
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        foreach (var order in payload["data"]!["getCombinedOrders"]!.AsArray()) order!["billing"]!.AsObject().Remove("total");

        using var document = Fixture.Reparse(payload);
        var error = Assert.Throws<ConnectorException>(() => MediaMarktOrders.Read(document, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    // the name still says what was bought: the line stays, its price missing, never a zero and never a dropped line
    [Fact]
    public void A_product_without_a_readable_price_is_kept_with_its_price_missing()
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        var prices = payload["data"]!["getCombinedOrders"]![2]!["items"]![0]!["fulfillments"]![0]!["products"]![0]!["prices"]!.AsObject();
        prices.Remove("price");
        prices.Remove("unitOriginal");

        using var document = Fixture.Reparse(payload);
        var line = MediaMarktOrders.Read(document, Options).Single(o => o.Id == "90000003").Items.Single();

        Assert.Null(line.Total);
        Assert.Equal(3, line.Quantity);
    }

    // a sum of the coupons that could be read is a discount nobody stated: the line then says none, and the receipt
    // cannot claim to add up
    [Fact]
    public void A_coupon_whose_value_cannot_be_read_leaves_the_line_without_a_discount()
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        var adjustments = payload["data"]!["getCombinedOrders"]![0]!
            ["items"]![0]!["fulfillments"]![0]!["products"]![0]!["prices"]!["adjustments"]!.AsArray();
        adjustments.Single(a => a!["type"]!.GetValue<string>() == "COUPON")!["value"]!["amount"] = "2,00";

        using var document = Fixture.Reparse(payload);
        var line = MediaMarktOrders.Read(document, Options).Single(o => o.Id == "90000001").Items[0];

        Assert.Null(line.Discount);
        Assert.Equal(new Money(8_010, "EUR"), line.Total);
    }

    // GraphQL nulls a list element when a non-nullable child errors, and TryGetProperty throws on a null element:
    // that was an InvalidOperationException (internal, retriable) which lost the whole page
    [Theory]
    [InlineData("items")]
    [InlineData("fulfillments")]
    public void A_null_inside_a_list_costs_one_order_at_most(string list)
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        var order = payload["data"]!["getCombinedOrders"]![0]!.AsObject();

        var nulls = new JsonArray((JsonNode?)null);

        if (list == "items") order["items"] = nulls;
        else order["items"]![0]!.AsObject()["fulfillments"] = nulls;

        using var document = Fixture.Reparse(payload);

        var orders = MediaMarktOrders.Read(document, Options);

        Assert.Equal(3, orders.Count);
        Assert.Contains(orders, o => o.Id == "90000001");
    }

    [Fact]
    public void A_field_nobody_has_seen_before_is_ignored()
    {
        var payload = Fixture.Object("mediamarkt/orders-page.json");
        payload["data"]!["getCombinedOrders"]![0]!.AsObject()["somethingNew"] = "surprise";

        using var document = Fixture.Reparse(payload);

        Assert.Equal(3, MediaMarktOrders.Read(document, Options).Count);
    }

    [Fact]
    public void Raw_is_withheld_unless_it_was_asked_for()
    {
        Assert.All(Read(), order => Assert.Null(order.Raw));
    }

    // FetchResult.Raw is keyed by external id: the whole page under one order's key would give every record the other orders
    [Fact]
    public void Raw_is_this_orders_slice_and_not_the_whole_page()
    {
        var order = Read(raw: true).Single(o => o.Id == "90000002");

        Assert.NotNull(order.Raw);
        Assert.Contains("90000002", order.Raw!, StringComparison.Ordinal);
        Assert.DoesNotContain("90000001", order.Raw, StringComparison.Ordinal);
        Assert.DoesNotContain("getCombinedOrders", order.Raw, StringComparison.Ordinal);
    }

    // raw drops the account holder (`user`: email, name, loyalty id, tax id; billing.address), cut at capture because
    // raw is staged onto the record's row and travels with it
    [Fact]
    public void Raw_carries_the_purchase_and_not_the_person()
    {
        var order = Read(raw: true).Single(o => o.Id == "90000002");

        using var kept = JsonDocument.Parse(order.Raw!);

        Assert.False(kept.RootElement.TryGetProperty("user", out _));
        Assert.False(kept.RootElement.GetProperty("billing").TryGetProperty("address", out _));

        // the address is written in two places (also on every item); a scrub that finds one looks finished
        Assert.All(
            kept.RootElement.GetProperty("items").EnumerateArray(),
            item => Assert.False(item.TryGetProperty("deliveryAddress", out _)));

        foreach (var personal in new[]
                 {
                     "test.persoon@example.invalid", "Persoon", "Voorbeeldstraat", "1000 AA",
                 })
        {
            Assert.DoesNotContain(personal, order.Raw!, StringComparison.OrdinalIgnoreCase);
        }
    }

    // two named branches, not a general scrub (raw would stop being worth asking for).
    // billing.payments stays: amount and method are the receipt
    [Fact]
    public void Raw_still_carries_everything_it_is_asked_for()
    {
        var order = Read(raw: true).Single(o => o.Id == "90000002");

        using var kept = JsonDocument.Parse(order.Raw!);
        var root = kept.RootElement;

        Assert.Equal("90000002", root.GetProperty("id").GetString());
        Assert.True(root.TryGetProperty("items", out _));
        Assert.True(root.TryGetProperty("meta", out _));
        Assert.True(root.TryGetProperty("state", out _));

        var billing = root.GetProperty("billing");

        Assert.True(billing.TryGetProperty("payments", out var payments));
        Assert.NotEqual(0, payments.GetArrayLength());
        Assert.True(billing.TryGetProperty("total", out _));
    }
}
