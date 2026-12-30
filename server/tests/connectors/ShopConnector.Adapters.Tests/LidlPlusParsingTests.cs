using System.Globalization;
using System.Text.Json.Nodes;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using ShopConnector.Adapters.LidlPlus;
using ShopConnector.Adapters.Support;
using ShopConnector.Adapters.Tests.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// the v2 list and v3 detail sit on different API versions on purpose: do not "fix" it
// a v3 detail is ticketType HTML: the paper receipt in htmlPrintedReceipt, no line-item collection
// weighed articles: the printed total (1,52) is read, not computed (0.850 x 1.79 = 1.5215), or reconciliation is a cent out
public sealed class LidlPlusParsingTests
{
    private const string ListFixture = "lidl/tickets-page-1.json";
    private const string EmptyPageFixture = "lidl/tickets-page-2.json";
    private const string DetailFixture = "lidl/ticket-detail.json";

    private static readonly LidlPlusOptions Options = new();

    private static TimeZoneInfo Dutch => RetailZones.For("NL");

    [Fact]
    public void List_reads_comma_decimal_totals_into_minor_units()
    {
        using var document = Fixture.Doc(ListFixture);

        var tickets = LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch);

        Assert.Equal(2, tickets.Count);
        Assert.Equal("lidl-2026-07-18-8801", tickets[0].Id);
        Assert.Equal(1427, tickets[0].Total?.Value);
        Assert.Equal("EUR", tickets[0].Total?.Currency);
        Assert.Equal(845, tickets[1].Total?.Value);
        Assert.Equal("Lidl Utrecht Kanaleneiland", tickets[0].StoreName);
    }

    // a decimal point would make the same text 1.25; with no format stated it reads two ways and is refused
    [Fact]
    public void A_list_total_written_as_text_is_read_with_a_decimal_comma()
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            FixtureCatalog.Read(ListFixture).Replace("\"14,27\"", "\"1.250\"", StringComparison.Ordinal));

        Assert.Equal(125_000, LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch)[0].Total?.Value);
        Assert.Null(
            LidlPlusTicketParser.ParseList(document.RootElement, Options with { AmountFormat = MoneyFormat.Unstated }, Dutch)[0].Total);
    }

    // a ticket states its own currency: a yen has no decimals and a dinar three, as text and as a number alike
    [Theory]
    [InlineData("JPY", "\"1.234\"", 0)]
    [InlineData("JPY", "1234", 0)]
    [InlineData("EUR", "\"12,34\"", null)]
    [InlineData("EUR", "12.34", null)]
    [InlineData("KWD", "\"1,234\"", 3)]
    [InlineData("KWD", "1.234", 3)]
    public void A_total_is_read_in_the_minor_units_of_the_ticket_s_own_currency(string currency, string total, int? decimals)
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            $$"""{"tickets":[{"id":"t-1","date":"2026-07-18T10:00:00","currency":{"code":"{{currency}}"},"totalAmount":{{total}}}]}""");

        var ticket = Assert.Single(LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch));

        Assert.Equal(new Money(1234, currency, decimals), ticket.Total);
    }

    // the unit price only informs: unreadable, it is left out and the line keeps the total it states
    [Fact]
    public void A_unit_price_that_cannot_be_read_is_left_out_and_the_line_is_kept()
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            """{"itemsLine":[{"name":"Test bread","quantity":1,"originalAmount":"2,49","currentUnitPrice":"2.49"}]}""");

        var item = Assert.Single(LidlPlusTicketParser.ParseItems(document.RootElement, Options));

        Assert.Null(item.UnitPrice);
        Assert.Equal(249, item.Total?.Value);
    }

    // the name still says what was bought: the line stays, its price missing, never a zero and never a dropped line
    [Fact]
    public void A_ticket_line_without_a_readable_amount_is_kept_with_its_price_missing()
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            """{"itemsLine":[{"name":"Test bread","quantity":1,"originalAmount":"2.4.9"},{"name":"Test rolls"},{"name":"Test milk","originalAmount":"1,15"}]}""");

        var items = LidlPlusTicketParser.ParseItems(document.RootElement, Options);

        Assert.Equal(["Test bread", "Test rolls", "Test milk"], items.Select(item => item.Name));
        Assert.Null(items[0].Total);
        Assert.Null(items[1].Total);
        Assert.Equal(115, items[2].Total?.Value);
    }

    [Fact]
    public void A_ticket_on_which_no_line_states_a_price_is_a_shape_change()
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            """{"itemsLine":[{"name":"Test bread","quantity":1},{"name":"Test milk","price":"1,15"}]}""");

        var error = Assert.Throws<ConnectorException>(() => LidlPlusTicketParser.ParseItems(document.RootElement, Options));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    // a sum of the discounts that could be read is a discount nobody stated: the line then says none, and the receipt
    // cannot claim to add up
    [Theory]
    [InlineData("0,50", -60)]
    [InlineData("0.5.0", null)]
    public void A_line_discount_that_cannot_be_read_leaves_the_line_without_one(string second, int? expected)
    {
        using var document = System.Text.Json.JsonDocument.Parse(
            $$"""{"itemsLine":[{"name":"Test milk","originalAmount":"1,15","discounts":[{"amount":"0,10"},{"amount":"{{second}}"}]}]}""");

        var item = Assert.Single(LidlPlusTicketParser.ParseItems(document.RootElement, Options));

        Assert.Equal(115, item.Total?.Value);
        Assert.Equal(expected, (int?)item.Discount?.Amount.Value);
    }

    [Fact]
    public void A_printed_article_without_an_amount_is_kept_with_its_price_missing()
    {
        const string bare =
            """id="purchase_list_line_2" class="article" data-art-id="0009999" data-art-description="Druiven" data-art-quantity="1" data-tax-type="B" """;
        const string priced =
            """id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Halfvolle melk" data-unit-price="1,15" data-tax-type="B" """;
        var printed =
            $"<span {bare}>Druiven</span><span {bare}>   </span>\r\n" +
            $"<span {priced}>Halfvolle melk</span><span {priced}>   </span><span {priced}>1,15</span>";

        var items = LidlPrintedReceipt.Items(printed, Options, "EUR");

        Assert.Equal(["Druiven", "Halfvolle melk"], items.Select(item => item.Name));
        Assert.Null(items[0].Total);
        Assert.Equal("0009999", items[0].ProductId);
        Assert.Equal(115, items[1].Total?.Value);
    }

    [Fact]
    public void A_timestamp_without_an_offset_is_read_in_the_provider_s_own_zone()
    {
        using var document = Fixture.Doc(ListFixture);

        var ticket = LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch)[0];

        // no offset stated: read in the provider's country zone (+02:00 in July), not the agent's
        Assert.Equal(TimeSpan.FromHours(2), ticket.PurchasedAt.Offset);
        Assert.Equal(new DateTimeOffset(2026, 7, 18, 18, 4, 0, TimeSpan.FromHours(2)), ticket.PurchasedAt);
    }

    [Fact]
    public void An_empty_page_is_a_real_answer_and_not_a_shape_change()
    {
        using var document = Fixture.Doc(EmptyPageFixture);

        // an empty page terminates pagination; treating it as a failure would make every complete fetch look broken
        Assert.Empty(LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch));
    }

    [Fact]
    public void The_printed_receipt_is_where_the_lines_are()
    {
        var items = Items();

        Assert.Equal(3, items.Count);
        Assert.Equal(["Bruin brood", "Halfvolle melk", "Bananen"], items.Select(i => i.Name));

        Assert.Equal(129, items[0].Total?.Value);
        Assert.Equal(1m, items[0].Quantity);
        Assert.Equal(129, items[0].UnitPrice?.Value);
        Assert.Null(items[0].Discount);
    }

    // the till printed 1,52 for 0,850 x 1,79 = 1,5215: the total is read, not computed
    [Fact]
    public void A_weighed_article_takes_the_total_the_till_printed()
    {
        var bananas = Assert.Single(Items(), i => i.Name == "Bananen");

        Assert.Equal(0.850m, bananas.Quantity);
        Assert.Equal(179, bananas.UnitPrice?.Value);
        Assert.Equal(152, bananas.Total?.Value);

        Assert.Equal(152, bananas.Total?.Value);
    }

    // constructed: seen receipts happen not to distinguish read from computed totals
    // the printed figure is what was charged, however rounded; a multiplying parser would disagree with the bank statement
    [Fact]
    public void The_line_total_is_the_printed_one_even_when_the_attributes_disagree()
    {
        // 0,500 kg at 3,00 would compute to 1,50. The till printed 1,49.
        const string printed =
            """
            <span id="purchase_list_line_2" class="article" data-art-id="0009999" data-art-description="Druiven" data-art-quantity="0,500" data-unit-price="3,00" data-tax-type="B">Druiven</span><span id="purchase_list_line_2" class="article" data-art-id="0009999" data-art-description="Druiven" data-art-quantity="0,500" data-unit-price="3,00" data-tax-type="B">   </span><span id="purchase_list_line_2" class="article" data-art-id="0009999" data-art-description="Druiven" data-art-quantity="0,500" data-unit-price="3,00" data-tax-type="B">1,49</span>
            """;

        var item = Assert.Single(LidlPrintedReceipt.Items(printed, Options, "EUR"));

        Assert.Equal(149, item.Total?.Value);
        Assert.Equal(0.500m, item.Quantity);
        Assert.Equal(300, item.UnitPrice?.Value);

        Assert.NotEqual(150, item.Total?.Value);
    }

    // the weighed article's two printed rows are two line ids (purchase_list_line_5 and _6) sharing one article id:
    // the article id names the product, never the row
    [Fact]
    public void Each_article_names_its_product_by_its_article_id()
    {
        Assert.Equal(["0001111", "0002222", "0003333"], Items().Select(i => i.ProductId));
    }

    [Fact]
    public void A_weighed_article_states_kg_from_the_weight_its_continuation_line_prints()
    {
        var items = Items();

        var bananas = Assert.Single(items, i => i.Name == "Bananen");
        Assert.Equal(QuantityUnits.Kilogram, bananas.QuantityUnit);
        Assert.Equal(0.850m, bananas.Quantity);

        Assert.All(items.Where(i => i.Name != "Bananen"), i => Assert.Null(i.QuantityUnit));
    }

    // 0,500 kg at 3,00 is 1,50, not the 1,40 printed: the quantity is not provably the weight, so no unit is stated
    [Fact]
    public void A_weighed_article_whose_weight_does_not_give_its_total_states_no_unit()
    {
        const string attributes =
            """id="purchase_list_line_{0}" class="article" data-art-id="0009999" data-art-description="Druiven" data-art-quantity="0,500" data-unit-price="3,00" data-tax-type="B" """;

        var article = string.Format(CultureInfo.InvariantCulture, attributes, 2);
        var continuation = string.Format(CultureInfo.InvariantCulture, attributes, 3);
        var printed =
            $"<span {article}>Druiven</span><span {article}>   </span><span {article}>1,40</span>\r\n" +
            $"<span {continuation}>  </span><span {continuation}>0,500</span><span {continuation}> kg x </span>" +
            $"<span {continuation}>3,00</span>";

        var item = Assert.Single(LidlPrintedReceipt.Items(printed, Options, "EUR"));

        Assert.Equal(140, item.Total?.Value);
        Assert.Equal("0009999", item.ProductId);
        Assert.Null(item.QuantityUnit);
    }

    // a markdown is printed on its own line without attributes: attach it to the article above or the items stop summing
    [Fact]
    public void A_markdown_line_attaches_to_the_article_it_was_printed_under()
    {
        var milk = Assert.Single(Items(), i => i.Name == "Halfvolle melk");

        var discount = milk.Discount;
        Assert.NotNull(discount);

        // Negative, which is what makes summing unconditional.
        Assert.Equal(-20, discount.Amount.Value);
        Assert.Equal("In prijs verlaagd", discount.Label);

        // the line total stays as printed; the discount carries the difference
        Assert.Equal(115, milk.Total?.Value);

        Assert.All(Items().Where(i => i.Name != "Halfvolle melk"), i => Assert.Null(i.Discount));
    }

    [Fact]
    public void The_tender_block_states_the_method_and_the_card_tail()
    {
        using var document = Fixture.Doc(DetailFixture);
        var printed = document.RootElement.GetProperty("htmlPrintedReceipt").GetString();

        var payment = LidlPrintedReceipt.Payment(printed, Options);

        // "Bankpas" is what a Dutch till prints for a debit card, and the
        // mapping every other adapter here uses does not know the word.
        Assert.Equal("card", payment.Method);
        Assert.Equal("4321", payment.CardLast4);
        Assert.Null(payment.IbanTail);
    }

    [Fact]
    public void Items_net_of_discounts_reconcile_against_the_stated_total()
    {
        using var detail = Fixture.Doc(DetailFixture);

        var items = Items();
        var total = detail.RootElement.GetProperty("totalAmount").GetDecimal();

        // 1,29 + 1,15 - 0,20 + 1,52 = 3,76.
        var sum = items.Sum(i => (i.Total?.Value ?? 0) + (i.Discount?.Amount.Value ?? 0));
        Assert.Equal(376, sum);
        Assert.Equal((long)(total * 100), sum);

        var receipt = ReceiptFactory.Build(
            "ses_test", "22000263862026080411111", LidlPlusTicketParser.Merchant("Testdorp"),
            DateTimeOffset.UtcNow, new Connector.Kit.Normalization.Money(sum, "EUR"),
            LidlPrintedReceipt.Payment(
                detail.RootElement.GetProperty("htmlPrintedReceipt").GetString(), Options),
            items);

        Assert.True(receipt.Reconciled);
    }

    // the detail's store is an OBJECT (id "NL0263", name "Delft"); reading it as a string titled receipts with the branch code
    [Fact]
    public void The_store_is_named_rather_than_numbered()
    {
        using var document = Fixture.Doc(DetailFixture);
        var store = document.RootElement.GetProperty("store");

        Assert.Equal("Testdorp", store.GetProperty("name").GetString());
        Assert.Equal("NL0999", store.GetProperty("id").GetString());
    }

    private static IReadOnlyList<Connector.Kit.Normalization.ReceiptItem> Items()
    {
        using var document = Fixture.Doc(DetailFixture);
        var printed = document.RootElement.GetProperty("htmlPrintedReceipt").GetString();

        return LidlPrintedReceipt.Items(printed, Options, "EUR");
    }

    [Fact]
    public void An_unexpected_extra_field_is_tolerated()
    {
        var root = Fixture.Object(ListFixture);
        root["nextCursor"] = "opaque";
        root["tickets"]![0]!.AsObject()["loyaltyCampaignIds"] = new JsonArray(7, 9);

        using var document = Fixture.Reparse(root);

        var tickets = LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch);
        Assert.Equal(1427, tickets[0].Total?.Value);
    }

    [Fact]
    public void A_missing_date_raises_provider_changed()
    {
        var root = Fixture.Object(ListFixture);
        root["tickets"]![0]!.AsObject().Remove("date");

        using var document = Fixture.Reparse(root);

        var error = Assert.Throws<ConnectorException>(
            () => LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("ticket.date", error.Detail, StringComparison.Ordinal);
    }

    // the purchase is still proved by its id and its moment: one ticket's total that cannot be read never ends the history
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void A_ticket_without_a_readable_total_is_kept_without_one(bool stated)
    {
        var root = Fixture.Object(ListFixture);
        if (stated) root["tickets"]![0]!.AsObject()["totalAmount"] = "14,2,7";
        else root["tickets"]![0]!.AsObject().Remove("totalAmount");

        using var document = Fixture.Reparse(root);
        var tickets = LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch);

        Assert.Equal(2, tickets.Count);
        Assert.Null(tickets[0].Total);
        Assert.Equal("EUR", tickets[0].Currency);
        Assert.Equal(845, tickets[1].Total?.Value);
    }

    // every ticket without a total is the schema moving, not a history of unknown totals
    [Fact]
    public void A_page_on_which_no_ticket_states_a_total_is_a_shape_change()
    {
        var root = Fixture.Object(ListFixture);
        foreach (var ticket in root["tickets"]!.AsArray()) ticket!.AsObject()["totalAmount"] = "14,2,7";

        using var document = Fixture.Reparse(root);

        var error = Assert.Throws<ConnectorException>(
            () => LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);

        // the FIELD, never the value: the detail travels to the caller, so an unparseable total must not ride out in the complaint
        Assert.Contains("ticket.total", error.Detail, StringComparison.Ordinal);
        Assert.DoesNotContain("14,2,7", error.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public void An_unrecognisable_envelope_raises_provider_changed()
    {
        using var document = Fixture.Reparse(new JsonObject { ["receiptsMovedTo"] = "somewhere else" });

        var error = Assert.Throws<ConnectorException>(
            () => LidlPlusTicketParser.ParseList(document.RootElement, Options, Dutch));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    // made-up: the till writes "1,15"; a point instead could be a decimal point or a thousands mark, so it is not read at all
    [Fact]
    public void A_unit_price_written_with_a_point_is_missing_rather_than_read_a_hundred_times_too_large()
    {
        const string printed =
            """
            <span id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Halfvolle melk" data-unit-price="1.15" data-tax-type="B" >Halfvolle melk</span><span id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Halfvolle melk" data-unit-price="1.15" data-tax-type="B" >1,15</span>
            """;

        var milk = Assert.Single(LidlPrintedReceipt.Items(printed, Options, "EUR"));

        Assert.Null(milk.UnitPrice);
        Assert.Equal(115, milk.Total?.Value);
    }

    // made-up prices: no recording states one finer than a cent
    [Fact]
    public void A_unit_price_finer_than_a_cent_keeps_every_digit_on_both_kinds_of_ticket()
    {
        const string printed =
            """
            <span id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Kaas" data-unit-price="7,995" data-art-quantity="0,512" >Kaas</span><span id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Kaas" data-unit-price="7,995" data-art-quantity="0,512" >4,09</span>
            """;
        var cheese = Assert.Single(LidlPrintedReceipt.Items(printed, Options, "EUR"));
        Assert.Equal(("7.995", 800L, 0.512m, 409L), (cheese.UnitPriceExact, cheese.UnitPrice!.Value.Value, cheese.Quantity, cheese.Total!.Value.Value));

        using var ticket = System.Text.Json.JsonDocument.Parse(
            """{"itemsLine":[{"name":"Test cheese","quantity":"0,512","originalAmount":"4,09","currentUnitPrice":"7,995"},{"name":"Test bread","quantity":1,"originalAmount":"2,49","currentUnitPrice":"2,49"}]}""");
        var items = LidlPlusTicketParser.ParseItems(ticket.RootElement, Options);
        Assert.Equal(["7.995", null], items.Select(item => item.UnitPriceExact));
        Assert.Equal(0.512m, items[0].Quantity);
        Assert.Equal([409L, 249L], items.Select(item => item.Total!.Value.Value));
    }

    // made-up: no till prints an amount this large, which no long of cents can hold
    [Fact]
    public void A_printed_amount_too_large_to_be_one_leaves_the_line_without_a_price()
    {
        const string printed =
            """
            <span id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Halfvolle melk" data-unit-price="1,15" data-tax-type="B" >Halfvolle melk</span><span id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Halfvolle melk" data-unit-price="1,15" data-tax-type="B" >999.999.999.999.999.999.999,99</span>
            """;

        var milk = Assert.Single(LidlPrintedReceipt.Items(printed, Options, "EUR"));

        Assert.Null(milk.Total);
        Assert.Equal(115, milk.UnitPrice?.Value);
    }

    // made-up: the till writes "0,850"; with a point the weight could be 0.85 or 850, so it is not read at all
    [Fact]
    public void A_quantity_written_with_a_point_is_missing_rather_than_read_a_thousand_times_too_large()
    {
        const string printed =
            """
            <span id="purchase_list_line_2" class="article" data-art-id="0009999" data-art-description="Druiven" data-art-quantity="0.850" data-unit-price="3,00" data-tax-type="B">Druiven</span><span id="purchase_list_line_2" class="article" data-art-id="0009999" data-art-description="Druiven" data-art-quantity="0.850" data-unit-price="3,00" data-tax-type="B">2,55</span>
            """;

        var item = Assert.Single(LidlPrintedReceipt.Items(printed, Options, "EUR"));

        Assert.Null(item.Quantity);
        Assert.Equal(255, item.Total?.Value);
    }

    // a markdown and a coupon can both stand under one article: the second replacing the first leaves the items
    // short of the ticket's total
    [Fact]
    public void Two_discount_lines_under_one_article_both_count()
    {
        const string printed =
            """
            <span id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Halfvolle melk" data-unit-price="1,15" data-tax-type="B" >Halfvolle melk</span><span id="purchase_list_line_3" class="article" data-art-id="0002222" data-art-description="Halfvolle melk" data-unit-price="1,15" data-tax-type="B" >1,15</span>
            <span id="purchase_list_line_4">In prijs verlaagd</span><span id="purchase_list_line_4">   </span><span id="purchase_list_line_4">-0,10</span>
            <span id="purchase_list_line_5">Lidl Plus korting</span><span id="purchase_list_line_5">   </span><span id="purchase_list_line_5">-0,50</span>
            """;

        var milk = Assert.Single(LidlPrintedReceipt.Items(printed, Options, "EUR"));

        Assert.Equal(115, milk.Total?.Value);
        Assert.Equal(-60, milk.Discount?.Amount.Value);
        // the first label names the discount, as on a ticket read from the JSON
        Assert.Equal("In prijs verlaagd", milk.Discount?.Label);
    }

    // headers, separators and the totals block share the markup: taking any line with a number would emit "Totaal" as a purchase
    [Fact]
    public void Only_lines_carrying_an_article_id_become_items()
    {
        var items = Items();

        Assert.DoesNotContain(items, i => i.Name.Contains("Totaal", StringComparison.OrdinalIgnoreCase));
        Assert.DoesNotContain(items, i => i.Name.Contains("Aantal", StringComparison.OrdinalIgnoreCase));
        Assert.DoesNotContain(items, i => i.Name.Contains("OMSCHRIJVING", StringComparison.OrdinalIgnoreCase));
        Assert.DoesNotContain(items, i => i.Name.Contains("Lidl", StringComparison.OrdinalIgnoreCase));

        Assert.DoesNotContain(items, i => i.Name.Contains("verlaagd", StringComparison.OrdinalIgnoreCase));
    }

}
