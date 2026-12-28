using System.Net;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Infrastructure;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Tests.Connectors;

namespace Munni.Api.Tests;

// signed in is the default: a route answers someone unknown only when it says so and is named here
public class PublicEndpointsTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    // a new public route is added to this list on purpose, never by leaving its authorization out
    private static readonly string[] Public =
    [
        "GET /health",
        // a yes or no about its own database, asked by the control app when nobody can sign in
        "GET /health/ready",
        "GET /catalog",
        // a device whose sign-in was ended asks whether it was disconnected: a yes or no for two ids nobody else holds
        "POST /devices/standing",
        // an invited person has no sign-in yet: both do something only for the link's own one-time token, and answer a wrong
        // token and an unknown address alike
        "POST /invitations/look",
        "POST /invitations/account",
        // the brand image an <img> tag fetches, nothing of anyone's in it
        "GET /connectors/{provider}/options/{field}/{token}/logo",
        // the API description and its reader's own files: mapped in Development only (the test host runs as Development)
        "GET /openapi/{documentName}.json",
        "GET /scalar/{documentName?}",
        "GET /scalar/favicon.svg",
        "GET /scalar/scalar.aspnetcore.js",
        "GET /scalar/scalar.js",
    ];

    [Fact]
    public async Task Only_the_listed_endpoints_answer_a_caller_who_is_not_signed_in()
    {
        // every optional feature on, so a route mapped only behind a key is enumerated too
        using var everything = factory.WithWebHostBuilder(builder => builder
            .UseSetting("Ocr:BaseUrl", "http://ocr.test/")
            .UseSetting("Logos:SecretKey", "sk_made-up")
            .UseSetting("Logos:PublicToken", "pk_made-up")
            .UseSetting("ImageSearch:BraveKey", "made-up")
            .UseSetting("ReceiptAi:ApiKey", "made-up"));
        var policies = everything.Services.GetRequiredService<IAuthorizationPolicyProvider>();
        var endpoints = everything.Services.GetRequiredService<EndpointDataSource>().Endpoints;

        var open = new List<string>();
        foreach (var endpoint in endpoints)
        {
            if (await AnswersAnyoneAsync(endpoint, policies)) open.Add(Describe(endpoint));
        }

        var described = endpoints.Select(Describe).ToList();
        Assert.Contains("POST /ocr/receipt", described);
        Assert.Contains("GET /logos/search", described);
        Assert.Contains("GET /images/search", described);
        Assert.Contains("POST /receipts/read", described);
        Assert.Contains("GET /receipts/allowance", described);
        Assert.Contains("GET /connectors/sessions", described);
        Assert.Equal(Public.Order(StringComparer.Ordinal), open.Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task A_route_that_names_no_rule_asks_who_is_calling()
    {
        using var anonymous = factory.CreateClient();
        using var unknown = await anonymous.GetAsync("/no-such-route");
        Assert.Equal(HttpStatusCode.Unauthorized, unknown.StatusCode);

        using var signedIn = factory.ClientFor("public-surface-user");
        using var missing = await signedIn.GetAsync("/no-such-route");
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
    }

    // a browser sends its preflight without the token, so the default must not reach it
    [Fact]
    public async Task A_browsers_preflight_to_a_signed_in_route_needs_no_sign_in()
    {
        const string origin = "https://app.made-up.test";
        using var cors = factory.WithWebHostBuilder(builder => builder.UseSetting("Cors:Origins:0", origin));
        using var anonymous = cors.CreateClient();
        using var preflight = new HttpRequestMessage(HttpMethod.Options, "/me/spaces");
        preflight.Headers.Add("Origin", origin);
        preflight.Headers.Add("Access-Control-Request-Method", "GET");
        preflight.Headers.Add("Access-Control-Request-Headers", "authorization,x-munni-device");

        using var answer = await anonymous.SendAsync(preflight);

        Assert.Equal(HttpStatusCode.NoContent, answer.StatusCode);
        Assert.Equal(origin, Assert.Single(answer.Headers.GetValues("Access-Control-Allow-Origin")));
    }

    [Theory]
    [InlineData("/openapi/v1.json")]
    [InlineData("/scalar/v1")]
    public async Task The_api_description_is_absent_outside_development(string path)
    {
        using var production = factory.WithWebHostBuilder(builder => builder.UseEnvironment("Production"));

        using var anonymous = production.CreateClient();
        using var refused = await anonymous.GetAsync(path);
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);

        using var signedIn = SignedIn(production, "description-reader");
        using var absent = await signedIn.GetAsync(path);
        Assert.Equal(HttpStatusCode.NotFound, absent.StatusCode);
    }

    [Theory]
    [InlineData("/openapi/v1.json")]
    [InlineData("/scalar/v1")]
    public async Task Development_serves_the_api_description_to_anyone(string path)
    {
        using var anonymous = factory.CreateClient();
        using var served = await anonymous.GetAsync(path);
        Assert.Equal(HttpStatusCode.OK, served.StatusCode);
    }

    // what the authorization middleware decides: AllowAnonymous wins, else the route's own rules, else the fallback
    private static async Task<bool> AnswersAnyoneAsync(Endpoint endpoint, IAuthorizationPolicyProvider policies)
    {
        if (endpoint.Metadata.GetMetadata<IAllowAnonymous>() is not null) return true;
        var policy = await AuthorizationPolicy.CombineAsync(
                         policies,
                         endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>(),
                         endpoint.Metadata.GetOrderedMetadata<AuthorizationPolicy>())
                     ?? await policies.GetFallbackPolicyAsync();
        return policy is null || !policy.Requirements.OfType<DenyAnonymousAuthorizationRequirement>().Any();
    }

    private static string Describe(Endpoint endpoint)
    {
        var methods = endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? ["*"];
        var route = (endpoint as RouteEndpoint)?.RoutePattern.RawText ?? endpoint.DisplayName ?? "?";
        return $"{string.Join(',', methods)} /{route.TrimStart('/')}";
    }

    private static HttpClient SignedIn(WebApplicationFactory<Program> host, string sub)
    {
        var client = host.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", $"device-{sub}");
        return client;
    }
}
