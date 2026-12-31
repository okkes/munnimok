using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Connector.Api.Tests.Infrastructure;
using Connector.Kit.Hosting.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Connectors;

namespace Munni.Api.Tests.Connectors;

/// <summary>#888: a shop that takes each sign-in once. The one it renewed waits at the control plane until a device says it
/// has stored it; this API passes it on and keeps nothing of it.</summary>
public sealed class WaitingSignInTests(HistoryApiFactory factory) : HistorySuite(factory), IClassFixture<HistoryApiFactory>, IDisposable
{
    private readonly HistoryApiFactory factory = factory;

    public void Dispose()
    {
        factory.AnswerLost = null;
        factory.Between = null;
    }

    [Fact]
    public async Task Two_answers_in_a_row_that_never_reach_the_device_cost_no_sign_in()
    {
        var shop = await OrdinaryShopAsync("seal-lost");
        var first = shop.Number;

        await shop.SyncUnheardAsync();
        await shop.SyncUnheardAsync();
        await shop.SyncAsync();

        Assert.Equal(3, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
        Assert.True(shop.Number > first);
        Assert.Equal("active", shop.Row().State);
        Assert.NotNull((await SessionAsync(shop)).PendingBundle);

        Assert.Equal(HttpStatusCode.NoContent, await shop.StoredAsync());
        Assert.Null((await SessionAsync(shop)).PendingBundle);
        await shop.SyncAsync();
        Assert.Null(shop.Row().KeptBundle);
    }

    [Fact]
    public async Task An_answer_lost_between_the_control_plane_and_this_API_costs_no_sign_in()
    {
        var shop = await OrdinaryShopAsync("seal-lost-inside");
        factory.AnswerLost = request => IsFetch(request) ? new HttpRequestException(HttpRequestError.ResponseEnded, "lost on its way") : null;
        using (var broken = await SyncOnceAsync(shop))
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, broken.StatusCode);
        }
        factory.AnswerLost = null;
        await SettledAsync(shop);

        await shop.SyncAsync();

        Assert.Equal(2, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
        Assert.Equal("active", shop.Row().State);
    }

    // a deploy of the control plane between the resume and the fetch: its tickets are gone, the sign-in is not
    [Fact]
    public async Task A_ticket_the_control_plane_forgot_is_asked_for_again_and_is_no_sign_in_that_ended()
    {
        var shop = await OrdinaryShopAsync("seal-ticket");
        var forgotten = 0;
        factory.Between = request =>
        {
            if (!IsFetch(request) || Interlocked.Increment(ref forgotten) > 1) return null;
            var refusal = new HttpResponseMessage(HttpStatusCode.Unauthorized)
            {
                Content = JsonContent.Create(new { error = new { code = "session_expired", retriable = false, user_action = "reauth", message_key = "connect.error.session_expired" } }),
            };
            refusal.Headers.Add(ConnectorClient.TicketHeader, "unknown");
            return refusal;
        };

        await shop.SyncAsync();

        Assert.Equal(2, forgotten);
        Assert.Equal("active", shop.Row().State);
    }

    [Fact]
    public async Task A_device_with_an_older_sign_in_is_refused_without_ending_the_other_ones()
    {
        var phone = await OrdinaryShopAsync("seal-two");
        var laptop = phone.OnAnotherDevice();
        await phone.SyncAsync();
        // behind while the newest waits: it is run on that and arrives at the newest
        await laptop.SyncAsync();
        Assert.True(laptop.Number > phone.Number);
        await phone.StoredAsync();
        Assert.NotNull((await SessionAsync(phone)).PendingBundle);

        await laptop.StoredAsync();
        var reads = HistoryStoreAdapter.ReadsOf(phone.SessionId).Count;
        using (var refused = await SyncOnceAsync(phone))
        {
            Assert.Equal("session_expired", await CodeAsync(refused));
        }

        Assert.Equal(reads, HistoryStoreAdapter.ReadsOf(phone.SessionId).Count);
        Assert.Equal("active", phone.Row().State);
        await laptop.SyncAsync();
    }

    [Fact]
    public async Task On_hold_the_waiting_sign_in_is_handed_to_nobody_and_after_the_owners_word_it_still_works()
    {
        var shop = await OrdinaryShopAsync("seal-held");
        await shop.SyncUnheardAsync();
        var jobId = await LatestJobAsync(shop);
        factory.Write(db => ConnectorGate.HoldAsync(db, db.ConnectorSessions.Single(s => s.Id == shop.SessionId), DateTimeOffset.UtcNow, CancellationToken.None).GetAwaiter().GetResult());
        var reads = HistoryStoreAdapter.ReadsOf(shop.SessionId).Count;

        using (var sync = await SyncOnceAsync(shop)) Assert.Equal(ConnectorGate.HeldCode, await CodeAsync(sync));
        using (var job = await shop.Client.GetAsync($"/connectors/{Shop}/jobs/{jobId}")) Assert.Equal(ConnectorGate.HeldCode, await CodeAsync(job));
        var view = (await shop.Client.GetFromJsonAsync<JsonObject>($"/connectors/{Shop}/login/{shop.SessionId}"))!;
        Assert.Null(view["bundle"]);
        Assert.Null(view["credentialBundle"]);
        Assert.Equal(reads, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
        Assert.NotNull((await SessionAsync(shop)).PendingBundle);

        using (var kept = await shop.Client.PostAsync($"/connectors/{Shop}/sessions/{shop.SessionId}/confirm", null))
        {
            Assert.Equal(HttpStatusCode.NoContent, kept.StatusCode);
        }
        await shop.SyncAsync();
        Assert.Equal("active", shop.Row().State);
    }

    [Fact]
    public async Task A_removed_connection_s_waiting_sign_in_is_handed_to_nobody_also_before_the_control_plane_knows()
    {
        var shop = await OrdinaryShopAsync("seal-removed");
        await shop.SyncUnheardAsync();
        var jobId = await LatestJobAsync(shop);
        var reads = HistoryStoreAdapter.ReadsOf(shop.SessionId).Count;
        factory.Between = _ => throw new HttpRequestException(HttpRequestError.ConnectionError, "away");
        await RemoveAsync(shop);
        factory.Between = null;

        // the control plane still serves the session: only this side knows
        Assert.NotNull((await SessionAsync(shop)).PendingBundle);
        using (var sync = await SyncOnceAsync(shop)) Assert.Equal("unsupported_resource", await CodeAsync(sync));
        using (var job = await shop.Client.GetAsync($"/connectors/{Shop}/jobs/{jobId}")) Assert.Equal("unsupported_resource", await CodeAsync(job));
        using (var login = await shop.Client.GetAsync($"/connectors/{Shop}/login/{shop.SessionId}")) Assert.Equal(HttpStatusCode.NotFound, login.StatusCode);
        Assert.Equal(reads, HistoryStoreAdapter.ReadsOf(shop.SessionId).Count);
    }

    [Fact]
    public async Task An_end_the_control_plane_carried_out_drops_what_waited()
    {
        var shop = await OrdinaryShopAsync("seal-ended");
        await shop.SyncUnheardAsync();

        await RemoveAsync(shop);

        Assert.Null((await SessionAsync(shop)).PendingBundle);
    }

    // a sign-in this relay keeps for its schedule holds no secret of the person's; in the night no device is there to say it
    [Fact]
    public async Task What_the_schedule_keeps_it_says_it_has_stored()
    {
        var shop = await OrdinaryShopAsync("seal-schedule");
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).KeptBundle = shop.Bundle);
        using var scope = factory.Services.CreateScope();
        var row = shop.Row();
        var subject = scope.ServiceProvider.GetRequiredService<ConnectorRelay>().Minter.For(row.UserId);

        var outcome = await scope.ServiceProvider.GetRequiredService<ConnectorSyncService>().SyncAsync(
            row.UserId, subject, Shop, new ConnectorSyncRequest(shop.ConnectionId, shop.Bundle), "native", CancellationToken.None, trigger: "schedule");

        Assert.Equal(200, outcome.Status);
        Assert.NotEqual(shop.Bundle, shop.Row().KeptBundle);
        Assert.Null((await SessionAsync(shop)).PendingBundle);
    }

    /// <summary>A shop whose older receipts are in: a sync is one fetch and starts no run.</summary>
    private async Task<ConnectedShop> OrdinaryShopAsync(string sub)
    {
        var shop = await ShopAsync(sub);
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == shop.SessionId).FetchedTo = Today);
        await shop.StoredAsync();
        return shop;
    }

    private Task<SessionRow> SessionAsync(ConnectedShop shop) =>
        factory.ControlPlane.ReadAsync(db => db.Sessions.AsNoTracking().SingleAsync(s => s.Id == shop.SessionId));

    private Task<string> LatestJobAsync(ConnectedShop shop) =>
        factory.ControlPlane.ReadAsync(db => db.Jobs.Where(j => j.SessionId == shop.SessionId && j.ResourceId != null).Select(j => j.Id).SingleAsync());

    private static Task<HttpResponseMessage> SyncOnceAsync(ConnectedShop shop) =>
        shop.Client.PostAsJsonAsync($"/connectors/{Shop}/sync", new { connectionId = shop.ConnectionId, bundle = shop.Bundle });

    private static async Task RemoveAsync(ConnectedShop shop)
    {
        using var request = new HttpRequestMessage(HttpMethod.Delete, $"/connectors/{Shop}/sessions/{shop.SessionId}")
        {
            Content = JsonContent.Create(new { connectionId = shop.ConnectionId }),
        };
        using var response = await shop.Client.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private static async Task<string?> CodeAsync(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonObject>())?["error"]?["code"]?.GetValue<string>();

    private static bool IsFetch(HttpRequestMessage request) =>
        request.Method == HttpMethod.Get && request.RequestUri!.AbsolutePath.EndsWith("/receipts", StringComparison.Ordinal);
}
