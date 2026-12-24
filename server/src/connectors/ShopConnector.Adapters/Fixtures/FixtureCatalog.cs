namespace ShopConnector.Adapters.Fixtures;

// only what a provider reads at run time ships in this assembly: the stand-in shop's receipts. The real shops' recorded
// pages are test data and live in the test project
public static class FixtureCatalog
{
    private static readonly EmbeddedFixtures Own = new(typeof(FixtureCatalog).Assembly, "ShopConnector.Adapters.Fixtures.");

    public static IReadOnlyList<string> Names => Own.Names;

    public static string Read(string name) => Own.Read(name);

    public static Stream Open(string name) => Own.Open(name);
}
