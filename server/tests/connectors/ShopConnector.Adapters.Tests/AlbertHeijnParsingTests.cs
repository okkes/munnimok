using System.Text.Json.Nodes;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using ShopConnector.Adapters.AlbertHeijn;
using ShopConnector.Adapters.Support;
using ShopConnector.Adapters.Tests.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

/// an errors array arrives with a 200 status: trusting the status returns an empty history
/// discounts have no link to a product: they are folded in as their own lines or promotion-heavy receipts fail arithmetic
public sealed class AlbertHeijnParsingTests
{
    private const string ListFixture = "ah/receipts-list.json";
    private const string DetailFixture = "ah/receipt-detail.json";
    private const string ErrorsFixture = "ah/graphql-errors.json";
    private const string EmptyFixture = "ah/receipts-empty.json";

    private static readonly AlbertHeijnOptions Options = new();

    private static JsonArray RowsOf(JsonObject document) =>
        document["data"]!["posReceiptsPage"]!["posReceipts"]!.AsArray();

    [Fact]
    public void List_reads_totals_in_minor_units_from_a_nested_euro_number()
    {
        using var document = Fixture.Doc(ListFixture);

        var summaries = AlbertHeijnReceiptParser.ParseList(document.RootElement, Options);

        Assert.Equal(2, summaries.Count);
        Assert.Equal("ah-2026-07-19-4711", summaries[0].Id);

        // 6.36 EUR (MajorDecimal, nested in totalAmount.amount) is 636 cents: never a float
        Assert.Equal(636, summaries[0].Total?.Value);
        Assert.Equal("EUR", summaries[0].Total?.Currency);
        Assert.Equal(2314, summaries[1].Total?.Value);
    }

    // AH sends numbers today; a total sent as text is an API's, and a decimal comma would make it 1250 euros
    [Fact]
    public void A_list_total_written_as_text_is_read_with_a_decimal_point()
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            FixtureCatalog.Read(ListFixture).Replace("6.36", "\"1.250\"", StringComparison.Ordinal));

        Assert.Equal(125, AlbertHeijnReceiptParser.ParseList(document.RootElement, Options)[0].Total?.Value);
        Assert.Equal(
            125_000,
            AlbertHeijnReceiptParser.ParseList(
                document.RootElement, Options with { AmountFormat = Connector.Kit.Normalization.MoneyFormat.DecimalComma })[0].Total?.Value);
    }

    // the purchase is still proved by its id and its moment: one row's total that cannot be read never ends the history
    [Theory]
    [InlineData("\"6,36\"")]
    [InlineData("\"six euros thirty-six\"")]
    [InlineData("true")]
    public void A_list_row_whose_total_cannot_be_read_is_kept_without_one(string sent)
    {
        var document = Fixture.Object(ListFixture);
        RowsOf(document)[0]!["totalAmount"]!["amount"] = JsonNode.Parse(sent);
        using var reparsed = Fixture.Reparse(document);

        var summaries = AlbertHeijnReceiptParser.ParseList(reparsed.RootElement, Options);

        Assert.Equal(2, summaries.Count);
        Assert.Null(summaries[0].Total);
        Assert.Equal(2314, summaries[1].Total?.Value);
    }

    [Fact]
    public void A_list_row_that_states_no_total_is_kept_without_one()
    {
        var document = Fixture.Object(ListFixture);
        RowsOf(document)[1]!.AsObject().Remove("totalAmount");
        using var reparsed = Fixture.Reparse(document);

        var summaries = AlbertHeijnReceiptParser.ParseList(reparsed.RootElement, Options);

        Assert.Equal(636, summaries[0].Total?.Value);
        Assert.Null(summaries[1].Total);
    }

    // every row without a total is the schema moving, not a history of unknown totals
    [Fact]
    public void A_page_on_which_no_row_states_a_total_is_a_shape_change()
    {
        var document = Fixture.Object(ListFixture);
        foreach (var row in RowsOf(document)) row!["totalAmount"]!["amount"] = "six euros thirty-six";
        using var reparsed = Fixture.Reparse(document);

        var error = Assert.Throws<ConnectorException>(() => AlbertHeijnReceiptParser.ParseList(reparsed.RootElement, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);

        // the field, never the value: details are logged, stored on the job row and returned to the caller
        Assert.Contains("totalAmount", error.Detail, StringComparison.Ordinal);
        Assert.DoesNotContain("six euros thirty-six", error.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public void List_carries_a_real_offset_even_when_ah_states_none()
    {
        using var document = Fixture.Doc(ListFixture);

        var summaries = AlbertHeijnReceiptParser.ParseList(document.RootElement, Options);

        Assert.Equal(new DateTimeOffset(2026, 7, 19, 17, 42, 0, TimeSpan.FromHours(2)), summaries[0].PurchasedAt);

        // a bare local time is read in Europe/Amsterdam, not the agent's zone: a day-off date is worse than no match
        Assert.Equal(TimeSpan.FromHours(2), summaries[1].PurchasedAt.Offset);
        Assert.Equal(new DateTimeOffset(2026, 7, 12, 9, 15, 0, TimeSpan.FromHours(2)), summaries[1].PurchasedAt);
    }

    [Fact]
    public void An_empty_page_is_an_empty_history_and_not_an_error()
    {
        using var document = Fixture.Doc(EmptyFixture);

        Assert.Empty(AlbertHeijnReceiptParser.ParseList(document.RootElement, Options));
    }

    [Fact]
    public void A_null_page_is_an_answer_and_an_absent_one_is_a_shape_change()
    {
        using var nulled = Fixture.Reparse(new JsonObject
        {
            ["data"] = new JsonObject { ["posReceiptsPage"] = null },
        });

        Assert.Empty(AlbertHeijnReceiptParser.ParseList(nulled.RootElement, Options));

        using var missing = Fixture.Reparse(new JsonObject { ["data"] = new JsonObject() });

        var error = Assert.Throws<ConnectorException>(
            () => AlbertHeijnReceiptParser.ParseList(missing.RootElement, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("posReceiptsPage", error.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public void A_graphql_errors_array_raises_provider_changed_carrying_the_first_message()
    {
        using var document = Fixture.Doc(ErrorsFixture);

        var error = Assert.Throws<ConnectorException>(
            () => AlbertHeijnReceiptParser.ThrowOnErrors(document.RootElement));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("Member is not entitled", error.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public void The_same_errors_payload_parses_as_nothing_at_all_which_is_why_the_check_comes_first()
    {
        using var document = Fixture.Doc(ErrorsFixture);

        Assert.Empty(AlbertHeijnReceiptParser.ParseList(document.RootElement, Options));
    }

    [Fact]
    public void A_response_without_errors_passes_the_check_untouched()
    {
        using var document = Fixture.Doc(ListFixture);

        var raised = Record.Exception(() => AlbertHeijnReceiptParser.ThrowOnErrors(document.RootElement));

        Assert.Null(raised);
    }

    [Fact]
    public void Detail_folds_each_discount_in_as_its_own_negative_line()
    {
        using var document = Fixture.Doc(DetailFixture);

        var items = AlbertHeijnReceiptParser.ParseItems(document.RootElement, Options);

        Assert.Equal(4, items.Count);

        Assert.Equal("AH Melk halfvol 1L", items[0].Name);
        Assert.Equal(238, items[0].Total?.Value);
        Assert.Equal(2m, items[0].Quantity);
        Assert.Equal(119, items[0].UnitPrice?.Value);

        Assert.Equal("AH Volkorenbrood heel", items[1].Name);
        Assert.Equal(189, items[1].Total?.Value);

        // by weight: the unit price is AH's own, never a total divided by a weight
        Assert.Equal("Bananen los", items[2].Name);
        Assert.Equal(239, items[2].Total?.Value);
        Assert.Equal(1.2m, items[2].Quantity);
        Assert.Equal(199, items[2].UnitPrice?.Value);

        // its own line: nothing in the payload says which product it belongs to
        var bonus = items[3];
        Assert.Equal("BONUS 2e halve prijs", bonus.Name);
        Assert.Equal(-30, bonus.Total?.Value);
        Assert.Null(bonus.Discount);
        Assert.Equal(ReceiptLineKind.Discount, bonus.Kind);
        Assert.All(items.Take(3), item => Assert.Equal(ReceiptLineKind.Product, item.Kind));
    }

    // AH selects products { id }, but one recorded receipt with no product on a second one cannot tell a product's id from a
    // line's, and AH states no unit even for the loose bananas: a wrong id would be shared between every shopper
    [Fact]
    public void A_line_names_no_product_and_no_unit_while_no_recording_proves_what_the_id_is()
    {
        using var document = Fixture.Doc(DetailFixture);
        var bananas = document.RootElement.GetProperty("data").GetProperty("posReceiptDetails").GetProperty("products")[2];
        Assert.Equal("wi330099", bananas.GetProperty("id").GetString());
        Assert.False(bananas.TryGetProperty("unit", out _));

        Assert.All(AlbertHeijnReceiptParser.ParseItems(document.RootElement, Options), item =>
        {
            Assert.Null(item.ProductId);
            Assert.Null(item.QuantityUnit);
        });
    }

    // the unit price only informs: unreadable, it is left out and the line keeps the total it states
    [Fact]
    public void A_unit_price_that_cannot_be_read_is_left_out_and_the_line_is_kept()
    {
        var document = Fixture.Object(DetailFixture);
        document["data"]!["posReceiptDetails"]!["products"]![0]!["price"]!["amount"] = "1,19";

        using var reparsed = Fixture.Reparse(document);
        var items = AlbertHeijnReceiptParser.ParseItems(reparsed.RootElement, Options);

        Assert.Equal(4, items.Count);
        Assert.Null(items[0].UnitPrice);
        Assert.Equal(238, items[0].Total?.Value);
    }

    // made-up price: no recording states one finer than a cent
    [Theory]
    [InlineData(1.859, 186)]
    [InlineData("1.859", null)]
    public void A_unit_price_finer_than_a_cent_keeps_every_digit_beside_the_rounded_one(object price, int? rounded)
    {
        var document = Fixture.Object(DetailFixture);
        document["data"]!["posReceiptDetails"]!["products"]![0]!["price"]!["amount"] = System.Text.Json.Nodes.JsonValue.Create(price);

        using var reparsed = Fixture.Reparse(document);
        var items = AlbertHeijnReceiptParser.ParseItems(reparsed.RootElement, Options);

        Assert.Equal(("1.859", rounded), (items[0].UnitPriceExact, (int?)items[0].UnitPrice?.Value));
        Assert.Equal(238, items[0].Total?.Value);
        Assert.All(items.Skip(1), item => Assert.Null(item.UnitPriceExact));
    }

    // the name still says what was bought: the line stays, its price missing, never a zero and never a dropped line
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void A_product_without_a_readable_amount_is_kept_with_its_price_missing(bool stated)
    {
        var document = Fixture.Object(DetailFixture);
        var product = document["data"]!["posReceiptDetails"]!["products"]![1]!.AsObject();
        if (stated) product["amount"]!["amount"] = "1,89";
        else product.Remove("amount");

        using var reparsed = Fixture.Reparse(document);
        var items = AlbertHeijnReceiptParser.ParseItems(reparsed.RootElement, Options);

        Assert.Equal(4, items.Count);
        Assert.Equal("AH Volkorenbrood heel", items[1].Name);
        Assert.Null(items[1].Total);
        Assert.Equal(238, items[0].Total?.Value);
    }

    // one product cannot tell an odd amount from a moved schema: the receipt is kept and the run goes on
    [Fact]
    public void A_receipt_of_one_product_whose_amount_cannot_be_read_is_kept()
    {
        var document = Fixture.Object(DetailFixture);
        var products = document["data"]!["posReceiptDetails"]!["products"]!.AsArray();
        while (products.Count > 1) products.RemoveAt(products.Count - 1);
        products[0]!["amount"]!["amount"] = "2,38";

        using var reparsed = Fixture.Reparse(document);
        var items = AlbertHeijnReceiptParser.ParseItems(reparsed.RootElement, Options);

        Assert.Equal("AH Melk halfvol 1L", items[0].Name);
        Assert.Null(items[0].Total);
    }

    [Fact]
    public void A_receipt_on_which_no_product_states_a_price_is_a_shape_change()
    {
        var document = Fixture.Object(DetailFixture);
        foreach (var product in document["data"]!["posReceiptDetails"]!["products"]!.AsArray()) product!.AsObject().Remove("amount");

        using var reparsed = Fixture.Reparse(document);
        var error = Assert.Throws<ConnectorException>(
            () => AlbertHeijnReceiptParser.ParseItems(reparsed.RootElement, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    // the discount is on the receipt whatever its size: kept without an amount, the receipt then cannot claim to add up
    [Fact]
    public void A_discount_whose_amount_cannot_be_read_is_kept_with_its_amount_missing()
    {
        var document = Fixture.Object(DetailFixture);
        document["data"]!["posReceiptDetails"]!["discounts"]![0]!["amount"]!["amount"] = "0,30";

        using var reparsed = Fixture.Reparse(document);
        var items = AlbertHeijnReceiptParser.ParseItems(reparsed.RootElement, Options);

        Assert.Equal(4, items.Count);
        Assert.Equal("BONUS 2e halve prijs", items[3].Name);
        Assert.Equal(ReceiptLineKind.Discount, items[3].Kind);
        Assert.Null(items[3].Total);
    }

    [Fact]
    public void A_discount_stated_positive_is_still_folded_in_negative()
    {
        var document = Fixture.Object(DetailFixture);
        document["data"]!["posReceiptDetails"]!["discounts"]![0]!["amount"]!["amount"] = 0.30;

        using var reparsed = Fixture.Reparse(document);

        // the schema wants discounts negative so that summing a receipt is unconditional
        var items = AlbertHeijnReceiptParser.ParseItems(reparsed.RootElement, Options);
        Assert.Equal(-30, items[3].Total?.Value);
    }

    [Fact]
    public void A_discount_with_no_name_is_kept_under_the_shops_word_for_one()
    {
        var document = Fixture.Object(DetailFixture);
        document["data"]!["posReceiptDetails"]!["discounts"]![0]!.AsObject().Remove("name");

        using var reparsed = Fixture.Reparse(document);
        var items = AlbertHeijnReceiptParser.ParseItems(reparsed.RootElement, Options);

        // dropping it would leave the receipt failing its arithmetic with nothing to explain why
        Assert.Equal(Options.DiscountLabel, items[3].Name);
        Assert.Equal(-30, items[3].Total?.Value);
    }

    [Fact]
    public void Detail_states_the_method_and_nulls_the_tails_it_was_never_given()
    {
        using var document = Fixture.Doc(DetailFixture);

        var payment = AlbertHeijnReceiptParser.ParsePayment(document.RootElement, Options);

        Assert.Equal("card", payment.Method);

        // null by construction: the operation selects nothing that carries a card number or IBAN, so the match is weaker
        Assert.Null(payment.CardLast4);
        Assert.Null(payment.IbanTail);
    }

    [Fact]
    public void A_split_tender_reports_the_leg_a_bank_transaction_will_match()
    {
        var document = Fixture.Object(DetailFixture);
        document["data"]!["posReceiptDetails"]!["payments"] = new JsonArray
        {
            new JsonObject { ["method"] = "MAESTRO", ["amount"] = new JsonObject { ["amount"] = 2.00 } },
            new JsonObject { ["method"] = "CONTANT", ["amount"] = new JsonObject { ["amount"] = 4.36 } },
        };

        using var reparsed = Fixture.Reparse(document);

        Assert.Equal("cash", AlbertHeijnReceiptParser.ParsePayment(reparsed.RootElement, Options).Method);
    }

    [Fact]
    public void A_detail_that_denies_the_receipt_is_a_shape_change_not_an_empty_basket()
    {
        using var document = Fixture.Reparse(new JsonObject
        {
            ["data"] = new JsonObject { ["posReceiptDetails"] = null },
        });

        var error = Assert.Throws<ConnectorException>(
            () => AlbertHeijnReceiptParser.ParseItems(document.RootElement, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    [Fact]
    public void Items_and_discounts_reconcile_against_the_list_s_stated_total()
    {
        using var list = Fixture.Doc(ListFixture);
        using var detail = Fixture.Doc(DetailFixture);

        var summary = AlbertHeijnReceiptParser.ParseList(list.RootElement, Options)[0];
        var items = AlbertHeijnReceiptParser.ParseItems(detail.RootElement, Options);

        // the detail states no total of its own, which makes the two operations a real check
        var sum = items.Sum(i => i.Total?.Value + (i.Discount?.Amount.Value ?? 0));
        Assert.Equal(636, sum);
        Assert.Equal(636, summary.Total?.Value);

        var receipt = ReceiptFactory.Build(
            "ses_test", summary.Id, AlbertHeijnReceiptParser.Merchant(null),
            summary.PurchasedAt, summary.Total!.Value,
            AlbertHeijnReceiptParser.ParsePayment(detail.RootElement, Options), items);

        Assert.True(receipt.Reconciled);
        Assert.StartsWith("sha256:", receipt.ContentHash, StringComparison.Ordinal);
        Assert.StartsWith("rcp_", receipt.Id, StringComparison.Ordinal);
    }

    [Fact]
    public void An_unexpected_extra_field_is_tolerated()
    {
        var document = Fixture.Object(ListFixture);
        var row = RowsOf(document)[0]!.AsObject();
        row["loyaltyPointsEarnedThisVisit"] = 240;
        row["experimentBucket"] = "b";
        row["nested"] = new JsonObject { ["whatever"] = true };

        using var reparsed = Fixture.Reparse(document);

        // retailers add fields unannounced: refusing an unknown one breaks on a meaningless change
        var summaries = AlbertHeijnReceiptParser.ParseList(reparsed.RootElement, Options);
        Assert.Equal(636, summaries[0].Total?.Value);
    }

    [Fact]
    public void A_missing_timestamp_raises_provider_changed()
    {
        var document = Fixture.Object(ListFixture);
        RowsOf(document)[0]!.AsObject().Remove("dateTime");

        using var reparsed = Fixture.Reparse(document);

        var error = Assert.Throws<ConnectorException>(
            () => AlbertHeijnReceiptParser.ParseList(reparsed.RootElement, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("dateTime", error.Detail, StringComparison.Ordinal);
    }

    /// a row with no id is refused, not skipped: a page shorter than asked reads as the end of history,
    /// so one unkeyable receipt hid everything older from a pass that reported itself complete
    [Fact]
    public void A_row_with_no_id_is_refused_rather_than_dropped_out_of_the_page()
    {
        var document = Fixture.Object(ListFixture);
        RowsOf(document)[0]!.AsObject().Remove("id");

        using var reparsed = Fixture.Reparse(document);

        var error = Assert.Throws<ConnectorException>(
            () => AlbertHeijnReceiptParser.ParseList(reparsed.RootElement, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);

        Assert.Contains("posReceipts[0]", error.Detail, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("appie://login-exit?code=abc123def456", "abc123def456")]
    [InlineData("appie://login-exit?state=x&code=abc123def456&other=1", "abc123def456")]
    [InlineData("abc123def456", "abc123def456")]
    [InlineData("  abc123def456  ", "abc123def456")]
    public void A_captured_redirect_yields_its_authorization_code(string captured, string expected) =>
        Assert.Equal(expected, AlbertHeijnAdapter.ExtractCode(captured));

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("I could not open the link")]
    [InlineData("short")]
    public void A_capture_that_carries_no_code_yields_null(string captured) =>
        Assert.Null(AlbertHeijnAdapter.ExtractCode(captured));
}
