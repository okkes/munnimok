using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

// a fetch, a statement import and a removal each leave their mark on the record of who brought which source.
// Own fixture: the mock bank's IBAN feed must not carry another suite's holders
public class AccountSourceRecordingTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string MockBank = "mock-bank-simple";

    /// <summary>the mock ledger's current account (<c>MockBankLedger.CurrentIban</c>)</summary>
    private const string CurrentIban = "NL18MOCK0123456789";

    [Fact]
    public async Task A_fetch_on_this_environments_machine_is_a_proven_source_that_leads_and_its_removal_retires_it()
    {
        const string sub = "source-holder";
        using var client = factory.ClientFor(sub);
        var bundle = await LoginAsync(client, "conn-source");
        await SyncToTheEndAsync(client, "conn-source", bundle);

        var user = factory.Read(db => db.Users.Single(u => u.Sub == sub));
        var reference = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.UserId == user.Id && a.AccountRef == CurrentIban));
        var source = factory.Read(db => db.AccountSources.Single(s =>
            s.UserId == user.Id && s.FeedSpaceId == reference.FeedSpaceId && s.AccountEntityId == reference.AccountEntityId));
        Assert.Equal((SourceKinds.MunniAgent, SourceProofs.Verified, SourceRoles.Primary), (source.Kind, source.Proof, source.Role));
        Assert.Equal((MockBank, "conn-source"), (source.Provider, source.ConnectionId));
        Assert.NotNull(source.ProvenAt);
        Assert.NotNull(source.LastFetchAt);

        var sessionId = factory.Read(db => db.ConnectorSessions.Single(s => s.UserId == user.Id && s.ConnectionId == "conn-source").Id);
        using (var scope = factory.Services.CreateScope())
        {
            Assert.NotNull(await scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>().DisconnectSessionAsync(sessionId));
        }

        var retired = factory.Read(db => db.AccountSources.Single(s => s.Id == source.Id));
        Assert.Equal(SourceRoles.Retired, retired.Role);
        Assert.Equal(DateOnly.FromDateTime(DateTime.UtcNow), retired.CountsUntil);
    }

    [Fact]
    public async Task The_control_plane_places_a_session_by_the_machines_its_runs_ran_on()
    {
        const string sub = "source-placed";
        using var client = factory.ClientFor(sub);
        await LoginAsync(client, "conn-placed");
        var sessionId = factory.Read(db => db.ConnectorSessions.Single(s => s.ConnectionId == "conn-placed").Id);

        using var scope = factory.Services.CreateScope();
        var places = ConnectorRunPlaces.From(scope.ServiceProvider);
        Assert.NotNull(places);
        var placed = await places(["ses_nobody", sessionId], CancellationToken.None);

        Assert.Equal(AccountSourceBook.RanOnEnvironment, placed[sessionId]);
        Assert.Null(placed.GetValueOrDefault("ses_nobody"));
    }

    [Fact]
    public async Task A_statement_import_registered_and_pushed_is_the_importers_file_source()
    {
        const string sub = "source-importer";
        const string iban = "NL00TEST0000000042";
        var feedId = ImportIds.FeedSpaceId(iban);
        using var client = factory.ClientFor(sub);

        using (var registered = await client.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feedId, iban)))
        {
            Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        }
        var user = factory.Read(db => db.Users.Single(u => u.Sub == sub));
        var created = factory.Read(db => db.AccountSources.Single(s => s.FeedSpaceId == feedId));
        Assert.Equal((ImportIds.AccountId(iban), user.Id), (created.AccountEntityId, created.UserId));

        var forked = ImportIds.ImportAccountId(iban);
        using (var pushed = await client.PostAsJsonAsync($"/sync/{feedId}/push", new PushRequest("dev1",
               [
                   new SyncOpDto(Guid.NewGuid().ToString("N"), feedId, "account", forked,
                       new Dictionary<string, JsonElement> { ["source"] = JsonSerializer.SerializeToElement(AccountSourceBook.FileProvider) }, ServerHlc.Now(0)),
                   new SyncOpDto(Guid.NewGuid().ToString("N"), feedId, "transaction", Guid.NewGuid().ToString(),
                       new Dictionary<string, JsonElement>
                       {
                           ["accountId"] = JsonSerializer.SerializeToElement(forked),
                           ["importBatchId"] = JsonSerializer.SerializeToElement("batch-1"),
                       }, ServerHlc.Now(1)),
               ])))
        {
            Assert.Equal(HttpStatusCode.OK, pushed.StatusCode);
        }

        var sources = factory.Read(db => db.AccountSources.Where(s => s.FeedSpaceId == feedId).ToList());
        Assert.Equal(
            new[] { ImportIds.AccountId(iban), forked }.Order(StringComparer.Ordinal),
            sources.Select(s => s.AccountEntityId).Order(StringComparer.Ordinal));
        Assert.All(sources, s => Assert.Equal(
            (user.Id, SourceKinds.File, SourceProofs.Asserted, SourceRoles.History, AccountSourceBook.FileProvider),
            (s.UserId, s.Kind, s.Proof, s.Role, s.Provider)));
    }

    private static async Task<string> LoginAsync(HttpClient client, string connectionId)
    {
        using var login = await client.PostAsJsonAsync($"/connectors/{MockBank}/login", new
        {
            connectionId,
            inputs = new Dictionary<string, string> { ["username"] = "shopper", ["password"] = "not-a-real-password" },
        });
        var view = await login.Content.ReadFromJsonAsync<JsonObject>();
        Assert.True(login.StatusCode == HttpStatusCode.OK, view!.ToJsonString());
        return view["bundle"]!.GetValue<string>();
    }

    private static async Task SyncToTheEndAsync(HttpClient client, string connectionId, string bundle)
    {
        using var sync = await client.PostAsJsonAsync($"/connectors/{MockBank}/sync", new { connectionId, bundle });
        var status = sync.StatusCode;
        var body = await sync.Content.ReadFromJsonAsync<JsonObject>();
        while (status == HttpStatusCode.Accepted)
        {
            var jobId = body!["jobId"]!.GetValue<string>();
            var clock = System.Diagnostics.Stopwatch.StartNew();
            while (body["state"]?.GetValue<string>() != "succeeded" && clock.Elapsed < TimeSpan.FromSeconds(30))
            {
                await Task.Delay(100);
                body = await client.GetFromJsonAsync<JsonObject>($"/connectors/{MockBank}/jobs/{jobId}");
                Assert.False(body!["state"]?.GetValue<string>() is "failed" or "expired", body.ToJsonString());
            }
            using var collect = await client.PostAsJsonAsync($"/connectors/{MockBank}/jobs/{jobId}/collect", new { bundle });
            status = collect.StatusCode;
            body = await collect.Content.ReadFromJsonAsync<JsonObject>();
        }
        Assert.True(status == HttpStatusCode.OK, body!.ToJsonString());
    }
}
