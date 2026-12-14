using System.Globalization;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Munni.Api.Tests;

/// <summary>every test host's client speaks the server's own protocol, as the app does on each request: the sync routes
/// refuse a request that names none, and a test of that refusal takes the header off again</summary>
public abstract class MunniApiFactory : WebApplicationFactory<Program>
{
    protected override void ConfigureClient(HttpClient client)
    {
        base.ConfigureClient(client);
        client.DefaultRequestHeaders.Add(ApiProtocol.Header, ApiProtocol.Version.ToString(CultureInfo.InvariantCulture));
    }
}
