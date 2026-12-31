using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Admin;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Owed;
using Munni.Api.Push;
using Munni.Api.Sync;
using Munni.Api.Tests.Connectors;
using Npgsql;

namespace Munni.Api.Tests;

/// <summary>Walks every route the api maps, so one that is added later is asked here without anybody naming it.</summary>
public sealed class AccessOnEveryRouteTests : IAsyncLifetime
{
    private const string Person = "every-route";
    private readonly ConnectorApiFactory _factory = new();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public ValueTask InitializeAsync() => _factory.InitializeAsync();

    public ValueTask DisposeAsync() => ((IAsyncDisposable)_factory).DisposeAsync();

    private async Task SaveAsync(params object[] rows)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.AddRange(rows);
        await db.SaveChangesAsync(Ct);
    }

    private static string Filled(RoutePatternPart part) => part switch
    {
        RoutePatternLiteralPart literal => literal.Content,
        RoutePatternSeparatorPart separator => separator.Content,
        RoutePatternParameterPart parameter => parameter.ParameterPolicies.Select(p => p.Content).FirstOrDefault() switch
        {
            "guid" => Guid.Empty.ToString(),
            "int" or "long" => "1",
            _ => "a1",
        },
        _ => throw new InvalidOperationException("a route part this walk does not know"),
    };

    private static string PathOf(RouteEndpoint route) =>
        "/" + string.Join('/', route.RoutePattern.PathSegments.Select(segment => string.Concat(segment.Parts.Select(Filled))));

    /// every route of a person that answered anything but this refusal
    private async Task<(int Asked, List<string> Otherwise)> WalkAsync(string error)
    {
        await using var everything = _factory.WithWebHostBuilder(builder => builder
            .UseSetting("Ocr:BaseUrl", "http://ocr.test/")
            .UseSetting("Logos:SecretKey", "sk_made-up")
            .UseSetting("Logos:PublicToken", "pk_made-up")
            .UseSetting("ImageSearch:BraveKey", "made-up")
            .UseSetting("ReceiptAi:ApiKey", "made-up"));
        using var client = everything.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", Person);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "phone");
        client.DefaultRequestHeaders.Add("X-User-Scope", "admin lab:read");
        // a token from long before
        client.DefaultRequestHeaders.Add("X-User-Issued", DateTimeOffset.UtcNow.AddDays(-1).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture));

        var asked = 0;
        var otherwise = new List<string>();
        foreach (var route in everything.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>())
        {
            if (route.Metadata.GetMetadata<IAllowAnonymous>() is not null) continue;
            foreach (var method in route.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? ["GET"])
            {
                using var request = new HttpRequestMessage(new HttpMethod(method), PathOf(route));
                if (method is "POST" or "PUT" or "PATCH") request.Content = JsonContent.Create(new { });
                using var answer = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, Ct);
                asked++;
                var refused = answer.StatusCode == HttpStatusCode.ServiceUnavailable && answer.Headers.RetryAfter is not null
                    && (await answer.Content.ReadAsStringAsync(Ct)).Contains(error, StringComparison.Ordinal);
                if (!refused) otherwise.Add($"{method} {route.RoutePattern.RawText} -> {(int)answer.StatusCode}");
            }
        }
        return (asked, otherwise);
    }

    [Fact]
    public async Task A_suspended_person_is_refused_on_every_route_that_needs_somebody_signed_in()
    {
        await SaveAsync(new User { Id = Guid.NewGuid(), Sub = Person, SuspendedAt = DateTimeOffset.UtcNow, SuspendedBy = AccessSuspensions.ByMunni });
        var (asked, otherwise) = await WalkAsync(AccessSuspensions.ErrorCode);
        Assert.Empty(otherwise);
        Assert.True(asked > 100, $"only {asked} routes were asked");

        // what needs no sign-in answers as ever
        using var suspended = _factory.ClientFor(Person);
        Assert.Equal(HttpStatusCode.OK, (await suspended.GetAsync("/health", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await suspended.GetAsync("/catalog", Ct)).StatusCode);
        // a machine is nobody's account
        using var machine = _factory.MachineFor("lab-reader", "lab:read");
        Assert.NotEqual(HttpStatusCode.ServiceUnavailable, (await machine.GetAsync("/me", Ct)).StatusCode);
    }

    [Fact]
    public async Task Nobody_is_let_in_anywhere_while_a_restore_is_not_settled()
    {
        const string Generation = "29990101T000000Z-run8-1";
        await SaveAsync(
            new AppSetting { Key = RestoreGenerations.KeyPrefix + Generation, Value = RestoreGenerations.Recover },
            new AppSetting { Key = RestoreGenerations.BeforePrefix + Generation, Value = "munni__before_run8-1" });
        var (asked, otherwise) = await WalkAsync(RestoreGate.ErrorCode);
        Assert.Empty(otherwise);
        Assert.True(asked > 100, $"only {asked} routes were asked");

        // a start of its own: the host the rows were written through met the database before the restore
        await using var restored = _factory.WithWebHostBuilder(_ => { });
        using var anybody = restored.CreateClient();
        anybody.DefaultRequestHeaders.Add("X-User-Sub", Person);
        anybody.DefaultRequestHeaders.Add("X-Munni-Device", "phone");
        Assert.Equal(HttpStatusCode.OK, (await anybody.GetAsync("/health", Ct)).StatusCode);
        // an invitation withdrawn since the backup stands open again: it waits as well
        using var invited = await anybody.PostAsJsonAsync("/invitations/look", new InvitationRequest("t", "a@b.test"), Ct);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, invited.StatusCode);
        Assert.Contains(RestoreGate.ErrorCode, await invited.Content.ReadAsStringAsync(Ct));
        // nobody was noted as seen on the strength of the night's rows
        Assert.False(_factory.Read(db => db.Users.Any() || db.UserDevices.Any()));
    }
}

/// <summary>The sign-in service as far as suspensions go: its people, who of them is suspended, and whether it answers.</summary>
public sealed class SuspensionServiceStub : HttpMessageHandler
{
    private readonly ConcurrentQueue<string> _told = new();

    public ConcurrentDictionary<string, bool> People { get; } = new(StringComparer.Ordinal);

    public bool Away { get; set; }

    /// <summary>What it answers to every question about people instead of an answer.</summary>
    public string? Nonsense { get; set; }

    /// <summary>Runs between the list and what is asked next.</summary>
    public Func<Task>? AfterList { get; set; }

    public IReadOnlyList<string> Told => [.. _told];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (Away) throw new HttpRequestException("connection refused");
        var uri = request.RequestUri!;
        if (uri.AbsolutePath.EndsWith("/oidc/token", StringComparison.Ordinal)) return Json("""{"access_token":"tok","expires_in":3600}""");
        var parts = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (request.Method == HttpMethod.Patch)
        {
            var held = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(cancellationToken)).RootElement.GetProperty("isSuspended").GetBoolean();
            People[parts[2]] = held;
            _told.Enqueue($"{parts[2]} {held}");
            return Json("{}");
        }
        if (Nonsense is not null) return Json(Nonsense);
        if (parts.Length == 3)
        {
            return People.TryGetValue(parts[2], out var one) ? Json(Of(parts[2], one)) : new HttpResponseMessage(HttpStatusCode.NotFound);
        }
        var page = int.Parse(System.Web.HttpUtility.ParseQueryString(uri.Query)["page"]!, CultureInfo.InvariantCulture);
        var listed = Json($"[{string.Join(',', People.OrderBy(p => p.Key, StringComparer.Ordinal).Skip((page - 1) * 100).Take(100).Select(p => Of(p.Key, p.Value)))}]");
        if (AfterList is { } between) await between();
        return listed;
    }

    private static string Of(string sub, bool held) => JsonSerializer.Serialize(new { id = sub, isSuspended = held });

    private static HttpResponseMessage Json(string body) => new(HttpStatusCode.OK) { Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json") };
}

public sealed class SuspensionFactory : AdminApiFactory
{
    // a test decides when each of these runs
    private static readonly Type[] ByHand = [typeof(OwedStepService), typeof(RestoreSettling)];

    public SuspensionServiceStub SignIns { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Logto:M2mAppId", "m2m-app");
        builder.UseSetting("Logto:M2mAppSecret", "m2m-secret");
        builder.UseSetting("Auth:Authority", "https://logto.test/oidc");
        builder.ConfigureServices(services =>
        {
            services.AddHttpClient(LogtoManagement.ClientName).ConfigurePrimaryHttpMessageHandler(() => SignIns);
            foreach (var hosted in services.Where(d => ByHand.Contains(d.ImplementationType)).ToList()) services.Remove(hosted);
        });
    }

    public async Task<T> InDb<T>(Func<AppDbContext, Task<T>> work)
    {
        using var scope = Services.CreateScope();
        return await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    public HttpClient ClientFor(string sub, string? scope = null)
    {
        var client = CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", $"{sub}-phone");
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }
}

public sealed class AccessSuspensionTests : IDisposable
{
    private readonly SuspensionFactory _factory = new();
    private readonly List<string> _log = [];
    private readonly HttpClient _operator;

    public AccessSuspensionTests() => _operator = _factory.ClientFor("operator", "admin");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        _operator.Dispose();
        _factory.Dispose();
    }

    private sealed class Lines(List<string> lines) : ILogger<SuspensionPass>
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Warning;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (IsEnabled(logLevel)) lines.Add(formatter(state, exception));
        }
    }

    private Task<int> OfferAsync() => new OwedStepService(
        _factory.Services.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System, TestOutage.Quiet(), NullLogger<OwedStepService>.Instance).RunOnceAsync(Ct);

    private SuspensionPass Pass() => new(
        _factory.Services.GetRequiredService<IServiceScopeFactory>(), _factory.Services.GetRequiredService<ILogtoManagement>(),
        _factory.Services.GetRequiredService<RestoreGate>(), _factory.Services.GetRequiredService<SpaceEventBroadcaster>(),
        TimeProvider.System, TestOutage.Quiet(), new Lines(_log));

    private async Task<HttpStatusCode> AskAsync(string sub, string path = "/sync/heads", string? scope = null)
    {
        using var client = _factory.ClientFor(sub, scope);
        using var answer = await client.GetAsync(path, Ct);
        return answer.StatusCode;
    }

    private async Task ChangeAsync(string sub, string what)
    {
        using var answer = await _operator.PostAsync($"/admin/users/{sub}/{what}", null, Ct);
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
    }

    [Fact]
    public async Task A_suspension_counts_at_once_for_a_token_from_before_and_reaches_the_sign_in_service_once_when_it_is_up()
    {
        Assert.Equal(HttpStatusCode.OK, await AskAsync("ada"));
        _factory.SignIns.Away = true;

        await ChangeAsync("ada", "suspend");
        await ChangeAsync("ada", "suspend");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync("ada"));
        Assert.Equal(HttpStatusCode.OK, await AskAsync("bo"));
        Assert.Equal(0, await OfferAsync());
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync("ada"));

        _factory.SignIns.Away = false;
        Assert.Equal(1, await OfferAsync());
        Assert.Equal(0, await OfferAsync());
        Assert.Equal(["ada True"], _factory.SignIns.Told);

        await ChangeAsync("ada", "lift");
        Assert.Equal(HttpStatusCode.OK, await AskAsync("ada"));
        await OfferAsync();
        Assert.Equal(["ada True", "ada False"], _factory.SignIns.Told);
    }

    [Fact]
    public async Task What_was_lifted_again_while_the_service_was_away_never_reaches_it_as_a_suspension()
    {
        await AskAsync("ada");
        _factory.SignIns.Away = true;
        await ChangeAsync("ada", "suspend");
        await OfferAsync();
        await ChangeAsync("ada", "lift");
        _factory.SignIns.Away = false;
        await OfferAsync();
        Assert.Equal(["ada False", "ada False"], _factory.SignIns.Told);
        Assert.False(await _factory.InDb(db => db.OwedSteps.AnyAsync(Ct)));
    }

    [Fact]
    public async Task An_operator_is_refused_like_anybody_and_cannot_suspend_themselves()
    {
        Assert.Equal(HttpStatusCode.OK, await AskAsync("second", "/admin/ping", "admin"));
        await ChangeAsync("second", "suspend");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync("second", "/admin/ping", "admin"));

        using var self = await _operator.PostAsync("/admin/users/operator/suspend", null, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, self.StatusCode);
        using var nobody = await _operator.PostAsync("/admin/users/nobody/suspend", null, Ct);
        Assert.Equal(HttpStatusCode.NotFound, nobody.StatusCode);
        Assert.Equal(HttpStatusCode.OK, await AskAsync("operator", "/admin/ping", "admin"));

        using var plain = _factory.ClientFor("plain");
        using var refused = await plain.PostAsync("/admin/users/operator/suspend", null, Ct);
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);

        var listed = (await _operator.GetFromJsonAsync<List<AdminUserDto>>("/admin/users", Ct))!;
        Assert.Equal(["second"], listed.Where(u => u.SuspendedAt is not null).Select(u => u.Sub));
        Assert.Equal(AccessSuspensions.ByMunni, listed.Single(u => u.Sub == "second").SuspendedBy);
    }

    [Fact]
    public async Task A_disconnected_device_of_a_suspended_person_still_hears_that_it_was_disconnected()
    {
        await AskAsync("ada");
        await _factory.InDb(async db =>
        {
            (await db.UserDevices.SingleAsync(d => d.Id == "ada-phone", Ct)).RevokedAt = DateTimeOffset.UtcNow;
            return await db.SaveChangesAsync(Ct);
        });
        await ChangeAsync("ada", "suspend");
        Assert.Equal(HttpStatusCode.Gone, await AskAsync("ada"));
    }

    [Fact]
    public async Task A_device_whose_sign_in_ended_can_ask_whether_the_account_is_suspended_and_a_stranger_learns_nothing()
    {
        await AskAsync("ada");
        async Task<DeviceStanding> Standing(string device)
        {
            using var anybody = _factory.CreateClient();
            using var answer = await anybody.PostAsJsonAsync("/devices/standing", new DeviceStandingRequest("ada", device), Ct);
            return (await answer.Content.ReadFromJsonAsync<DeviceStanding>(Ct))!;
        }
        Assert.Equal(new DeviceStanding(false, false), await Standing("ada-phone"));
        await ChangeAsync("ada", "suspend");
        Assert.Equal(new DeviceStanding(false, true), await Standing("ada-phone"));
        Assert.Equal(new DeviceStanding(false, false), await Standing("somebody-elses"));
        await ChangeAsync("ada", "lift");
        Assert.Equal(new DeviceStanding(false, false), await Standing("ada-phone"));
    }

    [Fact]
    public async Task An_open_stream_ends_and_no_notification_goes_out()
    {
        using var ada = _factory.ClientFor("ada");
        using var stream = await ada.GetStreamAsync("/sync/events", Ct);
        using var reader = new StreamReader(stream);
        Assert.Equal(": connected", await reader.ReadLineAsync(Ct));
        var id = await _factory.InDb(async db =>
        {
            var user = await db.Users.SingleAsync(u => u.Sub == "ada", Ct);
            db.PushSubscriptions.Add(new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = user.Id, Kind = "fcm", Endpoint = "made-up" });
            await db.SaveChangesAsync(Ct);
            return user.Id;
        });
        Task<int> Notify() => _factory.InDb(db => new PushNotifier(db, new NoopPushSender(), NullLogger<PushNotifier>.Instance).NotifyTestAsync(id, null, Ct));
        Assert.Equal(1, await Notify());

        await ChangeAsync("ada", "suspend");

        Assert.Equal("", await reader.ReadToEndAsync(Ct).WaitAsync(TimeSpan.FromSeconds(20), Ct) is { } rest ? rest.Trim() : null);
        Assert.Equal(0, await Notify());
    }

    [Fact]
    public async Task What_was_done_in_the_sign_in_services_own_console_is_followed_both_ways()
    {
        await AskAsync("ada");
        // more people than one page holds
        for (var i = 0; i < 130; i++) _factory.SignIns.People[$"person{i:000}"] = false;
        _factory.SignIns.People["zoe"] = _factory.SignIns.People["ada"] = true;

        Assert.Equal(2, await Pass().RunOnceAsync(Ct));

        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync("ada"));
        // never seen here: the first request of a token from before makes the row, and the row is suspended
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync("zoe"));
        Assert.Equal(0, await Pass().RunOnceAsync(Ct));

        _factory.SignIns.People["zoe"] = _factory.SignIns.People["ada"] = false;
        Assert.Equal(2, await Pass().RunOnceAsync(Ct));
        Assert.Equal(HttpStatusCode.OK, await AskAsync("ada"));
        Assert.Equal(HttpStatusCode.OK, await AskAsync("zoe"));
        // it only listens
        Assert.Empty(_factory.SignIns.Told);
    }

    [Fact]
    public async Task What_munnis_console_put_on_is_lifted_only_there()
    {
        await AskAsync("ada");
        await ChangeAsync("ada", "suspend");
        // the service has not heard of it yet, then has, then somebody lifts it there
        _factory.SignIns.People["ada"] = false;
        Assert.Equal(0, await Pass().RunOnceAsync(Ct));
        await OfferAsync();
        _factory.SignIns.People["ada"] = false;
        Assert.Equal(0, await Pass().RunOnceAsync(Ct));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync("ada"));
    }

    [Fact]
    public async Task A_list_that_is_older_than_what_an_operator_just_did_undoes_nothing()
    {
        await AskAsync("ada");
        _factory.SignIns.People["ada"] = true;
        await Pass().RunOnceAsync(Ct);
        await ChangeAsync("ada", "lift");
        // still owed: the service names her as suspended, and that is old
        Assert.Equal(0, await Pass().RunOnceAsync(Ct));
        Assert.Equal(HttpStatusCode.OK, await AskAsync("ada"));

        // told between the list and the look at her alone
        _factory.SignIns.AfterList = async () =>
        {
            _factory.SignIns.AfterList = null;
            await OfferAsync();
        };
        Assert.Equal(0, await Pass().RunOnceAsync(Ct));
        Assert.Equal(HttpStatusCode.OK, await AskAsync("ada"));
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("{}")]
    [InlineData("nonsense")]
    [InlineData("""[1, {"id":"ada"}, {"id":7,"isSuspended":false}, {"id":"ada","isSuspended":"no"}]""")]
    [InlineData(null)]
    public async Task A_service_that_is_away_or_says_no_answer_changes_nothing(string? nonsense)
    {
        await AskAsync("ada");
        _factory.SignIns.People["ada"] = true;
        await Pass().RunOnceAsync(Ct);
        if (nonsense is null) _factory.SignIns.Away = true;
        else _factory.SignIns.Nonsense = nonsense;

        var pass = Pass();
        Assert.Equal(0, await pass.RunOnceAsync(Ct));
        Assert.Equal(0, await pass.RunOnceAsync(Ct));

        Assert.Equal(HttpStatusCode.ServiceUnavailable, await AskAsync("ada"));
        Assert.Equal(HttpStatusCode.OK, await AskAsync("bo"));
        // said once, not every minute
        Assert.True(_log.Count <= 1, string.Join(" / ", _log));
    }
}
