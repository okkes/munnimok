using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using BankConnector.Adapters.MockBank;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;

namespace Munni.Api.Tests.Connectors;

// several connections may reach one account: one is its primary, the others wait as standby. Each story has a control
// plane of its own: the stand-in bank's IBANs are the same for everyone, so stories sharing one would share the feed
internal static class PrimaryStory
{
    internal const string Consent = MockBankConsentAdapter.ProviderId;

    internal static readonly string Current = ImportIds.Normalize(MockBankLedger.CurrentIban);

    internal static Task<int> RunAsync(ConnectorApiFactory factory) =>
        factory.Services.GetRequiredService<ConnectorScheduleService>().RunOnceAsync(CancellationToken.None);

    internal static async Task PatchAsync(ConnectorApiFactory factory, string sessionId, Action<ConnectorSession> patch)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        patch(await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.SingleAsync(db.ConnectorSessions, s => s.Id == sessionId));
        await db.SaveChangesAsync();
    }

    internal static ConnectorAccountRef CurrentAccount(ConnectorApiFactory factory, Guid userId) =>
        factory.Read(db => db.ConnectorAccountRefs.First(a => a.UserId == userId && a.AccountRef == Current));

    internal static AccountSource Source(ConnectorApiFactory factory, ConnectorAccountRef account, string connectionId) =>
        factory.Read(db => db.AccountSources.Single(s =>
            s.FeedSpaceId == account.FeedSpaceId && s.AccountEntityId == account.AccountEntityId && s.ConnectionId == connectionId));

    internal static List<JsonElement> RowsFetchedBy(ConnectorApiFactory factory, string feedSpaceId, string connectionId) =>
        [.. factory.Read(db => db.EntityRows.Where(r => r.SpaceId == feedSpaceId && r.Entity == "transaction" && !r.Deleted).Select(r => r.DataJson).ToList())
            .Select(json => JsonDocument.Parse(json).RootElement)
            .Where(row => row.TryGetProperty(ConnectorIngest.FetchedByField, out var by) && by.GetString() == connectionId)];

    internal static JsonElement AccountRow(ConnectorApiFactory factory, ConnectorAccountRef account) =>
        JsonDocument.Parse(factory.Read(db => db.EntityRows.Single(r => r.SpaceId == account.FeedSpaceId && r.Entity == "account" && r.EntityId == account.AccountEntityId).DataJson)).RootElement;
}

public class StandbyBudgetTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private int Spent() => factory.Read(db => db.BankFetchDays.Where(d => d.Provider == PrimaryStory.Consent && d.AccountRef == PrimaryStory.Current).Sum(d => d.Count));

    [Fact]
    public async Task A_second_connection_to_the_same_accounts_waits_as_standby_and_spends_none_of_their_daily_fetches()
    {
        const string sub = "standby-budget";
        var (first, userId) = await ConsentConnect.ConnectAsync(factory, sub, "conn-first");
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));
        var (second, _) = await ConsentConnect.ConnectAsync(factory, sub, "conn-second");
        // its connect day tells which accounts it reaches; it fetches none of their rows
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));

        var account = PrimaryStory.CurrentAccount(factory, userId);
        Assert.Equal(SourceRoles.Primary, PrimaryStory.Source(factory, account, "conn-first").Role);
        Assert.All(factory.Read(db => db.AccountSources.Where(s => s.ConnectionId == "conn-second").ToList()), s => Assert.Equal(SourceRoles.Standby, s.Role));
        Assert.NotEmpty(PrimaryStory.RowsFetchedBy(factory, account.FeedSpaceId, "conn-first"));
        Assert.Empty(PrimaryStory.RowsFetchedBy(factory, account.FeedSpaceId, "conn-second"));
        Assert.Equal(1, factory.Read(db => db.AccountSources.Count(s => s.AccountEntityId == account.AccountEntityId && s.Role == SourceRoles.Primary)));

        // both due at once: only the primary costs the account a fetch
        var spent = Spent();
        await PrimaryStory.PatchAsync(factory, first, s => s.LastScheduledSyncAt = null);
        await PrimaryStory.PatchAsync(factory, second, s => s.LastScheduledSyncAt = null);
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));
        Assert.Equal(spent + 1, Spent());
        Assert.Null(factory.Read(db => db.ConnectorSessions.Single(s => s.Id == second).LastScheduledSyncAt));
        Assert.NotNull(factory.Read(db => db.ConnectorSessions.Single(s => s.Id == first).LastScheduledSyncAt));
    }
}

public class StandbyTakeOverTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    [Fact]
    public async Task When_the_primarys_consent_ends_the_standby_takes_over_and_its_rows_count_from_a_fortnight_before()
    {
        const string sub = "standby-takeover";
        var (lead, userId) = await ConsentConnect.ConnectAsync(factory, sub, "conn-lead");
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));
        var (waiting, _) = await ConsentConnect.ConnectAsync(factory, sub, "conn-wait");
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));

        await PrimaryStory.PatchAsync(factory, lead, s =>
        {
            s.State = "needs_reauth";
            s.KeptBundle = null;
        });
        await PrimaryStory.PatchAsync(factory, waiting, s => s.LastScheduledSyncAt = null);
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));

        var account = PrimaryStory.CurrentAccount(factory, userId);
        var heir = PrimaryStory.Source(factory, account, "conn-wait");
        var from = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(-AccountSourceBook.OverlapDays);
        Assert.Equal((SourceRoles.Primary, SwitchReasons.Ended, from), (heir.Role, heir.PrimaryBecause, heir.CountsFrom));
        Assert.Equal(SourceRoles.Standby, PrimaryStory.Source(factory, account, "conn-lead").Role);

        // the stand-in bank names a payment alike for every consent: a row the lead already wrote stays the lead's
        var rows = PrimaryStory.RowsFetchedBy(factory, account.FeedSpaceId, "conn-wait");
        Assert.All(rows, row => Assert.True(
            DateOnly.ParseExact(row.GetProperty("date").GetString()![..10], "yyyy-MM-dd", CultureInfo.InvariantCulture) >= from));

        var view = PrimaryStory.AccountRow(factory, account);
        var switched = view.GetProperty(AccountSourceView.SwitchField);
        Assert.Equal(("ended", "conn-lead", "conn-wait"), (
            switched.GetProperty("reason").GetString(),
            switched.GetProperty("from").GetProperty("connectionId").GetString(),
            switched.GetProperty("to").GetProperty("connectionId").GetString()));
        Assert.Equal("conn-wait", view.GetProperty("connectionId").GetString());
    }
}

public class PrimaryChoiceTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    [Fact]
    public async Task A_holder_makes_a_standby_the_primary_and_nobody_who_does_not_hold_the_account_can()
    {
        const string sub = "primary-chooser";
        var (first, userId) = await ConsentConnect.ConnectAsync(factory, sub, "conn-a");
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));
        await ConsentConnect.ConnectAsync(factory, sub, "conn-b");
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));
        var account = PrimaryStory.CurrentAccount(factory, userId);
        var standby = PrimaryStory.Source(factory, account, "conn-b");
        var url = $"/feeds/{account.FeedSpaceId}/accounts/{account.AccountEntityId}/primary";

        using var stranger = factory.ClientFor("primary-stranger");
        Assert.True((await stranger.GetAsync("/connectors")).IsSuccessStatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.PostAsJsonAsync(url, new ChoosePrimaryRequest(standby.Id))).StatusCode);
        using var client = factory.ClientFor(sub);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync(url, new ChoosePrimaryRequest(Guid.NewGuid()))).StatusCode);

        using var chosen = await client.PostAsJsonAsync(url, new ChoosePrimaryRequest(standby.Id));
        Assert.Equal(HttpStatusCode.OK, chosen.StatusCode);
        Assert.NotNull((await chosen.Content.ReadFromJsonAsync<ChoosePrimaryResponse>())!.Since);
        Assert.Equal((SourceRoles.Primary, SwitchReasons.Chosen), (PrimaryStory.Source(factory, account, "conn-b").Role, PrimaryStory.Source(factory, account, "conn-b").PrimaryBecause));
        Assert.Equal(SourceRoles.Standby, PrimaryStory.Source(factory, account, "conn-a").Role);
        Assert.Equal("chosen", PrimaryStory.AccountRow(factory, account).GetProperty(AccountSourceView.SwitchField).GetProperty("reason").GetString());

        // the one that now waits lost its sign-in: it leads again only once it is reconnected
        await PrimaryStory.PatchAsync(factory, first, s => s.State = "needs_reauth");
        using var back = await client.PostAsJsonAsync(url, new ChoosePrimaryRequest(PrimaryStory.Source(factory, account, "conn-a").Id));
        Assert.Equal(HttpStatusCode.Conflict, back.StatusCode);
        Assert.Contains("source_not_live", await back.Content.ReadAsStringAsync());
    }

    private static JsonObject Account(string id, string iban) => new()
    {
        ["id"] = id,
        ["external_id"] = iban,
        ["iban"] = iban,
        ["display_name"] = "Betaalrekening",
        ["currency"] = "EUR",
        ["type"] = "current",
    };

    private static JsonObject Payment(string accountId, string reference, DateOnly day) => new()
    {
        ["id"] = $"txn_{reference}",
        ["external_id"] = reference,
        ["account_id"] = accountId,
        ["booked_at"] = day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        ["amount"] = new JsonObject { ["value"] = -2_500L, ["currency"] = "EUR" },
        ["counterparty"] = new JsonObject { ["name"] = "Made-up Bakery" },
        ["description"] = reference,
    };

    [Fact]
    public async Task Only_the_primarys_rows_land_and_after_a_switch_only_from_a_fortnight_before_it()
    {
        const string sub = "primary-rows";
        const string iban = "NL00TEST0000000801";
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        var ct = CancellationToken.None;
        var feed = ImportIds.FeedSpaceId(iban);
        bool Landed(string reference) => factory.Read(db => db.EntityRows.Any(r => r.SpaceId == feed && r.Entity == "transaction" && r.DataJson.Contains(reference)));

        await ingest.IngestAsync(userId, "enablebanking", "Enable Banking", "conn-eb", "account", [Account("acc_rows_eb", iban)], ct);
        await ingest.IngestAsync(userId, "gocardless", "GoCardless", "conn-gc", "account", [Account("acc_rows_gc", iban)], ct);
        await ingest.IngestAsync(userId, "enablebanking", "Enable Banking", "conn-eb", "transaction", [Payment("acc_rows_eb", "EB-ONE", today)], ct);
        var waiting = await ingest.IngestAsync(userId, "gocardless", "GoCardless", "conn-gc", "transaction", [Payment("acc_rows_gc", "GC-ONE", today)], ct);
        Assert.Equal(0, waiting.Counts.Transactions);
        Assert.True(Landed("EB-ONE"));
        Assert.False(Landed("GC-ONE"));
        Assert.Contains($"\"{ConnectorIngest.FetchedByField}\":\"conn-eb\"", factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feed && r.DataJson.Contains("EB-ONE")).DataJson));

        var account = factory.Read(db => db.ConnectorAccountRefs.Single(a => a.Id == "acc_rows_gc"));
        var gc = PrimaryStory.Source(factory, account, "conn-gc");
        using var chosen = await client.PostAsJsonAsync($"/feeds/{feed}/accounts/{account.AccountEntityId}/primary", new ChoosePrimaryRequest(gc.Id));
        Assert.Equal(HttpStatusCode.OK, chosen.StatusCode);

        // each fetch is a scope of its own, as the relay's are
        using var later = factory.Services.CreateScope();
        var next = later.ServiceProvider.GetRequiredService<ConnectorIngest>();
        await next.IngestAsync(userId, "gocardless", "GoCardless", "conn-gc", "transaction",
            [Payment("acc_rows_gc", "GC-OLD", today.AddDays(-AccountSourceBook.OverlapDays - 1)), Payment("acc_rows_gc", "GC-NEW", today.AddDays(-2))], ct);
        await next.IngestAsync(userId, "enablebanking", "Enable Banking", "conn-eb", "transaction", [Payment("acc_rows_eb", "EB-TWO", today)], ct);
        Assert.False(Landed("GC-OLD"));
        Assert.True(Landed("GC-NEW"));
        Assert.False(Landed("EB-TWO"));
    }
}

public class ConsentRenewalTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private static async Task<string> StartLoginAsync(HttpClient client, string connectionId)
    {
        using var response = await client.PostAsJsonAsync($"/connectors/{PrimaryStory.Consent}/login", new
        {
            connectionId,
            inputs = new Dictionary<string, string> { ["country"] = "NL", ["institution"] = MockBankConsentAdapter.Institution },
            config = new Dictionary<string, string> { ["return_url"] = ConsentConnect.ReturnUrl },
        });
        var view = await response.Content.ReadFromJsonAsync<JsonObject>();
        Assert.True(response.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, view!.ToJsonString());
        return view["sessionId"]!.GetValue<string>();
    }

    private static async Task<List<string>> ListedAsync(HttpClient client) =>
        [.. (await client.GetFromJsonAsync<JsonArray>("/connectors/sessions"))!.OfType<JsonObject>()
            .Where(s => s["connectionId"]!.GetValue<string>() == "conn-renew")
            .Select(s => s["sessionId"]!.GetValue<string>())];

    [Fact]
    public async Task A_renewal_leaves_the_working_consent_fetching_until_it_has_fetched_itself_and_then_ends_it_at_the_party()
    {
        const string sub = "consent-renewer";
        var (old, userId) = await ConsentConnect.ConnectAsync(factory, sub, "conn-renew");
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));
        using var client = factory.ClientFor(sub);

        // a renewal started and given up: the working consent is as it was
        var abandoned = await StartLoginAsync(client, "conn-renew");
        Assert.Equal(old, factory.Read(db => db.ConnectorSessions.Single(s => s.Id == abandoned).ReplacesSessionId));
        Assert.Equal([old], await ListedAsync(client));
        Assert.True((await client.PostAsync($"/connectors/{PrimaryStory.Consent}/login/{abandoned}/cancel", null)).IsSuccessStatusCode);
        Assert.Equal("active", factory.Read(db => db.ConnectorSessions.Single(s => s.Id == old).State));

        var (renewal, _) = await ConsentConnect.ConnectAsync(factory, sub, "conn-renew");
        Assert.Equal(old, factory.Read(db => db.ConnectorSessions.Single(s => s.Id == renewal).ReplacesSessionId));
        Assert.Equal([renewal], await ListedAsync(client));
        Assert.Equal(Connector.Kit.Sessions.SessionState.Active, await factory.ControlPlane.SessionStateAsync(old));

        // the renewal's first fetch; the old one is not fetched beside it, and ends once it is done
        Assert.Equal(1, await PrimaryStory.RunAsync(factory));
        Assert.Equal([renewal], factory.Read(db => db.ConnectorSessions.Where(s => s.UserId == userId).Select(s => s.Id).ToList()));
        Assert.Null(factory.Read(db => db.ConnectorSessions.Single(s => s.Id == renewal).ReplacesSessionId));
        Assert.Equal(Connector.Kit.Sessions.SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(old));
        // the same connection, the same source: still the account's primary
        Assert.Equal(SourceRoles.Primary, PrimaryStory.Source(factory, PrimaryStory.CurrentAccount(factory, userId), "conn-renew").Role);
    }
}
