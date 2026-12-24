using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Events;
using Munni.Api.Push;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

/// a space's payment in an event is read by the members of the event's other spaces while it is in the event, and by
/// nobody once it left: read as a stranger, as a reader and a contributor of the other space, and as its writer
public class EventClaimTests : IClassFixture<SyncApiFactory>
{
    private const string Picture = "data:image/jpeg;base64,TUFERVVQUElDVFVSRQ==";
    private const string PictureBytes = "TUFERVVQUElDVFVSRQ";
    private const string OtherPicture = "data:image/webp;base64,T1RIRVJNQURFVVA=";
    private const string OtherPictureBytes = "T1RIRVJNQURFVVA";

    private WebApplicationFactory<Program> _host;

    public EventClaimTests(SyncApiFactory factory) => _host = factory;

    private HttpClient ClientFor(string sub)
    {
        var client = _host.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private static string Tag() => Guid.NewGuid().ToString("N")[..10];

    private static async Task<Guid> UserIdOf(HttpClient client) => (await client.GetFromJsonAsync<MeResponse>("/me"))!.UserId;

    private static JsonElement J(object? value) => JsonSerializer.SerializeToElement(value);

    private static SyncOpDto Op(string spaceId, string entity, string entityId, string hlc, Dictionary<string, JsonElement>? fields = null, bool deleted = false) =>
        new(Guid.NewGuid().ToString(), spaceId, entity, entityId, fields ?? new(), hlc, deleted);

    private static SyncOpDto Info(string eventId, string hlc, string name = "Trip") =>
        Op(EventScopes.ScopeId(eventId), EventScopes.InfoEntity, eventId, hlc, new() { ["name"] = J(name) });

    private static SyncOpDto Link(string eventId, string spaceId, string hlc) =>
        Op(EventScopes.ScopeId(eventId), EventScopes.LinkEntity, EventScopes.EventSpaceId(eventId, spaceId), hlc,
            new() { ["eventId"] = J(eventId), ["linkedSpaceId"] = J(spaceId), ["spaceName"] = J("Linked") });

    private static SyncOpDto Unlink(string eventId, string spaceId, string hlc) =>
        Op(EventScopes.ScopeId(eventId), EventScopes.LinkEntity, EventScopes.EventSpaceId(eventId, spaceId), hlc, deleted: true);

    private static string ClaimId(string eventId, string txId, string spaceId, long cents) =>
        EventScopes.EventTxId(eventId, txId, $"{cents}#0", spaceId);

    /// one unsplit payment of a space, as a writer's device of that space puts it into the event
    private static SyncOpDto Claim(string eventId, string txId, string spaceId, long cents, string hlc, string? notes = null, string? home = null, string title = "Hotel")
    {
        var fields = new Dictionary<string, JsonElement>
        {
            ["eventId"] = J(eventId), ["txId"] = J(txId), ["key"] = J($"{cents}#0"), ["claimSpaceId"] = J(spaceId), ["home"] = J(home ?? spaceId),
            ["txAbsCents"] = J(cents), ["absCents"] = J(cents), ["at"] = J("2026-12-11T10:00:00.000Z"), ["title"] = J(title),
            ["date"] = J("2026-12-01"), ["amountCents"] = J(-cents), ["currency"] = J("EUR"), ["txType"] = J("expense"),
            ["spentCents"] = J(cents), ["receivedCents"] = J(0),
        };
        if (notes is not null)
        {
            fields["card"] = J(new
            {
                description = "Room for two nights",
                notes,
                category = new { name = "Travel", icon = "plane" },
                receipts = new[] { new { merchant = "Seaside Inn", totalCents = cents } },
            });
        }
        return Op(EventScopes.ScopeId(eventId), EventScopes.TxEntity, ClaimId(eventId, txId, spaceId, cents), hlc, fields);
    }

    private static SyncOpDto File(string eventId, string claimId, string hlc, string dataUrl = Picture, string slot = "image") =>
        Op(EventScopes.ScopeId(eventId), EventScopes.FileEntity, EventScopes.EventFileId(claimId, slot), hlc,
            new() { ["eventId"] = J(eventId), ["claimId"] = J(claimId), ["dataUrl"] = J(dataUrl) });

    private static SyncOpDto Gone(string eventId, string entity, string entityId, string hlc) =>
        Op(EventScopes.ScopeId(eventId), entity, entityId, hlc, deleted: true);

    private static Task<HttpResponseMessage> Push(HttpClient client, string spaceId, params SyncOpDto[] ops) =>
        client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev", [.. ops]));

    private static async Task<PushResponse> Pushed(HttpClient client, string spaceId, params SyncOpDto[] ops)
    {
        var response = await Push(client, spaceId, ops);
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<PushResponse>())!;
    }

    private static async Task<string?> ErrorOf(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString();

    private async Task InDb(Func<AppDbContext, Task> work)
    {
        using var scope = _host.Services.CreateScope();
        await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private async Task<T> FromDb<T>(Func<AppDbContext, Task<T>> read)
    {
        using var scope = _host.Services.CreateScope();
        return await read(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private static async Task<string> SpaceOf(HttpClient owner, string name)
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        await Pushed(owner, spaceId, Op(spaceId, "space", spaceId, "000000050-0000-devA", new() { ["name"] = J(name) }));
        return spaceId;
    }

    private async Task Join(string spaceId, HttpClient person, string role, bool notify = true)
    {
        var userId = await UserIdOf(person);
        await InDb(async db =>
        {
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = userId, Role = role, Notify = notify });
            await db.SaveChangesAsync();
        });
    }

    private Task<EntityRow?> RowAsync(string scope, string entity, string entityId) =>
        FromDb(db => db.EntityRows.AsNoTracking().FirstOrDefaultAsync(r => r.SpaceId == scope && r.Entity == entity && r.EntityId == entityId));

    private async Task<bool> DeletedAsync(string scope, string entity, string entityId) => (await RowAsync(scope, entity, entityId))!.Deleted;

    private Task<long> SeqAsync(string scope) => FromDb(db => db.Spaces.Where(s => s.Id == scope).Select(s => s.LastSeq).SingleAsync());

    /// everything the server keeps of a scope: its rows and every change in its log
    private Task<string> StoredAsync(string scope) => FromDb(async db =>
        string.Concat(await db.EntityRows.Where(r => r.SpaceId == scope).Select(r => r.DataJson).ToListAsync())
        + string.Concat(await db.SyncOps.Where(o => o.SpaceId == scope).Select(o => o.PayloadJson).ToListAsync()));

    /// what a device of the person can pull: the log from a cursor, and the rows as they stand
    private static async Task<string> ReadableAsync(HttpClient client, string scope, long since = 0)
    {
        var pull = await client.GetAsync($"/sync/{scope}/pull?since={since}");
        var bootstrap = await client.GetAsync($"/sync/{scope}/bootstrap");
        Assert.Equal(HttpStatusCode.OK, pull.StatusCode);
        Assert.Equal(HttpStatusCode.OK, bootstrap.StatusCode);
        return await pull.Content.ReadAsStringAsync() + await bootstrap.Content.ReadAsStringAsync();
    }

    private static async Task AssertShutOutAsync(HttpClient client, string scope, long since = 0)
    {
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync($"/sync/{scope}/pull?since={since}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync($"/sync/{scope}/bootstrap")).StatusCode);
        Assert.DoesNotContain((await client.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!, h => h.SpaceId == scope);
    }

    private sealed record World(string EventId, string Scope, string X, string Y, HttpClient Alice, HttpClient Yara, HttpClient Yves, HttpClient Sam);

    /// Alice keeps an event in her space X and has shared it with her space Y, where Yara reads and Yves writes; Sam is
    /// in neither
    private async Task<World> SharedEventAsync(string tag)
    {
        var alice = ClientFor($"alice-{tag}");
        var x = await SpaceOf(alice, "Home");
        var y = await SpaceOf(alice, "Family");
        var yara = ClientFor($"yara-{tag}");
        var yves = ClientFor($"yves-{tag}");
        var sam = ClientFor($"sam-{tag}");
        await Join(y, yara, SpaceRoles.Reader);
        await Join(y, yves, SpaceRoles.Contributor);
        await SpaceOf(sam, "Elsewhere");
        var eventId = Guid.NewGuid().ToString();
        var scope = EventScopes.ScopeId(eventId);
        await Pushed(alice, scope, Info(eventId, "000000100-0000-devA"), Link(eventId, x, "000000101-0000-devA"), Link(eventId, y, "000000102-0000-devA"));
        return new World(eventId, scope, x, y, alice, yara, yves, sam);
    }

    /// a bank account's feed Alice holds
    private async Task<string> FeedOfAsync(HttpClient holder, string tag)
    {
        var holderId = await UserIdOf(holder);
        var accountRef = $"NL00TEST{tag}";
        var feed = ImportIds.FeedSpaceId(accountRef);
        await InDb(async db =>
        {
            db.FeedSpaces.Add(new FeedSpace { Id = feed, OwnerUserId = holderId, AccountRef = accountRef });
            db.Spaces.Add(new Space { Id = feed });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = feed, UserId = holderId, Role = SpaceRoles.Owner });
            await db.SaveChangesAsync();
        });
        return feed;
    }

    private async Task<Guid> ShowAccountAsync(string spaceId, string feed, Guid by, bool archived)
    {
        var id = Guid.NewGuid();
        await InDb(async db =>
        {
            db.SpaceAccountLinks.Add(new SpaceAccountLink
            {
                Id = id, SpaceId = spaceId, FeedSpaceId = feed, AccountId = "account-1", AttachedBy = by,
                HistoryFrom = "2026-01-01", Type = "checking", Archived = archived,
            });
            await db.SaveChangesAsync();
        });
        return id;
    }

    private static void AssertNothingOf(string text, params string[] contents)
    {
        foreach (var content in contents) Assert.DoesNotContain(content, text);
    }

    [Fact]
    public async Task A_claim_is_taken_only_from_a_writer_of_the_space_it_names_while_that_space_is_in_the_event()
    {
        var w = await SharedEventAsync(Tag());

        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA"))).Accepted);
        // Yves writes Y and only reads the event through it: a payment of X is not his to put in
        Assert.Equal(0, (await Pushed(w.Yves, w.Scope, Claim(w.EventId, "tx-2", w.X, 500, "000000201-0000-devY"))).Accepted);
        Assert.Null(await RowAsync(w.Scope, EventScopes.TxEntity, ClaimId(w.EventId, "tx-2", w.X, 500)));
        Assert.Equal(1, (await Pushed(w.Yves, w.Scope, Claim(w.EventId, "tx-3", w.Y, 700, "000000202-0000-devY"))).Accepted);

        var reader = await Push(w.Yara, w.Scope, Claim(w.EventId, "tx-4", w.Y, 300, "000000203-0000-devR"));
        Assert.Equal(HttpStatusCode.Forbidden, reader.StatusCode);
        Assert.Equal(SpaceRoles.ReadOnlyError, await ErrorOf(reader));
        Assert.Equal(HttpStatusCode.Forbidden, (await Push(w.Sam, w.Scope, Claim(w.EventId, "tx-5", w.Y, 300, "000000204-0000-devS"))).StatusCode);
        Assert.Null(await RowAsync(w.Scope, EventScopes.TxEntity, ClaimId(w.EventId, "tx-4", w.Y, 300)));

        // a space of Alice's the event is not in: once a link puts it there, in the same push or before, and no longer
        var side = await SpaceOf(w.Alice, "Side");
        Assert.Equal(0, (await Pushed(w.Alice, w.Scope, Claim(w.EventId, "tx-6", side, 900, "000000300-0000-devA"))).Accepted);
        Assert.Equal(2, (await Pushed(w.Alice, w.Scope, Claim(w.EventId, "tx-6", side, 900, "000000301-0000-devA"), Link(w.EventId, side, "000000302-0000-devA"))).Accepted);
        await Pushed(w.Alice, w.Scope, Unlink(w.EventId, side, "000000400-0000-devA"));
        Assert.True(await DeletedAsync(w.Scope, EventScopes.TxEntity, ClaimId(w.EventId, "tx-6", side, 900)));
        Assert.Equal(0, (await Pushed(w.Alice, w.Scope, Claim(w.EventId, "tx-7", side, 900, "000000401-0000-devA"))).Accepted);
    }

    [Fact]
    public async Task A_claim_whose_id_does_not_follow_from_its_own_fields_or_that_changes_them_is_left_out()
    {
        var w = await SharedEventAsync(Tag());
        var stored = Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA");
        await Pushed(w.Alice, w.Scope, stored);
        SyncOpDto Edit(string hlc, string field, object value) => Op(w.Scope, EventScopes.TxEntity, stored.EntityId, hlc, new() { [field] = J(value) });

        var stray = Claim(w.EventId, "tx-2", w.X, 1250, "000000201-0000-devA") with { EntityId = Guid.NewGuid().ToString() };
        var otherEventId = Guid.NewGuid().ToString();
        var otherEvent = Claim(otherEventId, "tx-3", w.X, 1250, "000000202-0000-devA") with { SpaceId = w.Scope };
        var unkeyed = new Dictionary<string, JsonElement>(Claim(w.EventId, "tx-4", w.X, 1250, "000000203-0000-devA").Fields) { ["key"] = J("1250") };
        var badKey = Op(w.Scope, EventScopes.TxEntity, EventScopes.EventTxId(w.EventId, "tx-4", "1250", w.X), "000000203-0000-devA", unkeyed);
        var wrongCents = Claim(w.EventId, "tx-5", w.X, 1250, "000000204-0000-devA");
        wrongCents.Fields["absCents"] = J(999);

        var pushed = await Pushed(w.Alice, w.Scope, stray, otherEvent, badKey, wrongCents,
            Edit("000000300-0000-devA", "claimSpaceId", w.Y), Edit("000000301-0000-devA", "txId", "tx-9"),
            Edit("000000302-0000-devA", "key", "1250#1"), Edit("000000303-0000-devA", "home", "somewhere-else"),
            Edit("000000304-0000-devA", "eventId", otherEventId));

        Assert.Equal(0, pushed.Accepted);
        Assert.Equal(1, await FromDb(db => db.EntityRows.CountAsync(r => r.SpaceId == w.Scope && r.Entity == EventScopes.TxEntity)));
        var row = EventScopes.Parse((await RowAsync(w.Scope, EventScopes.TxEntity, stored.EntityId))!.DataJson);
        Assert.Equal(w.X, row["claimSpaceId"].GetString());
        Assert.Equal("tx-1", row["txId"].GetString());
        // what the claim says of the payment may change; whose and which it is may not
        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, Edit("000000400-0000-devA", "title", "Hotel and breakfast"))).Accepted);
    }

    private static readonly string[] AmountFields = ["txAbsCents", "absCents", "spentCents"];

    /// a claim of an amount in the minor units of its currency, under a key made of the given hundredths
    private static SyncOpDto Keyed(World w, string txId, string currency, long amount, long keyCents, string hlc)
    {
        var op = Claim(w.EventId, txId, w.X, keyCents, hlc);
        op.Fields["currency"] = J(currency);
        foreach (var field in AmountFields) op.Fields[field] = J(amount);
        op.Fields["amountCents"] = J(-amount);
        return op;
    }

    [Fact]
    public async Task A_claim_is_taken_when_its_key_holds_its_amount_in_hundredths_of_the_major_unit_of_its_currency()
    {
        var w = await SharedEventAsync(Tag());
        // 12.50 euro, 1234 yen, 1.234 dinar, 1.2345 of a four-decimal unit
        SyncOpDto[] taken =
        [
            Keyed(w, "tx-1", "EUR", 1250, 1250, "000000200-0000-devA"),
            Keyed(w, "tx-2", "JPY", 1234, 123400, "000000201-0000-devA"),
            Keyed(w, "tx-3", "KWD", 1234, 123, "000000202-0000-devA"),
            Keyed(w, "tx-4", "CLF", 12345, 123, "000000203-0000-devA"),
        ];
        SyncOpDto[] refused =
        [
            Keyed(w, "tx-5", "EUR", 1250, 125000, "000000204-0000-devA"),
            Marked(Keyed(w, "tx-6", "JPY", 1234, 1234, "000000205-0000-devA"), 0),
            Keyed(w, "tx-7", "JPY", 1234, 123500, "000000206-0000-devA"),
            Marked(Keyed(w, "tx-8", "KWD", 1234, 1234, "000000207-0000-devA"), 3),
            Keyed(w, "tx-9", "KWD", 1234, 124, "000000208-0000-devA"),
        ];

        Assert.Equal(taken.Length, (await Pushed(w.Alice, w.Scope, [.. taken, .. refused])).Accepted);
        foreach (var op in taken) Assert.NotNull(await RowAsync(w.Scope, EventScopes.TxEntity, op.EntityId));
        foreach (var op in refused) Assert.Null(await RowAsync(w.Scope, EventScopes.TxEntity, op.EntityId));
    }

    private static SyncOpDto Marked(SyncOpDto op, int decimals)
    {
        op.Fields["minorUnits"] = J(decimals);
        return op;
    }

    [Fact]
    public async Task A_change_queued_before_amounts_moved_to_their_own_units_is_taken_and_the_rescale_that_follows_it_wins()
    {
        var w = await SharedEventAsync(Tag());
        // made by a build that kept hundredths for every currency and first sent after the update: the key's digits, no mark
        var queued = Keyed(w, "tx-1", "JPY", 123400, 123400, "000000200-0000-devA");
        var rescale = Op(w.Scope, EventScopes.TxEntity, queued.EntityId, "000000200-0000-devA~1", new()
        {
            ["txAbsCents"] = J(1234), ["absCents"] = J(1234), ["spentCents"] = J(1234), ["amountCents"] = J(-1234), ["minorUnits"] = J(0),
        });

        Assert.Equal(2, (await Pushed(w.Alice, w.Scope, queued, rescale)).Accepted);

        var row = EventScopes.Parse((await RowAsync(w.Scope, EventScopes.TxEntity, queued.EntityId))!.DataJson);
        Assert.Equal(1234, row["absCents"].GetInt64());
        Assert.Equal(0, row["minorUnits"].GetInt32());
        Assert.Equal("123400#0", row["key"].GetString());
    }

    [Fact]
    public async Task A_stored_yen_claim_rescaled_from_hundredths_keeps_its_key_even_where_its_amount_was_rounded()
    {
        var w = await SharedEventAsync(Tag());
        // kept from before yen were stored as yen: 123.45 under its own key, the key's digits the amount
        var before = Keyed(w, "tx-1", "JPY", 12345, 12345, "000000200-0000-devA");
        await InDb(async db =>
        {
            db.EntityRows.Add(new EntityRow
            {
                SpaceId = w.Scope, Entity = EventScopes.TxEntity, EntityId = before.EntityId,
                DataJson = JsonSerializer.Serialize(before.Fields),
                FieldVersionsJson = JsonSerializer.Serialize(before.Fields.Keys.ToDictionary(name => name, _ => before.Hlc)),
            });
            await db.SaveChangesAsync();
        });
        // the rescale writes the amounts and the marker, never the currency, the key or the id
        SyncOpDto Rescaled(long amount, string hlc) => Op(w.Scope, EventScopes.TxEntity, before.EntityId, hlc, new()
        {
            ["txAbsCents"] = J(amount), ["absCents"] = J(amount), ["spentCents"] = J(amount), ["amountCents"] = J(-amount), ["minorUnits"] = J(0),
        });

        Assert.Equal(0, (await Pushed(w.Alice, w.Scope, Rescaled(124, "000000300-0000-devA"))).Accepted);
        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, Rescaled(123, "000000301-0000-devA"))).Accepted);

        var row = EventScopes.Parse((await RowAsync(w.Scope, EventScopes.TxEntity, before.EntityId))!.DataJson);
        Assert.Equal(123, row["absCents"].GetInt64());
        Assert.Equal("12345#0", row["key"].GetString());
    }

    [Fact]
    public async Task A_claim_keeps_the_decimals_its_amounts_are_stored_in_for_the_other_spaces()
    {
        var w = await SharedEventAsync(Tag());
        var yen = Keyed(w, "tx-1", "JPY", 1234, 123400, "000000200-0000-devA");
        yen.Fields["minorUnits"] = J(0);
        var dinar = Keyed(w, "tx-2", "KWD", 1234, 123, "000000201-0000-devA");
        dinar.Fields["minorUnits"] = J(3);
        var euro = Keyed(w, "tx-3", "EUR", 1250, 1250, "000000202-0000-devA");

        Assert.Equal(3, (await Pushed(w.Alice, w.Scope, yen, dinar, euro)).Accepted);

        async Task<Dictionary<string, JsonElement>> Stored(SyncOpDto op) => EventScopes.Parse((await RowAsync(w.Scope, EventScopes.TxEntity, op.EntityId))!.DataJson);
        Assert.Equal(0, (await Stored(yen))["minorUnits"].GetInt32());
        Assert.Equal(3, (await Stored(dinar))["minorUnits"].GetInt32());
        Assert.False((await Stored(euro)).ContainsKey("minorUnits"));
    }

    [Fact]
    public async Task The_other_space_reads_the_claim_its_card_and_its_picture_while_it_is_in_the_event_and_nothing_of_them_once_it_left()
    {
        var w = await SharedEventAsync(Tag());
        var cursor = await SeqAsync(w.Scope);
        var claim = Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA", notes: "Dinner with the team");
        var file = File(w.EventId, claim.EntityId, "000000201-0000-devA");
        Assert.Equal(2, (await Pushed(w.Alice, w.Scope, claim, file)).Accepted);

        foreach (var member in new[] { w.Yara, w.Yves, w.Alice })
        {
            var read = await ReadableAsync(member, w.Scope);
            Assert.Contains("Dinner with the team", read);
            Assert.Contains("Seaside Inn", read);
            Assert.Contains(PictureBytes, read);
            Assert.Contains("Dinner with the team", await ReadableAsync(member, w.Scope, cursor));
        }
        await AssertShutOutAsync(w.Sam, w.Scope);

        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, Gone(w.EventId, EventScopes.TxEntity, claim.EntityId, "000000300-0000-devA"))).Accepted);

        Assert.True(await DeletedAsync(w.Scope, EventScopes.TxEntity, claim.EntityId));
        Assert.True(await DeletedAsync(w.Scope, EventScopes.FileEntity, file.EntityId));
        string[] content = ["Dinner with the team", "Room for two nights", "Seaside Inn", "Travel", "Hotel", PictureBytes];
        AssertNothingOf(await StoredAsync(w.Scope), content);
        foreach (var member in new[] { w.Yara, w.Yves, w.Alice })
        {
            AssertNothingOf(await ReadableAsync(member, w.Scope), content);
            AssertNothingOf(await ReadableAsync(member, w.Scope, cursor), content);
        }
        await AssertShutOutAsync(w.Sam, w.Scope, cursor);
        // the ended claim still says whose unit of which payment it was: what the devices match it by
        var kept = EventScopes.Parse((await RowAsync(w.Scope, EventScopes.TxEntity, claim.EntityId))!.DataJson);
        Assert.Equal(EndedClaimFields, kept.Keys.Order(StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public async Task A_claim_is_ended_by_a_writer_of_another_space_of_the_event_only_where_that_space_shows_its_account()
    {
        var tag = Tag();
        var w = await SharedEventAsync(tag);
        var feed = await FeedOfAsync(w.Alice, tag);
        var claim = Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA", notes: "Joint account payment", home: feed);
        await Pushed(w.Alice, w.Scope, claim);
        SyncOpDto End(string hlc) => Gone(w.EventId, EventScopes.TxEntity, claim.EntityId, hlc);

        Assert.Equal(0, (await Pushed(w.Yves, w.Scope, End("000000300-0000-devY"))).Accepted);
        var shown = await ShowAccountAsync(w.Y, feed, await UserIdOf(w.Alice), archived: true);
        // an archived attachment takes no new rows: the payment is no longer the space's own
        Assert.Equal(0, (await Pushed(w.Yves, w.Scope, End("000000301-0000-devY"))).Accepted);
        await InDb(async db =>
        {
            (await db.SpaceAccountLinks.SingleAsync(l => l.Id == shown)).Archived = false;
            await db.SaveChangesAsync();
        });
        // what the claim says stays the claiming space's to write
        Assert.Equal(0, (await Pushed(w.Yves, w.Scope, Op(w.Scope, EventScopes.TxEntity, claim.EntityId, "000000302-0000-devY", new() { ["title"] = J("Changed") }))).Accepted);
        Assert.False(await DeletedAsync(w.Scope, EventScopes.TxEntity, claim.EntityId));
        Assert.Equal(HttpStatusCode.Forbidden, (await Push(w.Yara, w.Scope, End("000000303-0000-devR"))).StatusCode);

        Assert.Equal(1, (await Pushed(w.Yves, w.Scope, End("000000304-0000-devY"))).Accepted);

        Assert.True(await DeletedAsync(w.Scope, EventScopes.TxEntity, claim.EntityId));
        AssertNothingOf(await StoredAsync(w.Scope), "Joint account payment", "Changed");
    }

    [Fact]
    public async Task A_stale_change_that_arrives_after_the_end_leaves_nothing_in_the_row_or_the_log()
    {
        var w = await SharedEventAsync(Tag());
        var claim = Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA", notes: "First notes");
        await Pushed(w.Alice, w.Scope, claim);
        await Pushed(w.Alice, w.Scope, Gone(w.EventId, EventScopes.TxEntity, claim.EntityId, "000000300-0000-devA"));

        var stale = Claim(w.EventId, "tx-1", w.X, 1250, "000000250-0000-devB", notes: "Stale notes", title: "Stale title");
        Assert.Equal(2, (await Pushed(w.Alice, w.Scope, stale, File(w.EventId, claim.EntityId, "000000251-0000-devB"))).Accepted);

        Assert.True(await DeletedAsync(w.Scope, EventScopes.TxEntity, claim.EntityId));
        AssertNothingOf(await StoredAsync(w.Scope), "First notes", "Stale", PictureBytes);
        AssertNothingOf(await ReadableAsync(w.Yara, w.Scope), "First notes", "Stale", PictureBytes);

        // a claim made and ended within one push leaves nothing either
        var brief = Claim(w.EventId, "tx-2", w.X, 800, "000000400-0000-devA", notes: "Never meant to stay");
        Assert.Equal(3, (await Pushed(w.Alice, w.Scope, brief, File(w.EventId, brief.EntityId, "000000401-0000-devA", OtherPicture),
            Gone(w.EventId, EventScopes.TxEntity, brief.EntityId, "000000402-0000-devA"))).Accepted);
        AssertNothingOf(await StoredAsync(w.Scope), "Never meant to stay", OtherPictureBytes);
        Assert.True(await DeletedAsync(w.Scope, EventScopes.FileEntity, EventScopes.EventFileId(brief.EntityId, "image")));
    }

    [Fact]
    public async Task A_payment_put_back_in_the_event_carries_its_new_card_and_nothing_of_the_old_one()
    {
        var w = await SharedEventAsync(Tag());
        var claim = Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA", notes: "First card");
        await Pushed(w.Alice, w.Scope, claim);
        await Pushed(w.Alice, w.Scope, Gone(w.EventId, EventScopes.TxEntity, claim.EntityId, "000000300-0000-devA"));

        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, Claim(w.EventId, "tx-1", w.X, 1250, "000000400-0000-devA", notes: "Second card"))).Accepted);

        Assert.False(await DeletedAsync(w.Scope, EventScopes.TxEntity, claim.EntityId));
        var stored = await StoredAsync(w.Scope);
        Assert.DoesNotContain("First card", stored);
        Assert.Contains("Second card", stored);
        var read = await ReadableAsync(w.Yara, w.Scope);
        Assert.Contains("Second card", read);
        Assert.DoesNotContain("First card", read);
    }

    private sealed record Claims(SyncOpDto Home, SyncOpDto HomePart, SyncOpDto HomeFile, SyncOpDto Family, SyncOpDto FamilyFile);

    private static readonly string[] EndedClaimFields = ["at", "claimSpaceId", "eventId", "home", "key", "txId"];
    private static readonly string[] HomeContent = ["Ledger alpha", "Ledger beta", PictureBytes];
    private static readonly string[] FamilyContent = ["Ledger gamma", OtherPictureBytes];

    /// two payments of X with a picture, put in by Alice; one of Y with a picture, put in by Yves
    private static async Task<Claims> ClaimsOfBothAsync(World w)
    {
        var home = Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA", notes: "Ledger alpha");
        var homePart = Claim(w.EventId, "tx-2", w.X, 400, "000000201-0000-devA", notes: "Ledger beta");
        var homeFile = File(w.EventId, home.EntityId, "000000202-0000-devA");
        var family = Claim(w.EventId, "tx-9", w.Y, 600, "000000203-0000-devY", notes: "Ledger gamma");
        var familyFile = File(w.EventId, family.EntityId, "000000204-0000-devY", OtherPicture);
        Assert.Equal(3, (await Pushed(w.Alice, w.Scope, home, homePart, homeFile)).Accepted);
        Assert.Equal(2, (await Pushed(w.Yves, w.Scope, family, familyFile)).Accepted);
        return new Claims(home, homePart, homeFile, family, familyFile);
    }

    private async Task AssertHomeGoneFamilyKeptAsync(World w, Claims claims, params HttpClient[] readers)
    {
        Assert.True(await DeletedAsync(w.Scope, EventScopes.TxEntity, claims.Home.EntityId));
        Assert.True(await DeletedAsync(w.Scope, EventScopes.TxEntity, claims.HomePart.EntityId));
        Assert.True(await DeletedAsync(w.Scope, EventScopes.FileEntity, claims.HomeFile.EntityId));
        Assert.False(await DeletedAsync(w.Scope, EventScopes.TxEntity, claims.Family.EntityId));
        Assert.False(await DeletedAsync(w.Scope, EventScopes.FileEntity, claims.FamilyFile.EntityId));
        AssertNothingOf(await StoredAsync(w.Scope), HomeContent);
        foreach (var reader in readers)
        {
            var read = await ReadableAsync(reader, w.Scope);
            AssertNothingOf(read, HomeContent);
            foreach (var content in FamilyContent) Assert.Contains(content, read);
        }
    }

    private async Task AssertFamilyGoneHomeKeptAsync(World w, Claims claims)
    {
        Assert.True(await DeletedAsync(w.Scope, EventScopes.TxEntity, claims.Family.EntityId));
        Assert.True(await DeletedAsync(w.Scope, EventScopes.FileEntity, claims.FamilyFile.EntityId));
        Assert.False(await DeletedAsync(w.Scope, EventScopes.TxEntity, claims.Home.EntityId));
        AssertNothingOf(await StoredAsync(w.Scope), FamilyContent);
        var read = await ReadableAsync(w.Alice, w.Scope);
        AssertNothingOf(read, FamilyContent);
        foreach (var content in HomeContent) Assert.Contains(content, read);
    }

    [Fact]
    public async Task The_event_leaving_a_space_takes_every_claim_and_picture_of_that_space_and_nothing_of_the_others()
    {
        var w = await SharedEventAsync(Tag());
        var claims = await ClaimsOfBothAsync(w);

        await Pushed(w.Alice, w.Scope, Unlink(w.EventId, w.X, "000000300-0000-devA"));

        await AssertHomeGoneFamilyKeptAsync(w, claims, w.Yara, w.Yves, w.Alice);
    }

    [Fact]
    public async Task Deleting_a_space_takes_its_claims_and_pictures_out_of_the_events_it_shared_in()
    {
        var w = await SharedEventAsync(Tag());
        var claims = await ClaimsOfBothAsync(w);

        await Pushed(w.Alice, w.X, Op(w.X, "space", w.X, "000000300-0000-devA", deleted: true));

        await AssertHomeGoneFamilyKeptAsync(w, claims, w.Yara, w.Yves, w.Alice);
    }

    [Fact]
    public async Task Once_the_event_left_their_space_its_members_pull_nothing_and_its_claims_leave_too()
    {
        var w = await SharedEventAsync(Tag());
        var claims = await ClaimsOfBothAsync(w);
        var cursor = await SeqAsync(w.Scope);

        await Pushed(w.Alice, w.Scope, Unlink(w.EventId, w.Y, "000000300-0000-devA"));

        await AssertShutOutAsync(w.Yara, w.Scope);
        await AssertShutOutAsync(w.Yves, w.Scope, cursor);
        Assert.Equal(HttpStatusCode.Forbidden, (await Push(w.Yves, w.Scope, Claim(w.EventId, "tx-10", w.Y, 100, "000000400-0000-devY"))).StatusCode);
        await AssertFamilyGoneHomeKeptAsync(w, claims);
    }

    [Fact]
    public async Task Leaving_the_other_space_or_being_taken_out_of_it_ends_reading_the_events_payments()
    {
        var w = await SharedEventAsync(Tag());
        await ClaimsOfBothAsync(w);
        var cursor = await SeqAsync(w.Scope);
        Assert.Contains("Ledger alpha", await ReadableAsync(w.Yara, w.Scope));

        Assert.True((await w.Yara.DeleteAsync($"/spaces/{w.Y}/members/{await UserIdOf(w.Yara)}")).IsSuccessStatusCode);
        Assert.True((await w.Alice.DeleteAsync($"/spaces/{w.Y}/members/{await UserIdOf(w.Yves)}")).IsSuccessStatusCode);

        await AssertShutOutAsync(w.Yara, w.Scope);
        await AssertShutOutAsync(w.Yara, w.Scope, cursor);
        await AssertShutOutAsync(w.Yves, w.Scope);
    }

    [Fact]
    public async Task Deleting_the_other_space_shuts_its_members_out_and_takes_its_claims_out_of_the_event()
    {
        var w = await SharedEventAsync(Tag());
        var claims = await ClaimsOfBothAsync(w);

        await Pushed(w.Alice, w.Y, Op(w.Y, "space", w.Y, "000000300-0000-devA", deleted: true));

        await AssertShutOutAsync(w.Yara, w.Scope);
        await AssertShutOutAsync(w.Yves, w.Scope);
        await AssertFamilyGoneHomeKeptAsync(w, claims);
    }

    [Fact]
    public async Task The_end_of_a_space_in_an_event_outranks_a_claim_stamped_by_a_clock_running_ahead()
    {
        var w = await SharedEventAsync(Tag());
        var ahead = ServerHlc.Encode(DateTimeOffset.UtcNow.AddHours(24).ToUnixTimeMilliseconds(), 0)[..15] + "devA";
        var claim = Claim(w.EventId, "tx-1", w.X, 1250, ahead, notes: "Written ahead of time");
        Assert.Equal(2, (await Pushed(w.Alice, w.Scope, claim, File(w.EventId, claim.EntityId, ahead))).Accepted);

        await Pushed(w.Alice, w.Scope, Unlink(w.EventId, w.X, "000000300-0000-devA"));

        Assert.True(await DeletedAsync(w.Scope, EventScopes.TxEntity, claim.EntityId));
        Assert.True(await DeletedAsync(w.Scope, EventScopes.FileEntity, EventScopes.EventFileId(claim.EntityId, "image")));
        AssertNothingOf(await ReadableAsync(w.Yara, w.Scope), "Written ahead of time", PictureBytes);
    }

    [Fact]
    public async Task A_picture_is_taken_only_for_a_claim_of_this_event_its_pusher_writes_and_only_a_picture()
    {
        var w = await SharedEventAsync(Tag());
        var mine = Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA");
        var theirs = Claim(w.EventId, "tx-9", w.Y, 600, "000000201-0000-devY");
        await Pushed(w.Alice, w.Scope, mine);
        await Pushed(w.Yves, w.Scope, theirs);
        var myFile = File(w.EventId, mine.EntityId, "000000300-0000-devA");
        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, myFile)).Accepted);

        // Yves writes Y: a picture of X's claim, new or existing, is not his
        Assert.Equal(0, (await Pushed(w.Yves, w.Scope,
            File(w.EventId, mine.EntityId, "000000301-0000-devY", OtherPicture, "receipt-2"),
            Op(w.Scope, EventScopes.FileEntity, myFile.EntityId, "000000302-0000-devY", new() { ["dataUrl"] = J(OtherPicture) }),
            Gone(w.EventId, EventScopes.FileEntity, myFile.EntityId, "000000303-0000-devY"))).Accepted);
        var unknownClaim = EventScopes.EventTxId(w.EventId, "tx-404", "100#0", w.X);
        var otherEvent = File(w.EventId, mine.EntityId, "000000308-0000-devA", slot: "other");
        otherEvent.Fields["eventId"] = J(Guid.NewGuid().ToString());
        Assert.Equal(0, (await Pushed(w.Alice, w.Scope,
            File(w.EventId, unknownClaim, "000000304-0000-devA"),
            File(w.EventId, mine.EntityId, "000000305-0000-devA", "data:application/pdf;base64,JVBERi0=", "invoice"),
            File(w.EventId, mine.EntityId, "000000306-0000-devA", "data:image/svg+xml;base64,PHN2Zz4=", "drawing"),
            Op(w.Scope, EventScopes.FileEntity, myFile.EntityId, "000000307-0000-devA", new() { ["claimId"] = J(theirs.EntityId) }),
            otherEvent)).Accepted);
        Assert.Contains(PictureBytes, (await RowAsync(w.Scope, EventScopes.FileEntity, myFile.EntityId))!.DataJson);
        Assert.Equal(1, await FromDb(db => db.EntityRows.CountAsync(r => r.SpaceId == w.Scope && r.Entity == EventScopes.FileEntity)));

        Assert.Equal(1, (await Pushed(w.Yves, w.Scope, File(w.EventId, theirs.EntityId, "000000400-0000-devY", OtherPicture))).Accepted);

        // a picture for a claim that already ended does not stay
        await Pushed(w.Alice, w.Scope, Gone(w.EventId, EventScopes.TxEntity, mine.EntityId, "000000500-0000-devA"));
        var late = File(w.EventId, mine.EntityId, "000000600-0000-devA", Picture, "late");
        await Pushed(w.Alice, w.Scope, late);
        Assert.True(await DeletedAsync(w.Scope, EventScopes.FileEntity, late.EntityId));
        AssertNothingOf(await StoredAsync(w.Scope), PictureBytes);
        Assert.Contains(OtherPictureBytes, await ReadableAsync(w.Yara, w.Scope));
    }

    // a copied receipt keeps what is known of its figures: a missing one stays missing, a worked-out one keeps its mark,
    // a weighed line the unit its quantity is in
    [Fact]
    public async Task A_claim_card_s_receipt_keeps_its_missing_and_worked_out_figures()
    {
        var w = await SharedEventAsync(Tag());
        var fields = new Dictionary<string, JsonElement>(Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA").Fields)
        {
            ["card"] = JsonSerializer.SerializeToElement(System.Text.Json.Nodes.JsonNode.Parse("""
                {"receipts":[{"merchant":"Seaside Inn","totalCents":1250,"totalSure":"est",
                  "items":[{"name":"Tea","cents":null},{"name":"Cake","qty":0.5,"unit":"kg","cents":1250,"sure":"est"}]}]}
                """)),
        };
        var claim = Op(w.Scope, EventScopes.TxEntity, ClaimId(w.EventId, "tx-1", w.X, 1250), "000000200-0000-devA", fields);

        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, claim)).Accepted);

        var row = EventScopes.Parse((await RowAsync(w.Scope, EventScopes.TxEntity, claim.EntityId))!.DataJson);
        var receipt = row["card"].GetProperty("receipts")[0];
        Assert.Equal("est", receipt.GetProperty("totalSure").GetString());
        Assert.Equal(JsonValueKind.Null, receipt.GetProperty("items")[0].GetProperty("cents").ValueKind);
        Assert.Equal("est", receipt.GetProperty("items")[1].GetProperty("sure").GetString());
        Assert.Equal("kg", receipt.GetProperty("items")[1].GetProperty("unit").GetString());
    }

    // a receipt in another currency than its payment, and the money paid back, each say the currency they are in
    [Fact]
    public async Task A_claim_card_s_receipts_and_paid_back_amounts_keep_their_own_currency()
    {
        var w = await SharedEventAsync(Tag());
        var fields = new Dictionary<string, JsonElement>(Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA").Fields)
        {
            ["card"] = JsonSerializer.SerializeToElement(System.Text.Json.Nodes.JsonNode.Parse("""
                {"receipts":[{"merchant":"Harbour Market","totalCents":45000,"currency":"TRY"}],
                 "reimbursements":[{"label":"Friend","cents":600,"currency":"EUR"}]}
                """)),
        };
        var claim = Op(w.Scope, EventScopes.TxEntity, ClaimId(w.EventId, "tx-1", w.X, 1250), "000000200-0000-devA", fields);

        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, claim)).Accepted);

        var card = EventScopes.Parse((await RowAsync(w.Scope, EventScopes.TxEntity, claim.EntityId))!.DataJson)["card"];
        Assert.Equal("TRY", card.GetProperty("receipts")[0].GetProperty("currency").GetString());
        Assert.Equal("EUR", card.GetProperty("reimbursements")[0].GetProperty("currency").GetString());
    }

    [Fact]
    public async Task No_account_number_of_a_payment_reaches_the_other_spaces()
    {
        var w = await SharedEventAsync(Tag());
        var fields = new Dictionary<string, JsonElement>(Claim(w.EventId, "tx-1", w.X, 1250, "000000200-0000-devA").Fields)
        {
            ["title"] = J("Rent NL00TEST0123456789"),
            ["iban"] = J("NL00TEST0123456789"),
            ["counterpartyIban"] = J("NL00TEST9876543210"),
            ["card"] = J(new
            {
                account = "Joint account",
                description = "Transfer NL00TEST0123456789 to savings",
                counterparty = "NL00 TEST 9876 5432 10",
                notes = "Paid with 4111 1111 1111 1111 at the desk",
                iban = "NL00TEST0123456789",
                cardNumber = "4111111111111111",
                counterpartyAccount = "NL00TEST9876543210",
                category = new { name = "Housing", accountNumber = "NL00TEST9876543210" },
                receipts = new[] { new { merchant = "Seaside Inn", iban = "NL00TEST9876543210", items = new[] { new { name = "Ref 1234-5678-9012-3456", cents = 1250 } } } },
            }),
        };
        var claim = Op(w.Scope, EventScopes.TxEntity, ClaimId(w.EventId, "tx-1", w.X, 1250), "000000200-0000-devA", fields);

        Assert.Equal(1, (await Pushed(w.Alice, w.Scope, claim)).Accepted);

        string[] numbers = ["0123456789", "9876543210", "9876 5432", "4111 1111", "4111111111111111", "1234-5678-9012", "cardNumber", "accountNumber", "counterpartyAccount"];
        foreach (var text in new[] { await StoredAsync(w.Scope), await ReadableAsync(w.Yara, w.Scope), await ReadableAsync(w.Yves, w.Scope), await ReadableAsync(w.Alice, w.Scope) })
        {
            AssertNothingOf(text, numbers);
            Assert.DoesNotContain("iban", text, StringComparison.OrdinalIgnoreCase);
        }
        var row = EventScopes.Parse((await RowAsync(w.Scope, EventScopes.TxEntity, claim.EntityId))!.DataJson);
        var card = row["card"];
        Assert.Equal("Rent ••••", row["title"].GetString());
        Assert.Equal("Joint account", card.GetProperty("account").GetString());
        Assert.Equal("Transfer •••• to savings", card.GetProperty("description").GetString());
        Assert.Equal("••••", card.GetProperty("counterparty").GetString());
        Assert.Equal("Paid with •••• at the desk", card.GetProperty("notes").GetString());
        Assert.Equal("Housing", card.GetProperty("category").GetProperty("name").GetString());
        var receipt = card.GetProperty("receipts")[0];
        Assert.Equal("Seaside Inn", receipt.GetProperty("merchant").GetString());
        Assert.Equal("Ref ••••", receipt.GetProperty("items")[0].GetProperty("name").GetString());
        Assert.Equal(1250, receipt.GetProperty("items")[0].GetProperty("cents").GetInt64());
    }

    [Theory]
    [InlineData("Transfer NL00TEST0123456789 to savings", "Transfer •••• to savings")]
    [InlineData("NL00 TEST 0123 4567 89", "••••")]
    [InlineData("iban:nl00test0123456789.", "iban:••••.")]
    [InlineData("Paid with 4111 1111 1111 1111", "Paid with ••••")]
    [InlineData("Ref 1234-5678-9012-3456", "Ref ••••")]
    [InlineData("Account 1234567890123", "Account ••••")]
    [InlineData("AB12 near main hall", "AB12 near main hall")]
    [InlineData("Table 12 on 2026-12-11, call 0612345678", "Table 12 on 2026-12-11, call 0612345678")]
    [InlineData("Groceries", "Groceries")]
    public void An_account_number_inside_a_text_is_masked_and_nothing_else_is(string text, string shown) =>
        Assert.Equal(shown, EventClaimCard.Masked(text));

    private sealed class RecordingSender : IPushSender
    {
        public List<(Guid UserId, string Payload)> Sent { get; } = [];

        public Task<bool> SendAsync(PushSubscriptionRow subscription, string payload, CancellationToken ct)
        {
            Sent.Add((subscription.UserId, payload));
            return Task.FromResult(true);
        }
    }

    [Fact]
    public async Task The_members_of_a_space_an_event_was_shared_with_are_told_but_not_whoever_shared_it_nor_for_its_first_space()
    {
        var tag = Tag();
        var sender = new RecordingSender();
        using var host = _host.WithWebHostBuilder(b => b.ConfigureServices(s => s.AddSingleton<IPushSender>(sender)));
        _host = host;
        var alice = ClientFor($"alice-{tag}");
        var xena = ClientFor($"xena-{tag}");
        var yara = ClientFor($"yara-{tag}");
        var yves = ClientFor($"yves-{tag}");
        Assert.True((await alice.PutAsJsonAsync("/me", new UpdateMeRequest("Alice"))).IsSuccessStatusCode);
        foreach (var (client, name) in new[] { (alice, "alice"), (xena, "xena"), (yara, "yara"), (yves, "yves") })
            Assert.True((await client.PostAsJsonAsync("/me/push-subscriptions", new SubscribeRequest($"https://fcm.googleapis.com/fcm/send/{tag}/{name}", "p", "a"))).IsSuccessStatusCode);
        var x = await SpaceOf(alice, "Home");
        var y = await SpaceOf(alice, "Family");
        await Join(x, xena, SpaceRoles.Contributor);
        await Join(y, yara, SpaceRoles.Reader);
        await Join(y, yves, SpaceRoles.Contributor, notify: false);
        var eventId = Guid.NewGuid().ToString();
        var scope = EventScopes.ScopeId(eventId);

        await Pushed(alice, scope, Info(eventId, "000000100-0000-devA", "Holiday"), Link(eventId, x, "000000101-0000-devA"));
        Assert.Empty(sender.Sent);

        await Pushed(alice, scope, Link(eventId, y, "000000200-0000-devA"));

        var sent = Assert.Single(sender.Sent);
        Assert.Equal(await UserIdOf(yara), sent.UserId);
        var payload = JsonDocument.Parse(sent.Payload).RootElement;
        Assert.Equal(FcmTexts.EventShared, payload.GetProperty("type").GetString());
        Assert.Equal(y, payload.GetProperty("spaceId").GetString());
        Assert.Equal("Family", payload.GetProperty("spaceName").GetString());
        Assert.Equal(eventId, payload.GetProperty("eventId").GetString());
        Assert.Equal("Holiday", payload.GetProperty("eventName").GetString());
        Assert.Equal("Alice", payload.GetProperty("fromName").GetString());

        // the same link written again shares nothing new
        await Pushed(alice, scope, Link(eventId, y, "000000300-0000-devA"));
        Assert.Single(sender.Sent);

        // an event made and shared in one go: only the space it was shared with hears of it
        var weekend = Guid.NewGuid().ToString();
        await Pushed(alice, EventScopes.ScopeId(weekend), Info(weekend, "000000400-0000-devA", "Weekend"), Link(weekend, x, "000000401-0000-devA"), Link(weekend, y, "000000402-0000-devA"));
        Assert.Equal(2, sender.Sent.Count);
        Assert.Equal(await UserIdOf(yara), sender.Sent[1].UserId);
        Assert.Contains("Weekend", sender.Sent[1].Payload);
    }
}
