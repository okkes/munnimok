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
            () => MoneyReader.Read(document.RootElement.GetProperty("price"), MoneyUnit.MajorDecimal, "EUR", "price"));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    [Fact]
    public void An_ordinary_number_is_read_in_its_declared_unit()
    {
        using var document = JsonDocument.Parse("""{"price":12.34}""");

        Assert.Equal(
            new Money(1_234, "EUR"),
            MoneyReader.Read(document.RootElement.GetProperty("price"), MoneyUnit.MajorDecimal, "EUR", "price"));
    }
}
