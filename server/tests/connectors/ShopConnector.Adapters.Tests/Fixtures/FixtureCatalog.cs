using ShopConnector.Adapters.Fixtures;

namespace ShopConnector.Adapters.Tests;

// the real shops' recorded pages are embedded here; the stand-in shop's file stays with the adapter, which reads it at run time
internal static class FixtureCatalog
{
    private static readonly EmbeddedFixtures Recorded =
        new(typeof(FixtureCatalog).Assembly, "ShopConnector.Adapters.Tests.Fixtures.");

    public static IReadOnlyList<string> Names { get; } =
        [.. Recorded.Names.Concat(Adapters.Fixtures.FixtureCatalog.Names).Order(StringComparer.Ordinal)];

    public static string Read(string name) =>
        Recorded.Has(name) ? Recorded.Read(name) : Adapters.Fixtures.FixtureCatalog.Read(name);

    public static Stream Open(string name) =>
        Recorded.Has(name) ? Recorded.Open(name) : Adapters.Fixtures.FixtureCatalog.Open(name);
}
