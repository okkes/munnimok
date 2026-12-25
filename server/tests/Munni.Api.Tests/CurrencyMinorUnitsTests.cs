using System.Text.Json;
using Munni.Currency;

namespace Munni.Api.Tests;

public class CurrencyMinorUnitsTests
{
    // this suite also reaches the table through the connector kit, so the API's own dependency list is what proves its reference
    [Fact]
    public void TheApiCarriesTheSameCurrencyTableAsTheConnectors()
    {
        using var deps = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Munni.Api.deps.json")));
        var target = deps.RootElement.GetProperty("targets")
            .GetProperty(deps.RootElement.GetProperty("runtimeTarget").GetProperty("name").GetString()!);
        var api = target.EnumerateObject().Single(library => library.Name.StartsWith("Munni.Api/", StringComparison.Ordinal));

        Assert.Contains(api.Value.GetProperty("dependencies").EnumerateObject(), dependency => dependency.Name == "Munni.Currency");
        Assert.Equal(0, CurrencyMinorUnits.Of("JPY"));
        Assert.Equal(1234L, CurrencyMinorUnits.ToMinor(1.234m, "KWD"));
    }
}
