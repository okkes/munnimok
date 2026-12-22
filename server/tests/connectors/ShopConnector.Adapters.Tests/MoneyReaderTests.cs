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

    [Fact]
    public void An_ordinary_number_is_read_in_its_declared_unit()
    {
        using var document = JsonDocument.Parse("""{"price":12.34}""");

        Assert.Equal(
            new Money(1_234, "EUR"),
            MoneyReader.Read(document.RootElement.GetProperty("price"), MoneyUnit.MajorDecimal, MoneyFormat.Machine, "EUR", "price"));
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
