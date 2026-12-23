using System.Text.Json;
using Connector.Kit.Errors;
using Connector.Kit.Normalization;
using ShopConnector.Adapters.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// a number no decimal can hold is a changed payload, reported as one so the operator hears of it
public sealed class MoneyReaderTests
{
    [Fact]
    public void A_number_beyond_any_amount_is_a_changed_payload()
    {
        using var document = JsonDocument.Parse("""{"price":1e400}""");

        var error = Assert.Throws<ConnectorException>(
            () => MoneyReader.Read(document.RootElement.GetProperty("price"), MoneyUnit.MajorDecimal, MoneyFormat.Machine, "EUR", "price"));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    // a decimal holds it, minor units in a long do not
    [Theory]
    [InlineData("""{"price":100000000000000000000}""", MoneyUnit.MajorDecimal)]
    [InlineData("""{"price":"100000000000000000000.00"}""", MoneyUnit.MajorString)]
    public void An_amount_too_large_for_minor_units_is_a_changed_payload(string json, MoneyUnit unit)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;

        var error = Assert.Throws<ConnectorException>(
            () => MoneyReader.Read(root.GetProperty("price"), unit, MoneyFormat.Machine, "EUR", "price"));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Null(MoneyReader.IfReadable(root, unit, MoneyFormat.Machine, "EUR", "price", "price"));
    }

    [Fact]
    public void An_ordinary_number_is_read_in_its_declared_unit()
    {
        using var document = JsonDocument.Parse("""{"price":12.34}""");

        Assert.Equal(
            new Money(1_234, "EUR"),
            MoneyReader.Read(document.RootElement.GetProperty("price"), MoneyUnit.MajorDecimal, MoneyFormat.Machine, "EUR", "price"));
    }

    // a figure that only informs is left out when it cannot be read with certainty; an amount a receipt adds up still refuses
    [Fact]
    public void An_informative_amount_that_cannot_be_read_is_left_out_while_a_required_one_refuses()
    {
        using var document = JsonDocument.Parse("""{"price":"1,29"}""");
        var root = document.RootElement;

        Assert.Null(MoneyReader.IfReadable(root, MoneyUnit.MajorString, MoneyFormat.Machine, "EUR", "price", "price"));

        var error = Assert.Throws<ConnectorException>(
            () => MoneyReader.Require(root, MoneyUnit.MajorString, MoneyFormat.Machine, "EUR", "price", "price"));
        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    [Fact]
    public void An_informative_amount_that_reads_is_kept()
    {
        using var document = JsonDocument.Parse("""{"price":{"amount":"1.29"}}""");

        Assert.Equal(
            new Money(129, "EUR"),
            MoneyReader.IfReadable(document.RootElement, MoneyUnit.MajorString, MoneyFormat.Machine, "EUR", "price", "price"));
    }

    [Theory]
    [InlineData(MoneyFormat.DecimalComma, 125_000)]
    [InlineData(MoneyFormat.Machine, 125)]
    public void An_amount_sent_as_text_is_read_by_the_format_its_adapter_states(MoneyFormat format, long expected)
    {
        using var document = JsonDocument.Parse("""{"price":"1.250"}""");

        Assert.Equal(
            new Money(expected, "EUR"),
            MoneyReader.Read(document.RootElement.GetProperty("price"), MoneyUnit.MajorString, format, "EUR", "price"));
    }
}
