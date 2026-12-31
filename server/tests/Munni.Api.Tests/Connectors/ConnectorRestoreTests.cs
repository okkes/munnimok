using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit.Errors;
using Connector.Kit.Sessions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

/// <summary>#877: the control plane's database is put back alone, under an API that runs on. This side says which connections
/// stand, once per restore, and until then nothing is fetched from any.</summary>
public class ConnectorRestoreTests(HeldConnectionFactory factory) : HistorySuite(factory), IClassFixture<HeldConnectionFactory>, IAsyncDisposable
{
    private const string Mark = "20261231T020000Z-run7-1";

    private readonly HeldConnectionFactory factory = factory;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // settling looks at every connection there is, on both sides
    public async ValueTask DisposeAsync()
    {
        factory.Between = null;
        factory.Write(db =>
        {
            db.OwedSteps.RemoveRange(db.OwedSteps);
            db.AppSettings.RemoveRange(db.AppSettings.Where(s => s.Key.StartsWith("connector-")));
            db.ConnectorSessions.RemoveRange(db.ConnectorSessions);
            db.AccountErasures.RemoveRange(db.AccountErasures);
        });
        await factory.ControlPlane.ReadAsync(async db =>
        {
            await db.Jobs.ExecuteDeleteAsync();
            await db.Sessions.ExecuteDeleteAsync();
            return await db.Restores.ExecuteDeleteAsync();
        });
        GC.SuppressFinalize(this);
    }

    [Fact]
    public async Task One_that_stands_on_both_sides_goes_on_with_nobody_asked_and_the_run_of_the_night_does_not_run_again()
    {
        var shop = await ShopAsync("back-stands");
        var gate = HistoryStoreAdapter.HoldAfter(shop.SessionId, 1);
        await shop.SyncAsync();
        // that night the first step over the older receipts was under way, on the sign-in of the first fetch
        await UntilAsync(async () => await factory.ControlPlane.ReadAsync(db => db.Jobs.AnyAsync(j => j.SessionId == shop.SessionId && j.LeaseOwner != null)), "the step never began");
        await factory.ControlPlane.BackUpAsync();
        gate.SetResult();
        HistoryStoreAdapter.Refuse(shop.SessionId, afterReads: 3, ErrorCode.ProviderChanged);
        await FollowToTheEndAsync();
        // inside the shop's pause: the device has the newest sign-in, and no other run begins
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        var (reached, reads) = (shop.Row().BackfillUntil!.Value, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
        Assert.True(reached < Recent && reached > Floor, $"in down to {reached}");

        await factory.ControlPlane.PutBackAsync(Mark);

        // neither side knows of the other yet, and a device asks
        Assert.Equal((HttpStatusCode.ServiceUnavailable, MunniSide.Code), await SaidAsync(shop));
        Assert.True(await factory.LookAsync());
        Assert.False(await HeldAsync(shop));
        Assert.Equal("active", shop.Row().State);
        Assert.Equal(reads, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);

        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).HistoryTriedAt = null);
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        await FollowToTheEndAsync();
        Assert.Equal(reached, HistoryStoreAdapter.ReadsOf(shop.SessionId)[reads + 1].Until);
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
        Assert.Equal((null, "active"), (shop.Row().BackfillUntil, shop.Row().State));
    }

    // #888 beside #877: the copy of the night holds a renewed sign-in that waited for its device, and the device has
    // renewed since. The night's one is spent at the shop
    [Fact]
    public async Task A_sign_in_that_waited_in_the_night_gives_way_to_the_newer_one_its_device_holds()
    {
        var shop = await ShopAsync("back-waiting");
        await shop.SyncAsync();
        await FollowToTheEndAsync();
        await shop.SyncUnheardAsync(Iso(Today.AddDays(-1)));
        await factory.ControlPlane.BackUpAsync();
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        var held = shop.Number;

        await factory.ControlPlane.PutBackAsync(Mark);
        Assert.True(await factory.LookAsync());

        await shop.SyncAsync(Iso(Today.AddDays(-1)));
        Assert.True(shop.Number > held, $"{shop.Number} after {held}");
        Assert.Equal((false, "active"), (await HeldAsync(shop), shop.Row().State));
        await shop.SyncAsync(Iso(Today.AddDays(-1)));
    }

    [Fact]
    public async Task One_removed_since_stays_removed_also_when_its_device_asks_before_anybody_noticed()
    {
        var shop = await ShopAsync("back-removed");
        await factory.ControlPlane.BackUpAsync();
        using (var removed = await shop.Client.DeleteAsync($"/connectors/{Shop}/sessions/{shop.SessionId}", Ct)) Assert.Equal(HttpStatusCode.OK, removed.StatusCode);
        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(shop.SessionId));
        await factory.ControlPlane.PutBackAsync(Mark);
        Assert.Equal(SessionState.Active, await factory.ControlPlane.SessionStateAsync(shop.SessionId));

        Assert.Equal((HttpStatusCode.ServiceUnavailable, MunniSide.Code), await SaidAsync(shop));
        Assert.Empty(RowsOf(shop));

        Assert.True(await factory.LookAsync());
        // released, and the end has not reached it yet
        Assert.Equal((HttpStatusCode.BadRequest, "unsupported_resource"), await SaidAsync(shop));
        Assert.Equal(1, await factory.SettleOwedAsync());
        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(shop.SessionId));
        Assert.Equal("session_expired", (await SaidAsync(shop)).Code);
        Assert.Empty(RowsOf(shop));
        Assert.Empty(HistoryStoreAdapter.ReadsOf(shop.SessionId));
    }

    [Fact]
    public async Task One_nobody_here_ever_bound_is_ended_there()
    {
        var shop = await ShopAsync("back-unbound");
        factory.Write(db => db.ConnectorSessions.RemoveRange(db.ConnectorSessions.Where(s => s.Id == shop.SessionId)));
        await factory.ControlPlane.BackUpAsync();
        await factory.ControlPlane.PutBackAsync(Mark);

        await factory.LookAsync();
        await factory.SettleOwedAsync();

        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(shop.SessionId));
    }

    [Fact]
    public async Task One_made_since_reads_as_to_be_signed_in_again_and_not_as_on_hold()
    {
        await factory.ControlPlane.BackUpAsync();
        var shop = await ShopAsync("back-new");
        await shop.SyncAsync();
        await FollowToTheEndAsync();
        await factory.ControlPlane.PutBackAsync(Mark);

        await factory.LookAsync();

        Assert.Equal(("needs_reauth", null), (shop.Row().State, shop.Row().HeldAt));
        Assert.Equal("session_expired", (await SaidAsync(shop)).Code);
        await shop.SignInAsync();
        await shop.SyncAsync();
        Assert.Equal(("active", null), (shop.Row().State, shop.Row().BackfillUntil));
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
    }

    [Fact]
    public async Task One_on_hold_already_waits_for_its_owner_as_before()
    {
        var shop = await ShopAsync("back-held");
        await factory.ControlPlane.BackUpAsync();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await ConnectorGate.HoldAsync(db, await db.ConnectorSessions.SingleAsync(s => s.Id == shop.SessionId, Ct), DateTimeOffset.UtcNow, Ct);
            await db.SaveChangesAsync(Ct);
        }
        await factory.ControlPlane.PutBackAsync(Mark);

        await factory.LookAsync();

        Assert.True(await HeldAsync(shop));
        Assert.Equal((HttpStatusCode.Conflict, ConnectorGate.HeldCode), await SaidAsync(shop));
        using (var kept = await shop.Client.PostAsync($"/connectors/{Shop}/sessions/{shop.SessionId}/confirm", null, Ct)) Assert.Equal(HttpStatusCode.NoContent, kept.StatusCode);
        await shop.SyncAsync();
        await FollowToTheEndAsync();
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
    }

    [Fact]
    public async Task One_that_is_somebody_elses_there_waits_for_its_owners_word()
    {
        var shop = await ShopAsync("back-mixed");
        await factory.ControlPlane.BackUpAsync();
        await factory.ControlPlane.PutBackAsync(Mark);
        await factory.ControlPlane.ReadAsync(db => db.Sessions.Where(s => s.Id == shop.SessionId).ExecuteUpdateAsync(s => s.SetProperty(x => x.Subject, "u_somebody_else"), Ct));

        await factory.LookAsync();

        Assert.True(await HeldAsync(shop));
    }

    [Fact]
    public async Task A_sign_in_made_while_the_restore_waits_goes_through_and_is_not_touched_by_settling_it()
    {
        await factory.ControlPlane.BackUpAsync();
        await factory.ControlPlane.PutBackAsync(Mark);
        var shop = await ShopAsync("back-since");

        await factory.LookAsync();

        Assert.Equal("active", shop.Row().State);
        await shop.SyncAsync();
        await FollowToTheEndAsync();
        Assert.Equal(DaysFrom(Floor), shop.ReceiptDays());
    }

    [Fact]
    public async Task A_control_plane_that_is_away_and_a_restart_in_the_middle_settle_it_once_and_the_gate_stays_shut_until_then()
    {
        var shop = await ShopAsync("back-middle");
        await factory.ControlPlane.BackUpAsync();
        await factory.ControlPlane.PutBackAsync(Mark);

        factory.Between = _ => throw new HttpRequestException("connection refused");
        Assert.False(await factory.LookAsync());

        // up again, and this side ends between what it wrote down and what it had to say
        factory.Between = request => request.RequestUri!.AbsolutePath.EndsWith("/release", StringComparison.Ordinal) ? throw new HttpRequestException("the process ended") : null;
        Assert.False(await factory.LookAsync());
        var settled = Settled();
        Assert.Equal(1, settled.Standing);
        factory.Between = null;
        using (var scope = factory.Services.CreateScope())
        {
            Assert.False(await ConnectorGate.IsOpenAsync(scope.ServiceProvider.GetRequiredService<AppDbContext>(), shop.SessionId, Ct));
        }

        Assert.True(await factory.LookAsync());
        Assert.Equal(settled, Settled());
        await shop.SyncAsync();
        // asked again there is nothing left to settle
        Assert.False(await factory.LookAsync());
        Assert.False(await factory.LookAsync());
        Assert.Equal(settled, Settled());
        await FollowToTheEndAsync();
    }

    [Fact]
    public async Task The_answer_to_the_release_that_got_lost_opens_the_gate_at_the_next_look()
    {
        var shop = await ShopAsync("back-lost");
        await factory.ControlPlane.BackUpAsync();
        await factory.ControlPlane.PutBackAsync(Mark);
        factory.AnswerLost = request => request.RequestUri!.AbsolutePath.EndsWith("/release", StringComparison.Ordinal) ? new HttpRequestException("lost on its way") : null;
        Assert.False(await factory.LookAsync());
        factory.AnswerLost = null;
        Assert.Equal((HttpStatusCode.ServiceUnavailable, MunniSide.Code), await SaidAsync(shop));

        await factory.LookAsync();

        await shop.SyncAsync();
        await FollowToTheEndAsync();
    }

    [Fact]
    public async Task A_database_put_back_by_hand_is_noticed_by_what_it_says_of_itself()
    {
        var stands = await ShopAsync("hand-stands");
        var removed = await ShopAsync("hand-removed");
        await factory.ControlPlane.BackUpAsync();
        Assert.False(await factory.LookAsync());
        using (await removed.Client.DeleteAsync($"/connectors/{Shop}/sessions/{removed.SessionId}", Ct)) Assert.False(await factory.LookAsync());

        await factory.ControlPlane.PutBackAsync(mark: null);

        Assert.True(await factory.LookAsync());
        Assert.False(await factory.LookAsync());
        await factory.SettleOwedAsync();
        Assert.Equal(SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(removed.SessionId));
        await stands.SyncAsync();
        await FollowToTheEndAsync();
        Assert.False(await factory.LookAsync());
    }

    [Fact]
    public async Task What_an_erased_account_had_there_is_erased_again_and_no_app_starts_afresh()
    {
        var shop = await ShopAsync("back-erased");
        await factory.ControlPlane.BackUpAsync();
        using (var gone = await shop.Client.DeleteAsync("/me?keepIdentity=true", Ct)) Assert.True(gone.IsSuccessStatusCode, gone.StatusCode.ToString());
        Assert.False(await StoodThereAsync());
        await factory.ControlPlane.PutBackAsync(Mark);
        Assert.True(await StoodThereAsync());

        await factory.LookAsync();
        await ActivatorUtilities.CreateInstance<AccountErasureService>(factory.Services).RunOnceAsync(Ct);

        Assert.False(await StoodThereAsync());
        Assert.All(factory.Read(db => db.AccountErasures.ToList()), e => Assert.True(e.Done && e.FinishedAt is not null));
        Assert.Equal(RestoreGenerations.None, await GenerationAsync());

        Task<bool> StoodThereAsync() => factory.ControlPlane.ReadAsync(db => db.Sessions.AnyAsync(s => s.Id == shop.SessionId, Ct));
    }

    private async Task<string> GenerationAsync()
    {
        using var scope = factory.Services.CreateScope();
        return await RestoreGenerations.CurrentAsync(scope.ServiceProvider.GetRequiredService<AppDbContext>(), Ct);
    }

    private ConnectorRestoreSettled Settled() => JsonSerializer.Deserialize<ConnectorRestoreSettled>(
        Assert.Single(factory.Read(db => db.AppSettings.Where(s => s.Key.StartsWith(ConnectorRestores.SettledPrefix)).Select(s => s.Value).ToList())))!;

    private List<string> RowsOf(ConnectedShop shop) =>
        factory.Read(db => db.ConnectorSessions.Where(s => s.ConnectionId == shop.ConnectionId).Select(s => s.Id).ToList());

    private static async Task<bool> HeldAsync(ConnectedShop shop) =>
        (await shop.Client.GetFromJsonAsync<JsonArray>("/connectors/sessions", Ct))!.OfType<JsonObject>()
            .Single(s => s["connectionId"]!.GetValue<string>() == shop.ConnectionId)["held"]!.GetValue<bool>();

    private static async Task<(HttpStatusCode Status, string? Code)> SaidAsync(ConnectedShop shop)
    {
        using var sync = await shop.Client.PostAsJsonAsync($"/connectors/{Shop}/sync", new { connectionId = shop.ConnectionId, bundle = shop.Bundle }, Ct);
        return (sync.StatusCode, (await sync.Content.ReadFromJsonAsync<JsonObject>(Ct))?["error"]?["code"]?.GetValue<string>());
    }
}
