using System.Text.Json;
using Connector.Kit.Errors;

namespace ShopConnector.Adapters.Support;

// a stored browser session's cookies for one shop's domain, sent through the job's own politeness-limited client:
// the browser's request context would bypass the rate limiter
internal static class CookieJar
{
    public static string? Header(string? storageState, string domainSuffix, string providerId)
    {
        var pairs = Extract(storageState, domainSuffix, providerId);
        return pairs.Count == 0 ? null : string.Join("; ", pairs.Select(p => $"{p.Key}={p.Value}"));
    }

    public static IReadOnlyList<KeyValuePair<string, string>> Extract(string? storageState, string domainSuffix, string providerId)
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
            var cookies = new List<KeyValuePair<string, string>>();

            foreach (var cookie in JsonAccess.Array(document.RootElement, "cookies"))
            {
                var name = JsonAccess.StrOf(cookie, "name");
                var value = JsonAccess.StrOf(cookie, "value");
                var domain = JsonAccess.StrOf(cookie, "domain");
                if (name is null || value is null || domain is null) continue;

                if (!InDomain(domain, domainSuffix)) continue;

                // a negative expiry marks a session cookie, which is what a login issues: not "already expired"
                var expires = JsonAccess.Quantity(cookie, "expires");
                if (expires is > 0 && expires < now) continue;

                cookies.Add(new KeyValuePair<string, string>(name, value));
            }

            return cookies;
        }
    }

    // on a label boundary: "othershop.nl" ends in the same letters as "shop.nl" and is another site
    private static bool InDomain(string domain, string suffix)
    {
        var bare = domain.TrimStart('.');
        return string.Equals(bare, suffix, StringComparison.OrdinalIgnoreCase)
            || bare.EndsWith("." + suffix, StringComparison.OrdinalIgnoreCase);
    }
}
