using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

/// <summary>An account a space shows that no connection fetches any more is every member's to see and to reconnect:
/// a reader of the space included, who then holds the account like the one who connected it first.</summary>
public class SharedAccountAttentionTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string Party = "ing-nl";

    private static JsonObject Account(string id, string iban) => new()
    {
        ["id"] = id,
        ["external_id"] = iban,
        ["iban"] = iban,
        ["display_name"] = "Made-up joint account",
        ["currency"] = "EUR",
        ["type"] = "current",
    };

    private static JsonObject Payment(string accountId, string reference) => new()
    {
        ["id"] = $"tx_{reference}",
        ["external_id"] = reference,
        ["account_id"] = accountId,
        ["booked_at"] = "2026-11-20T09:00:00+01:00",
        ["amount"] = new JsonObject { ["value"] = -4250L, ["currency"] = "EUR" },
        ["counterparty"] = new JsonObject { ["name"] = "Made-up Grocer" },
        ["description"] = reference,
    };

    private async Task<Guid> UserAsync(string sub)
    {
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        return factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
    }

    private static string ConnectionOf(string sub) => $"conn-{sub}";

    /// <summary>A sign-in on this environment's machines that lands the account and the payments named, its session live.</summary>
    private async Task ConnectsAsync(Guid user, string sub, string iban, params string[] references)
    {
        factory.Write(db => db.ConnectorSessions.Add(new ConnectorSession
        {
            Id = $"ses-{sub}",
            UserId = user,
            Provider = Party,
            ConnectionId = ConnectionOf(sub),
            State = "active",
        }));
        using var scope = factory.Services.CreateScope();
        var ingest = ActivatorUtilities.CreateInstance<ConnectorIngest>(scope.ServiceProvider);
        var fetch = new ConnectorFetch(user, Party, "ING", ConnectionOf(sub), AccountSourceBook.RanOnEnvironment);
        await ingest.IngestAsync(fetch, "account", [Account($"acc_{sub}", iban)], CancellationToken.None);
        await ingest.IngestAsync(fetch, "transaction", [.. references.Select(r => (JsonNode)Payment($"acc_{sub}", r))], CancellationToken.None);
    }

    private void SessionEnds(string sub) =>
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == $"ses-{sub}").State = "needs_reauth");

    private static async Task SpaceAsync(HttpClient owner, string spaceId)
    {
        var op = new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "space", spaceId,
            new Dictionary<string, JsonElement> { ["name"] = JsonSerializer.SerializeToElement("Made-up household") }, ServerHlc.Now(0));
        Assert.True((await owner.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [op]))).IsSuccessStatusCode);
    }

    private sealed record Household(string SpaceId, string FeedId, string AccountId, HttpClient Holder, HttpClient Reader, Guid HolderId, Guid ReaderId);

    /// <summary>The holder connects the account and attaches it to a space of theirs; the other person only reads that space.</summary>
    private async Task<Household> HouseholdAsync(string tag, string iban)
    {
        var holderSub = $"attention-holder-{tag}";
        var readerSub = $"attention-reader-{tag}";
        var holderId = await UserAsync(holderSub);
        var readerId = await UserAsync(readerSub);
        await ConnectsAsync(holderId, holderSub, iban, $"holder-row-{tag}");
        var feedId = ImportIds.FeedSpaceId(iban);
        var accountId = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == $"acc_{holderSub}").AccountEntityId);
        var holder = factory.ClientFor(holderSub);
        var spaceId = $"space_{Guid.NewGuid():N}";
        await SpaceAsync(holder, spaceId);
        Assert.True((await holder.PostAsJsonAsync($"/spaces/{spaceId}/accounts", new AttachAccountRequest(feedId, accountId, "2026-01-01"))).IsSuccessStatusCode);
        factory.Write(db => db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = readerId, Role = SpaceRoles.Reader }));
        return new Household(spaceId, feedId, accountId, holder, factory.ClientFor(readerSub), holderId, readerId);
    }

    private static async Task<SpaceHead> FeedHeadAsync(HttpClient client, string feedId) =>
        (await client.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!.Single(h => h.SpaceId == feedId);

    [Fact]
    public async Task A_reader_of_the_space_is_told_once_no_connection_fetches_the_account_and_nothing_else_of_it()
    {
        var home = await HouseholdAsync("told", "NL00TEST0000001001");
        Assert.Empty((await FeedHeadAsync(home.Reader, home.FeedId)).Attention!);

        SessionEnds("attention-holder-told");

        var told = Assert.Single((await FeedHeadAsync(home.Reader, home.FeedId)).Attention!);
        Assert.Equal(home.AccountId, told.AccountId);
        Assert.NotNull(told.Since);
        // the state and the day are all that travels: no person, party, connection or reason
        var raw = JsonNode.Parse(await home.Reader.GetStringAsync("/sync/heads"))!.AsArray()
            .Single(h => h!["spaceId"]!.GetValue<string>() == home.FeedId)!["attention"]!.AsArray().Single()!.AsObject();
        Assert.Equal(["accountId", "since"], raw.Select(p => p.Key).Order(StringComparer.Ordinal));
        // the holder's own head says the same; a space that is no feed carries no word at all
        Assert.Single((await FeedHeadAsync(home.Holder, home.FeedId)).Attention!);
        Assert.Null((await FeedHeadAsync(home.Reader, home.SpaceId)).Attention);
    }

    [Fact]
    public async Task An_account_its_holder_removed_the_connection_of_needs_attention_and_one_only_files_fed_never_does()
    {
        var home = await HouseholdAsync("removed", "NL00TEST0000001002");
        using (var scope = factory.Services.CreateScope())
        {
            var disconnector = scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>();
            await disconnector.ForgetSessionAsync(scope.ServiceProvider.GetRequiredService<AppDbContext>().ConnectorSessions.Single(s => s.Id == "ses-attention-holder-removed"));
        }
        Assert.Equal(home.AccountId, Assert.Single((await FeedHeadAsync(home.Reader, home.FeedId)).Attention!).AccountId);

        const string fileIban = "NL00TEST0000001003";
        var importerSub = "attention-importer";
        await UserAsync(importerSub);
        using var importer = factory.ClientFor(importerSub);
        var registered = await (await importer.PostAsJsonAsync("/feeds", new RegisterFeedRequest(null, fileIban))).Content.ReadFromJsonAsync<RegisterFeedResponse>();
        Assert.Empty((await FeedHeadAsync(importer, registered!.FeedSpaceId)).Attention!);
    }

    [Fact]
    public async Task One_holder_whose_sign_in_ended_beside_another_whose_still_fetches_leaves_the_account_fetched()
    {
        var home = await HouseholdAsync("beside", "NL00TEST0000001004");
        await ConnectsAsync(home.ReaderId, "attention-reader-beside", "NL00TEST0000001004", "reader-row-beside");

        SessionEnds("attention-holder-beside");

        Assert.Empty((await FeedHeadAsync(home.Holder, home.FeedId)).Attention!);
        SessionEnds("attention-reader-beside");
        Assert.Single((await FeedHeadAsync(home.Holder, home.FeedId)).Attention!);
    }
}
