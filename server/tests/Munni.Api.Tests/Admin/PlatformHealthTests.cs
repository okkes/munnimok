using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Admin;
using Munni.Api.Data;

namespace Munni.Api.Tests.Admin;

/// <summary>answers by host name, as the watched services would</summary>
public sealed class FakeServices : HttpMessageHandler
{
    public Dictionary<string, Func<HttpResponseMessage>> Answers { get; } = [];

    public List<string> Asked { get; } = [];

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        lock (Asked) Asked.Add(request.RequestUri!.ToString());
        return Task.FromResult(Answers[request.RequestUri!.Host]());
    }
}

public class PlatformHealthFactory : ControlApiFactory
{
    public FakeServices Services { get; } = new();

    public string Watch { get; init; } = "";

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting(PlatformHealth.ConfigKey, Watch);
        builder.ConfigureTestServices(services =>
            services.AddHttpClient(PlatformHealth.ClientName).ConfigurePrimaryHttpMessageHandler(() => Services));
    }
}

public class PlatformHealthTests
{
    private static HttpClient ClientOf(ControlApiFactory factory, string? scope = "admin")
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", "the-operator");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }

    /// <summary>every "connector" here has two agents of its own</summary>
    private static string Watching(params (string Key, string? Check)[] services) =>
        JsonSerializer.Serialize(new[]
        {
            new
            {
                env = "dev",
                label = "dev · nas",
                home = false,
                services = services.Select(s => new { key = s.Key, name = s.Key.ToUpperInvariant(), url = $"https://{s.Key}.example", check = s.Check, agents = s.Key == "connector" ? 2 : 0 }),
            },
        });

    private static HttpResponseMessage Says(HttpStatusCode status, string body) => new(status) { Content = new StringContent(body) };

    private static async Task<JsonElement> RowsAsync(PlatformHealthFactory factory)
    {
        var report = await ClientOf(factory).GetFromJsonAsync<JsonElement>("/control/health");
        return Assert.Single(report.GetProperty("environments").EnumerateArray().ToList()).GetProperty("services");
    }

    private static (string State, string? Reason, string? Version) Row(JsonElement rows, string key)
    {
        var row = rows.EnumerateArray().Single(r => r.GetProperty("key").GetString() == key);
        return (row.GetProperty("state").GetString()!, row.GetProperty("reason").GetString(), row.GetProperty("version").GetString());
    }

    [Fact]
    public async Task Only_an_admin_reads_it_and_the_list_is_the_deployments_own()
    {
        await using var factory = new PlatformHealthFactory { Watch = Watching(("web", "http://web-dev/")) };
        factory.Services.Answers["web-dev"] = () => Says(HttpStatusCode.OK, "<!doctype html>");

        Assert.Equal(HttpStatusCode.Forbidden, (await ClientOf(factory, scope: null).GetAsync("/control/health")).StatusCode);
        Assert.Empty(factory.Services.Asked);

        var report = await ClientOf(factory).GetFromJsonAsync<JsonElement>("/control/health?check=http://elsewhere.example/");
        Assert.Equal(["http://web-dev/"], factory.Services.Asked);
        var dev = Assert.Single(report.GetProperty("environments").EnumerateArray().ToList());
        Assert.Equal("dev", dev.GetProperty("env").GetString());
        Assert.Equal("dev · nas", dev.GetProperty("label").GetString());
        // the cockpit links the address a person opens; where the check went is nobody's business
        Assert.Equal("https://web.example", dev.GetProperty("services")[0].GetProperty("url").GetString());
        Assert.DoesNotContain("web-dev", report.GetRawText(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Each_service_says_how_it_is_and_a_silent_one_why()
    {
        await using var factory = new PlatformHealthFactory
        {
            Watch = Watching(
                ("bare", "http://bare/"), ("web", "http://web/"), ("api", "http://api/"), ("connector", "http://connector/"), ("logto", "http://logto/"), ("console", "http://console/"),
                ("admin", "http://admin/"), ("lab", "http://lab/"), ("glitchtip", "http://glitchtip/"), ("pgadmin", "http://pgadmin/"), ("vault", null)),
        };
        factory.Services.Answers["web"] = () => Says(HttpStatusCode.OK, """{"build":4801,"version":"5.42.0"}""");
        factory.Services.Answers["api"] = () => Says(HttpStatusCode.ServiceUnavailable, """{"status":"unready","build":"latest","database":false}""");
        factory.Services.Answers["connector"] = () => Says(HttpStatusCode.OK, """{"status":"ok","version":"4801","database":true,"fleet":false}""");
        // a control plane that was deployed without agents misses none
        factory.Services.Answers["bare"] = () => Says(HttpStatusCode.OK, """{"status":"ok","version":"4801","database":true,"fleet":false}""");
        factory.Services.Answers["logto"] = () => Says(HttpStatusCode.BadGateway, "<html>bad gateway</html>");
        factory.Services.Answers["console"] = () => Says(HttpStatusCode.Found, "");
        factory.Services.Answers["admin"] = () => throw new HttpRequestException(HttpRequestError.SecureConnectionError);
        factory.Services.Answers["lab"] = () => throw new HttpRequestException(HttpRequestError.NameResolutionError);
        factory.Services.Answers["glitchtip"] = () => throw new HttpRequestException(HttpRequestError.ConnectionError);
        factory.Services.Answers["pgadmin"] = () => throw new TaskCanceledException("the limit passed");

        var rows = await RowsAsync(factory);

        Assert.Equal(("up", null, "5.42.0"), Row(rows, "web"));
        Assert.Equal(("down", "database", null), Row(rows, "api"));
        Assert.Equal(("degraded", "agents-offline", "4801"), Row(rows, "connector"));
        Assert.Equal(("up", null, "4801"), Row(rows, "bare"));
        Assert.Equal(("down", "status", null), Row(rows, "logto"));
        Assert.Equal(502, rows.EnumerateArray().Single(r => r.GetProperty("key").GetString() == "logto").GetProperty("status").GetInt32());
        Assert.Equal(("up", null, null), Row(rows, "console"));
        Assert.Equal(("down", "certificate", null), Row(rows, "admin"));
        Assert.Equal(("down", "address", null), Row(rows, "lab"));
        Assert.Equal(("down", "no-answer", null), Row(rows, "glitchtip"));
        Assert.Equal(("down", "timeout", null), Row(rows, "pgadmin"));
        Assert.Equal(("unchecked", null, null), Row(rows, "vault"));
    }

    [Fact]
    public async Task An_answer_that_is_json_but_no_report_of_itself_counts_by_its_status()
    {
        await using var factory = new PlatformHealthFactory { Watch = Watching(("glitchtip", "http://glitchtip/"), ("pgadmin", "http://pgadmin/")) };
        factory.Services.Answers["glitchtip"] = () => Says(HttpStatusCode.OK, "[1]");
        factory.Services.Answers["pgadmin"] = () => Says(HttpStatusCode.OK, """{"version":7,"database":"munni"}""");

        var rows = await RowsAsync(factory);

        Assert.Equal(("up", null, null), Row(rows, "glitchtip"));
        Assert.Equal(("up", null, null), Row(rows, "pgadmin"));
    }

    [Fact]
    public async Task An_environment_the_cockpit_does_not_ride_watches_nothing()
    {
        await using var factory = new PlatformHealthFactory();
        var report = await ClientOf(factory).GetFromJsonAsync<JsonElement>("/control/health");
        Assert.Empty(report.GetProperty("environments").EnumerateArray());
    }

    [Fact]
    public async Task Readiness_needs_no_sign_in_and_says_whether_the_database_answers()
    {
        await using var factory = new ControlApiFactory();
        var ready = await factory.CreateClient().GetAsync("/health/ready");
        Assert.Equal(HttpStatusCode.OK, ready.StatusCode);
        var said = await ready.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(said.GetProperty("database").GetBoolean());
        Assert.Equal("ok", said.GetProperty("status").GetString());
    }

    [Fact]
    public async Task A_database_that_accepts_and_then_says_nothing_is_called_silent_in_time()
    {
        using var silent = new TcpListener(IPAddress.Loopback, 0);
        silent.Start();
        var port = ((IPEndPoint)silent.LocalEndpoint).Port;
        await using var services = new ServiceCollection()
            .AddDbContext<AppDbContext>(o => o.UseNpgsql($"Host=127.0.0.1;Port={port};Username=u;Password=p;Database=d;Timeout=2"))
            .BuildServiceProvider();
        var readiness = new DatabaseReadiness(services.GetRequiredService<IServiceScopeFactory>(), TimeSpan.FromMilliseconds(200));

        Assert.False(await readiness.AnswersAsync(CancellationToken.None));
    }
}
