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

    /// <summary>A sign-in on this environment's machines that lands the account and a payment, its session live.</summary>
    private async Task ConnectsAsync(Guid user, string sub, string iban, string reference, bool fresh = true)
    {
        if (fresh)
        {
            factory.Write(db => db.ConnectorSessions.Add(new ConnectorSession
            {
                Id = $"ses-{sub}",
                UserId = user,
                Provider = Party,
                ConnectionId = ConnectionOf(sub),
                State = "active",
            }));
        }
        using var scope = factory.Services.CreateScope();
        var ingest = ActivatorUtilities.CreateInstance<ConnectorIngest>(scope.ServiceProvider);
        var fetch = new ConnectorFetch(user, Party, "ING", ConnectionOf(sub), AccountSourceBook.RanOnEnvironment);
        await ingest.IngestAsync(fetch, "account", [Account($"acc_{sub}", iban)], CancellationToken.None);
        await ingest.IngestAsync(fetch, "transaction", [Payment($"acc_{sub}", reference)], CancellationToken.None);
    }

    private void SessionEnds(string sub, string state = "needs_reauth") =>
        factory.Write(db => db.ConnectorSessions.Single(s => s.Id == $"ses-{sub}").State = state);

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
    public async Task A_connection_the_bank_blocked_fetches_nothing_so_the_reader_is_told()
    {
        var home = await HouseholdAsync("blocked", "NL00TEST0000001007");

        SessionEnds("attention-holder-blocked", "blocked");

        Assert.Equal(home.AccountId, Assert.Single((await FeedHeadAsync(home.Reader, home.FeedId)).Attention!).AccountId);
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

    private static async Task<string> PushEndpointAsync(HttpClient client, string tag)
    {
        var endpoint = $"https://fcm.googleapis.com/fcm/send/{tag}";
        Assert.True((await client.PostAsJsonAsync("/me/push-subscriptions", new Munni.Api.Push.SubscribeRequest(endpoint, "p", "a"))).IsSuccessStatusCode);
        return endpoint;
    }

    [Fact]
    public async Task A_reader_who_reconnects_holds_the_same_account_stays_a_reader_of_the_space_and_the_holder_is_told()
    {
        const string iban = "NL00TEST0000001005";
        var home = await HouseholdAsync("join", iban);
        var told = await PushEndpointAsync(home.Holder, "attention-holder-join");
        var self = await PushEndpointAsync(home.Reader, "attention-reader-join");
        factory.Write(db => db.Users.Single(u => u.Id == home.ReaderId).DisplayName = "Made-up Reader");
        SessionEnds("attention-holder-join");
        Assert.Single((await FeedHeadAsync(home.Reader, home.FeedId)).Attention!);

        await ConnectsAsync(home.ReaderId, "attention-reader-join", iban, "reader-row-join");

        // one account, fetched again through the reader's own sign-in, the rows of both in it
        Assert.Equal(1, factory.Read(db => db.EntityRows.Count(r => r.SpaceId == home.FeedId && r.Entity == "account")));
        Assert.Equal(home.AccountId, factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_attention-reader-join").AccountEntityId));
        Assert.Empty((await FeedHeadAsync(home.Reader, home.FeedId)).Attention!);
        var feed = await home.Reader.GetStringAsync($"/sync/{home.FeedId}/pull?since=0");
        Assert.Contains("holder-row-join", feed);
        Assert.Contains("reader-row-join", feed);
        // a holder of the account now, still a reader of the space
        Assert.Contains(await home.Reader.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds") ?? [], f => f.FeedSpaceId == home.FeedId);
        Assert.Equal(SpaceRoles.Reader, factory.Read(db => db.SpaceMembers.Single(m => m.SpaceId == home.SpaceId && m.UserId == home.ReaderId).Role));
        Assert.Equal(SpaceRoles.Reader, (await FeedHeadAsync(home.Reader, home.SpaceId)).Role);

        // the holder is told once; the space's history says who connected it
        var notice = JsonNode.Parse(Assert.Single(factory.Pushes.SentTo(told)))!;
        Assert.Equal(("account-held", "joined", "Made-up Reader", "Made-up joint account"),
            (notice["type"]!.GetValue<string>(), notice["kind"]!.GetValue<string>(), notice["fromName"]!.GetValue<string>(), notice["accountName"]!.GetValue<string>()));
        Assert.Empty(factory.Pushes.SentTo(self));
        var line = Assert.Single((await home.Holder.GetFromJsonAsync<PullResponse>($"/sync/{home.SpaceId}/pull?since=0"))!.Ops, o => o.Entity == "activity");
        Assert.Equal((HolderNotices.JoinActivity, "attention-reader-join", "Made-up Reader", "Made-up joint account"),
            (line.Fields["kind"].GetString(), line.Fields["actorSub"].GetString(), line.Fields["actorName"].GetString(), line.Fields["detail"].GetString()));

        // the next fetch of the same sign-in joins nobody anew, and a payment the holder's sign-in brought before is the same row
        await ConnectsAsync(home.ReaderId, "attention-reader-join", iban, "holder-row-join", fresh: false);
        Assert.Single(factory.Pushes.SentTo(told));
        Assert.Equal(2, factory.Read(db => db.EntityRows.Count(r => r.SpaceId == home.FeedId && r.Entity == "transaction")));
    }

    [Fact]
    public async Task Showing_a_held_account_in_another_space_tells_its_other_holders_and_nobody_else()
    {
        const string iban = "NL00TEST0000001006";
        var home = await HouseholdAsync("attach", iban);
        await ConnectsAsync(home.ReaderId, "attention-reader-attach", iban, "reader-row-attach");
        factory.Write(db => db.Users.Single(u => u.Id == home.ReaderId).DisplayName = "Made-up Reader");
        var told = await PushEndpointAsync(home.Holder, "attention-holder-attach");
        var self = await PushEndpointAsync(home.Reader, "attention-reader-attach");

        var own = $"space_{Guid.NewGuid():N}";
        await SpaceAsync(home.Reader, own);
        Assert.True((await home.Reader.PostAsJsonAsync($"/spaces/{own}/accounts", new AttachAccountRequest(home.FeedId, home.AccountId, "2026-01-01"))).IsSuccessStatusCode);

        var notice = JsonNode.Parse(Assert.Single(factory.Pushes.SentTo(told)))!;
        Assert.Equal(("account-held", "attached", "Made-up Reader", "Made-up household"),
            (notice["type"]!.GetValue<string>(), notice["kind"]!.GetValue<string>(), notice["fromName"]!.GetValue<string>(), notice["spaceName"]!.GetValue<string>()));
        Assert.Empty(factory.Pushes.SentTo(self));

        // stating the link again (its date, its type) is no news
        Assert.True((await home.Reader.PostAsJsonAsync($"/spaces/{own}/accounts", new AttachAccountRequest(home.FeedId, home.AccountId, "2025-06-01"))).IsSuccessStatusCode);
        Assert.Single(factory.Pushes.SentTo(told));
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
