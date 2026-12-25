using Connector.Kit.Adapters;
using Connector.Kit.Errors;
using Connector.Kit.Hosting.Jobs;
using Microsoft.Extensions.Caching.Memory;

namespace Connector.Kit.Hosting.Providers;

/// logos are vendored here, once a month each, so no person's browser fetches from an aggregator's CDN (#414)
public sealed class LookupService : IDisposable
{
    private static readonly TimeSpan LogoFor = TimeSpan.FromDays(30);

    /// the logo route answers anyone, so what it remembers has a ceiling of its own
    private const long LogoCacheBytes = 32L * 1024 * 1024;

    /// an answer of "no logo" weighs as much as a small one: its key and its entry take room too
    private const int SmallestEntryBytes = 512;

    /// no party names a field or an option longer than this
    internal const int LongestName = 128;

    private readonly IProviderRegistry _registry;
    private readonly IHttpClientFactory _httpClients;
    private readonly MemoryCache _logos;

    public LookupService(IProviderRegistry registry, IHttpClientFactory httpClients)
        : this(registry, httpClients, LogoCacheBytes)
    {
    }

    internal LookupService(IProviderRegistry registry, IHttpClientFactory httpClients, long logoCacheBytes)
    {
        _registry = registry;
        _httpClients = httpClients;
        _logos = new MemoryCache(new MemoryCacheOptions { SizeLimit = logoCacheBytes });
    }

    internal int RememberedLogos => _logos.Count;

    public void Dispose() => _logos.Dispose();

    public Task<IReadOnlyList<LookupOption>> OptionsAsync(string provider, string field, LookupQuery query, CancellationToken ct) =>
        Lookup(provider).LookupAsync(Http(), field, query, ct);

    /// <summary>Null when the party has no logo for the option — remembered as such, so its absence costs one fetch a month.</summary>
    public async Task<LookupLogo?> LogoAsync(string provider, string field, string value, CancellationToken ct)
    {
        if (field.Length > LongestName || value.Length > LongestName) return null;
        var key = $"lookup-logo:{provider}:{field}:{value}";
        if (_logos.TryGetValue(key, out LookupLogo? logo)) return logo;
        logo = await Lookup(provider).LookupLogoAsync(Http(), field, value, ct).ConfigureAwait(false);
        var size = Math.Max(logo?.Bytes.Length ?? 0, SmallestEntryBytes);
        _logos.Set(key, logo, new MemoryCacheEntryOptions { AbsoluteExpirationRelativeToNow = LogoFor, Size = size });
        return logo;
    }

    public Task<IReadOnlyList<RemoteConsent>> RemoteConsentsAsync(string provider, CancellationToken ct) =>
        Inventory(provider).ListRemoteAsync(Http(), ct);

    public Task RevokeRemoteAsync(string provider, string consentId, CancellationToken ct) =>
        Inventory(provider).RevokeRemoteAsync(Http(), consentId, ct);

    private HttpClient Http() => _httpClients.CreateClient(InlineJobRunner.HttpClientName);

    private ILookupProvider Lookup(string provider)
    {
        _registry.RequireManifest(provider);
        return _registry.TryGetAdapter(provider, out var adapter) && adapter is ILookupProvider lookup
            ? lookup
            : throw ConnectorException.Unsupported($"{provider} lists no options at connect time");
    }

    private IRemoteInventory Inventory(string provider)
    {
        _registry.RequireManifest(provider);
        return _registry.TryGetAdapter(provider, out var adapter) && adapter is IRemoteInventory inventory
            ? inventory
            : throw ConnectorException.Unsupported($"{provider} keeps no inventory at the party");
    }
}
