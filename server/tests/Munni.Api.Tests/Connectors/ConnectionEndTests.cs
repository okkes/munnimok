using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Connector.Kit.Sessions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Owed;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

/// <summary>What is owed to the control plane is offered when a test says so, and the control plane can be away for ends.</summary>
public sealed class ConnectionEndFactory : ConnectorApiFactory
{
    private readonly ConcurrentQueue<string> _asked = new();

    public bool Away { get; set; }

    /// <summary>Runs while the control plane is asked for something, before it answers.</summary>
    public Action<HttpRequestMessage>? OnAsk { get; set; }

    /// <summary>The sessions the control plane was asked to end, in order, those it did not answer included.</summary>
    public IReadOnlyList<string> Asked => [.. _asked];

    public ConnectionEndFactory() => Between = request =>
    {
        OnAsk?.Invoke(request);
        if (request.Method != HttpMethod.Delete) return null;
        _asked.Enqueue(request.RequestUri!.Segments[^1]);
        return Away ? throw new HttpRequestException("connection refused") : null;
    };

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureServices(services =>
        {
            foreach (var hosted in services.Where(d => d.ImplementationType == typeof(OwedStepService)).ToList())
            {
                services.Remove(hosted);
            }
        });
    }

    /// <summary>The background round as a process that has just started runs it.</summary>
    public OwedStepService NewProcess(TimeProvider? time = null, ILogger<OwedStepService>? logger = null) => new(
        Services.GetRequiredService<IServiceScopeFactory>(), time ?? TimeProvider.System, TestOutage.Quiet(),
        logger ?? Services.GetRequiredService<ILogger<OwedStepService>>());

    public List<string> Owed() => Read(db => db.OwedSteps.Where(s => s.Kind == ConnectorEnds.StepKind).Select(s => s.Key).ToList());

    public List<string> SessionsOf(Guid userId) => Read(db => db.ConnectorSessions.Where(s => s.UserId == userId).Select(s => s.Id).ToList());
}

/// <summary>#877: the end of a connection is written down before the control plane is asked and stays until it confirmed;
/// until then, and while a restore holds a connection for its owner's word, nothing is fetched from it.</summary>
public sealed class ConnectionEndTests(ConnectionEndFactory factory) : IClassFixture<ConnectionEndFactory>, IDisposable
{
    private const string Bank = "mock-bank-simple";
    private const string Shop = "mock-store-simple";
    private const string SlowShop = "mock-store-slow";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        factory.Away = false;
        factory.OnAsk = null;
        factory.Write(db =>
        {
            // the next test counts what is due, owed and restored in the same database
            db.OwedSteps.RemoveRange(db.OwedSteps);
            db.AppSettings.RemoveRange(db.AppSettings.Where(s => s.Key.StartsWith("restore")));
            db.ConnectorSessions.RemoveRange(db.ConnectorSessions);
        });
    }

    private sealed record Made(HttpClient Client, Guid UserId, string Provider, string ConnectionId, string SessionId, string Bundle)
    {
        public async Task<(HttpStatusCode Status, string? Code)> SyncAsync() =>
            await SaidAsync(Client.PostAsJsonAsync($"/connectors/{Provider}/sync", new { connectionId = ConnectionId, bundle = Bundle }, Ct));

        public async Task<JsonObject> RemoveAsync()
        {
            using var request = new HttpRequestMessage(HttpMethod.Delete, $"/connectors/{Provider}/sessions/{SessionId}")
            {
                Content = JsonContent.Create(new { connectionId = ConnectionId }),
            };
            using var response = await Client.SendAsync(request, Ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            return (await response.Content.ReadFromJsonAsync<JsonObject>(Ct))!;
        }

        public async Task<JsonObject?> ListedAsync() =>
            (await Client.GetFromJsonAsync<JsonArray>("/connectors/sessions", Ct))!.OfType<JsonObject>()
                .SingleOrDefault(s => s["connectionId"]!.GetValue<string>() == ConnectionId);

        public async Task<HttpStatusCode> ConfirmAsync(HttpClient? asker = null)
        {
            using var response = await (asker ?? Client).PostAsync($"/connectors/{Provider}/sessions/{SessionId}/confirm", null, Ct);
            return response.StatusCode;
        }
    }

    private static async Task<(HttpStatusCode Status, string? Code)> SaidAsync(Task<HttpResponseMessage> call)
    {
        using var response = await call;
        var body = response.StatusCode == HttpStatusCode.NoContent ? null : await response.Content.ReadFromJsonAsync<JsonObject>(Ct);
        return (response.StatusCode, body?["error"]?["code"]?.GetValue<string>());
    }

    /// <param name="kept">the relay holds the bundle, so its schedule fetches the connection</param>
    private async Task<Made> ConnectAsync(string sub, string connectionId, string provider = Bank, bool kept = false)
    {
        var client = factory.ClientFor(sub);
        using var login = await client.PostAsJsonAsync($"/connectors/{provider}/login", new
        {
            connectionId,
            inputs = new Dictionary<string, string> { ["username"] = "shopper", ["password"] = "not-a-real-password" },
        }, Ct);
        var view = (await login.Content.ReadFromJsonAsync<JsonObject>(Ct))!;
        Assert.True(login.StatusCode == HttpStatusCode.OK, view.ToJsonString());
        var (sessionId, bundle) = (view["sessionId"]!.GetValue<string>(), view["bundle"]!.GetValue<string>());
        if (kept) factory.Write(db => db.ConnectorSessions.Single(s => s.Id == sessionId).KeptBundle = bundle);
        return new Made(client, factory.Read(db => db.Users.Single(u => u.Sub == sub).Id), provider, connectionId, sessionId, bundle);
    }

    private Task<int> ScheduleAsync() => factory.Services.GetRequiredService<ConnectorScheduleService>().RunOnceAsync(Ct);

    [Fact]
    public async Task A_removal_the_control_plane_does_not_answer_stands_and_is_carried_out_once_it_is_back()
    {
        var bank = await ConnectAsync("end-away", "conn-away", kept: true);
        factory.Away = true;

        Assert.Equal("pending", (await bank.RemoveAsync())["reason"]!.GetValue<string>());
        // asked twice more, by a device that does not know
        Assert.Equal("pending", (await bank.RemoveAsync())["reason"]!.GetValue<string>());
        Assert.Equal("pending", (await bank.RemoveAsync())["reason"]!.GetValue<string>());

        Assert.Empty(factory.SessionsOf(bank.UserId));
        Assert.Equal([bank.SessionId], factory.Owed());
        Assert.Equal(SessionState.Active, await factory.ControlPlane.SessionStateAsync(bank.SessionId));
        Assert.Equal(0, await factory.NewProcess().RunOnceAsync(Ct));

        factory.Away = false;
        // restarted: a new process asks at once, however long the next try was off
        Assert.Equal(1, await factory.NewProcess().RunOnceAsync(Ct));
        Assert.Empty(factory.Owed());
        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(bank.SessionId));

        var asked = factory.Asked.Count;
        Assert.Equal(0, await factory.NewProcess().RunOnceAsync(Ct));
        Assert.Equal(asked, factory.Asked.Count);
        // and a removal of what is long gone still reads as done
        await bank.RemoveAsync();
        Assert.Empty(factory.Owed());
    }

    [Fact]
    public async Task While_an_end_is_owed_no_door_fetches_from_the_connection_or_takes_it_up_again()
    {
        var bank = await ConnectAsync("end-doors", "conn-doors", kept: true);
        Assert.Equal(HttpStatusCode.OK, (await bank.SyncAsync()).Status);
        factory.Away = true;
        await bank.RemoveAsync();

        // the control plane serves the session as before: only this side knows
        Assert.Equal((HttpStatusCode.BadRequest, "unsupported_resource"), await bank.SyncAsync());
        Assert.Equal(0, await ScheduleAsync());
        using var scope = factory.Services.CreateScope();
        var refused = await Assert.ThrowsAsync<ConnectorReplyException>(() => ConnectorRelayEndpoints.BindAsync(
            scope.ServiceProvider.GetRequiredService<AppDbContext>(), bank.UserId, Bank, bank.ConnectionId,
            new JsonObject { ["session_id"] = bank.SessionId, ["state"] = "active" }, TimeProvider.System, Ct));
        Assert.Equal("unsupported_resource", refused.Reply.Error!.Code);
        Assert.Empty(factory.SessionsOf(bank.UserId));
        Assert.Null(await bank.ListedAsync());
    }

    [Fact]
    public async Task A_connection_removed_in_the_middle_of_its_scheduled_fetch_is_asked_for_nothing_more_and_the_rest_goes_on()
    {
        var bank = await ConnectAsync("end-midway", "conn-midway", kept: true);
        var next = await ConnectAsync("end-midway-next", "conn-midway-next", kept: true);
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == next.SessionId).LastScheduledSyncAt = DateTimeOffset.UtcNow.AddDays(-2));
        var asked = new List<string>();
        factory.OnAsk = request =>
        {
            var path = request.RequestUri!.AbsolutePath;
            if (request.Method != HttpMethod.Get || !path.StartsWith($"/v1/{Bank}/", StringComparison.Ordinal)) return;
            asked.Add(path);
            if (asked.Count > 1) return;
            using var scope = factory.Services.CreateScope();
            Assert.True(scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>().ForgetSessionAsync(bank.SessionId, Ct).GetAwaiter().GetResult());
        };

        await ScheduleAsync();

        // the first connection's accounts, then nothing more of it: the second one's accounts and payments
        Assert.Equal([$"/v1/{Bank}/accounts", $"/v1/{Bank}/accounts", $"/v1/{Bank}/transactions"], asked);
        Assert.Empty(factory.SessionsOf(bank.UserId));
        Assert.Null(factory.Read(db => db.ConnectorSessions.Single(s => s.Id == next.SessionId)).LastScheduleError);
        Assert.Equal([bank.SessionId], factory.Owed());
    }

    [Fact]
    public async Task A_run_that_began_before_the_removal_brings_nothing_in_any_more()
    {
        var shop = await ConnectAsync("end-job", "conn-job", SlowShop);
        var jobId = await StartedJobAsync(shop);
        factory.Away = true;
        await shop.RemoveAsync();

        Assert.Equal((HttpStatusCode.BadRequest, "unsupported_resource"), await CollectAsync(shop, jobId));
        Assert.Equal((HttpStatusCode.BadRequest, "unsupported_resource"), await AnswerAsync(shop, jobId));
        Assert.Equal(0, ReceiptsOf("end-job", shop));
    }

    private static async Task<string> StartedJobAsync(Made shop)
    {
        using var sync = await shop.Client.PostAsJsonAsync($"/connectors/{SlowShop}/sync", new { connectionId = shop.ConnectionId, bundle = shop.Bundle, since = "2026-06-01" }, Ct);
        Assert.Equal(HttpStatusCode.Accepted, sync.StatusCode);
        var jobId = (await sync.Content.ReadFromJsonAsync<JsonObject>(Ct))!["jobId"]!.GetValue<string>();
        var clock = Stopwatch.StartNew();
        while ((await shop.Client.GetFromJsonAsync<JsonObject>($"/connectors/{SlowShop}/jobs/{jobId}", Ct))!["state"]!.GetValue<string>() != "succeeded")
        {
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(30), "the run never ended");
            await Task.Delay(100, Ct);
        }
        return jobId;
    }

    private static Task<(HttpStatusCode Status, string? Code)> CollectAsync(Made shop, string jobId) =>
        SaidAsync(shop.Client.PostAsJsonAsync($"/connectors/{SlowShop}/jobs/{jobId}/collect", new { bundle = shop.Bundle }, Ct));

    private static Task<(HttpStatusCode Status, string? Code)> AnswerAsync(Made shop, string jobId) =>
        SaidAsync(shop.Client.PostAsJsonAsync($"/connectors/{SlowShop}/jobs/{jobId}/answer", new { challengeId = "chl_1", value = "1" }, Ct));

    private int ReceiptsOf(string sub, Made shop)
    {
        var feedId = ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef(shop.ConnectionId), sub);
        return factory.Read(db => db.EntityRows.Count(r => r.SpaceId == feedId && r.Entity == "receipt"));
    }

    [Fact]
    public async Task A_new_connection_to_the_same_bank_works_and_the_old_end_does_not_touch_it()
    {
        var old = await ConnectAsync("end-again", "conn-old");
        factory.Away = true;
        await old.RemoveAsync();

        var fresh = await ConnectAsync("end-again", "conn-new");
        var same = await ConnectAsync("end-again", "conn-old");
        Assert.Equal(HttpStatusCode.OK, (await fresh.SyncAsync()).Status);
        Assert.Equal(HttpStatusCode.OK, (await same.SyncAsync()).Status);

        factory.Away = false;
        await factory.NewProcess().RunOnceAsync(Ct);
        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(old.SessionId));
        Assert.Equal(SessionState.Active, await factory.ControlPlane.SessionStateAsync(fresh.SessionId));
        Assert.Equal(SessionState.Active, await factory.ControlPlane.SessionStateAsync(same.SessionId));
        Assert.Equal(2, factory.SessionsOf(old.UserId).Count);
    }

    [Fact]
    public async Task A_session_the_control_plane_does_not_know_is_an_end_that_is_done()
    {
        factory.Write(db => db.OwedSteps.Add(new OwedStep
        {
            Kind = ConnectorEnds.StepKind, Key = "ses_00000000000000000000000000", UserId = Guid.NewGuid(), DetailJson = $$"""{"Provider":"{{Bank}}","Bundle":null}""",
        }));
        Assert.Equal(1, await factory.NewProcess().RunOnceAsync(Ct));
        Assert.Empty(factory.Owed());
    }

    [Fact]
    public async Task One_silence_stands_for_every_end_and_each_waits_longer_before_the_next_try()
    {
        var banks = new List<Made>();
        foreach (var n in new[] { 1, 2, 3 }) banks.Add(await ConnectAsync("end-pace", $"conn-pace-{n}"));
        factory.Away = true;
        foreach (var bank in banks) await bank.RemoveAsync();
        var time = new HandTime();
        var service = factory.NewProcess(time);

        var asked = factory.Asked.Count;
        await service.RunOnceAsync(Ct);
        Assert.Equal(asked + 1, factory.Asked.Count);
        Assert.All(factory.Read(db => db.OwedSteps.ToList()), s =>
        {
            Assert.Equal(2, s.Attempts);
            Assert.InRange(s.NextAttemptAt - s.CreatedAt, TimeSpan.FromMinutes(4), TimeSpan.FromMinutes(4.9));
        });

        // not due yet: nobody is asked
        factory.Away = false;
        Assert.Equal(0, await service.RunOnceAsync(Ct));
        time.Now += TimeSpan.FromMinutes(5);
        Assert.Equal(3, await service.RunOnceAsync(Ct));
        Assert.Empty(factory.Owed());
    }

    [Fact]
    public async Task An_end_that_waits_for_a_day_is_one_error_and_not_one_per_try()
    {
        var bank = await ConnectAsync("end-late", "conn-late");
        factory.Away = true;
        await bank.RemoveAsync();
        var log = new Errors();
        var time = new HandTime();
        var service = factory.NewProcess(time, log);

        foreach (var _ in Enumerable.Range(0, 3)) await service.RunOnceAsync(Ct);
        Assert.Empty(log.Lines);
        foreach (var _ in Enumerable.Range(0, 3))
        {
            time.Now += TimeSpan.FromHours(20);
            await service.RunOnceAsync(Ct);
        }
        var line = Assert.Single(log.Lines);
        Assert.DoesNotContain(bank.SessionId, line, StringComparison.Ordinal);
    }

    private sealed class HandTime : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UtcNow;

        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class Errors : ILogger<OwedStepService>
    {
        public List<string> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Error;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (IsEnabled(logLevel)) Lines.Add(formatter(state, exception));
        }
    }

    [Fact]
    public async Task An_erased_account_ends_its_sessions_before_the_control_plane_drops_them()
    {
        var bank = await ConnectAsync("end-erased", "conn-erased");
        var erasures = ActivatorUtilities.CreateInstance<AccountErasureService>(factory.Services);
        factory.Away = true;
        using (var gone = await bank.Client.DeleteAsync("/me?keepIdentity=true", Ct)) Assert.True(gone.IsSuccessStatusCode, gone.StatusCode.ToString());
        Assert.Equal([bank.SessionId], factory.Owed());
        Assert.False(factory.Read(db => db.AccountErasures.Single(e => e.UserId == bank.UserId).ControlPlaneDone));

        factory.Away = false;
        var asked = factory.Asked.Count;
        factory.Write(db => db.AccountErasures.Single(e => e.UserId == bank.UserId).NextAttemptAt = DateTimeOffset.UtcNow.AddMinutes(-1));
        await erasures.RunOnceAsync(Ct);

        Assert.Equal([bank.SessionId, "mine"], factory.Asked.Skip(asked));
        Assert.Empty(factory.Owed());
        Assert.True(factory.Read(db => db.AccountErasures.Single(e => e.UserId == bank.UserId).ControlPlaneDone));
    }

    // ---- a backup that was put back

    private const string Generation = "29990101T000000Z-run5-1";

    private sealed class Before(Func<AccessState> state) : IAccessBefore
    {
        public Task<AccessState> ReadAsync(string database, CancellationToken ct) => Task.FromResult(state());
    }

    /// <summary>The API's first start on the night, and any start after it.</summary>
    private async Task<AccessCarried?> StartAsync(Func<AccessState>? before = null)
    {
        using var scope = factory.Services.CreateScope();
        return await new RestoreAccessCarry(
            scope.ServiceProvider.GetRequiredService<AppDbContext>(), new Before(before ?? (() => throw new InvalidOperationException("nothing to read"))),
            scope.ServiceProvider.GetRequiredService<AccountDeletion>(), scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>(),
            TimeProvider.System, Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance).RunOnceAsync(Ct);
    }

    private void Mark(string prefix, string value)
    {
        factory.Write(db =>
        {
            db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.KeyPrefix + Generation, Value = RestoreGenerations.Recover });
            db.AppSettings.Add(new AppSetting { Key = prefix + Generation, Value = value });
        });
    }

    private async Task<AccessState> NightAsync()
    {
        using var scope = factory.Services.CreateScope();
        var state = await LiveAccess.ReadAsync(scope.ServiceProvider.GetRequiredService<AppDbContext>(), Ct);
        // a restored database has spaces with people in them
        var someone = state.People!.Keys.First();
        return state with { Spaces = new HashSet<string> { "space_night" }, Members = [new MemberFact("space_night", someone, SpaceRoles.Owner, DateTimeOffset.UtcNow)] };
    }

    [Fact]
    public async Task After_a_swap_a_control_plane_that_is_not_up_yet_hears_of_the_removal_later_and_once()
    {
        var gone = await ConnectAsync("swap-away", "conn-gone", kept: true);
        var stays = await ConnectAsync("swap-away", "conn-stays", kept: true);
        Mark(RestoreGenerations.BeforePrefix, "munni__before_run5-1");
        var night = await NightAsync();
        var since = night with { Connections = [.. night.Connections!.Where(c => c.SessionId != gone.SessionId)], AccountRefs = [] };
        factory.Away = true;

        var asked = factory.Asked.Count;
        Assert.Equal(1, (await StartAsync(() => since))!.Done[AccessKinds.Connections]);
        // the start itself asks nobody
        Assert.Equal(asked, factory.Asked.Count);
        Assert.Equal([stays.SessionId], factory.SessionsOf(gone.UserId));
        Assert.Equal((HttpStatusCode.BadRequest, "unsupported_resource"), await gone.SyncAsync());
        Assert.Equal(1, await ScheduleAsync());

        // started again in the middle, with the control plane still away
        Assert.Null(await StartAsync(() => since));
        Assert.Equal(0, await factory.NewProcess().RunOnceAsync(Ct));
        Assert.Equal([gone.SessionId], factory.Owed());

        factory.Away = false;
        Assert.Equal(1, await factory.NewProcess().RunOnceAsync(Ct));
        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(gone.SessionId));
        Assert.Equal(SessionState.Active, await factory.ControlPlane.SessionStateAsync(stays.SessionId));
        Assert.False((await stays.ListedAsync())!["held"]!.GetValue<bool>());
    }

    [Fact]
    public async Task On_a_server_made_anew_every_connection_waits_for_its_owners_word()
    {
        var wanted = await ConnectAsync("fresh-owner", "conn-wanted", Shop, kept: true);
        var unwanted = await ConnectAsync("fresh-owner", "conn-unwanted", kept: true);
        var other = await ConnectAsync("fresh-other", "conn-other", kept: true);
        Mark(RestoreGenerations.HoldPrefix, "connections");

        await StartAsync();

        foreach (var held in new[] { wanted, unwanted, other })
        {
            Assert.True((await held.ListedAsync())!["held"]!.GetValue<bool>());
            Assert.Equal((HttpStatusCode.Conflict, ConnectorGate.HeldCode), await held.SyncAsync());
        }
        Assert.Equal(0, await ScheduleAsync());
        Assert.Equal(0, ReceiptsOf("fresh-owner", wanted));

        // nobody else's word counts
        Assert.NotEqual(HttpStatusCode.NoContent, await wanted.ConfirmAsync(other.Client));
        Assert.True((await wanted.ListedAsync())!["held"]!.GetValue<bool>());

        factory.Away = true;
        Assert.Equal(HttpStatusCode.NoContent, await wanted.ConfirmAsync());
        Assert.Equal(HttpStatusCode.NoContent, await wanted.ConfirmAsync());
        Assert.False((await wanted.ListedAsync())!["held"]!.GetValue<bool>());
        Assert.Equal(1, await ScheduleAsync());
        Assert.True(ReceiptsOf("fresh-owner", wanted) > 0);

        await unwanted.RemoveAsync();
        factory.Away = false;
        await factory.NewProcess().RunOnceAsync(Ct);
        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(unwanted.SessionId));

        // the next start puts nothing on hold again and lifts nothing
        await StartAsync();
        Assert.False((await wanted.ListedAsync())!["held"]!.GetValue<bool>());
        Assert.True((await other.ListedAsync())!["held"]!.GetValue<bool>());
    }

    // #890: Home shows what waits without asking for the connections; the round every device makes says it
    [Fact]
    public async Task A_sync_round_says_which_of_the_persons_own_connections_wait()
    {
        var bank = await ConnectAsync("round-owner", "conn-round-bank", kept: true);
        var shop = await ConnectAsync("round-owner", "conn-round-shop", Shop, kept: true);
        var other = await ConnectAsync("round-other", "conn-round-other", kept: true);
        foreach (var who in new[] { bank, other }) await HasASpaceAsync(who.Client);
        Assert.Empty(await HeldInRoundAsync(bank.Client));

        Mark(RestoreGenerations.HoldPrefix, "connections");
        await StartAsync();
        Assert.Equal("conn-round-bank conn-round-shop", await HeldInRoundAsync(bank.Client));
        Assert.Equal("conn-round-other", await HeldInRoundAsync(other.Client));

        // the word given on one device is what every other device reads in its next round
        Assert.Equal(HttpStatusCode.NoContent, await bank.ConfirmAsync());
        Assert.Equal("conn-round-shop", await HeldInRoundAsync(bank.Client));
        await shop.RemoveAsync();
        Assert.Empty(await HeldInRoundAsync(bank.Client));
        Assert.Equal("conn-round-other", await HeldInRoundAsync(other.Client));
    }

    private static async Task HasASpaceAsync(HttpClient client)
    {
        var spaceId = Guid.NewGuid().ToString();
        var name = new Dictionary<string, System.Text.Json.JsonElement> { ["name"] = System.Text.Json.JsonSerializer.SerializeToElement("Home") };
        using var pushed = await client.PostAsJsonAsync(
            $"/sync/{spaceId}/push", new PushRequest("dev1", [new(Guid.NewGuid().ToString("N"), spaceId, "space", spaceId, name, "000000100-0000-dev1")]), Ct);
        Assert.True(pushed.IsSuccessStatusCode, pushed.StatusCode.ToString());
    }

    /// said once in the answer, whichever space carries it
    private static async Task<string> HeldInRoundAsync(HttpClient client)
    {
        var heads = (await client.GetFromJsonAsync<List<SpaceHead>>("/sync/heads", Ct))!;
        return string.Join(' ', Assert.Single(heads, h => h.HeldConnections is not null).HeldConnections!);
    }

    [Fact]
    public async Task A_run_that_began_before_the_hold_brings_nothing_in()
    {
        var shop = await ConnectAsync("fresh-job", "conn-fresh-job", SlowShop);
        var jobId = await StartedJobAsync(shop);
        factory.Write(db => ConnectorGate.HoldAsync(db, db.ConnectorSessions.Single(s => s.Id == shop.SessionId), DateTimeOffset.UtcNow, Ct).GetAwaiter().GetResult());

        Assert.Equal((HttpStatusCode.Conflict, ConnectorGate.HeldCode), await CollectAsync(shop, jobId));
        Assert.Equal((HttpStatusCode.Conflict, ConnectorGate.HeldCode), await AnswerAsync(shop, jobId));
        Assert.Equal(0, ReceiptsOf("fresh-job", shop));
    }

    [Fact]
    public async Task A_hold_lets_go_of_a_run_over_older_receipts_and_keeps_the_days_it_had_left()
    {
        var shop = await ConnectAsync("fresh-history", "conn-history", Shop);
        factory.Write(db =>
        {
            var row = db.ConnectorSessions.Single(s => s.Id == shop.SessionId);
            (row.FetchedTo, row.BackfillUntil, row.HistoryJobId) = (new DateOnly(2026, 12, 1), new DateOnly(2026, 11, 1), "job_night");
        });
        Mark(RestoreGenerations.HoldPrefix, "connections");
        await StartAsync();

        var held = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId));
        Assert.Equal((null, new DateOnly(2026, 11, 1)), (held.HistoryJobId, held.BackfillUntil));
        Assert.Equal(0, await factory.Services.GetRequiredService<ConnectorHistoryService>().RunOnceAsync(Ct));
    }

    [Fact]
    public async Task Signing_in_again_on_a_held_connection_is_the_owners_word_once_it_went_through()
    {
        var held = await ConnectAsync("fresh-login", "conn-login", kept: true);
        Mark(RestoreGenerations.HoldPrefix, "connections");
        await StartAsync();

        var again = await ConnectAsync("fresh-login", "conn-login");
        Assert.NotEqual(held.SessionId, again.SessionId);
        // a device that still holds the sign-in of that night lifts nothing with it
        Assert.Equal((HttpStatusCode.Conflict, ConnectorGate.HeldCode), await held.SyncAsync());
        Assert.False((await again.ListedAsync())!["held"]!.GetValue<bool>());
        Assert.Equal(HttpStatusCode.OK, (await again.SyncAsync()).Status);
        Assert.Equal([again.SessionId], factory.SessionsOf(held.UserId));
        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(held.SessionId));
    }

    [Fact]
    public async Task A_database_from_before_that_cannot_be_read_holds_the_connections_until_it_can_be()
    {
        var gone = await ConnectAsync("unread", "conn-unread-gone", kept: true);
        var stood = await ConnectAsync("unread", "conn-unread-stood", kept: true);
        var waits = await ConnectAsync("unread", "conn-unread-held", kept: true);
        Mark(RestoreGenerations.BeforePrefix, "munni__before_run5-1");

        Assert.Null(await StartAsync());
        Assert.Equal(0, await ScheduleAsync());
        Assert.Equal((HttpStatusCode.Conflict, ConnectorGate.HeldCode), await stood.SyncAsync());

        // the next start can read it: what stood there is proven, what was removed is ended, what waited there still waits
        var night = await NightAsync();
        var since = night with
        {
            Connections = [.. night.Connections!.Where(c => c.SessionId != gone.SessionId)],
            AccountRefs = [],
            HeldSessions = new HashSet<string> { waits.SessionId },
        };
        Assert.NotNull(await StartAsync(() => since));
        Assert.Null(await gone.ListedAsync());
        Assert.False((await stood.ListedAsync())!["held"]!.GetValue<bool>());
        Assert.True((await waits.ListedAsync())!["held"]!.GetValue<bool>());
        await StartAsync(() => since);
        Assert.False((await stood.ListedAsync())!["held"]!.GetValue<bool>());
    }

    [Fact]
    public async Task A_restore_from_before_there_were_holds_puts_nothing_on_hold()
    {
        var bank = await ConnectAsync("older-procedure", "conn-older");
        factory.Write(db => db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.KeyPrefix + Generation, Value = RestoreGenerations.Recover }));
        await StartAsync();
        Assert.False((await bank.ListedAsync())!["held"]!.GetValue<bool>());
    }

    [Fact]
    public async Task A_consent_a_device_hands_over_lifts_no_hold()
    {
        var (sessionId, _) = await ConsentConnect.ConnectAsync(factory, "fresh-custody", "conn-custody");
        var bundle = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId).KeptBundle);
        factory.Write(db =>
        {
            var row = db.ConnectorSessions.Single(s => s.Id == sessionId);
            row.KeptBundle = null;
            ConnectorGate.HoldAsync(db, row, DateTimeOffset.UtcNow, Ct).GetAwaiter().GetResult();
        });
        using var client = factory.ClientFor("fresh-custody");
        using var handed = await client.PostAsJsonAsync($"/connectors/{ConsentConnect.Provider}/custody", new { connectionId = "conn-custody", bundle }, Ct);
        Assert.Equal(HttpStatusCode.NoContent, handed.StatusCode);
        var kept = factory.Read(db => db.ConnectorSessions.Single(s => s.Id == sessionId));
        Assert.Null(kept.KeptBundle);
        Assert.NotNull(kept.HeldAt);
    }
}
