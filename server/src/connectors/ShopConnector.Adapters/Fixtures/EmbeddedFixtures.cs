using System.Reflection;

namespace ShopConnector.Adapters.Fixtures;

/// the fixture files one assembly embeds below a resource prefix, named by their path under the Fixtures folder
public sealed class EmbeddedFixtures
{
    private readonly Assembly _owner;

    private readonly Dictionary<string, string> _resources;

    public EmbeddedFixtures(Assembly owner, string prefix)
    {
        ArgumentNullException.ThrowIfNull(owner);
        ArgumentException.ThrowIfNullOrWhiteSpace(prefix);

        _owner = owner;
        _resources = Build(owner, prefix);
        Names = [.. _resources.Keys.Order(StringComparer.Ordinal)];
    }

    public IReadOnlyList<string> Names { get; }

    public bool Has(string name) => _resources.ContainsKey(Key(name));

    public string Read(string name)
    {
        using var stream = Open(name);
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    public Stream Open(string name)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);

        if (!_resources.TryGetValue(Key(name), out var resource))
        {
            throw new FileNotFoundException(
                $"no fixture '{name}'; known fixtures are [{string.Join(", ", Names)}]", name);
        }

        return _owner.GetManifestResourceStream(resource)
               ?? throw new FileNotFoundException($"fixture '{name}' is registered but unreadable", name);
    }

    private static string Key(string name) => name.Replace('\\', '/');

    // MSBuild flattens folders into dots, so the last two segments are file.extension: a fixture file name has exactly one dot
    private static Dictionary<string, string> Build(Assembly owner, string prefix)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);

        foreach (var resource in owner.GetManifestResourceNames())
        {
            if (!resource.StartsWith(prefix, StringComparison.Ordinal)) continue;

            var segments = resource[prefix.Length..].Split('.');
            if (segments.Length < 2) continue;

            var file = $"{segments[^2]}.{segments[^1]}";
            var folders = segments[..^2];
            map[folders.Length == 0 ? file : $"{string.Join('/', folders)}/{file}"] = resource;
        }

        return map;
    }
}
