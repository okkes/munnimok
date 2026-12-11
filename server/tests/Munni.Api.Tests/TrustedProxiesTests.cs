using System.Net;
using System.Net.Sockets;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Munni.Network;
using Xunit;

namespace Munni.Api.Tests;

// whose forwarded address the API believes: only the environment's own proxy's, named per environment (TrustedProxies)
public class TrustedProxiesTests
{
    private static readonly IPAddress Gateway = IPAddress.Parse("172.30.0.1");
    private static readonly string[] EveryKindResolved = ["10.9.0.1", "172.31.0.9", "172.30.0.1", "10.9.0.2"];

    private static TrustedProxyList Resolve(params string[] entries) =>
        TrustedProxies.Resolve(
            entries,
            () => [Gateway],
            host => host == "family-tls" ? new[] { IPAddress.Parse("172.31.0.9") } : throw new SocketException());

    [Fact]
    public void An_entry_names_an_address_a_network_a_host_or_the_containers_gateway()
    {
        var trusted = Resolve("10.9.0.1", "192.0.2.0/24", "family-tls", TrustedProxies.HostGateway, " ", "::ffff:10.9.0.2");

        Assert.Equal(EveryKindResolved, trusted.Proxies.Select(p => p.ToString()));
        Assert.Equal("192.0.2.0/24", Assert.Single(trusted.Networks).ToString());
        Assert.Empty(trusted.Unresolved);
    }

    [Fact]
    public void A_name_that_resolves_to_nothing_is_trusted_with_nothing_and_said()
    {
        var trusted = TrustedProxies.Resolve(["nowhere.invalid", TrustedProxies.HostGateway], () => [], _ => throw new SocketException());

        Assert.False(trusted.Any);
        Assert.Equal(new[] { "nowhere.invalid", TrustedProxies.HostGateway }, trusted.Unresolved);

        // an empty list is "believe nobody", never the forwarded-headers step's "believe everybody"
        Assert.Null(TrustedProxies.ForwardedHeaders(trusted));
    }

    [Fact]
    public void Only_the_address_the_nearest_trusted_proxy_appended_is_taken()
    {
        var options = TrustedProxies.ForwardedHeaders(Resolve("10.9.0.1", "192.0.2.0/24"))!;

        Assert.Equal(1, options.ForwardLimit);
        Assert.Equal(new[] { IPAddress.Parse("10.9.0.1") }, options.KnownProxies);
        Assert.Equal("192.0.2.0/24", Assert.Single(options.KnownIPNetworks).ToString());
    }

    [Theory]
    [InlineData("198.51.100.7", "198.51.100.7")]
    [InlineData("::ffff:198.51.100.7", "198.51.100.7")]
    [InlineData("2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64")]
    [InlineData("2001:db8:1:2::1", "2001:db8:1:2::/64")]
    public void A_budget_is_kept_per_ipv4_address_and_per_ipv6_64(string address, string key)
    {
        Assert.Equal(key, TrustedProxies.BudgetKeyOf(IPAddress.Parse(address)));
    }

    [Fact]
    public void A_connection_without_an_address_counts_as_one_unknown_caller()
    {
        Assert.Equal("unknown", TrustedProxies.BudgetKeyOf(null));
        Assert.Null(TrustedProxies.CallerOf(new DefaultHttpContext()));
    }
}

/// TestServer leaves the connection's address empty, and the forwarded-headers step believes any header from an unknown
/// peer: a test names the peer the way a socket would, in this header
internal sealed class PeerAddress : IStartupFilter
{
    public const string Header = "X-Test-Peer";

    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
    {
        app.Use((http, after) =>
        {
            if (http.Request.Headers.TryGetValue(Header, out var peer)) http.Connection.RemoteIpAddress = IPAddress.Parse(peer.ToString());
            return after(http);
        });
        next(app);
    };
}
