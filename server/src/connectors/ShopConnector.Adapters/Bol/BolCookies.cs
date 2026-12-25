using ShopConnector.Adapters.Support;

namespace ShopConnector.Adapters.Bol;

// matched to the host, not the site: JSESSIONID is set on login.bol.com, the orders page is on www.bol.com
internal static class BolCookies
{
    public static string? Header(string? storageState, string host) =>
        CookieJar.Header(storageState, host, BolAdapter.ProviderId);

    /// <summary>bol double-submits its CSRF token: the value sits in a cookie and is echoed in a header.</summary>
    public static string? Value(string? storageState, string host, string name) =>
        For(storageState, host)
            .Where(pair => string.Equals(pair.Key, name, StringComparison.OrdinalIgnoreCase))
            .Select(pair => pair.Value)
            .FirstOrDefault();

    public static List<KeyValuePair<string, string>> For(string? storageState, string host) =>
        CookieJar.ForHost(storageState, host, BolAdapter.ProviderId);

    /// <summary>Any session-looking cookie under bol.com: decides that a login landed, before host scoping matters.</summary>
    public static bool HasSession(string? storageState, BolOptions options) =>
        CookieJar.Under(storageState, options.CookieDomainSuffix, BolAdapter.ProviderId)
            .Any(cookie => options.SessionCookieNames.Contains(cookie.Name, StringComparer.OrdinalIgnoreCase));
}
