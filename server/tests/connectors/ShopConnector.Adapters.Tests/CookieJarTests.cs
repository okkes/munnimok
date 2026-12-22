using Connector.Kit.Errors;
using ShopConnector.Adapters.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// the cookie header is the whole credential for a shop's fetch, so only that shop's own domain may contribute to it
public sealed class CookieJarTests
{
    private static string Jar(params string[] domains) =>
        "{\"cookies\":[" + string.Join(',', domains.Select((domain, i) =>
            $$"""{"name":"c{{i}}","value":"v{{i}}","domain":"{{domain}}","expires":-1}""")) + "]}";

    [Theory]
    [InlineData("shop.test")]
    [InlineData(".shop.test")]
    [InlineData("www.shop.test")]
    [InlineData(".api.shop.test")]
    [InlineData("SHOP.TEST")]
    public void The_shop_s_domain_and_its_subdomains_are_sent(string domain) =>
        Assert.Equal("c0=v0", CookieJar.Header(Jar(domain), "shop.test", "shop"));

    [Theory]
    [InlineData("othershop.test")]
    [InlineData(".notshop.test")]
    [InlineData("shop.test.example")]
    public void A_domain_that_only_ends_in_the_same_letters_is_not_the_shop(string domain) =>
        Assert.Null(CookieJar.Header(Jar(domain), "shop.test", "shop"));

    [Fact]
    public void Only_the_shop_s_cookies_reach_the_header()
    {
        var cookies = CookieJar.Extract(Jar("www.shop.test", "othershop.test", ".shop.test"), "shop.test", "shop");

        Assert.Equal(["c0", "c2"], cookies.Select(c => c.Key));
    }

    [Fact]
    public void An_expired_cookie_is_left_out_and_a_session_cookie_kept()
    {
        const string jar = """
            {"cookies":[
              {"name":"old","value":"x","domain":"shop.test","expires":1000},
              {"name":"live","value":"y","domain":"shop.test","expires":-1}
            ]}
            """;

        Assert.Equal("live=y", CookieJar.Header(jar, "shop.test", "shop"));
    }

    [Fact]
    public void An_unreadable_session_asks_for_a_new_sign_in()
    {
        var error = Assert.Throws<ConnectorException>(() => CookieJar.Header("{not json", "shop.test", "shop"));

        Assert.Equal(ErrorCode.SessionExpired, error.Code);
        Assert.StartsWith("shop:", error.Detail, StringComparison.Ordinal);
    }
}
