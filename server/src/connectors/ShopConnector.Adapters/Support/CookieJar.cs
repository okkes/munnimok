using System.Text.Json;
using Connector.Kit.Errors;

namespace ShopConnector.Adapters.Support;

internal readonly record struct StoredCookie(string Name, string Value, string Domain);

// a stored browser session's cookies, sent through the job's own politeness-limited client: the browser's request context
// would bypass the rate limiter
internal static class CookieJar
{
    public static string? Header(string? storageState, string host, string providerId)
    {
        var pairs = ForHost(storageState, host, providerId);
        return pairs.Count == 0 ? null : string.Join("; ", pairs.Select(p => $"{p.Key}={p.Value}"));
    }

    // what a browser sends to this host and no more: a fetch that works only because it over-sends hides which cookie
    // carries the session
    public static List<KeyValuePair<string, string>> ForHost(string? storageState, string host, string providerId) =>
        [.. Read(storageState, providerId)
            .Where(cookie => SentTo(host, cookie.Domain))
            .Select(cookie => new KeyValuePair<string, string>(cookie.Name, cookie.Value))];

    // any cookie of the shop's site, whichever host set it: whether a sign-in left a session, before the host matters
    public static List<StoredCookie> Under(string? storageState, string domainSuffix, string providerId) =>
        [.. Read(storageState, providerId).Where(cookie => InDomain(cookie.Domain, domainSuffix))];

    public static List<StoredCookie> Read(string? storageState, string providerId)
    {
        if (string.IsNullOrWhiteSpace(storageState)) return [];

        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(storageState);
        }
        catch (JsonException ex)
        {
            throw new ConnectorException(ErrorCode.SessionExpired, $"{providerId}: stored browser session is unreadable", ex);
        }

        using (document)
        {
            var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            var cookies = new List<StoredCookie>();

            foreach (var cookie in JsonAccess.Array(document.RootElement, "cookies"))
            {
                var name = JsonAccess.StrOf(cookie, "name");
                var value = JsonAccess.StrOf(cookie, "value");
                var domain = JsonAccess.StrOf(cookie, "domain");
                if (name is null || value is null || domain is null) continue;

                // a negative expiry marks a session cookie, which is what a login issues: not "already expired"
                var expires = JsonAccess.Quantity(cookie, "expires");
                if (expires is > 0 && expires < now) continue;

                cookies.Add(new StoredCookie(name, value, domain));
            }

            return cookies;
        }
    }

    // without a leading dot a cookie is its own host's alone; with one it also covers that domain's subdomains
    private static bool SentTo(string host, string domain)
    {
        var bare = domain.TrimStart('.');
        if (string.Equals(host, bare, StringComparison.OrdinalIgnoreCase)) return true;

        return domain.StartsWith('.') && host.EndsWith("." + bare, StringComparison.OrdinalIgnoreCase);
    }

    // on a label boundary: "othershop.nl" ends in the same letters as "shop.nl" and is another site
    private static bool InDomain(string domain, string suffix)
    {
        var bare = domain.TrimStart('.');
        return string.Equals(bare, suffix, StringComparison.OrdinalIgnoreCase)
            || bare.EndsWith("." + suffix, StringComparison.OrdinalIgnoreCase);
    }
}
