using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Owed;
using Munni.Api.Sync;
using Munni.Api.Tests.Admin;
using Npgsql;

namespace Munni.Api.Tests;

/// <summary>#878: what was taken away inside the sign-in service since a backup was made is taken away again once that
/// backup is put back; what was given since is not carried.</summary>
public class RestoreSignInRuleTests
{
    private static readonly DateTimeOffset Night = new(2026, 12, 1, 3, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Restored = new(2026, 12, 4, 9, 0, 0, TimeSpan.Zero);

    internal static SignInState State(Dictionary<string, bool> people, (string, string)[] roles, params InvitationFact[] invitations) =>
        new() { People = people, Roles = roles.ToHashSet(), Invitations = invitations };

    private static SignInState People(params (string Sub, bool Suspended)[] people) => State(people.ToDictionary(p => p.Sub, p => p.Suspended), []);

    private static SignInState Roles(params string[] operators) => State(new() { ["ada"] = false, ["bo"] = false }, [.. operators.Select(o => (o, "admin"))]);

    private static SignInState Invited(params InvitationFact[] invitations) => State(new() { ["ada"] = false }, [], invitations);

    private sealed record Case(SignInState Night, SignInState Before, SignInAction[] Expected);

    private static readonly Dictionary<string, Case> Cases = new()
    {
        ["nothing changed"] = new(Roles("ada"), Roles("ada"), []),
        ["a role taken away"] = new(Roles("ada", "bo"), Roles("ada"), [new TakeRole("bo", "admin")]),
        ["a role given"] = new(Roles("ada"), Roles("ada", "bo"), []),
        ["a sign-in suspended"] = new(People(("ada", false), ("bo", false)), People(("ada", false), ("bo", true)), [new EndSignIn("bo", false)]),
        ["a suspension lifted"] = new(People(("ada", false), ("bo", true)), People(("ada", false), ("bo", false)), []),
        ["suspended both times"] = new(People(("ada", false), ("bo", true)), People(("ada", false), ("bo", true)), []),
        ["a sign-in deleted"] = new(People(("ada", false), ("bo", false)), People(("ada", false)), [new EndSignIn("bo", true)]),
        ["a person added"] = new(People(("ada", false)), People(("ada", false), ("bo", false)), []),
        ["an invitation withdrawn"] = new(Invited(new InvitationFact("i1", "active", Night)), Invited(new InvitationFact("i1", "revoked", Night)), [new EndInvitation("i1", "revoked")]),
        ["an invitation used"] = new(Invited(new InvitationFact("i1", "active", Night)), Invited(new InvitationFact("i1", "consumed", Night)), [new EndInvitation("i1", "consumed")]),
        ["an invitation run out"] = new(Invited(new InvitationFact("i1", "active", Night)), Invited(new InvitationFact("i1", "expired", Night)), []),
        ["an invitation deleted"] = new(Invited(new InvitationFact("i1", "active", Night)), Invited(), [new EndInvitation("i1", "revoked")]),
        ["an open invitation"] = new(Invited(new InvitationFact("i1", "active", Night)), Invited(new InvitationFact("i1", "active", Night)), []),
        ["an invitation made since"] = new(Invited(), Invited(new InvitationFact("i1", "active", Night)), []),
        ["an invitation made after the restore"] = new(Invited(new InvitationFact("i1", "active", Restored.AddHours(1))), Invited(), []),
    };

    // a row goes to the runner by its name: the states themselves are nothing a runner can keep
    public static TheoryData<string> CaseNames => new(Cases.Keys);

    [Theory, MemberData(nameof(CaseNames))]
    public void Only_what_narrows_is_done_again(string what)
    {
        var (night, before, expected) = Cases[what];
        var plan = RestoreSignInRule.Plan(night, before, Restored);
        Assert.True(expected.SequenceEqual(plan.Actions), what);
        Assert.Empty(plan.Unread);
    }

    [Fact]
    public void What_could_not_be_read_is_said_and_touches_nothing()
    {
        var night = State(new() { ["ada"] = false }, [("ada", "admin"), ("bo", "admin")], new InvitationFact("i1", "active", Night));
        var plan = RestoreSignInRule.Plan(night, night with { Roles = null, Invitations = null }, Restored);
        Assert.Empty(plan.Actions);
        Assert.Equal([SignInKinds.Roles, SignInKinds.Invitations], plan.Unread);
        // every role of everybody gone is a table that lost its rows
        Assert.Equal([SignInKinds.Roles], RestoreSignInRule.Plan(night, night with { Roles = new HashSet<(string, string)>() }, Restored).Unread);

        Assert.True(RestoreSignInRule.SaysNothing(night, new SignInState()));
        Assert.True(RestoreSignInRule.SaysNothing(night, night with { People = new Dictionary<string, bool>() }));
        Assert.False(RestoreSignInRule.SaysNothing(night, night));
    }
}

/// <summary>A sign-in service that holds roles, suspensions and invitations, and can be away.</summary>
public sealed class SignInServiceStub : HttpMessageHandler
{
    private readonly ConcurrentQueue<string> _asked = new();

    public bool Away { get; set; }

    public IReadOnlyList<string> Asked => [.. _asked];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (Away) throw new HttpRequestException("connection refused");
        var path = request.RequestUri!.AbsolutePath;
        if (path.EndsWith("/oidc/token", StringComparison.Ordinal)) return Json("""{"access_token":"tok","expires_in":3600}""");
        // "invitee": the account an invitation made, that nobody ever signed in to
        if (request.Method == HttpMethod.Get)
        {
            return Json(path.EndsWith("/invitee", StringComparison.Ordinal) ? """{"id":"invitee","customData":{"munniInvited":true},"lastSignInAt":null}""" : """{"id":"x","customData":{},"lastSignInAt":1790000000000}""");
        }
        _asked.Enqueue($"{request.Method} {path} {(request.Content is null ? "" : await request.Content.ReadAsStringAsync(cancellationToken))}".TrimEnd());
        // what it no longer knows is done too
        return new HttpResponseMessage(path.Contains("/gone/", StringComparison.Ordinal) ? HttpStatusCode.NotFound : HttpStatusCode.NoContent);
    }

    private static HttpResponseMessage Json(string body) => new(HttpStatusCode.OK) { Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json") };
}

public sealed class RestoredSignInFactory : AdminApiFactory
{
    public SignInServiceStub SignIns { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Logto:M2mAppId", "m2m-app");
        builder.UseSetting("Logto:M2mAppSecret", "m2m-secret");
        builder.UseSetting("Auth:Authority", "https://logto.test/oidc");
        builder.ConfigureServices(services =>
        {
            services.AddHttpClient(LogtoManagement.ClientName).ConfigurePrimaryHttpMessageHandler(() => SignIns);
            // a test decides when what is owed is offered
            foreach (var hosted in services.Where(d => d.ImplementationType == typeof(OwedStepService)).ToList()) services.Remove(hosted);
        });
    }
}

public sealed class RestoreSignInStoryTests : IDisposable
{
    private const string Generation = "29990101T000000Z-run6-1";
    private const string BeforeName = "logto__before_run6-1";
    private static readonly DateTimeOffset Night = new(2026, 12, 1, 3, 0, 0, TimeSpan.Zero);

    private readonly RestoredSignInFactory _factory = new();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose() => _factory.Dispose();

    private sealed class Databases(SignInState night, SignInState? before) : ISignInDatabases
    {
        public Task<SignInState> ReadAsync(string database, CancellationToken ct) => Task.FromResult(database switch
        {
            PostgresSignIns.Live => night,
            BeforeName when before is not null => before,
            _ => throw new InvalidOperationException("not there"),
        });
    }

    private static readonly SignInState AsOfNight = RestoreSignInRuleTests.State(
        new() { ["ada"] = false, ["bo"] = false, ["gone"] = false, ["invitee"] = false, ["left"] = false }, [("ada", "admin"), ("bo", "admin"), ("gone", "admin")], new InvitationFact("i1", "active", Night));

    /// Bo is no operator any more and Cas became one, gone was suspended, the invitation withdrawn with the account it had made, left deleted
    private static readonly SignInState Since = RestoreSignInRuleTests.State(
        new() { ["ada"] = false, ["bo"] = false, ["gone"] = true, ["cas"] = false }, [("ada", "admin"), ("cas", "admin")], new InvitationFact("i1", "revoked", Night));

    private async Task<T> InDb<T>(Func<AppDbContext, Task<T>> work)
    {
        using var scope = _factory.Services.CreateScope();
        return await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private Task<int> MarkAsync(string? before = BeforeName) => InDb(async db =>
    {
        db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.KeyPrefix + Generation, Value = RestoreGenerations.Recover });
        if (before is not null) db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.SignInsBeforePrefix + Generation, Value = before });
        // munni's own part went through
        db.AppSettings.Add(new AppSetting
        {
            Key = RestoreGenerations.CarriedPrefix + Generation,
            Value = JsonSerializer.Serialize(new AccessCarried(DateTimeOffset.UtcNow, true, new Dictionary<string, int>(), new Dictionary<string, int>(), [], 0)),
        });
        return await db.SaveChangesAsync(Ct);
    });

    private Task<SignInsCarried?> StartAsync(SignInState? before) => InDb(db =>
        new RestoreSignInCarry(db, new Databases(AsOfNight, before), TimeProvider.System, NullLogger.Instance).RunOnceAsync(Ct));

    private Task<int> OfferAsync() => new OwedStepService(
        _factory.Services.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System, TestOutage.Quiet(), NullLogger<OwedStepService>.Instance).RunOnceAsync(Ct);

    private async Task<HttpStatusCode> OperateAsync(string sub, DateTimeOffset issued)
    {
        using var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", $"{sub}-desk");
        client.DefaultRequestHeaders.Add("X-User-Scope", "admin");
        client.DefaultRequestHeaders.Add("X-User-Issued", issued.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture));
        using var answer = await client.GetAsync("/admin/bank-connections", Ct);
        return answer.StatusCode;
    }

    private Task<string> AccessAsync() => InDb(async db => Assert.Single(await RestoreGenerations.ListAsync(db, Ct)).Access);

    [Fact]
    public async Task What_was_taken_away_is_taken_away_again_once_the_sign_in_service_is_up_and_once()
    {
        await MarkAsync();
        _factory.SignIns.Away = true;
        Assert.Equal(RestoreGenerations.AsOfBackup, await AccessAsync());

        var carried = (await StartAsync(Since))!;
        Assert.Equal((2, 3, 1), (carried.Owed[SignInKinds.Roles], carried.Owed[SignInKinds.People], carried.Owed[SignInKinds.Invitations]));
        Assert.Equal(RestoreGenerations.Carried, await AccessAsync());
        Assert.Equal(0, await OfferAsync());
        // a start in the middle finds the pass done and the steps waiting
        Assert.Null(await StartAsync(Since));
        Assert.Equal(6, await InDb(db => db.OwedSteps.CountAsync(Ct)));

        _factory.SignIns.Away = false;
        Assert.Equal(6, await OfferAsync());
        Assert.Equal(
            [
                "DELETE /api/users/bo/roles/admin", "DELETE /api/users/gone/roles/admin", "DELETE /api/users/invitee",
                """PATCH /api/users/gone/is-suspended {"isSuspended":true}""", """PATCH /api/users/left/is-suspended {"isSuspended":true}""",
                """PUT /api/one-time-tokens/i1/status {"status":"revoked"}""",
            ],
            _factory.SignIns.Asked.Order(StringComparer.Ordinal));

        Assert.Equal(0, await OfferAsync());
        Assert.Null(await StartAsync(Since));
        Assert.Equal(6, _factory.SignIns.Asked.Count);
    }

    private async Task<HttpStatusCode> SyncAsync(string sub)
    {
        using var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", $"{sub}-phone");
        using var answer = await client.GetAsync("/sync/heads", Ct);
        return answer.StatusCode;
    }

    [Fact]
    public async Task Whoever_was_suspended_or_deleted_since_is_refused_here_before_the_sign_in_service_has_heard_of_it()
    {
        Assert.Equal(HttpStatusCode.OK, await SyncAsync("gone"));
        await MarkAsync();
        _factory.SignIns.Away = true;
        await StartAsync(Since);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, await SyncAsync("gone"));
        // no row of theirs is here yet: the token from before makes one, and it is suspended
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await SyncAsync("left"));
        Assert.Equal(HttpStatusCode.OK, await SyncAsync("ada"));

        // an operator gives the access back before the service heard of the suspension: it never does
        using var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", "ada");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "ada-desk");
        client.DefaultRequestHeaders.Add("X-User-Scope", "admin");
        using var lifted = await client.PostAsync("/admin/users/gone/lift", null, Ct);
        Assert.Equal(HttpStatusCode.OK, lifted.StatusCode);
        _factory.SignIns.Away = false;
        await OfferAsync();
        Assert.Equal(HttpStatusCode.OK, await SyncAsync("gone"));
        Assert.Equal(["""PATCH /api/users/gone/is-suspended {"isSuspended":false}"""], _factory.SignIns.Asked.Where(a => a.Contains("/gone/is-suspended", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task An_operator_whose_role_was_taken_away_since_does_not_operate_and_the_others_do()
    {
        var now = DateTimeOffset.UtcNow;
        await MarkAsync();
        Assert.Equal(HttpStatusCode.OK, await OperateAsync("bo", now));
        _factory.SignIns.Away = true;
        await StartAsync(Since);

        // the sign-in service has not heard of it and still hands out the scope
        Assert.Equal(HttpStatusCode.Forbidden, await OperateAsync("bo", now.AddMinutes(1)));
        Assert.Equal(HttpStatusCode.OK, await OperateAsync("ada", now));

        _factory.SignIns.Away = false;
        await OfferAsync();
        Assert.Equal(HttpStatusCode.Forbidden, await OperateAsync("bo", now));
        // made an operator again by hand: a token from after that counts
        Assert.Equal(HttpStatusCode.OK, await OperateAsync("bo", now.AddHours(1)));
    }

    [Fact]
    public async Task A_database_from_before_that_cannot_be_used_leaves_all_as_it_is_and_is_tried_again()
    {
        await MarkAsync();
        Assert.Null(await StartAsync(null));
        Assert.Null(await StartAsync(new SignInState()));
        Assert.False(await InDb(db => db.OwedSteps.AnyAsync(Ct)));
        Assert.Equal(RestoreGenerations.AsOfBackup, await AccessAsync());

        Assert.Equal([SignInKinds.Invitations], (await StartAsync(Since with { Invitations = null }))!.Unread);
        Assert.Equal(RestoreGenerations.AsOfBackup, await AccessAsync());
    }

    [Fact]
    public async Task A_restore_that_left_the_sign_in_service_alone_or_was_made_on_a_new_server_does_nothing()
    {
        await MarkAsync(before: null);
        Assert.Null(await StartAsync(Since));
        Assert.False(await InDb(db => db.OwedSteps.AnyAsync(Ct)));
        Assert.Equal(RestoreGenerations.Carried, await AccessAsync());
    }
}

/// <summary>The sign-in service's own tables, as far as they are read, on a real server.</summary>
public sealed class SignInDatabasesPostgresTests : IAsyncLifetime
{
    private const string Before = "logto__before_run7-1";
    private const string Tables = """
        create table users (tenant_id varchar(64), id varchar(128), is_suspended boolean not null default false);
        create table users_roles (tenant_id varchar(64), user_id varchar(128), role_id varchar(64));
        create table one_time_tokens (tenant_id varchar(64), id varchar(21), status varchar(64), created_at timestamptz not null default now());
        insert into users values ('default', 'ada', false), ('default', 'bo', true), ('admin', 'console', false);
        insert into users_roles values ('default', 'ada', 'r1'), ('admin', 'console', 'r2');
        insert into one_time_tokens values ('default', 'i1', 'revoked');
        """;

    private static readonly string? TestServer = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task RunAsync(string database, params string[] statements)
    {
        await using var connection = new NpgsqlConnection($"{TestServer};Database={database}");
        await connection.OpenAsync(CancellationToken.None);
        foreach (var statement in statements)
        {
            await using var command = new NpgsqlCommand(statement, connection) { CommandTimeout = 180 };
            await command.ExecuteNonQueryAsync(CancellationToken.None);
        }
    }

    public async ValueTask InitializeAsync()
    {
        Assert.SkipWhen(string.IsNullOrEmpty(TestServer), "MUNNI_TEST_POSTGRES names no server");
        await RunAsync("postgres", $"drop database if exists \"{Before}\"", $"create database \"{Before}\"");
        await RunAsync(Before, Tables);
    }

    // no FORCE: it goes only when the reader left no connection to it behind
    public async ValueTask DisposeAsync()
    {
        if (!string.IsNullOrEmpty(TestServer)) await RunAsync("postgres", $"drop database if exists \"{Before}\"");
    }

    [Fact]
    public async Task The_people_sign_in_to_are_read_and_a_part_that_is_shaped_differently_is_not()
    {
        var signIns = new PostgresSignIns($"{TestServer};Database=postgres");
        var state = await signIns.ReadAsync(Before, Ct);
        Assert.Equal([("ada", false), ("bo", true)], state.People!.OrderBy(p => p.Key).Select(p => (p.Key, p.Value)));
        Assert.Equal([("ada", "r1")], state.Roles!);
        Assert.Equal(("i1", "revoked"), (state.Invitations![0].Id, state.Invitations[0].Status));

        await RunAsync(Before, "alter table users_roles drop column role_id", "drop table one_time_tokens");
        var other = await signIns.ReadAsync(Before, Ct);
        Assert.NotNull(other.People);
        Assert.Null(other.Roles);
        Assert.Null(other.Invitations);

        await Assert.ThrowsAsync<InvalidOperationException>(() => signIns.ReadAsync("munni", Ct));
    }
}
