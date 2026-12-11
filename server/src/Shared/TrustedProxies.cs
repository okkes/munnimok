using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using IPNetwork = System.Net.IPNetwork;

namespace Munni.Network;

// one rule for the API and the control plane (this file is linked into both): a forwarded address is believed only from
// the environment's own reverse proxy, so a caller cannot choose the address it is counted, throttled and looked up by
internal static class TrustedProxies
{
    public const string Section = "TrustedProxies";

    // the container's default gateway: the NAS's reverse proxy runs on the host and reaches a published port through it
    public const string HostGateway = "gateway";

    /// <summary>
    /// First in the pipeline, so the limiter, the logs and every endpoint read the caller's address from the connection.
    /// </summary>
    public static IApplicationBuilder UseTrustedProxies(this IApplicationBuilder app, IConfiguration config, ILogger logger)
    {
        var trusted = Resolve(config.GetSection(Section).Get<string[]>() ?? [], DefaultGateways, Dns.GetHostAddresses);
        Report(trusted, logger);

        var options = ForwardedHeaders(trusted);
        if (options is not null) app.UseForwardedHeaders(options);

        // said once: a proxy that is not the one named shows up here, and every caller then shares its address
        var told = 0;
        return app.Use(async (http, next) =>
        {
            if (http.Request.Headers.ContainsKey(ForwardedHeadersDefaults.XForwardedForHeaderName)
                && !http.Request.Headers.ContainsKey(ForwardedHeadersDefaults.XOriginalForHeaderName)
                && Interlocked.Exchange(ref told, 1) == 0)
            {
                logger.LogWarning("a forwarded address from {Peer} was not believed: the peer is not one of TrustedProxies", http.Connection.RemoteIpAddress);
            }

            await next(http);
        });
    }

    /// <summary>The caller's address as the forwarded-headers step left it; an IPv4 caller on a dual-stack socket reads as IPv4.</summary>
    public static IPAddress? CallerOf(HttpContext http) =>
        http.Connection.RemoteIpAddress is { } address ? Plain(address) : null;

    // one IPv6 subscriber is handed a whole /64: counted per address, it would have 2^64 budgets
    public static string BudgetKeyOf(IPAddress? address)
    {
        if (address is null) return "unknown";
        var plain = Plain(address);
        if (plain.AddressFamily != AddressFamily.InterNetworkV6) return plain.ToString();

        var bytes = plain.GetAddressBytes();
        Array.Clear(bytes, 8, 8);
        return new IPNetwork(new IPAddress(bytes), 64).ToString();
    }

    /// <summary>Addresses and networks the entries name: an address, a network (a.b.c.d/n), a host name, or "gateway".</summary>
    public static TrustedProxyList Resolve(
        IEnumerable<string> entries, Func<IEnumerable<IPAddress>> gateways, Func<string, IPAddress[]> lookUp)
    {
        var trusted = new TrustedProxyList();
        foreach (var entry in entries.Select(e => e.Trim()).Where(e => e.Length > 0))
        {
            if (entry.Contains('/', StringComparison.Ordinal) && IPNetwork.TryParse(entry, out var network))
            {
                trusted.Networks.Add(network);
            }
            else if (IPAddress.TryParse(entry, out var address))
            {
                trusted.Proxies.Add(Plain(address));
            }
            else
            {
                trusted.Add(entry, entry == HostGateway ? gateways() : LookUp(lookUp, entry));
            }
        }

        return trusted;
    }

    // only the address the nearest trusted proxy appended: what a caller wrote in front of it is the caller's own word.
    // null when nothing is trusted: the peer is the caller (an empty list would make the step believe everybody)
    public static ForwardedHeadersOptions? ForwardedHeaders(TrustedProxyList trusted)
    {
        if (!trusted.Any) return null;

        var options = new ForwardedHeadersOptions
        {
            ForwardedHeaders = Microsoft.AspNetCore.HttpOverrides.ForwardedHeaders.XForwardedFor,
            ForwardLimit = 1,
        };
        options.KnownProxies.Clear();
        options.KnownIPNetworks.Clear();
        foreach (var proxy in trusted.Proxies) options.KnownProxies.Add(proxy);
        foreach (var network in trusted.Networks) options.KnownIPNetworks.Add(network);
        return options;
    }

    /// <summary>The default gateway of every interface that has one (on Linux, read from the routing table).</summary>
    public static IEnumerable<IPAddress> DefaultGateways() =>
        NetworkInterface.GetAllNetworkInterfaces()
            .SelectMany(n => n.GetIPProperties().GatewayAddresses)
            .Select(g => g.Address)
            .Where(a => !a.Equals(IPAddress.Any) && !a.Equals(IPAddress.IPv6Any));

    private static IPAddress[] LookUp(Func<string, IPAddress[]> lookUp, string host)
    {
        try
        {
            return lookUp(host);
        }
        catch (SocketException)
        {
            return [];
        }
    }

    private static void Report(TrustedProxyList trusted, ILogger logger)
    {
        foreach (var entry in trusted.Unresolved)
        {
            logger.LogWarning("TrustedProxies names {Entry}, which resolves to no address: it is not trusted", entry);
        }

        if (trusted.Any && logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "forwarded addresses are believed from {Proxies} {Networks}",
                string.Join(", ", trusted.Proxies), string.Join(", ", trusted.Networks));
        }
    }

    internal static IPAddress Plain(IPAddress address) => address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;
}

internal sealed class TrustedProxyList
{
    public List<IPAddress> Proxies { get; } = [];

    public List<IPNetwork> Networks { get; } = [];

    public List<string> Unresolved { get; } = [];

    public bool Any => Proxies.Count + Networks.Count > 0;

    public void Add(string entry, IEnumerable<IPAddress> found)
    {
        var before = Proxies.Count;
        Proxies.AddRange(found.Select(TrustedProxies.Plain));
        if (Proxies.Count == before) Unresolved.Add(entry);
    }
}
