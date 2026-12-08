using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Connectors;

namespace Munni.Api.Tests.Connectors;

/// <summary>#668: an IBAN is no proof of whose account it is. A person who only NAMES an IBAN — in a statement they
/// import, or through an agent they run themselves — must never come to read what its holder's bank delivered.</summary>
public class FeedOwnershipTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    // both describe the fixed behaviour and fail on today's; the fix needs a stored mark the owner has yet to decide on
    private const string Held = "F-01 waits for the owner's decision (PENTEST.md, held list)";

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

    private async Task HolderConnectsAsync(string holderSub, Guid holder, string iban, string marker)
    {
        using (var scope = factory.Services.CreateScope())
        {
            var ingest = ActivatorUtilities.CreateInstance<ConnectorIngest>(scope.ServiceProvider);
            await ingest.IngestAsync(holder, "ing-nl", "ING", $"conn-{holderSub}", "account", [Account($"acc_{holderSub}", iban)], CancellationToken.None);
            await ingest.IngestAsync(holder, "ing-nl", "ING", $"conn-{holderSub}", "transaction", [Payment($"acc_{holderSub}", marker)], CancellationToken.None);
        }
        // the holder's own view has the row: what the other person must not get
        using var own = factory.ClientFor(holderSub);
        Assert.Contains(marker, await own.GetStringAsync($"/sync/{ImportIds.FeedSpaceId(iban)}/pull?since=0"));
    }

    [Fact(Skip = Held)]
    public async Task An_account_that_only_names_a_holders_iban_opens_none_of_the_holders_rows()
    {
        const string iban = "NL02PENT0000000001";
        const string marker = "holder-only-row-join";
        var holder = await UserAsync("feed-holder-join");
        var other = await UserAsync("feed-namer-join");
        await HolderConnectsAsync("feed-holder-join", holder, iban, marker);

        // what a self-run agent hands back for its owner: an account with any IBAN it likes
        using (var scope = factory.Services.CreateScope())
        {
            var ingest = ActivatorUtilities.CreateInstance<ConnectorIngest>(scope.ServiceProvider);
            await ingest.IngestAsync(other, "ing-nl", "ING", "conn-namer", "account", [Account("acc_namer", iban)], CancellationToken.None);
        }

        using var client = factory.ClientFor("feed-namer-join");
        using var pull = await client.GetAsync($"/sync/{ImportIds.FeedSpaceId(iban)}/pull?since=0");
        var body = await pull.Content.ReadAsStringAsync();
        Assert.DoesNotContain(marker, body);
        Assert.Equal(HttpStatusCode.Forbidden, pull.StatusCode);
    }

    [Fact(Skip = Held)]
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
}
