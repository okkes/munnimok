using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using ShopConnector.Adapters.Jumbo;
using ShopConnector.Adapters.Tests.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// GetDigitalReceipt answers with a receipt-printer layout, not line items: itemising means parsing text,
// so recorded fixtures pin the contract and a till template change shows up here
public sealed class JumboReceiptLayoutTests
{
    private static readonly JumboOptions Options = new();

    private static readonly JumboPrintLayoutParser Parser = new();

    private static readonly string[] PrintedItemNames = ["MELK HALFVOL", "BANANEN", "KIPFILET", "STATIEGELD"];

    private static readonly long[] PrintedItemTotals = [188L, 189L, 699L, 30L];

    private static string Layout(string fixture)
    {
        using var document = Fixture.Doc(fixture);
        return JumboStoreReceipts.Layout(document.RootElement, Options, "TX-fixture")
               ?? throw new InvalidOperationException($"fixture '{fixture}' carries no JSON layout");
    }

    [Fact]
    public void The_confirmed_walk_reaches_the_flat_list_of_text_lines()
    {
        Assert.Equal("documents.0.documents.0.printSections", Options.PrintSectionsPath);

        using var document = Fixture.Doc("jumbo/digital-receipt.json");
        var layout = JumboStoreReceipts.Layout(document.RootElement, Options, "TX-fixture");
        Assert.NotNull(layout);

        using var inner = System.Text.Json.JsonDocument.Parse(layout);
        var lines = JumboPrintLayoutParser.Flatten(inner.RootElement, Options);

        // Three header lines, seven in the item block, four in the tail.
        Assert.Equal(14, lines.Count);
        Assert.Contains(lines, l => l.Text.Contains("OMSCHRIJVING", StringComparison.Ordinal));
    }

    [Fact]
    public void A_printed_receipt_yields_its_items_its_total_and_how_it_was_paid()
    {
        var contents = Parser.Parse(Layout("jumbo/digital-receipt.json"), Options, "EUR");

        Assert.Null(contents.Shortfall);
        Assert.Equal(1106, contents.Total?.Value);
        Assert.Equal("card", contents.PaymentMethod);

        Assert.Equal(4, contents.Items.Count);
        Assert.Equal(PrintedItemNames, contents.Items.Select(i => i.Name));

        // Dutch comma decimals are major units (euros) by construction
        Assert.Equal(PrintedItemTotals, contents.Items.Select(i => i.Total?.Value ?? 0));
    }

    // the printed deposit is charged and counts, but it is handed back and is no product
    [Fact]
    public void The_printed_deposit_line_is_a_deposit()
    {
        var contents = Parser.Parse(Layout("jumbo/digital-receipt.json"), Options, "EUR");

        Assert.Equal(ReceiptLineKind.Deposit, Assert.Single(contents.Items, i => i.Name == "STATIEGELD").Kind);
        Assert.Equal(3, contents.Items.Count(i => i.Kind == ReceiptLineKind.Product));
    }

    // "2 X 0,94" restates the line above as count and unit price; as an item it would add 94 cents nobody bought
    [Fact]
    public void A_quantity_line_amends_the_item_above_it_rather_than_adding_one()
    {
        var contents = Parser.Parse(Layout("jumbo/digital-receipt.json"), Options, "EUR");

        var milk = contents.Items[0];
        Assert.Equal("MELK HALFVOL", milk.Name);
        Assert.Equal(2m, milk.Quantity);
        Assert.Equal(94, milk.UnitPrice?.Value);

        Assert.Equal(188, milk.Total?.Value);
    }

    // the layout prints a promoted line at its discounted price, never the promotion's value.
    // an invented discount would be subtracted twice
    [Fact]
    public void A_promotion_flag_becomes_neither_an_item_nor_a_discount()
    {
        var contents = Parser.Parse(Layout("jumbo/digital-receipt.json"), Options, "EUR");

        Assert.DoesNotContain(contents.Items, i => i.Name == Options.PromotionFlag);
        Assert.All(contents.Items, i => Assert.Null(i.Discount));

        var chicken = Assert.Single(contents.Items, i => i.Name == "KIPFILET");
        Assert.Equal(699, chicken.Total?.Value);
    }

    [Fact]
    public void The_items_sum_to_the_printed_total()
    {
        var contents = Parser.Parse(Layout("jumbo/digital-receipt.json"), Options, "EUR");

        Assert.Equal(contents.Total?.Value, contents.Items.Sum(i => i.Total?.Value));
    }

    [Fact]
    public void Rows_after_the_total_are_not_items()
    {
        var contents = Parser.Parse(Layout("jumbo/digital-receipt.json"), Options, "EUR");

        // The VAT block prints two amounts of its own and the payment line
        // repeats the total. All three sit after the terminator.
        Assert.DoesNotContain(contents.Items, i => i.Name.StartsWith("BTW", StringComparison.Ordinal));
        Assert.DoesNotContain(contents.Items, i => i.Name.StartsWith("Betaald", StringComparison.Ordinal));
    }

    [Fact]
    public void A_layout_with_no_items_header_still_states_its_total_and_says_what_was_missing()
    {
        var contents = Parser.Parse(Layout("jumbo/digital-receipt-no-items.json"), Options, "EUR");

        Assert.Equal(1106, contents.Total?.Value);
        Assert.Empty(contents.Items);

        Assert.NotNull(contents.Shortfall);
        Assert.Contains("OMSCHRIJVING", contents.Shortfall, StringComparison.Ordinal);
    }

    [Fact]
    public void A_layout_with_no_total_line_states_no_total()
    {
        var contents = Parser.Parse(Layout("jumbo/digital-receipt-no-total.json"), Options, "EUR");

        Assert.Null(contents.Total);
        Assert.NotNull(contents.Shortfall);
        Assert.Contains("Totaal", contents.Shortfall, StringComparison.Ordinal);
    }

    // the amount match is anchored: only a field that is nothing but a number is money
    [Fact]
    public void A_description_containing_a_number_is_not_read_as_a_price()
    {
        var contents = Parser.Parse(
            Build(
                ["OMSCHRIJVING", "BEDRAG"],
                ["COCA COLA 1,5L", "2,19"],
                ["ALLEEN GELDIG OP 19-07-2026"],
                ["Totaal", "2,19"]),
            Options,
            "EUR");

        var item = Assert.Single(contents.Items);
        Assert.Equal("COCA COLA 1,5L", item.Name);
        Assert.Equal(219, item.Total?.Value);
        Assert.Equal(contents.Total?.Value, contents.Items.Sum(i => i.Total?.Value));
    }

    // a till prints a credit with the sign on the right, and a big shop without a thousands separator; both are money
    [Fact]
    public void A_trailing_minus_is_a_credit_and_a_four_digit_amount_is_still_an_amount()
    {
        var contents = Parser.Parse(
            Build(
                ["OMSCHRIJVING", "BEDRAG"],
                ["GROTE BOODSCHAP", "1234,56"],
                ["STATIEGELD RETOUR", "0,25-"],
                ["Totaal", "1234,31"]),
            Options,
            "EUR");

        Assert.Equal(new long?[] { 123456L, -25L }, contents.Items.Select(i => i.Total?.Value));
        Assert.Equal(123431, contents.Total?.Value);
        Assert.Equal(contents.Total?.Value, contents.Items.Sum(i => i.Total?.Value));
    }

    // made-up layouts: no recording shows an amount the reader cannot read
    [Fact]
    public void An_item_whose_printed_amount_cannot_be_read_is_kept_without_a_price()
    {
        var contents = Parser.Parse(
            Build(
                ["OMSCHRIJVING", "BEDRAG"],
                ["TESTARTIKEL EEN", "1,234.56"],
                ["TESTARTIKEL TWEE", "2,19"],
                ["Totaal", "4,38"]),
            Options,
            "EUR");

        Assert.Equal(["TESTARTIKEL EEN", "TESTARTIKEL TWEE"], contents.Items.Select(i => i.Name));
        Assert.Null(contents.Items[0].Total);
        Assert.Equal(219, contents.Items[1].Total?.Value);
        Assert.Equal(438, contents.Total?.Value);
    }

    [Fact]
    public void A_total_line_whose_amount_cannot_be_read_states_no_total_and_keeps_the_items()
    {
        var contents = Parser.Parse(
            Build(
                ["OMSCHRIJVING", "BEDRAG"],
                ["TESTARTIKEL EEN", "2,19"],
                ["Totaal", "1,234.56"]),
            Options,
            "EUR");

        Assert.Null(contents.Total);
        Assert.Equal(219, Assert.Single(contents.Items).Total?.Value);
    }

    [Fact]
    public void A_quantity_line_whose_unit_price_cannot_be_read_keeps_the_count_and_the_line_total()
    {
        var contents = Parser.Parse(
            Build(
                ["OMSCHRIJVING", "BEDRAG"],
                ["TESTARTIKEL EEN", "1,89"],
                ["2 X 0,945"],
                ["Totaal", "1,89"]),
            Options,
            "EUR");

        var item = Assert.Single(contents.Items);
        Assert.Equal(2m, item.Quantity);
        Assert.Null(item.UnitPrice);
        // finer than a cent, it is no amount, and it is a price
        Assert.Equal("0.945", item.UnitPriceExact);
        Assert.Equal(189, item.Total?.Value);
    }

    private static string Build(params string[][] lines)
    {
        var textObjects = new System.Text.Json.Nodes.JsonArray();

        foreach (var fields in lines)
        {
            var texts = new System.Text.Json.Nodes.JsonArray();
            foreach (var field in fields)
            {
                texts.Add(new System.Text.Json.Nodes.JsonObject { ["text"] = field });
            }

            textObjects.Add(new System.Text.Json.Nodes.JsonObject
            {
                ["textLines"] = new System.Text.Json.Nodes.JsonArray(
                    new System.Text.Json.Nodes.JsonObject { ["texts"] = texts }),
            });
        }

        return new System.Text.Json.Nodes.JsonObject
        {
            ["documents"] = new System.Text.Json.Nodes.JsonArray(
                new System.Text.Json.Nodes.JsonObject
                {
                    ["documents"] = new System.Text.Json.Nodes.JsonArray(
                        new System.Text.Json.Nodes.JsonObject
                        {
                            ["printSections"] = new System.Text.Json.Nodes.JsonArray(
                                new System.Text.Json.Nodes.JsonObject { ["textObjects"] = textObjects }),
                        }),
                }),
        }.ToJsonString();
    }

    [Fact]
    public void A_payload_that_is_not_json_at_all_raises_provider_changed()
    {
        var error = Assert.Throws<ConnectorException>(
            () => Parser.Parse("<html>blocked</html>", Options, "EUR"));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    [Fact]
    public void A_layout_whose_confirmed_walk_leads_nowhere_says_so()
    {
        var contents = Parser.Parse("""{"documents":[]}""", Options, "EUR");

        Assert.Null(contents.Total);
        Assert.Empty(contents.Items);
        Assert.NotNull(contents.Shortfall);
        Assert.Contains(Options.PrintSectionsPath, contents.Shortfall, StringComparison.Ordinal);
    }

    [Fact]
    public void The_fixtures_this_parser_is_pinned_to_are_all_present()
    {
        // the fixtures are part of the contract: one that rots must break the offline suite
        foreach (var name in new[]
                 {
                     "jumbo/digital-receipt.json",
                     "jumbo/digital-receipt-no-items.json",
                     "jumbo/digital-receipt-no-total.json",
                     "jumbo/digital-receipt-image-only.json",
                 })
        {
            Assert.Contains(name, FixtureCatalog.Names);
        }
    }
}
