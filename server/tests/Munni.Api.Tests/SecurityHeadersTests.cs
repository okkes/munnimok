using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;

namespace Munni.Api.Tests;

public class SecurityHeadersTests(SyncApiFactory factory) : IClassFixture<SyncApiFactory>
{
    [Fact]
    public async Task Every_answer_of_the_api_carries_the_transport_and_content_headers()
    {
        using var anonymous = factory.CreateClient();
        using var health = await anonymous.GetAsync("/health");
        using var refused = await anonymous.GetAsync("/me/spaces");

        foreach (var answer in new[] { health, refused })
        {
            Assert.Equal(SecurityHeaders.StrictTransport, Assert.Single(answer.Headers.GetValues("Strict-Transport-Security")));
            Assert.Equal("nosniff", Assert.Single(answer.Headers.GetValues("X-Content-Type-Options")));
            Assert.Equal("no-store", answer.Headers.CacheControl?.ToString());
        }
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
    }

    [Fact]
    public async Task A_route_that_names_its_own_cache_keeps_it()
    {
        await using var app = await HostAsync();
        using var client = app.GetTestClient();

        using var cached = await client.GetAsync("/cached");
        using var plain = await client.GetAsync("/plain");

        Assert.Equal("public, max-age=60", cached.Headers.CacheControl?.ToString());
        Assert.Equal("nosniff", Assert.Single(cached.Headers.GetValues("X-Content-Type-Options")));
        Assert.Equal("no-store", plain.Headers.CacheControl?.ToString());
    }

    private static async Task<WebApplication> HostAsync()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        var app = builder.Build();
        app.UseSecurityHeaders();
        app.MapGet("/cached", (HttpContext http) =>
        {
            http.Response.Headers.CacheControl = "public, max-age=60";
            return "logo";
        });
        app.MapGet("/plain", () => "answer");
        await app.StartAsync();
        return app;
    }
}
