using System.Text.Json;
using Connector.Kit.Normalization;
using Xunit;

namespace Connector.Kit.Tests;

// agents and the control plane deploy apart: a line must read the same with or without the two fields on either side
public sealed class ReceiptLinesTests
{
    [Theory]
    [InlineData("108234", "108234")]
    [InlineData("  wi123456 ", "wi123456")]
    [InlineData("p-1001", "p-1001")]
    [InlineData("A.b_c:d/e-9", "A.b_c:d/e-9")]
    public void A_product_id_of_the_allowed_characters_is_kept_trimmed(string raw, string expected) =>
        Assert.Equal(expected, ProductIds.Shape(raw));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("12 34")]
    [InlineData("melk?halfvol")]
    [InlineData("kaas#1")]
    [InlineData("crème")]
    public void Anything_else_is_no_product_id_at_all(string? raw) => Assert.Null(ProductIds.Shape(raw));

    [Fact]
    public void A_product_id_longer_than_the_limit_is_dropped_rather_than_cut()
    {
        Assert.Equal(64, ProductIds.Shape(new string('7', ProductIds.MaxLength))?.Length);
        Assert.Null(ProductIds.Shape(new string('7', ProductIds.MaxLength + 1)));
    }

    [Fact]
    public void A_line_that_names_neither_writes_neither_key()
    {
        var json = JsonSerializer.Serialize(Make.Item("Kaas", 600), ConnectorWireJson.Options);

        Assert.DoesNotContain("product_id", json, StringComparison.Ordinal);
        Assert.DoesNotContain("quantity_unit", json, StringComparison.Ordinal);
    }

    [Fact]
    public void A_line_that_names_both_round_trips_under_snake_case_names()
    {
        var line = Make.Item("Bananen", 239) with
        {
            Quantity = 1.2m,
            ProductId = "p-1001",
            QuantityUnit = QuantityUnits.Kilogram,
        };

        var json = JsonSerializer.Serialize(line, ConnectorWireJson.Options);
        var back = JsonSerializer.Deserialize<ReceiptItem>(json, ConnectorWireJson.Options);

        Assert.Contains("\"product_id\":\"p-1001\"", json, StringComparison.Ordinal);
        Assert.Contains("\"quantity_unit\":\"kg\"", json, StringComparison.Ordinal);
        Assert.Equal(line, back);
    }

    // what keeps a newer agent's line readable by an older control plane: a field it does not know is passed over
    [Fact]
    public void A_line_carrying_a_field_this_side_does_not_know_still_reads()
    {
        const string line =
            """{"name":"Kaas","quantity":1,"total":{"value":600,"currency":"EUR"},"product_id":"p-1","shelf_life_days":12}""";

        var back = JsonSerializer.Deserialize<ReceiptItem>(line, ConnectorWireJson.Options);

        Assert.NotNull(back);
        Assert.Equal(600, back.Total?.Value);
        Assert.Equal("p-1", back.ProductId);
        Assert.Null(back.QuantityUnit);
        Assert.False(back.TotalIsDerived);
    }

    // a line kept for its name alone: the price is absent on the wire, never a zero a consumer would add up
    [Fact]
    public void A_line_without_a_price_goes_out_without_a_total_and_reads_back_so()
    {
        var line = Make.Item("Bezorging", 0) with { Total = null };

        var json = JsonSerializer.Serialize(line, ConnectorWireJson.Options);
        var back = JsonSerializer.Deserialize<ReceiptItem>(json, ConnectorWireJson.Options);

        Assert.DoesNotContain("\"total\"", json, StringComparison.Ordinal);
        Assert.Null(back?.Total);
        Assert.Equal(line, back);
    }

    [Fact]
    public void A_worked_out_line_total_says_so_on_the_wire()
    {
        var line = Make.Item("Kaas", 1_200) with { TotalIsDerived = true };

        var json = JsonSerializer.Serialize(line, ConnectorWireJson.Options);

        Assert.Contains("\"total_is_derived\":true", json, StringComparison.Ordinal);
        Assert.True(JsonSerializer.Deserialize<ReceiptItem>(json, ConnectorWireJson.Options)?.TotalIsDerived);
    }

    [Fact]
    public void The_units_are_the_four_a_consumer_draws()
    {
        Assert.Equal(["kg", "g", "l", "ml"], QuantityUnits.All);
    }
}
