using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit.Errors;
using Connector.Kit.Jobs;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Owed;

namespace Munni.Api.Tests.Connectors;

/// <summary>What is owed to the control plane is offered when a test says so.</summary>
public sealed class HeldConnectionFactory : HistoryApiFactory
{
    protected override int? LeaseSeconds => 2;

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureServices(services =>
        {
            foreach (var hosted in services.Where(d => d.ImplementationType == typeof(OwedStepService) || d.ImplementationType == typeof(ConnectorRestoreService)).ToList())
            {
                services.Remove(hosted);
            }
        });
    }

    /// <summary>The minute's look whether the control plane was put back; true when that was settled and released.</summary>
    public async Task<bool> LookAsync()
    {
        using var scope = Services.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<ConnectorRestores>().RunOnceAsync(TestContext.Current.CancellationToken);
    }

    /// <summary>The background round of a process that has just started; the number of steps it finished.</summary>
    public Task<int> SettleOwedAsync() => new OwedStepService(
        Services.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System, TestOutage.Quiet(),
        Services.GetRequiredService<ILogger<OwedStepService>>()).RunOnceAsync(TestContext.Current.CancellationToken);
}

/// <summary>#889: the shop is asked nothing more for a connection on hold, and once its owner keeps it the older receipts go
/// on from where they were, each once, with nobody signing in.</summary>
public class HeldConnectionTests(HeldConnectionFactory factory) : HistorySuite(factory), IClassFixture<HeldConnectionFactory>, IDisposable
{
    private readonly HeldConnectionFactory factory = factory;
    private int _stops;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        (factory.Between, factory.AnswerLost) = (null, null);
        factory.Write(db => db.OwedSteps.RemoveRange(db.OwedSteps));
        GC.SuppressFinalize(this);
    }

    [Fact]
    public async Task A_hold_in_the_middle_of_a_run_ends_it_and_a_kept_connection_goes_on_from_the_last_day_that_is_in()
    {
        // the shop has the third step's request and has spent the sign-in on it; the answer is still to come
        var (shop, answer) = await RunningAsync("held-midway", session => HistoryStoreAdapter.HoldAnswer(session, read: 4));
        await RunOnceAsync();
        var (reached, landed) = (shop.Row().BackfillUntil!.Value, shop.ReceiptDays().ToList());
        Assert.True(reached < Recent && reached > Floor, $"in down to {reached}");

        await HoldAsync(shop);
        Assert.Equal(1, await factory.SettleOwedAsync());
        answer.SetResult();
        await SignInKeptAsync(shop);

        Assert.Equal(0, await RunOnceAsync());
        Assert.Equal(4, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
        Assert.Equal(landed, shop.ReceiptDays());
        Assert.Equal((HttpStatusCode.Conflict, ConnectorGate.HeldCode), await SaidAsync(shop));
        Assert.Equal((reached, "active"), (shop.Row().BackfillUntil, shop.Row().State));

        // keeping it asks the shop nothing by itself
        await KeepAsync(shop);
        Assert.Equal(0, await factory.SettleOwedAsync());
        Assert.Equal(0, await RunOnceAsync());
        Assert.Equal(4, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);

        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        await FollowToTheEndAsync();
        Assert.Equal(reached, HistoryStoreAdapter.ReadsOf(shop.SessionId)[5].Until);
        await AssertWholeAsync(shop);
    }

    [Fact]
    public async Task A_control_plane_that_is_away_is_told_once_it_is_back_and_once()
    {
        var (shop, next) = await RunningAsync("held-away", BeforeTheFifthRead);
        CountStops(away: true);
        await HoldAsync(shop);

        Assert.Equal(0, await factory.SettleOwedAsync());
        Assert.Equal(1, _stops);
        Assert.Equal([shop.SessionId], Owed());

        CountStops(away: false);
        Assert.Equal(1, await factory.SettleOwedAsync());
        Assert.Equal(0, await factory.SettleOwedAsync());
        Assert.Equal(2, _stops);
        next.SetResult();
        await SettledAsync(shop);
        Assert.Equal(4, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
    }

    [Fact]
    public async Task A_stop_whose_answer_got_lost_is_asked_again_and_reads_as_done()
    {
        var (shop, next) = await RunningAsync("held-twice", BeforeTheFifthRead);
        await HoldAsync(shop);
        factory.AnswerLost = request => IsStop(request) ? new HttpRequestException("lost on its way") : null;

        Assert.Equal(0, await factory.SettleOwedAsync());
        factory.AnswerLost = null;
        Assert.Equal(1, await factory.SettleOwedAsync());

        next.SetResult();
        await SettledAsync(shop);
        Assert.Equal(4, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
        Assert.Empty(Owed());
    }

    [Fact]
    public async Task A_connection_kept_before_the_stop_got_through_is_not_stopped_and_its_run_goes_on()
    {
        var (shop, next) = await RunningAsync("held-kept", BeforeTheFifthRead);
        CountStops(away: true);
        await HoldAsync(shop);
        await factory.SettleOwedAsync();
        await KeepAsync(shop);
        CountStops(away: false);

        Assert.Equal(1, await factory.SettleOwedAsync());
        Assert.Equal(1, _stops);
        next.SetResult();
        await SettledAsync(shop);

        // the run that went on is met again by the next sync, from the first step nobody has read
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        await FollowToTheEndAsync();
        await AssertWholeAsync(shop);
    }

    [Fact]
    public async Task Nothing_a_run_goes_on_to_bring_lands_while_the_connection_is_held()
    {
        var shop = await ShopAsync("held-follow");
        await shop.SyncAsync();
        await SettledAsync(shop);
        var landed = shop.ReceiptDays().ToList();

        await HoldAsync(shop);

        Assert.Equal(0, await RunOnceAsync());
        Assert.Equal(landed, shop.ReceiptDays());
        await KeepAsync(shop);
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        await FollowToTheEndAsync();
        await AssertWholeAsync(shop);
    }

    private static TaskCompletionSource BeforeTheFifthRead(string sessionId) => HistoryStoreAdapter.HoldAfter(sessionId, 4);

    /// <summary>A shop read four times, the last three by its run over older receipts, which then meets the gate.</summary>
    private async Task<(ConnectedShop Shop, TaskCompletionSource Gate)> RunningAsync(string sub, Func<string, TaskCompletionSource> gateOf)
    {
        var shop = await ShopAsync(sub);
        var gate = gateOf(shop.SessionId);
        await shop.SyncAsync();
        await ReadsAsync(shop, 4);
        return (shop, gate);
    }

    private async Task HoldAsync(ConnectedShop shop)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await ConnectorGate.HoldAsync(db, await db.ConnectorSessions.SingleAsync(s => s.Id == shop.SessionId, Ct), DateTimeOffset.UtcNow, Ct);
        await db.SaveChangesAsync(Ct);
    }

    private static async Task KeepAsync(ConnectedShop shop)
    {
        using var kept = await shop.Client.PostAsync($"/connectors/{Shop}/sessions/{shop.SessionId}/confirm", null, Ct);
        Assert.Equal(HttpStatusCode.NoContent, kept.StatusCode);
    }

    private static async Task<(HttpStatusCode Status, string? Code)> SaidAsync(ConnectedShop shop)
    {
        using var sync = await shop.Client.PostAsJsonAsync($"/connectors/{Shop}/sync", new { connectionId = shop.ConnectionId, bundle = shop.Bundle }, Ct);
        return (sync.StatusCode, (await sync.Content.ReadFromJsonAsync<JsonObject>(Ct))?["error"]?["code"]?.GetValue<string>());
    }

    private void CountStops(bool away) => factory.Between = request =>
    {
        if (!IsStop(request)) return null;
        _stops++;
        return away ? throw new HttpRequestException("connection refused") : null;
    };

    private static bool IsStop(HttpRequestMessage request) => request.RequestUri!.AbsolutePath.EndsWith("/stop", StringComparison.Ordinal);

    private List<string> Owed() => factory.Read(db => db.OwedSteps.Where(s => s.Kind == ConnectorStops.StepKind).Select(s => s.Key).ToList());

    private Task SignInKeptAsync(ConnectedShop shop) => UntilAsync(() => factory.ControlPlane.ReadAsync(db => db.Jobs.AnyAsync(j =>
        j.SessionId == shop.SessionId && j.ErrorCode == ErrorCode.WorkHeld && j.ErrorDetail!.Contains("kept"), Ct)), "the late answer was never looked at");

    /// <summary>Every day once, and the sign-in the device holds still opens the shop.</summary>
    private static async Task AssertWholeAsync(ConnectedShop shop)
    {
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
        Assert.Null(shop.Row().BackfillUntil);
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        Assert.Equal("active", shop.Row().State);
    }
}
