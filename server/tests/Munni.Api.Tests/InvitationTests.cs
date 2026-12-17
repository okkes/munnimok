using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Web;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Auth;

namespace Munni.Api.Tests;

/// the part of Logto's Management API an invitation touches, with a memory: its one-time tokens and its accounts
public sealed class InvitingLogto : HttpMessageHandler
{
    private readonly Lock _lock = new();
    private readonly List<JsonObject> _tokens = [];
    private readonly List<JsonObject> _users = [];

    public HttpStatusCode? Answer { get; set; }

    public string Invite(string email, DateTimeOffset? until = null)
    {
        lock (_lock)
        {
            var id = $"ott-{_tokens.Count + 1}";
            _tokens.Add(new JsonObject { ["id"] = id, ["email"] = email, ["token"] = $"secret-{id}", ["status"] = "active", ["expiresAt"] = (until ?? DateTimeOffset.UtcNow.AddDays(2)).ToUnixTimeMilliseconds() });
            return id;
        }
    }

    public JsonObject Person(string id, string email, bool signedIn)
    {
        lock (_lock)
        {
            var person = new JsonObject { ["id"] = id, ["primaryEmail"] = email, ["customData"] = new JsonObject(), ["lastSignInAt"] = signedIn ? 1790000000000 : null };
            _users.Add(person);
            return person;
        }
    }

    public string StatusOf(string id) { lock (_lock) return (string)_tokens.Single(t => (string?)t["id"] == id)["status"]!; }

    public IReadOnlyList<string> People(string email) { lock (_lock) return [.. _users.Where(u => (string?)u["primaryEmail"] == email).Select(u => u.ToJsonString())]; }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
        var path = request.RequestUri!.AbsolutePath;
        var query = HttpUtility.ParseQueryString(request.RequestUri.Query);
        if (path.EndsWith("/oidc/token", StringComparison.Ordinal)) return Json("""{"access_token":"tok","expires_in":3600}""");
        if (Answer is { } forced) return new HttpResponseMessage(forced);
        lock (_lock)
        {
            return (request.Method.Method, path) switch
            {
                ("GET", "/api/sign-in-exp") => Json("""{"socialSignInConnectorTargets":["google","apple"]}"""),
                ("GET", "/api/one-time-tokens") => Json(List(_tokens.Where(t => (string?)t["email"] == query["email"] && (string?)t["status"] == query["status"]))),
                ("GET", "/api/users") => Json(List(_users.Where(u => (string?)u["primaryEmail"] == query["search.primaryEmail"]))),
                ("POST", "/api/users") => Made(JsonNode.Parse(body!)!.AsObject()),
                ("PUT", _) => Closed(path.Split('/')[3], (string)JsonNode.Parse(body!)!["status"]!),
                ("GET", _) when _users.Find(u => path.EndsWith($"/{u["id"]}", StringComparison.Ordinal)) is { } user => Json(user.ToJsonString()),
                ("DELETE", _) when _users.RemoveAll(u => path.EndsWith($"/{u["id"]}", StringComparison.Ordinal)) > 0 => new HttpResponseMessage(HttpStatusCode.NoContent),
                _ => new HttpResponseMessage(HttpStatusCode.NotFound),
            };
        }
    }

    private HttpResponseMessage Made(JsonObject sent)
    {
        sent["id"] = $"usr-{_users.Count + 1}";
        _users.Add(sent);
        return Json(sent.ToJsonString());
    }

    private HttpResponseMessage Closed(string id, string status)
    {
        var token = _tokens.Single(t => (string?)t["id"] == id);
        token["status"] = status;
        return Json(token.ToJsonString());
    }

    private static string List(IEnumerable<JsonObject> rows) => $"[{string.Join(',', rows.Select(r => r.ToJsonString()))}]";

    private static HttpResponseMessage Json(string body) =>
        new(HttpStatusCode.OK) { Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json") };
}

public class InvitationFactory : AdminApiFactory
{
    public InvitingLogto Logto { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Logto:M2mAppId", "m2m-app");
        builder.UseSetting("Logto:M2mAppSecret", "m2m-secret");
        builder.UseSetting("Auth:Authority", "https://logto.test/oidc");
        builder.ConfigureServices(services =>
            services.AddHttpClient(LogtoManagement.ClientName).ConfigurePrimaryHttpMessageHandler(() => Logto));
    }
}

// #779: somebody invited picks Google, Apple or a password at the first try
public class InvitationTests(InvitationFactory factory) : IClassFixture<InvitationFactory>
{
    private InvitingLogto Logto => factory.Logto;

    private Task<HttpResponseMessage> AskAsync(string step, string id, string email) =>
        factory.CreateClient().PostAsJsonAsync($"/invitations/{step}", new { token = $"secret-{id}", email });

    private async Task<(bool Open, string[] Ways)> LookAsync(string id, string email)
    {
        var body = JsonDocument.Parse(await (await AskAsync("look", id, email)).Content.ReadAsStringAsync()).RootElement;
        return (body.GetProperty("open").GetBoolean(), [.. body.GetProperty("ways").EnumerateArray().Select(w => w.GetString()!)]);
    }

    [Fact]
    public async Task An_open_link_says_which_ways_there_are_and_spends_nothing()
    {
        var id = Logto.Invite("look@example.com");

        var (open, ways) = await LookAsync(id, " Look@Example.com ");

        Assert.True(open);
        Assert.Equal(["google", "apple"], ways);
        Assert.Equal("active", Logto.StatusOf(id));
        Assert.Empty(Logto.People("look@example.com"));
    }

    [Fact]
    public async Task A_link_that_is_not_the_persons_or_is_too_old_is_closed_and_makes_no_account()
    {
        var mine = Logto.Invite("mine@example.com");
        var old = Logto.Invite("old@example.com", DateTimeOffset.UtcNow.AddMinutes(-1));

        Assert.False((await LookAsync(mine, "someone-else@example.com")).Open);
        Assert.False((await LookAsync(old, "old@example.com")).Open);
        var refused = await AskAsync("account", old, "old@example.com");
        Assert.Equal(HttpStatusCode.Gone, refused.StatusCode);
        Assert.Contains(InvitationEndpoints.ErrorClosed, await refused.Content.ReadAsStringAsync());
        Assert.Empty(Logto.People("old@example.com"));
    }

    [Fact]
    public async Task Picking_a_provider_makes_one_account_for_the_address_and_leaves_the_link_for_another_try()
    {
        var id = Logto.Invite("new@example.com");

        Assert.Equal(HttpStatusCode.NoContent, (await AskAsync("account", id, "new@example.com")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await AskAsync("account", id, "new@example.com")).StatusCode);

        Assert.Contains(InvitationEndpoints.InvitedMark, Assert.Single(Logto.People("new@example.com")));
        Assert.Equal("active", Logto.StatusOf(id));
    }

    [Fact]
    public async Task Somebody_who_has_a_sign_in_already_keeps_it_and_the_link_ends()
    {
        Logto.Person("known", "known@example.com", signedIn: true);
        var id = Logto.Invite("known@example.com");

        Assert.Equal(HttpStatusCode.NoContent, (await AskAsync("account", id, "known@example.com")).StatusCode);

        Assert.Single(Logto.People("known@example.com"));
        Assert.Equal("consumed", Logto.StatusOf(id));
    }

    [Fact]
    public async Task The_first_sign_in_ends_the_link()
    {
        Logto.Person("sub-first", "first@example.com", signedIn: true);
        var id = Logto.Invite("first@example.com");
        var other = Logto.Invite("other@example.com");

        var person = factory.CreateClient();
        person.DefaultRequestHeaders.Add("X-User-Sub", "sub-first");
        person.DefaultRequestHeaders.Add("X-Munni-Device", "phone");
        Assert.True((await person.GetAsync("/me/devices")).IsSuccessStatusCode);

        var deadline = DateTimeOffset.UtcNow.AddSeconds(10);
        while (Logto.StatusOf(id) == "active" && DateTimeOffset.UtcNow < deadline) await Task.Delay(20);
        Assert.Equal("consumed", Logto.StatusOf(id));
        Assert.Equal("active", Logto.StatusOf(other));
    }

    [Fact]
    public async Task Revoking_an_invitation_takes_away_the_account_nobody_used_and_no_other()
    {
        var unused = Logto.Invite("unused@example.com");
        await AskAsync("account", unused, "unused@example.com");
        Logto.Person("used", "used@example.com", signedIn: true);
        var used = Logto.Invite("used@example.com");
        var admin = factory.CreateClient();
        admin.DefaultRequestHeaders.Add("X-User-Sub", "the-admin");
        admin.DefaultRequestHeaders.Add("X-Munni-Device", "desk");
        admin.DefaultRequestHeaders.Add("X-User-Scope", "admin");

        Assert.Equal(HttpStatusCode.OK, (await admin.DeleteAsync($"/admin/invitations/{unused}")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await admin.DeleteAsync($"/admin/invitations/{used}")).StatusCode);

        Assert.Empty(Logto.People("unused@example.com"));
        Assert.Single(Logto.People("used@example.com"));
        Assert.False((await LookAsync(unused, "unused@example.com")).Open);
    }

    [Theory]
    [InlineData(HttpStatusCode.Forbidden, "logto-refused")]
    [InlineData(HttpStatusCode.InternalServerError, "logto-unavailable")]
    public async Task A_sign_in_service_that_does_not_answer_is_named(HttpStatusCode answer, string error)
    {
        using var away = new InvitationFactory();
        away.Logto.Answer = answer;

        var response = await away.CreateClient().PostAsJsonAsync("/invitations/look", new { token = "t", email = "a@example.com" });

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Contains(error, await response.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.BadRequest, (await away.CreateClient().PostAsJsonAsync("/invitations/look", new { token = "t", email = "nobody" })).StatusCode);
    }
}
