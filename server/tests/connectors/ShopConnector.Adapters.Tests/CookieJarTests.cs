using Connector.Kit.Errors;
using ShopConnector.Adapters.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// the cookie header is the whole credential for a shop's fetch, so only what a browser would send to that host goes in it
public sealed class CookieJarTests
{
    private const string Host = "www.shop.test";

    private static string Jar(params string[] domains) =>
        "{\"cookies\":[" + string.Join(',', domains.Select((domain, i) =>
            $$"""{"name":"c{{i}}","value":"v{{i}}","domain":"{{domain}}","expires":-1}""")) + "]}";

    [Theory]
    [InlineData("www.shop.test")]
    [InlineData("WWW.SHOP.TEST")]
    [InlineData(".www.shop.test")]
    [InlineData(".shop.test")]
    public void A_cookie_of_the_host_itself_or_of_a_domain_above_it_is_sent(string domain) =>
        Assert.Equal("c0=v0", CookieJar.Header(Jar(domain), Host, "shop"));

    // without a leading dot a cookie belongs to its own host only, as in a browser
    [Theory]
    [InlineData("shop.test")]
    [InlineData("login.shop.test")]
    [InlineData(".login.shop.test")]
    [InlineData("othershop.test")]
    [InlineData(".othershop.test")]
    [InlineData(".notshop.test")]
    [InlineData("shop.test.example")]
    public void A_cookie_a_browser_would_not_send_to_the_host_is_left_out(string domain) =>
        Assert.Null(CookieJar.Header(Jar(domain), Host, "shop"));

    [Fact]
    public void Only_the_host_s_cookies_reach_the_header()
    {
        var cookies = CookieJar.ForHost(Jar("www.shop.test", "othershop.test", ".shop.test", "login.shop.test"), Host, "shop");

        Assert.Equal(["c0", "c2"], cookies.Select(c => c.Key));
    }

    [Theory]
    [InlineData("shop.test")]
    [InlineData(".shop.test")]
    [InlineData("login.shop.test")]
    public void Any_cookie_under_the_shop_s_domain_shows_a_sign_in_left_a_session(string domain) =>
        Assert.Single(CookieJar.Under(Jar(domain), "shop.test", "shop"));

    [Theory]
    [InlineData("othershop.test")]
    [InlineData("shop.test.example")]
    public void A_cookie_of_another_site_is_no_session_of_the_shop(string domain) =>
        Assert.Empty(CookieJar.Under(Jar(domain), "shop.test", "shop"));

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
        var error = Assert.Throws<ConnectorException>(() => CookieJar.Header("{not json", Host, "shop"));

        Assert.Equal(ErrorCode.SessionExpired, error.Code);
        Assert.StartsWith("shop:", error.Detail, StringComparison.Ordinal);
    }
}
