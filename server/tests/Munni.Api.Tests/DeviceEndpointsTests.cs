using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Auth;
using Munni.Api.Data;
using Xunit;

namespace Munni.Api.Tests;

public class DevicesApiFactory : MunniApiFactory
{
    protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
    {
        builder.UseSetting("Auth:TestMode", "true");
        builder.UseSetting("Db:AutoMigrate", "false");
        builder.ConfigureServices(services =>
        {
            foreach (var d in services
                         .Where(d =>
                             d.ServiceType == typeof(DbContextOptions<AppDbContext>) ||
                             d.ServiceType == typeof(DbContextOptions) ||
                             d.ServiceType == typeof(AppDbContext) ||
                             d.ServiceType.Name.Contains("IDbContextOptionsConfiguration"))
                         .ToList())
            {
                services.Remove(d);
            }
            services.AddDbContext<AppDbContext>(ConfigureDb);
        });
    }

    protected virtual string DatabaseName => "device-tests";

    protected virtual void ConfigureDb(DbContextOptionsBuilder options) => options.UseInMemoryDatabase(DatabaseName);
}

// revoked device -> 410 so the client wipes itself; 403 would read as a lost space membership
public class DeviceEndpointsTests : IClassFixture<DevicesApiFactory>
{
    private readonly DevicesApiFactory _factory;

    public DeviceEndpointsTests(DevicesApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub, string? deviceId = null, string? platform = null)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        if (deviceId is not null) client.DefaultRequestHeaders.Add("X-Munni-Device", deviceId);
        if (platform is not null) client.DefaultRequestHeaders.Add("X-Munni-Platform", platform);
        return client;
    }

    [Fact]
    public async Task Requests_stamp_the_calling_device_and_the_list_shows_it()
    {
        var sub = $"dev_{Guid.NewGuid():N}";
        var phone = ClientFor(sub, "phone-1", "android");
        var devices = await phone.GetFromJsonAsync<List<DeviceDto>>("/me/devices");
        Assert.Contains(devices!, d => d.Id == "phone-1" && d.Platform == "android" && !d.Revoked);
    }

    [Fact]
    public async Task Renaming_persists()
    {
        var sub = $"dev_{Guid.NewGuid():N}";
        var phone = ClientFor(sub, "phone-2", "ios");
        await phone.GetAsync("/me/devices");

        var rename = await phone.PatchAsJsonAsync("/me/devices/phone-2", new RenameDeviceRequest("Okkes' iPhone"));
        Assert.Equal(HttpStatusCode.OK, rename.StatusCode);
        var devices = await phone.GetFromJsonAsync<List<DeviceDto>>("/me/devices");
        Assert.Contains(devices!, d => d.Id == "phone-2" && d.Name == "Okkes' iPhone");
    }

    [Fact]
    public async Task A_request_that_names_no_device_is_refused()
    {
        // every client has a device id (the HLC node id); without one the
        // server could never disconnect it, so the request is refused —
        // 401 with its own reason, distinct from an expired session
        var sub = $"dev_{Guid.NewGuid():N}";
        var refused = await ClientFor(sub).GetAsync("/me/devices");
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        Assert.Contains("device-required", await refused.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.Unauthorized, (await ClientFor(sub, new string('x', 65)).GetAsync("/me/devices")).StatusCode);
        var devices = await ClientFor(sub, "phone-4", "android").GetFromJsonAsync<List<DeviceDto>>("/me/devices");
        Assert.Equal("phone-4", Assert.Single(devices!).Id);
    }

    [Fact]
    public async Task A_revoked_device_gets_410_on_its_next_request_and_others_keep_working()
    {
        var sub = $"dev_{Guid.NewGuid():N}";
        var phone = ClientFor(sub, "phone-3", "android");
        var laptop = ClientFor(sub, "laptop-3", "web");
        await phone.GetAsync("/me/devices");
        await laptop.GetAsync("/me/devices");

        Assert.Equal(HttpStatusCode.OK, (await laptop.PostAsync("/me/devices/phone-3/revoke", null)).StatusCode);

        var refused = await phone.GetAsync("/me/devices");
        Assert.Equal(HttpStatusCode.Gone, refused.StatusCode);
        Assert.Contains("device-revoked", await refused.Content.ReadAsStringAsync());

        var devices = await laptop.GetFromJsonAsync<List<DeviceDto>>("/me/devices");
        Assert.Contains(devices!, d => d.Id == "phone-3" && d.Revoked);
        Assert.Equal(HttpStatusCode.NotFound, (await laptop.PostAsync("/me/devices/ghost/revoke", null)).StatusCode);
    }

    [Fact]
    public async Task At_the_device_cap_the_device_not_seen_longest_gives_way_and_a_new_one_always_syncs()
    {
        using var host = _factory.WithWebHostBuilder(b => b.UseSetting("SyncLimits:DevicesKept", "2"));
        var sub = $"dev_{Guid.NewGuid():N}";
        HttpClient Device(string id)
        {
            var client = host.CreateClient();
            client.DefaultRequestHeaders.Add("X-User-Sub", sub);
            client.DefaultRequestHeaders.Add("X-Munni-Device", id);
            return client;
        }
        await Device("lost-phone").GetAsync("/me/devices");
        Assert.Equal(HttpStatusCode.OK, (await Device("old-phone").PostAsync("/me/devices/lost-phone/revoke", null)).StatusCode);
        await Device("tablet").GetAsync("/me/devices");
        using (var scope = host.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var userId = await db.Users.Where(u => u.Sub == sub).Select(u => u.Id).SingleAsync();
            var old = await db.UserDevices.SingleAsync(d => d.UserId == userId && d.Id == "old-phone");
            old.LastSeenAt = DateTimeOffset.UtcNow.AddDays(-400);
            await db.SaveChangesAsync();
        }

        var arrived = await Device("new-phone").GetAsync("/me/devices");
        Assert.Equal(HttpStatusCode.OK, arrived.StatusCode);
        var devices = await arrived.Content.ReadFromJsonAsync<List<DeviceDto>>();
        Assert.Equal(["lost-phone", "new-phone", "tablet"], devices!.Select(d => d.Id).Order());
        // a disconnected device keeps its row: it still has to learn that it erases itself
        Assert.True(devices!.Single(d => d.Id == "lost-phone").Revoked);

        // the device that gave way is simply new again when it comes back
        Assert.Equal(HttpStatusCode.OK, (await Device("old-phone").GetAsync("/me/devices")).StatusCode);
    }

    private async Task<bool> StandsRevoked(string sub, string deviceId)
    {
        var answer = await _factory.CreateClient().PostAsJsonAsync("/devices/standing", new DeviceStandingRequest(sub, deviceId));
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        return (await answer.Content.ReadFromJsonAsync<DeviceStanding>())!.Revoked;
    }

    [Fact]
    public async Task A_device_whose_sign_in_is_gone_still_learns_that_it_was_disconnected()
    {
        var sub = $"dev_{Guid.NewGuid():N}";
        var other = $"dev_{Guid.NewGuid():N}";
        var laptop = ClientFor(sub, "laptop-8", "web");
        await ClientFor(sub, "phone-8", "ios").GetAsync("/me/devices");
        await laptop.GetAsync("/me/devices");
        await ClientFor(other, "phone-8", "ios").GetAsync("/me/devices");
        Assert.False(await StandsRevoked(sub, "phone-8"));

        await laptop.PostAsync("/me/devices/phone-8/revoke", null);

        Assert.True(await StandsRevoked(sub, "phone-8"));
        // nothing about a device that is connected, another person's device of the same name, or one nobody knows
        Assert.False(await StandsRevoked(sub, "laptop-8"));
        Assert.False(await StandsRevoked(other, "phone-8"));
        Assert.False(await StandsRevoked($"dev_{Guid.NewGuid():N}", "phone-8"));
        Assert.False(await StandsRevoked(sub, "never-seen"));
    }

    [Fact]
    public async Task The_standing_question_takes_two_ids_of_a_sane_length()
    {
        var anonymous = _factory.CreateClient();
        Assert.Equal(HttpStatusCode.BadRequest, (await anonymous.PostAsJsonAsync("/devices/standing", new DeviceStandingRequest("", "phone-9"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await anonymous.PostAsJsonAsync("/devices/standing", new DeviceStandingRequest("someone", new string('x', 65)))).StatusCode);
    }
}

/// the api's own machine app and a stand-in sign-in service, so the background worker's revocations can be watched
public class GrantsApiFactory : DevicesApiFactory
{
    public Admin.FakeLogtoHandler Logto { get; } = new();

    protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Logto:M2mAppId", "m2m-app");
        builder.UseSetting("Logto:M2mAppSecret", "m2m-secret");
        builder.UseSetting("Auth:Authority", "https://logto.test/oidc");
        builder.ConfigureServices(services =>
        {
            services.AddHttpClient(LogtoManagement.ClientName).ConfigurePrimaryHttpMessageHandler(() => Logto);
            // it asks the sign-in service every minute: a stand-in for one is asked by its own test alone
            foreach (var hosted in services.Where(d => d.ImplementationType == typeof(SuspensionPass)).ToList()) services.Remove(hosted);
        });
    }

    public T Read<T>(Func<AppDbContext, T> query)
    {
        using var scope = Services.CreateScope();
        return query(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }
}

/// holds every save that writes a grant until as many wait as were asked for, then lets one through and answers the
/// others as PostgreSQL's key does (23505 inside a DbUpdateException, as production reported it): the in-memory
/// database checks no constraint that way
public sealed class GrantWriteBarrier : Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesInterceptor
{
    private static readonly TimeSpan Longest = TimeSpan.FromSeconds(10);

    private readonly TaskCompletionSource _together = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _oneWritten = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private DbContext? _winner;
    private int _waiting;

    public int Writers { get; set; }

    public override async ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int>> SavingChangesAsync(
        Microsoft.EntityFrameworkCore.Diagnostics.DbContextEventData eventData,
        Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int> result,
        CancellationToken cancellationToken = default)
    {
        var context = eventData.Context!;
        if (Writers == 0 || !context.ChangeTracker.Entries<RevokedGrant>().Any(e => e.State == EntityState.Added)) return result;
        if (Interlocked.Increment(ref _waiting) >= Writers) _together.TrySetResult();
        await _together.Task.WaitAsync(Longest, cancellationToken);
        if (Interlocked.CompareExchange(ref _winner, context, null) is null) return result;
        await _oneWritten.Task.WaitAsync(Longest, cancellationToken);
        throw new DbUpdateException("23505: duplicate key value violates unique constraint \"PK_RevokedGrants\"");
    }

    public override ValueTask<int> SavedChangesAsync(
        Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        if (ReferenceEquals(eventData.Context, _winner)) _oneWritten.TrySetResult();
        return ValueTask.FromResult(result);
    }
}

public class SharedGrantFactory : GrantsApiFactory
{
    public GrantWriteBarrier Barrier { get; } = new();

    protected override string DatabaseName { get; } = $"device-shared-{Guid.NewGuid():N}";

    protected override void ConfigureDb(DbContextOptionsBuilder options) => options.UseInMemoryDatabase(DatabaseName).AddInterceptors(Barrier);
}

/// fails the save that adds a device with the given exception, as PostgreSQL would answer it
public sealed class DeviceSaveFailure : Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesInterceptor
{
    public Func<DbUpdateException>? Next { get; set; }

    public override ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int>> SavingChangesAsync(
        Microsoft.EntityFrameworkCore.Diagnostics.DbContextEventData eventData,
        Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int> result,
        CancellationToken cancellationToken = default)
    {
        if (Next is { } failure && eventData.Context!.ChangeTracker.Entries<UserDevice>().Any(e => e.State == EntityState.Added))
        {
            Next = null;
            throw failure();
        }
        return ValueTask.FromResult(result);
    }
}

public class FailingDeviceSaveFactory : DevicesApiFactory
{
    public DeviceSaveFailure Failure { get; } = new();

    protected override string DatabaseName { get; } = $"device-failing-{Guid.NewGuid():N}";

    protected override void ConfigureDb(DbContextOptionsBuilder options) => options.UseInMemoryDatabase(DatabaseName).AddInterceptors(Failure);
}

// only a duplicate key is the race of parallel first requests; any other failed save is a fault that reports
public class DeviceSaveFailureTests : IClassFixture<FailingDeviceSaveFactory>
{
    private readonly FailingDeviceSaveFactory _factory;

    public DeviceSaveFailureTests(FailingDeviceSaveFactory factory) => _factory = factory;

    private HttpClient NewDevice()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", $"dev_{Guid.NewGuid():N}");
        client.DefaultRequestHeaders.Add("X-Munni-Device", "phone-race");
        return client;
    }

    private static DbUpdateException Postgres(string sqlState) =>
        new("An error occurred while saving the entity changes.", new Npgsql.PostgresException("save refused", "ERROR", "ERROR", sqlState));

    [Fact]
    public async Task A_duplicate_key_on_the_first_device_insert_is_the_handled_race()
    {
        var client = NewDevice();
        _factory.Failure.Next = () => Postgres(Npgsql.PostgresErrorCodes.UniqueViolation);

        using var answer = await client.GetAsync("/me/devices");

        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
    }

    [Fact]
    public async Task Any_other_failure_of_the_device_insert_is_not_swallowed()
    {
        var client = NewDevice();
        _factory.Failure.Next = () => Postgres(Npgsql.PostgresErrorCodes.DeadlockDetected);

        using var answer = await client.GetAsync("/me/devices");

        Assert.Equal(HttpStatusCode.InternalServerError, answer.StatusCode);
    }
}

public class RequiredGrantFactory : DevicesApiFactory
{
    // the moment the claim was first seen is stored: this host must not find another fixture's
    protected override string DatabaseName { get; } = $"device-required-{Guid.NewGuid():N}";

    protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting(DeviceGrants.ModeKey, "required");
    }
}

// a device is disconnected by its sign-in (the token's grant), not by the name it sends
public class DeviceGrantTests : IClassFixture<GrantsApiFactory>, IClassFixture<RequiredGrantFactory>
{
    private readonly GrantsApiFactory _factory;
    private readonly RequiredGrantFactory _required;

    public DeviceGrantTests(GrantsApiFactory factory, RequiredGrantFactory required)
    {
        _factory = factory;
        _required = required;
    }

    private static HttpClient Signed(WebApplicationFactory<Program> factory, string sub, string device, string? grant, string? session = null)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", device);
        if (grant is not null) client.DefaultRequestHeaders.Add("X-User-Grant", grant);
        if (session is not null) client.DefaultRequestHeaders.Add("X-User-Session", session);
        return client;
    }

    private static string Id(string prefix) => $"{prefix}-{Guid.NewGuid():N}";

    private static async Task Until(Func<bool> condition)
    {
        for (var i = 0; i < 200 && !condition(); i++) await Task.Delay(25);
        Assert.True(condition());
    }

    [Fact]
    public async Task A_device_remembers_the_grant_it_calls_with_and_a_new_sign_in_replaces_it()
    {
        var sub = Id("grant");
        Assert.Equal(HttpStatusCode.OK, (await Signed(_factory, sub, "ipad-1", "g-old", "s-old").GetAsync("/me/devices")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Signed(_factory, sub, "ipad-1", "g-new", "s-new").GetAsync("/me/devices")).StatusCode);

        var row = _factory.Read(db => db.UserDevices.Single(d => d.Id == "ipad-1" && db.Users.Any(u => u.Id == d.UserId && u.Sub == sub)));
        Assert.Equal(("g-new", "s-new"), (row.GrantId, row.SessionUid));
    }

    [Fact]
    public async Task A_disconnected_devices_sign_in_is_refused_whatever_device_it_names_and_the_others_keep_working()
    {
        var sub = Id("grant");
        var (ipadGrant, ipadSession) = (Id("g"), Id("s"));
        var ipad = Signed(_factory, sub, "ipad-2", ipadGrant, ipadSession);
        var phone = Signed(_factory, sub, "phone-2", Id("g"), Id("s"));
        await ipad.GetAsync("/me/devices");
        await phone.GetAsync("/me/devices");

        Assert.Equal(HttpStatusCode.OK, (await phone.PostAsync("/me/devices/ipad-2/revoke", null)).StatusCode);

        foreach (var name in new[] { "ipad-2", "renamed-ipad", "a-brand-new-name" })
        {
            var refused = await Signed(_factory, sub, name, ipadGrant, ipadSession).GetAsync("/me/devices");
            Assert.Equal(HttpStatusCode.Gone, refused.StatusCode);
            Assert.Contains("device-revoked", await refused.Content.ReadAsStringAsync());
        }
        Assert.Equal(HttpStatusCode.OK, (await phone.GetAsync("/me/devices")).StatusCode);
        // the impostor names never became devices of the person
        Assert.False(_factory.Read(db => db.UserDevices.Any(d => d.Id == "a-brand-new-name")));

        // the worker ends the session with its grants, then the grant, at the sign-in service
        await Until(() => _factory.Read(db => db.RevokedGrants.Single(r => r.GrantId == ipadGrant).EndedAt) is not null);
        var deletes = _factory.Logto.Requests.Where(r => r.Method == HttpMethod.Delete && r.Path.Contains(sub, StringComparison.Ordinal)).ToList();
        Assert.Contains(deletes, r => r.Path.EndsWith($"/sessions/{ipadSession}", StringComparison.Ordinal) && r.Query == "?revokeGrantsTarget=all");
        Assert.Contains(deletes, r => r.Path.EndsWith($"/grants/{ipadGrant}", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_stale_row_of_the_callers_own_browser_is_disconnected_without_ending_the_callers_sign_in()
    {
        var sub = Id("grant");
        var grant = Id("g");
        await Signed(_factory, sub, "old-id", grant).GetAsync("/me/devices");
        var current = Signed(_factory, sub, "new-id", grant);
        await current.GetAsync("/me/devices");

        Assert.Equal(HttpStatusCode.OK, (await current.PostAsync("/me/devices/old-id/revoke", null)).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await current.GetAsync("/me/devices")).StatusCode);
        Assert.False(_factory.Read(db => db.RevokedGrants.Any(r => r.GrantId == grant)));
    }

    [Fact]
    public async Task A_device_disconnected_before_its_grant_was_known_is_refused_by_its_name_only()
    {
        var sub = Id("grant");
        var phone = Signed(_factory, sub, "phone-5", Id("g"));
        await Signed(_factory, sub, "old-tablet", null).GetAsync("/me/devices");
        await phone.GetAsync("/me/devices");

        Assert.Equal(HttpStatusCode.OK, (await phone.PostAsync("/me/devices/old-tablet/revoke", null)).StatusCode);

        Assert.Equal(HttpStatusCode.Gone, (await Signed(_factory, sub, "old-tablet", null).GetAsync("/me/devices")).StatusCode);
        var userId = _factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        Assert.False(_factory.Read(db => db.RevokedGrants.Any(r => r.UserId == userId)));
    }

    [Fact]
    public async Task Without_the_required_setting_a_persons_token_without_a_grant_still_works()
    {
        Assert.Equal(HttpStatusCode.OK, (await Signed(_factory, Id("grant"), "laptop-6", null).GetAsync("/me/devices")).StatusCode);
    }

    private static HttpClient Issued(HttpClient client, DateTimeOffset at)
    {
        client.DefaultRequestHeaders.Add("X-User-Issued", at.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture));
        return client;
    }

    [Fact]
    public async Task Required_grants_are_demanded_from_the_first_token_seen_to_carry_one_and_older_tokens_stay_good_until_they_expire()
    {
        var sub = Id("grant");
        var seen = DateTimeOffset.UtcNow;

        // the api reached the environment before the Bootstrap: no token has the claim yet and nobody is refused
        Assert.Equal(HttpStatusCode.OK, (await Issued(Signed(_required, sub, "laptop-7", null), seen.AddMinutes(-1)).GetAsync("/me/devices")).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await Issued(Signed(_required, sub, "laptop-7", Id("g")), seen).GetAsync("/me/devices")).StatusCode);

        var refused = await Issued(Signed(_required, sub, "laptop-7", null), seen.AddMinutes(1)).GetAsync("/me/devices");
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        Assert.Contains("grant-required", await refused.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.OK, (await Issued(Signed(_required, sub, "laptop-7", null), seen.AddMinutes(-1)).GetAsync("/me/devices")).StatusCode);
    }

    [Fact]
    public async Task A_machine_token_is_never_asked_for_a_grant()
    {
        var machine = _required.CreateClient();
        machine.DefaultRequestHeaders.Add("X-User-Sub", "reader-app");
        machine.DefaultRequestHeaders.Add("X-User-Client", "reader-app");

        var answer = await machine.GetAsync("/me/devices");

        Assert.Equal(HttpStatusCode.Forbidden, answer.StatusCode);
        Assert.Contains("machine-not-admitted", await answer.Content.ReadAsStringAsync());
    }
}

// a phone whose app was installed again kept its sign-in: its rows share one grant, and the person ticks them together
public class SharedGrantTests : IClassFixture<SharedGrantFactory>
{
    private readonly SharedGrantFactory _factory;

    public SharedGrantTests(SharedGrantFactory factory) => _factory = factory;

    private HttpClient Signed(string sub, string device, string grant)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", device);
        client.DefaultRequestHeaders.Add("X-User-Grant", grant);
        return client;
    }

    [Fact]
    public async Task Rows_that_share_one_sign_in_are_disconnected_in_the_same_moment()
    {
        var sub = $"shared-{Guid.NewGuid():N}";
        var grant = $"g-{Guid.NewGuid():N}";
        string[] installs = ["install-1", "install-2", "install-3"];
        foreach (var install in installs) await Signed(sub, install, grant).GetAsync("/me/devices");
        var laptop = Signed(sub, "laptop", $"g-{Guid.NewGuid():N}");
        await laptop.GetAsync("/me/devices");
        _factory.Barrier.Writers = installs.Length;

        var answers = await Task.WhenAll(installs.Select(install => laptop.PostAsync($"/me/devices/{install}/revoke", null)));

        Assert.All(answers, answer => Assert.Equal(HttpStatusCode.OK, answer.StatusCode));
        var devices = await laptop.GetFromJsonAsync<List<DeviceDto>>("/me/devices");
        Assert.All(installs, install => Assert.Contains(devices!, d => d.Id == install && d.Revoked));
        Assert.Equal(1, _factory.Read(db => db.RevokedGrants.Count(r => r.GrantId == grant)));
    }
}

// a deploy and the Bootstrap come in either order, and a restart of the api forgets nothing
public class GrantClaimPolicyTests
{
    private static readonly DateTimeOffset Seen = new(2026, 12, 1, 9, 0, 0, TimeSpan.Zero);

    private static System.Security.Claims.ClaimsPrincipal Token(DateTimeOffset issued, string? grant)
    {
        var claims = new List<System.Security.Claims.Claim> { new("sub", "person-1"), new("iat", issued.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture)) };
        if (grant is not null) claims.Add(new(DeviceGrants.GrantClaim, grant));
        return new(new System.Security.Claims.ClaimsIdentity(claims, "test"));
    }

    private static GrantClaimPolicy Policy(string mode = "required") =>
        new(new Microsoft.Extensions.Configuration.ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { [DeviceGrants.ModeKey] = mode }).Build(),
            TimeProvider.System,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<GrantClaimPolicy>.Instance);

    [Fact]
    public async Task The_moment_the_claim_was_first_seen_outlives_a_restart_and_is_never_moved_by_a_later_token()
    {
        var name = $"claim-{Guid.NewGuid():N}";
        AppDbContext Db() => new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(name).Options);
        var first = Policy();
        await using (var db = Db()) Assert.False(await first.RefusesAsync(Token(Seen.AddMinutes(5), null), db));
        await using (var db = Db()) await first.SawAsync(Token(Seen, "g-1"), db);

        var restarted = Policy();
        await using (var db = Db())
        {
            await restarted.SawAsync(Token(Seen.AddHours(3), "g-2"), db);
            Assert.True(await restarted.RefusesAsync(Token(Seen.AddMinutes(5), null), db));
            Assert.False(await restarted.RefusesAsync(Token(Seen.AddMinutes(-5), null), db));
            Assert.Equal(Seen.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture), db.AppSettings.Single(s => s.Key == GrantClaimPolicy.SeenKey).Value);
        }
    }

    private sealed class HeldSaves(Func<Task> onSave) : Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesInterceptor
    {
        public override async ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int>> SavingChangesAsync(
            Microsoft.EntityFrameworkCore.Diagnostics.DbContextEventData eventData,
            Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            await onSave();
            return result;
        }
    }

    [Fact]
    public async Task The_first_requests_after_a_start_write_the_moment_once()
    {
        var name = $"claim-{Guid.NewGuid():N}";
        var saves = 0;
        var hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var held = new HeldSaves(() =>
        {
            saves++;
            return hold.Task;
        });
        AppDbContext Db() => new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(name).AddInterceptors(held).Options);
        var policy = Policy();
        await using var one = Db();
        await using var two = Db();

        var first = policy.SawAsync(Token(Seen, "g-1"), one);
        var second = policy.SawAsync(Token(Seen.AddSeconds(1), "g-2"), two);
        // the second request waits for the first one's answer: a write of its own would be a failed statement in the log
        Assert.Equal(1, saves);
        hold.SetResult();
        await Task.WhenAll(first, second);

        Assert.Equal(1, saves);
        Assert.Equal(Seen.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture), one.AppSettings.Single(s => s.Key == GrantClaimPolicy.SeenKey).Value);
    }

    [Fact]
    public async Task Where_the_claim_is_not_required_nothing_is_stored_and_nobody_is_refused()
    {
        await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"claim-{Guid.NewGuid():N}").Options);
        var policy = Policy(mode: "");

        await policy.SawAsync(Token(Seen, "g-1"), db);

        Assert.False(await policy.RefusesAsync(Token(Seen.AddMinutes(5), null), db));
        Assert.Empty(db.AppSettings);
    }
}

// the sign-in service is told in the background and may be away: nothing is lost, every attempt backs off
public class GrantRevokerTests
{
    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = new(2026, 12, 1, 9, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class Management(HttpMessageHandler? handler) : ILogtoManagement
    {
        public int Forgotten { get; private set; }

        public Task<LogtoSession?> ConnectAsync(CancellationToken ct) =>
            Task.FromResult(handler is null ? null : new LogtoSession(new HttpClient(handler, disposeHandler: false), "https://logto.test", "tok"));

        public void Forget() => Forgotten++;
    }

    private static AppDbContext Db() => new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"revoker-{Guid.NewGuid():N}").Options);

    private static async Task<RevokedGrant> Seed(AppDbContext db, Clock clock, string? session = "s-1", bool withUser = true)
    {
        var user = new User { Id = Guid.NewGuid(), Sub = "person-1" };
        if (withUser) db.Users.Add(user);
        var grant = new RevokedGrant { GrantId = $"g-{Guid.NewGuid():N}", UserId = user.Id, SessionUid = session, RevokedAt = clock.Now };
        db.RevokedGrants.Add(grant);
        await db.SaveChangesAsync();
        return grant;
    }

    private static GrantRevoker Revoker(ILogtoManagement management, Clock clock) =>
        new(management, clock, Microsoft.Extensions.Logging.Abstractions.NullLogger<GrantRevoker>.Instance);

    [Fact]
    public async Task An_unreachable_sign_in_service_is_retried_with_a_growing_wait_until_it_answers()
    {
        var clock = new Clock();
        await using var db = Db();
        var grant = await Seed(db, clock);
        var logto = new Admin.FakeLogtoHandler { Unreachable = true };
        var revoker = Revoker(new Management(logto), clock);

        Assert.Equal(0, await revoker.EndPendingAsync(db, CancellationToken.None));
        Assert.Equal((1, clock.Now + GrantRevoker.FirstRetry), (grant.Attempts, grant.RetryAt));

        // not due yet: nobody is asked
        var asked = logto.Requests.Count;
        Assert.Equal(0, await revoker.EndPendingAsync(db, CancellationToken.None));
        Assert.Equal(asked, logto.Requests.Count);

        clock.Now += GrantRevoker.FirstRetry;
        Assert.Equal(0, await revoker.EndPendingAsync(db, CancellationToken.None));
        Assert.Equal(clock.Now + (GrantRevoker.FirstRetry * 2), grant.RetryAt);

        logto.Unreachable = false;
        clock.Now = grant.RetryAt!.Value;
        Assert.Equal(1, await revoker.EndPendingAsync(db, CancellationToken.None));
        Assert.Equal(clock.Now, grant.EndedAt);
        Assert.Contains(logto.Requests, r => r.Path == "/api/users/person-1/sessions/s-1" && r.Query == "?revokeGrantsTarget=all");
        Assert.Contains(logto.Requests, r => r.Path == $"/api/users/person-1/grants/{grant.GrantId}");
    }

    [Fact]
    public async Task A_grant_already_gone_at_the_sign_in_service_counts_as_ended()
    {
        var clock = new Clock();
        await using var db = Db();
        var grant = await Seed(db, clock, session: null);
        var logto = new Admin.FakeLogtoHandler { ManagementAnswer = HttpStatusCode.NotFound };

        Assert.Equal(1, await Revoker(new Management(logto), clock).EndPendingAsync(db, CancellationToken.None));

        Assert.NotNull(grant.EndedAt);
        Assert.DoesNotContain(logto.Requests, r => r.Path.Contains("/sessions/", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_refused_machine_token_is_forgotten_and_the_grant_retried()
    {
        var clock = new Clock();
        await using var db = Db();
        var grant = await Seed(db, clock);
        var management = new Management(new Admin.FakeLogtoHandler { ManagementAnswer = HttpStatusCode.Unauthorized });

        Assert.Equal(0, await Revoker(management, clock).EndPendingAsync(db, CancellationToken.None));

        Assert.Null(grant.EndedAt);
        Assert.Equal(1, grant.Attempts);
        Assert.Equal(1, management.Forgotten);
    }

    [Fact]
    public async Task Without_a_machine_app_the_api_keeps_refusing_and_keeps_the_grant_for_later()
    {
        var clock = new Clock();
        await using var db = Db();
        var grant = await Seed(db, clock);

        await Revoker(new Management(null), clock).EndPendingAsync(db, CancellationToken.None);

        Assert.Null(grant.EndedAt);
        Assert.NotNull(grant.RetryAt);
    }

    [Fact]
    public async Task A_deleted_accounts_grant_needs_no_call_and_ended_grants_go_after_a_month()
    {
        var clock = new Clock();
        await using var db = Db();
        var orphan = await Seed(db, clock, withUser: false);
        var logto = new Admin.FakeLogtoHandler();
        var revoker = Revoker(new Management(logto), clock);

        Assert.Equal(1, await revoker.EndPendingAsync(db, CancellationToken.None));
        Assert.NotNull(orphan.EndedAt);
        Assert.DoesNotContain(logto.Requests, r => r.Method == HttpMethod.Delete);

        clock.Now += GrantRevoker.KeepEnded + TimeSpan.FromMinutes(1);
        await revoker.EndPendingAsync(db, CancellationToken.None);
        Assert.False(await db.RevokedGrants.AnyAsync(r => r.GrantId == orphan.GrantId));
    }

    [Fact]
    public void The_wait_between_attempts_never_passes_an_hour()
    {
        var grant = new RevokedGrant { GrantId = "g", Attempts = 20 };
        var now = new DateTimeOffset(2026, 12, 1, 9, 0, 0, TimeSpan.Zero);

        GrantRevoker.Postpone(grant, now);

        Assert.Equal(now + GrantRevoker.LongestRetry, grant.RetryAt);
    }
}
