using System.Net;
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

/// <summary>#668: an IBAN is no proof of whose account it is. A person who only NAMES an IBAN — in a statement they
/// import, or through an agent they run themselves — must never come to read what its holder's bank delivered. Only a
/// source munni vouches for (an aggregator's consent, a sign-in on its own machines) shares an IBAN's feed.</summary>
public class FeedOwnershipTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private static JsonObject Account(string id, string iban) => new()
    {
        ["id"] = id,
        ["external_id"] = iban,
        ["iban"] = iban,
        ["display_name"] = "Betaalrekening",
        ["currency"] = "EUR",
        ["type"] = "current",
    };

    private static JsonObject Payment(string accountId, string description) => new()
    {
        ["id"] = $"tx_{description}",
        ["external_id"] = $"ref-{description}",
        ["account_id"] = accountId,
        ["booked_at"] = "2026-11-20T09:00:00+01:00",
        ["amount"] = new JsonObject { ["value"] = -4250L, ["currency"] = "EUR" },
        ["counterparty"] = new JsonObject { ["name"] = "Made-up Grocer" },
        ["description"] = description,
    };

    private async Task<Guid> UserAsync(string sub)
    {
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        return factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
    }

    /// <summary>A bank fetch landing an account and one row: run on this environment's machines, or on the person's own.</summary>
    private async Task ConnectsAsync(Guid user, string sub, string iban, string marker, string ranOn)
    {
        using var scope = factory.Services.CreateScope();
        var ingest = ActivatorUtilities.CreateInstance<ConnectorIngest>(scope.ServiceProvider);
        var fetch = new ConnectorFetch(user, "ing-nl", "ING", $"conn-{sub}-{ranOn}", ranOn);
        await ingest.IngestAsync(fetch, "account", [Account($"acc_{sub}_{ranOn}", iban)], CancellationToken.None);
        await ingest.IngestAsync(fetch, "transaction", [Payment($"acc_{sub}_{ranOn}", marker)], CancellationToken.None);
    }

    private async Task HolderConnectsAsync(string holderSub, Guid holder, string iban, string marker)
    {
        await ConnectsAsync(holder, holderSub, iban, marker, AccountSourceBook.RanOnEnvironment);
        // the holder's own view has the row: what the other person must not get
        using var own = factory.ClientFor(holderSub);
        Assert.Contains(marker, await own.GetStringAsync($"/sync/{ImportIds.FeedSpaceId(iban)}/pull?since=0"));
    }

    private static SyncOpDto Imported(string feedId, string marker) => new(
        Guid.NewGuid().ToString("N"), feedId, "transaction", Guid.NewGuid().ToString(),
        new Dictionary<string, JsonElement>
        {
            ["description"] = JsonSerializer.SerializeToElement(marker),
            ["importBatchId"] = JsonSerializer.SerializeToElement("batch-1"),
        },
        ServerHlc.Now(0));

    private static async Task<RegisterFeedResponse> RegisterAsync(HttpClient client, string iban)
    {
        using var registered = await client.PostAsJsonAsync("/feeds", new RegisterFeedRequest(null, iban));
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        return (await registered.Content.ReadFromJsonAsync<RegisterFeedResponse>())!;
    }

    /// <summary>The claimer registers the IBAN first and pushes one imported row, then the holder connects for real.</summary>
    private async Task<(HttpClient Claimer, Guid ClaimerId, Guid HolderId)> ClaimedThenConnectedAsync(string tag, string iban, string claimerRow, string holderRow)
    {
        var claimerSub = $"feed-claimer-{tag}";
        var claimerId = await UserAsync(claimerSub);
        var holderId = await UserAsync($"feed-holder-{tag}");
        var claimer = factory.ClientFor(claimerSub);
        var feedId = ImportIds.FeedSpaceId(iban);
        Assert.Equal(new RegisterFeedResponse(feedId, true), await RegisterAsync(claimer, iban));
        Assert.True((await claimer.PostAsJsonAsync($"/sync/{feedId}/push", new PushRequest("dev1", [Imported(feedId, claimerRow)]))).IsSuccessStatusCode);
        await HolderConnectsAsync($"feed-holder-{tag}", holderId, iban, holderRow);
        return (claimer, claimerId, holderId);
    }

    [Fact]
    public async Task An_account_that_only_names_a_holders_iban_opens_none_of_the_holders_rows()
    {
        const string iban = "NL02PENT0000000001";
        const string marker = "holder-only-row-join";
        var holder = await UserAsync("feed-holder-join");
        var other = await UserAsync("feed-namer-join");
        await HolderConnectsAsync("feed-holder-join", holder, iban, marker);

        // what a self-run agent hands back for its owner: an account with any IBAN it likes
        await ConnectsAsync(other, "feed-namer-join", iban, "namer-own-row", AccountSourceBook.RanOnOwnMachine);

        using var client = factory.ClientFor("feed-namer-join");
        using var pull = await client.GetAsync($"/sync/{ImportIds.FeedSpaceId(iban)}/pull?since=0");
        var body = await pull.Content.ReadAsStringAsync();
        Assert.DoesNotContain(marker, body);
        Assert.Equal(HttpStatusCode.Forbidden, pull.StatusCode);

        // the agent's rows land in that person's own copy, under ids no row of the shared feed has
        var own = ImportIds.PersonalFeedSpaceId(iban, "feed-namer-join");
        Assert.Contains("namer-own-row", await client.GetStringAsync($"/sync/{own}/pull?since=0"));
        Assert.True(factory.Read(db => db.EntityRows.Any(r => r.SpaceId == own && r.Entity == "account" && r.EntityId == ImportIds.ForkAccountId(iban, own))));
        Assert.False(factory.Read(db => db.FeedOwners.Any(o => o.FeedSpaceId == ImportIds.FeedSpaceId(iban) && o.UserId == other)));
    }

    [Fact]
    public async Task A_feed_claimed_for_an_iban_before_its_holder_connects_shows_the_claimer_nothing_of_the_holders()
    {
        const string iban = "NL02PENT0000000002";
        const string marker = "holder-only-row-claim";
        var holder = await UserAsync("feed-holder-claim");
        await UserAsync("feed-claimer");
        var feedId = ImportIds.FeedSpaceId(iban);

        using var claimer = factory.ClientFor("feed-claimer");
        using var claim = await claimer.PostAsJsonAsync("/feeds", new { feedSpaceId = feedId, accountRef = iban });
        Assert.Equal(HttpStatusCode.OK, claim.StatusCode);

        await HolderConnectsAsync("feed-holder-claim", holder, iban, marker);

        using var pull = await claimer.GetAsync($"/sync/{feedId}/pull?since=0");
        var body = await pull.Content.ReadAsStringAsync();
        Assert.DoesNotContain(marker, body);
    }

    [Fact]
    public async Task A_verified_holder_caps_who_held_the_feed_before_at_what_it_held_and_hands_nothing_past_it()
    {
        const string iban = "NL00TEST0000000301";
        var feedId = ImportIds.FeedSpaceId(iban);
        var (claimer, claimerId, holderId) = await ClaimedThenConnectedAsync("cap", iban, "claimer-own-row", "holder-row-cap");

        var pulled = await claimer.GetFromJsonAsync<PullResponse>($"/sync/{feedId}/pull?since=0");
        Assert.Single(pulled!.Ops);
        Assert.Equal(1, pulled.LatestSeq);
        Assert.DoesNotContain("holder-row-cap", JsonSerializer.Serialize(pulled));
        Assert.Equal(HttpStatusCode.NoContent, (await claimer.GetAsync($"/sync/{feedId}/bootstrap")).StatusCode);
        var head = (await claimer.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!.Single(h => h.SpaceId == feedId);
        Assert.Equal((1L, SpaceRoles.Reader), (head.LatestSeq, head.Role));

        using var pushed = await claimer.PostAsJsonAsync($"/sync/{feedId}/push", new PushRequest("dev1", [Imported(feedId, "late-claimer-row")]));
        Assert.Equal(HttpStatusCode.Forbidden, pushed.StatusCode);
        Assert.Contains(SpaceRoles.ReadOnlyError, await pushed.Content.ReadAsStringAsync());
        Assert.Equal(ImportIds.PersonalFeedSpaceId(iban, "feed-claimer-cap"), (await RegisterAsync(claimer, iban)).FeedSpaceId);
        Assert.DoesNotContain(await claimer.GetFromJsonAsync<List<MyFeedDto>>("/me/feeds") ?? [], f => f.FeedSpaceId == feedId);

        Assert.Equal(holderId, factory.Read(db => db.FeedSpaces.Single(f => f.Id == feedId).OwnerUserId));
        Assert.Equal(1L, factory.Read(db => db.FeedOwners.Single(o => o.FeedSpaceId == feedId && o.UserId == claimerId).ReadCapSeq));
    }

    [Fact]
    public async Task A_capped_holder_who_brings_a_verified_source_of_their_own_reads_the_whole_feed_again()
    {
        const string iban = "NL00TEST0000000302";
        var feedId = ImportIds.FeedSpaceId(iban);
        var (claimer, claimerId, _) = await ClaimedThenConnectedAsync("lift", iban, "claimer-row-lift", "holder-row-lift");

        await ConnectsAsync(claimerId, "feed-claimer-lift", iban, "claimer-bank-row", AccountSourceBook.RanOnEnvironment);

        var body = await claimer.GetStringAsync($"/sync/{feedId}/pull?since=0");
        Assert.Contains("holder-row-lift", body);
        // a second connection of the same kind waits as the account's standby: its rows are the primary's to tell
        Assert.DoesNotContain("claimer-bank-row", body);
        Assert.Null(factory.Read(db => db.FeedOwners.Single(o => o.FeedSpaceId == feedId && o.UserId == claimerId).ReadCapSeq));
        Assert.True((await claimer.PostAsJsonAsync($"/sync/{feedId}/push", new PushRequest("dev1", [Imported(feedId, "claimer-later")]))).IsSuccessStatusCode);
    }

    // the household rule is unchanged: a space the verified holder attached the account to reads it whole for its members;
    // a space the capped holder attached it to reads no further than that holder may
    [Fact]
    public async Task An_attachment_reads_no_further_than_the_holder_who_made_it()
    {
        const string iban = "NL00TEST0000000303";
        var feedId = ImportIds.FeedSpaceId(iban);
        var claimerSub = "feed-claimer-attach";
        await UserAsync(claimerSub);
        var claimer = factory.ClientFor(claimerSub);
        await RegisterAsync(claimer, iban);
        var claimersSpace = $"space_{Guid.NewGuid():N}";
        await SpaceAsync(claimer, claimersSpace);
        Assert.True((await claimer.PostAsJsonAsync($"/spaces/{claimersSpace}/accounts", new AttachAccountRequest(feedId, ImportIds.AccountId(iban), "2026-01-01"))).IsSuccessStatusCode);

        var holderId = await UserAsync("feed-holder-attach");
        await HolderConnectsAsync("feed-holder-attach", holderId, iban, "holder-row-attach");
        Assert.DoesNotContain("holder-row-attach", await claimer.GetStringAsync($"/sync/{feedId}/pull?since=0"));

        var household = $"space_{Guid.NewGuid():N}";
        using var holder = factory.ClientFor("feed-holder-attach");
        await SpaceAsync(holder, household);
        Assert.True((await holder.PostAsJsonAsync($"/spaces/{household}/accounts", new AttachAccountRequest(feedId, ImportIds.AccountId(iban), "2026-01-01"))).IsSuccessStatusCode);
        var claimerId = factory.Read(db => db.Users.Single(u => u.Sub == claimerSub).Id);
        factory.Write(db => db.SpaceMembers.Add(new SpaceMember { SpaceId = household, UserId = claimerId, Role = SpaceRoles.Contributor }));

        Assert.Contains("holder-row-attach", await claimer.GetStringAsync($"/sync/{feedId}/pull?since=0"));
    }

    // each way a person reaches a feed is judged by itself: what they held before the cap stays theirs whatever its
    // date, a space they only read hands them the rest from its date on, and writing a space of their own adds nothing
    [Fact]
    public async Task A_capped_holder_who_only_reads_a_space_of_the_verified_holder_reads_from_that_spaces_date_and_keeps_what_they_held()
    {
        const string iban = "NL00TEST0000000306";
        var feedId = ImportIds.FeedSpaceId(iban);
        var claimerSub = "feed-claimer-date";
        var claimerId = await UserAsync(claimerSub);
        using var claimer = factory.ClientFor(claimerSub);
        await RegisterAsync(claimer, iban);
        var held = Imported(feedId, "claimer-row-date") with { Fields = new() { ["date"] = JsonSerializer.SerializeToElement("2025-03-01"), ["description"] = JsonSerializer.SerializeToElement("claimer-row-date") } };
        Assert.True((await claimer.PostAsJsonAsync($"/sync/{feedId}/push", new PushRequest("dev1", [held]))).IsSuccessStatusCode);
        var own = $"space_{Guid.NewGuid():N}";
        await SpaceAsync(claimer, own);
        Assert.True((await claimer.PostAsJsonAsync($"/spaces/{own}/accounts", new AttachAccountRequest(feedId, ImportIds.AccountId(iban), "2020-01-01"))).IsSuccessStatusCode);

        var holderId = await UserAsync("feed-holder-date");
        await HolderConnectsAsync("feed-holder-date", holderId, iban, "holder-row-date");
        var household = $"space_{Guid.NewGuid():N}";
        using var holder = factory.ClientFor("feed-holder-date");
        await SpaceAsync(holder, household);
        Assert.True((await holder.PostAsJsonAsync($"/spaces/{household}/accounts", new AttachAccountRequest(feedId, ImportIds.AccountId(iban), "2026-12-01"))).IsSuccessStatusCode);
        factory.Write(db => db.SpaceMembers.Add(new SpaceMember { SpaceId = household, UserId = claimerId, Role = SpaceRoles.Reader }));

        var body = await claimer.GetStringAsync($"/sync/{feedId}/pull?since=0");
        Assert.Contains("claimer-row-date", body);
        Assert.DoesNotContain("holder-row-date", body);
        var head = (await claimer.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!.Single(h => h.SpaceId == feedId);
        Assert.Equal(("2026-12-01", true), (head.ReadableFrom, head.ReadsOlder));
        Assert.Equal(HttpStatusCode.NoContent, (await claimer.GetAsync($"/sync/{feedId}/bootstrap")).StatusCode);

        // the space's date moved before the holder's row: that row comes, by the space's way
        Assert.True((await holder.PostAsJsonAsync($"/spaces/{household}/accounts", new AttachAccountRequest(feedId, ImportIds.AccountId(iban), "2026-11-01"))).IsSuccessStatusCode);
        Assert.Contains("holder-row-date", await claimer.GetStringAsync($"/sync/{feedId}/pull?since=0"));
    }

    // the owner's earlier ruling: their source is retired, never erased, and the account stays theirs to read
    [Fact]
    public async Task A_holder_who_removed_their_own_verified_connection_keeps_reading_the_joint_account()
    {
        const string iban = "NL00TEST0000000304";
        var feedId = ImportIds.FeedSpaceId(iban);
        var first = await UserAsync("feed-joint-first");
        var second = await UserAsync("feed-joint-second");
        await HolderConnectsAsync("feed-joint-first", first, iban, "joint-row-before");
        // the co-owner's own connection joins as the account's standby
        await ConnectsAsync(second, "feed-joint-second", iban, "joint-row-second", AccountSourceBook.RanOnEnvironment);

        using (var scope = factory.Services.CreateScope())
        {
            var disconnector = scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>();
            await disconnector.ForgetConnectionAsync(second, "ing-nl", $"conn-feed-joint-second-{AccountSourceBook.RanOnEnvironment}");
        }
        await ConnectsAsync(first, "feed-joint-first", iban, "joint-row-after", AccountSourceBook.RanOnEnvironment);

        using var client = factory.ClientFor("feed-joint-second");
        Assert.Contains("joint-row-after", await client.GetStringAsync($"/sync/{feedId}/pull?since=0"));
        Assert.All(factory.Read(db => db.AccountSources.Where(s => s.UserId == second && s.FeedSpaceId == feedId).ToList()),
            s => Assert.Equal(SourceRoles.Retired, s.Role));
    }

    [Fact]
    public async Task A_feed_whose_owner_is_gone_is_taken_over_by_the_next_verified_connection_of_the_account()
    {
        const string iban = "NL00TEST0000000305";
        var feedId = ImportIds.FeedSpaceId(iban);
        var goneSub = "feed-owner-gone";
        await UserAsync(goneSub);
        using (var gone = factory.ClientFor(goneSub)) await RegisterAsync(gone, iban);
        factory.Write(db => db.Users.Remove(db.Users.Single(u => u.Sub == goneSub)));

        var next = await UserAsync("feed-owner-next");
        await HolderConnectsAsync("feed-owner-next", next, iban, "next-row");

        Assert.Equal(next, factory.Read(db => db.FeedSpaces.Single(f => f.Id == feedId).OwnerUserId));
    }

    private static async Task SpaceAsync(HttpClient owner, string spaceId)
    {
        var op = new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "space", spaceId,
            new Dictionary<string, JsonElement> { ["name"] = JsonSerializer.SerializeToElement("Made-up household") }, ServerHlc.Now(0));
        Assert.True((await owner.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [op]))).IsSuccessStatusCode);
    }
}
