using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Events;
using Munni.Api.Social;
using Munni.Api.Sync;
using Xunit.Abstractions;

namespace Munni.Api.Tests;

/// every event was a row of the space it was made in; once per database it moves into a scope of its own that the space
/// links, every value right behind the stamp it had, and a device that writes the same move changes nothing
public class EventScopeFoldTests : IClassFixture<FeedsApiFactory>
{
    private const string X = "space-family";
    private const string Y = "space-friends";
    private const string E = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    private const string Split = "split-0001";
    private const string S0 = "0mj4k2a00-0000-devA";
    private const string S1 = "0mj4k2a10-0000-devA";
    private const string S2 = "0mj4k2a20-0001-devA";
    private const string S3 = "0mj4k2a30-0000-devB";
    private const string S4 = "0mj4k2a40-0000-devA";
    private const string S5 = "0mj4k2a50-0000-devB";
    private const string S6 = "0mj4k2a60-0003-devB";
    private const string Later = "0mj4k2b00-0000-devC";
    private const string Floor = "000000000-0000-server";
    private static readonly string[] SkippedPayments = ["tx-0002"];
    private static readonly string[] BondStamps = ["eventId", "splitId"];

    private static readonly string Scope = EventScopes.ScopeId(E);

    // one root for every context of a test: a context that carries an interceptor reads the same database
    private static readonly InMemoryDatabaseRoot Root = new();

    private readonly FeedsApiFactory _factory;
    private readonly ITestOutputHelper _output;

    public EventScopeFoldTests(FeedsApiFactory factory, ITestOutputHelper output)
    {
        _factory = factory;
        _output = output;
    }

    /// MUNNI_TEST_POSTGRES names a server (Host=…;Username=…;Password=…): the fold then runs on the engine production
    /// runs, each test in a database of its own — the in-memory one checks no query and no constraint
    private static AppDbContext Db(string? name = null, IInterceptor? interceptor = null)
    {
        name ??= Guid.NewGuid().ToString("N");
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        var options = new DbContextOptionsBuilder<AppDbContext>();
        if (string.IsNullOrEmpty(server)) options.UseInMemoryDatabase($"event-fold-{name}", Root);
        else options.UseNpgsql($"{server};Database=event_fold_{name}");
        if (interceptor is not null) options.AddInterceptors(interceptor);
        var db = new AppDbContext(options.Options);
        if (!string.IsNullOrEmpty(server)) db.Database.Migrate();
        return db;
    }

    private static Dictionary<string, JsonElement> Fields(object fields) =>
        JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(JsonSerializer.Serialize(fields))!;

    /// a change as a device pushed it, with the stamp it was given
    private static async Task WriteAsync(AppDbContext db, string spaceId, string entity, string id, string hlc, object? fields = null, bool deleted = false)
    {
        var space = await db.Spaces.FindAsync(spaceId) ?? db.Spaces.Add(new Space { Id = spaceId }).Entity;
        await new SyncWriter(db).ApplyAsync(space, null, [new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, entity, id, fields is null ? new() : Fields(fields), hlc, deleted)]);
        await db.SaveChangesAsync();
    }

    private static Task SpaceAsync(AppDbContext db, string spaceId, string name) => WriteAsync(db, spaceId, "space", spaceId, S0, new { name });

    private static Task EventAsync(AppDbContext db, string spaceId, string eventId, object fields, string hlc = S1) =>
        WriteAsync(db, spaceId, EventScopeFold.OldEntity, eventId, hlc, fields);

    /// the row of the shared vectors: values written at six moments by two devices, bound to a Splitser event
    private static async Task SampleAsync(AppDbContext db)
    {
        await SpaceAsync(db, X, "Family");
        await EventAsync(db, X, E, new { name = "Beach week", icon = "beach", from = "2026-07-01", to = "2026-07-08", color = "teal" });
        await EventAsync(db, X, E, new { picture = "/events/beach.jpg", pictureFocus = new { x = 50, y = 40 } }, S2);
        await EventAsync(db, X, E, new { note = "Ferry and camping", budgetCents = 120000 }, S3);
        await EventAsync(db, X, E, new { archived = 0 }, S4);
        await EventAsync(db, X, E, new { splitId = Split }, S5);
        await EventAsync(db, X, E, new { splitSkips = SkippedPayments }, S6);
        db.Splits.Add(new Split { Id = Split, Name = "Beach week split", Currency = "EUR" });
        await db.SaveChangesAsync();
    }

    private static EntityRow? Row(AppDbContext db, string spaceId, string entity, string id) =>
        db.EntityRows.AsNoTracking().SingleOrDefault(r => r.SpaceId == spaceId && r.Entity == entity && r.EntityId == id);

    private static JsonElement Data(EntityRow row) => JsonDocument.Parse(row.DataJson).RootElement;

    private static Dictionary<string, string> Stamps(EntityRow row) => JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson)!;

    private static List<SyncOpRow> OpsOf(AppDbContext db, string spaceId) =>
        [.. db.SyncOps.AsNoTracking().Where(o => o.SpaceId == spaceId).OrderBy(o => o.Seq)];

    private static (int Ops, int Rows) Size(AppDbContext db) => (db.SyncOps.AsNoTracking().Count(), db.EntityRows.AsNoTracking().Count());

    private sealed record Vector(string OpId, string SpaceId, string Entity, string EntityId, string Hlc, string Fields, bool Deleted = false);

    /// computed with the web's own uuid package: a device's move of the same row must equal these too
    private static readonly Vector[] Vectors =
    [
        new("9ccd97ce-ba13-5b26-b119-dd5882a401c1", Scope, "eventInfo", E, "0mj4k2a10-0000-devA~",
            """{"color":"teal","from":"2026-07-01","icon":"beach","name":"Beach week","to":"2026-07-08"}"""),
        new("9a76e685-23fd-58d1-9dca-f5cb6b3f313f", Scope, "eventInfo", E, "0mj4k2a20-0001-devA~",
            """{"picture":"/events/beach.jpg","pictureFocus":{"x":50,"y":40}}"""),
        new("b64bf7f9-6fb4-5147-99f8-416ca8472b38", Scope, "eventInfo", E, "0mj4k2a30-0000-devB~", """{"budgetCents":120000,"note":"Ferry and camping"}"""),
        new("842007bf-a665-5e97-9b7b-c7d785c6b7f9", Scope, "eventInfo", E, "0mj4k2a40-0000-devA~", """{"archived":0}"""),
        new("fc3a0a23-4e30-551a-90cc-8a48068c8070", Scope, "eventSpace", "a1fb92df-1b7f-5fb9-800b-9ae264afaaf6", "0mj4k2a10-0000-devA~",
            $$"""{"eventId":"{{E}}","linkedSpaceId":"space-family","spaceName":"Family"}"""),
        new("43c952b5-ffd7-58f7-9f9e-fb60a87fb3d4", Scope, "eventSplit", "533bb7a1-cbd2-5fe7-99e9-b35a98aa0871", "0mj4k2a50-0000-devB~",
            $$"""{"eventId":"{{E}}","splitId":"split-0001"}"""),
        new("54af1ce7-100f-505e-9e49-46130bcac5d6", Scope, "eventSplit", "533bb7a1-cbd2-5fe7-99e9-b35a98aa0871", "0mj4k2a60-0003-devB~", """{"skips":["tx-0002"]}"""),
        // the server's alone: a device may not know the Splitser event's name
        new("cbd96540-f106-5805-b6d8-a48d9f1b37e5", Scope, "eventSplit", "533bb7a1-cbd2-5fe7-99e9-b35a98aa0871", Floor, """{"name":"Beach week split"}"""),
        new("bb36db1d-71c0-5205-9ee1-d21036122097", X, "event", E, "0mj4k2a60-0003-devB~", "{}", Deleted: true),
    ];

    [Fact]
    public async Task The_move_writes_exactly_the_ops_of_the_shared_vectors()
    {
        using var db = Db();
        await SampleAsync(db);

        var counts = await EventScopeFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(new EventScopeFoldCounts(1, 1, 0, 0), counts);
        Assert.Equal(Vectors.Where(v => v.SpaceId == Scope).Select(v => v.OpId).Order(), OpsOf(db, Scope).Select(o => o.OpId).Order());
        foreach (var vector in Vectors)
        {
            var op = Assert.Single(OpsOf(db, vector.SpaceId), o => o.OpId == vector.OpId);
            Assert.Equal((vector.Entity, vector.EntityId, vector.Hlc, vector.Deleted), (op.Entity, op.EntityId, op.Hlc, op.Deleted));
            Assert.True(JsonNode.DeepEquals(JsonNode.Parse(vector.Fields), JsonNode.Parse(op.PayloadJson)), $"{vector.OpId}: {op.PayloadJson}");
        }
        // the old row's own space got the removal and nothing else
        Assert.Single(OpsOf(db, X), o => o.Entity == EventScopeFold.OldEntity && o.Deleted);
    }

    [Fact]
    public async Task An_event_moves_with_every_field_and_stamp_into_a_scope_only_its_space_reaches()
    {
        using var db = Db();
        await SampleAsync(db);

        await EventScopeFold.FoldAsync(db, CancellationToken.None);

        var info = Row(db, Scope, EventScopes.InfoEntity, E)!;
        Assert.False(info.Deleted);
        var data = Data(info);
        Assert.Equal("Beach week", data.GetProperty("name").GetString());
        Assert.Equal(40, data.GetProperty("pictureFocus").GetProperty("y").GetInt32());
        Assert.Equal(120000, data.GetProperty("budgetCents").GetInt32());
        Assert.Equal(0, data.GetProperty("archived").GetInt32());
        // the bond is a row of its own now, never a value of the event
        Assert.False(data.TryGetProperty("splitId", out _));
        Assert.False(data.TryGetProperty("splitSkips", out _));
        Assert.Equal(
            new Dictionary<string, string>
            {
                ["name"] = S1 + "~", ["icon"] = S1 + "~", ["from"] = S1 + "~", ["to"] = S1 + "~", ["color"] = S1 + "~",
                ["picture"] = S2 + "~", ["pictureFocus"] = S2 + "~", ["note"] = S3 + "~", ["budgetCents"] = S3 + "~", ["archived"] = S4 + "~",
            },
            Stamps(info));

        var bond = Row(db, Scope, EventScopes.SplitEntity, EventScopes.EventSplitId(E, Split))!;
        Assert.Equal("tx-0002", Data(bond).GetProperty("skips")[0].GetString());
        Assert.Equal("Beach week split", Data(bond).GetProperty("name").GetString());
        Assert.Equal(S5 + "~", Stamps(bond)["splitId"]);
        Assert.Equal(S6 + "~", Stamps(bond)["skips"]);

        var link = Row(db, Scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(E, X))!;
        Assert.Equal(X, Data(link).GetProperty("linkedSpaceId").GetString());
        Assert.Equal("Family", Data(link).GetProperty("spaceName").GetString());

        var old = Row(db, X, EventScopeFold.OldEntity, E)!;
        Assert.True(old.Deleted);
        Assert.Equal(S6 + "~", Stamps(old)[LwwMerge.DeletedField]);

        var registry = await db.EventSpaces.AsNoTracking().SingleAsync(s => s.Id == Scope);
        Assert.Equal(E, registry.EventId);
        Assert.Null(registry.CreatedBy);
        var registered = await db.SpaceEventLinks.AsNoTracking().SingleAsync(l => l.EventSpaceId == Scope);
        Assert.Equal(X, registered.SpaceId);
        Assert.Null(registered.AttachedBy);
        // reached through the link alone: a scope never has members of its own
        Assert.False(await db.SpaceMembers.AnyAsync(m => m.SpaceId == Scope));
        Assert.Equal(8, (await db.Spaces.AsNoTracking().SingleAsync(s => s.Id == Scope)).LastSeq);
    }

    [Fact]
    public async Task A_second_run_writes_nothing_and_a_second_start_does_not_run_at_all()
    {
        using var db = Db();
        await SampleAsync(db);

        Assert.NotNull(await EventScopeFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));
        var before = Size(db);
        Assert.Equal(new EventScopeFoldCounts(0, 0, 0, 0), await EventScopeFold.FoldAsync(db, CancellationToken.None));
        Assert.Null(await EventScopeFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));

        Assert.Equal(before, Size(db));
        Assert.Single(db.AppSettings.AsNoTracking(), s => s.Key == EventScopeFold.SettingKey);
    }

    [Fact]
    public async Task A_removed_event_is_left_alone_and_an_archived_one_moves_with_its_archive_mark()
    {
        using var db = Db();
        await SpaceAsync(db, X, "Family");
        await EventAsync(db, X, "event-gone", new { name = "Old plan" });
        await WriteAsync(db, X, EventScopeFold.OldEntity, "event-gone", S2, deleted: true);
        await EventAsync(db, X, "event-archived", new { name = "Last summer", archived = 1 });

        var counts = await EventScopeFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(1, counts.Events);
        Assert.False(await db.Spaces.AnyAsync(s => s.Id == EventScopes.ScopeId("event-gone")));
        Assert.Equal(S2, Stamps(Row(db, X, EventScopeFold.OldEntity, "event-gone")!)[LwwMerge.DeletedField]);
        Assert.Equal(1, Data(Row(db, EventScopes.ScopeId("event-archived"), EventScopes.InfoEntity, "event-archived")!).GetProperty("archived").GetInt32());
    }

    [Fact]
    public async Task A_cleared_Splitser_bond_writes_no_row_and_one_without_skips_writes_the_bond_alone()
    {
        using var db = Db();
        await SpaceAsync(db, X, "Family");
        await EventAsync(db, X, "event-cleared", new { name = "Ski", splitId = (string?)null });
        await EventAsync(db, X, "event-bound", new { name = "Lake", splitId = "split-lake" });

        var counts = await EventScopeFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(new EventScopeFoldCounts(2, 1, 0, 0), counts);
        Assert.False(await db.EntityRows.AnyAsync(r => r.SpaceId == EventScopes.ScopeId("event-cleared") && r.Entity == EventScopes.SplitEntity));
        var bond = Row(db, EventScopes.ScopeId("event-bound"), EventScopes.SplitEntity, EventScopes.EventSplitId("event-bound", "split-lake"))!;
        Assert.Equal("split-lake", Data(bond).GetProperty("splitId").GetString());
        // a split the server does not know gives no name, and no skips were ever set
        Assert.Equal(BondStamps, Stamps(bond).Keys.Order());
    }

    [Fact]
    public async Task An_event_edited_on_a_device_between_two_runs_moves_its_newer_value_and_keeps_the_rest()
    {
        using var db = Db();
        await SampleAsync(db);
        await EventScopeFold.FoldAsync(db, CancellationToken.None);

        // a device that had not seen the move renames the event in its old shape
        await EventAsync(db, X, E, new { name = "Beach week, again" }, Later);
        Assert.False(Row(db, X, EventScopeFold.OldEntity, E)!.Deleted);
        var counts = await EventScopeFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(1, counts.Events);
        var info = Row(db, Scope, EventScopes.InfoEntity, E)!;
        Assert.Equal("Beach week, again", Data(info).GetProperty("name").GetString());
        Assert.Equal(Later + "~", Stamps(info)["name"]);
        Assert.Equal(S1 + "~", Stamps(info)["icon"]);
        Assert.Equal("teal", Data(info).GetProperty("color").GetString());
        var old = Row(db, X, EventScopeFold.OldEntity, E)!;
        Assert.True(old.Deleted);
        Assert.Equal(Later + "~", Stamps(old)[LwwMerge.DeletedField]);
        Assert.Single(OpsOf(db, Scope), o => o.Entity == EventScopes.LinkEntity);
        Assert.Single(db.SpaceEventLinks.AsNoTracking(), l => l.EventSpaceId == Scope);
    }

    [Fact]
    public async Task An_event_whose_scope_was_erased_or_whose_space_is_erased_stays_out()
    {
        using var db = Db();
        await SampleAsync(db);
        await SpaceAsync(db, Y, "Friends");
        await EventAsync(db, Y, "event-of-erased-space", new { name = "Picnic" });
        db.ErasedSpaces.Add(new ErasedSpace { SpaceId = Y });
        await db.SaveChangesAsync();
        await EventScopeFold.FoldAsync(db, CancellationToken.None);

        // the event's last space let it go: the scope is erased for good
        var link = await db.SpaceEventLinks.SingleAsync(l => l.EventSpaceId == Scope);
        Assert.True(await EventScopes.UnlinkAsync(db, link));
        await db.SaveChangesAsync();
        await SpaceErasure.EraseRowsAsync(db, Scope);
        // an old device edits the row it still holds
        await EventAsync(db, X, E, new { name = "Beach week, again" }, Later);

        var counts = await EventScopeFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(new EventScopeFoldCounts(0, 0, 0, 1), counts);
        Assert.False(await db.Spaces.AnyAsync(s => s.Id == Scope));
        Assert.False(await db.EventSpaces.AnyAsync(s => s.Id == Scope));
        Assert.False(await db.Spaces.AnyAsync(s => s.Id == EventScopes.ScopeId("event-of-erased-space")));
    }

    [Fact]
    public async Task A_scope_id_an_ordinary_space_holds_and_an_event_id_in_two_spaces_are_skipped_and_counted()
    {
        using var db = Db();
        await SpaceAsync(db, X, "Family");
        await SpaceAsync(db, Y, "Friends");
        // an older ordinary space whose id happens to be the scope's
        await SpaceAsync(db, EventScopes.ScopeId("event-taken"), "Taken");
        await EventAsync(db, X, "event-taken", new { name = "Taken" });
        await EventAsync(db, X, "event-twice", new { name = "Mine" });
        await EventAsync(db, Y, "event-twice", new { name = "Theirs" });

        var counts = await EventScopeFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(new EventScopeFoldCounts(1, 0, 0, 2), counts);
        Assert.False(await db.EventSpaces.AnyAsync(s => s.Id == EventScopes.ScopeId("event-taken")));
        Assert.False(Row(db, X, EventScopeFold.OldEntity, "event-taken")!.Deleted);
        // the first space keeps the event; the other space's row stays its own and reaches nothing of it
        var twice = EventScopes.ScopeId("event-twice");
        Assert.Equal(new[] { X }, db.SpaceEventLinks.AsNoTracking().Where(l => l.EventSpaceId == twice).Select(l => l.SpaceId));
        Assert.Equal("Mine", Data(Row(db, twice, EventScopes.InfoEntity, "event-twice")!).GetProperty("name").GetString());
        Assert.False(Row(db, Y, EventScopeFold.OldEntity, "event-twice")!.Deleted);
    }

    [Fact]
    public async Task An_event_row_in_a_feed_is_not_an_event_of_a_space()
    {
        using var db = Db();
        var owner = db.Users.Add(new User { Id = Guid.NewGuid(), Sub = "owner" }).Entity;
        db.FeedSpaces.Add(new FeedSpace { Id = "feed-test", OwnerUserId = owner.Id, AccountRef = "NL00TEST0123456789" });
        await db.SaveChangesAsync();
        await EventAsync(db, "feed-test", "event-in-feed", new { name = "Stray" });

        Assert.Equal(new EventScopeFoldCounts(0, 0, 0, 0), await EventScopeFold.FoldAsync(db, CancellationToken.None));
        Assert.False(await db.EventSpaces.AnyAsync());
    }

    [Fact]
    public async Task An_event_id_the_route_cannot_carry_moves_into_its_hashed_scope()
    {
        using var db = Db();
        await SpaceAsync(db, X, "Family");
        await EventAsync(db, X, "trip:2026.summer", new { name = "Summer" });

        await EventScopeFold.FoldAsync(db, CancellationToken.None);

        const string hashed = "ev-ee1770d7-2999-5934-af76-e91cf8a0da13";
        Assert.Equal("trip:2026.summer", (await db.EventSpaces.SingleAsync(s => s.Id == hashed)).EventId);
        Assert.Equal("Summer", Data(Row(db, hashed, EventScopes.InfoEntity, "trip:2026.summer")!).GetProperty("name").GetString());
    }

    [Fact]
    public async Task A_member_binding_from_before_is_adopted_once_and_only_onto_an_event_that_never_named_a_split()
    {
        using var db = Db();
        var (anna, ben, carol) = (Person(db, "anna"), Person(db, "ben"), Person(db, "carol"));
        db.SpaceMembers.AddRange(
            new SpaceMember { SpaceId = X, UserId = anna, Role = SpaceRoles.Owner },
            new SpaceMember { SpaceId = X, UserId = ben, Role = SpaceRoles.Reader },
            new SpaceMember { SpaceId = X, UserId = carol, Role = SpaceRoles.Contributor });
        await SpaceAsync(db, X, "Family");
        await EventAsync(db, X, "event-1", new { name = "Ski" });
        await EventAsync(db, X, "event-2", new { name = "Lake", splitId = (string?)null });
        await EventAsync(db, X, "event-3", new { name = "Museum" });
        await EventAsync(db, X, "event-4", new { name = "Harbour" });
        await EventAsync(db, X, "event-5", new { name = "Market", splitId = "split-f" });
        Bind(db, "split-a", "Ski weekend", anna, "event-1");
        Bind(db, "split-b", "Lake days", anna, "event-2");
        Bind(db, "split-c", "Museum tour", ben, "event-3");
        Bind(db, "split-d", "Harbour walk", carol, "event-4", left: true);
        Bind(db, "split-e", "Market day", anna, "event-5");
        Bind(db, "split-f", "Market night", anna, "event-x");
        await db.SaveChangesAsync();

        var counts = await EventScopeFold.FoldAsync(db, CancellationToken.None);

        Assert.Equal(new EventScopeFoldCounts(5, 1, 1, 0), counts);
        var adopted = Row(db, EventScopes.ScopeId("event-1"), EventScopes.SplitEntity, EventScopes.EventSplitId("event-1", "split-a"))!;
        Assert.Equal("split-a", Data(adopted).GetProperty("splitId").GetString());
        Assert.Equal("Ski weekend", Data(adopted).GetProperty("name").GetString());
        // stamped lowest: whatever a device says about it later wins
        Assert.All(Stamps(adopted).Values, stamp => Assert.Equal(Floor, stamp));
        // cleared since, only read by its member, a member who left, another split named since: each is a later word
        Assert.False(await db.EntityRows.AnyAsync(r => r.Entity == EventScopes.SplitEntity
            && (r.SpaceId == EventScopes.ScopeId("event-2") || r.SpaceId == EventScopes.ScopeId("event-3") || r.SpaceId == EventScopes.ScopeId("event-4"))));
        Assert.Equal("split-f", Assert.Single(db.EntityRows.AsNoTracking()
            .Where(r => r.SpaceId == EventScopes.ScopeId("event-5") && r.Entity == EventScopes.SplitEntity)
            .AsEnumerable().Select(r => Data(r).GetProperty("splitId").GetString())));

        var before = Size(db);
        Assert.Equal(new EventScopeFoldCounts(0, 0, 0, 0), await EventScopeFold.FoldAsync(db, CancellationToken.None));
        Assert.Equal(before, Size(db));
    }

    private static Guid Person(AppDbContext db, string sub) => db.Users.Add(new User { Id = Guid.NewGuid(), Sub = sub }).Entity.Id;

    private static void Bind(AppDbContext db, string splitId, string name, Guid userId, string eventId, bool left = false)
    {
        db.Splits.Add(new Split { Id = splitId, Name = name, Currency = "EUR", CreatedBy = userId });
        db.SplitMembers.Add(new SplitMember { SplitId = splitId, UserId = userId, Role = "owner", State = left ? "left" : "active", AttachedSpaceId = X, AttachedEventId = eventId });
    }

    /// cancels the run once it has saved the given number of times: a start cut short half-way
    private sealed class CutShort(CancellationTokenSource cut, int saves) : SaveChangesInterceptor
    {
        private int _saved;

        public override ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
        {
            if (++_saved == saves) cut.Cancel();
            return ValueTask.FromResult(result);
        }
    }

    [Fact]
    public async Task A_run_cut_short_is_finished_by_the_next_start_without_writing_anything_twice()
    {
        var name = Guid.NewGuid().ToString("N");
        using (var seed = Db(name))
        {
            await SpaceAsync(seed, X, "Family");
            var space = await seed.Spaces.FindAsync(X);
            await new SyncWriter(seed).ApplyAsync(space!, null, [.. Enumerable.Range(0, 120).Select(i => EventOp(X, $"event-{i:D3}"))]);
            await seed.SaveChangesAsync();
        }
        using var cut = new CancellationTokenSource();
        using (var first = Db(name, new CutShort(cut, 1)))
        {
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => EventScopeFold.FoldAsync(first, cut.Token));
        }

        using var next = Db(name);
        Assert.Equal(50, await next.EventSpaces.CountAsync());
        var counts = await EventScopeFold.FoldAsync(next, CancellationToken.None);

        Assert.Equal(70, counts.Events);
        Assert.Equal(120, await next.SpaceEventLinks.CountAsync(l => l.SpaceId == X));
        Assert.False(await next.EntityRows.AnyAsync(r => r.SpaceId == X && r.Entity == EventScopeFold.OldEntity && !r.Deleted));
        // one move and one link per event, one removal per row: nothing twice
        Assert.Equal(120, await next.SyncOps.CountAsync(o => o.SpaceId == X && o.Entity == EventScopeFold.OldEntity && o.Deleted));
        Assert.Equal(240, await next.SyncOps.CountAsync(o => o.SpaceId.StartsWith(EventScopes.Prefix)));
    }

    private static SyncOpDto EventOp(string spaceId, string eventId) =>
        new(Guid.NewGuid().ToString("N"), spaceId, EventScopeFold.OldEntity, eventId, Fields(new { name = $"Trip {eventId}", from = "2026-07-01", to = "2026-07-08" }), S1);

    [Fact]
    public async Task A_thousand_events_in_four_spaces_move_in_batches()
    {
        using var db = Db();
        string[] spaces = ["space-a", "space-b", "space-c", "space-d"];
        foreach (var spaceId in spaces)
        {
            await SpaceAsync(db, spaceId, spaceId);
            var space = await db.Spaces.FindAsync(spaceId);
            await new SyncWriter(db).ApplyAsync(space!, null, [.. Enumerable.Range(0, 250).Select(i => EventOp(spaceId, $"{spaceId}-event-{i:D3}"))]);
            await db.SaveChangesAsync();
        }
        db.ChangeTracker.Clear();

        var clock = Stopwatch.StartNew();
        var counts = await EventScopeFold.FoldAsync(db, CancellationToken.None);
        clock.Stop();
        _output.WriteLine($"event-scope fold: {counts.Events} events in {clock.ElapsedMilliseconds} ms");

        Assert.Equal(new EventScopeFoldCounts(1000, 0, 0, 0), counts);
        Assert.Equal(1000, await db.EventSpaces.CountAsync());
        Assert.Equal(1000, await db.SpaceEventLinks.CountAsync());
        Assert.False(await db.EntityRows.AnyAsync(r => r.Entity == EventScopeFold.OldEntity && !r.Deleted));
        Assert.Equal(1000, await db.EntityRows.CountAsync(r => r.Entity == EventScopes.InfoEntity && !r.Deleted));
    }

    // ── through the api: who reads the scope afterwards ───────────────────────────────────────────────────────────────

    private HttpClient ClientFor(string sub)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private async Task InDb(Func<AppDbContext, Task> work)
    {
        using var scope = _factory.Services.CreateScope();
        await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private static SyncOpDto Op(string spaceId, string entity, string entityId, string hlc, object fields) =>
        new(Guid.NewGuid().ToString(), spaceId, entity, entityId, Fields(fields), hlc);

    private static async Task<PushResponse> Pushed(HttpClient client, string spaceId, List<SyncOpDto> ops)
    {
        var response = await client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev", ops));
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<PushResponse>())!;
    }

    private static async Task<List<SpaceHead>> HeadsOf(HttpClient client) => (await client.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!;

    [Fact]
    public async Task After_the_fold_a_member_of_the_space_reads_the_event_a_stranger_does_not_and_the_same_move_from_a_device_changes_nothing()
    {
        var tag = Guid.NewGuid().ToString("N")[..10];
        var alice = ClientFor($"alice-{tag}");
        var reader = ClientFor($"reader-{tag}");
        var stranger = ClientFor($"stranger-{tag}");
        var space = $"space_{Guid.NewGuid():N}";
        var eventId = Guid.NewGuid().ToString();
        var scope = EventScopes.ScopeId(eventId);
        await Pushed(alice, space, [
            Op(space, "space", space, "000000050-0000-devA", new { name = "Home" }),
            Op(space, EventScopeFold.OldEntity, eventId, "000000100-0000-devA", new { name = "Trip", from = "2026-08-01" }),
        ]);
        var readerId = (await reader.GetFromJsonAsync<MeResponse>("/me"))!.UserId;
        await stranger.GetFromJsonAsync<MeResponse>("/me");
        await InDb(async db =>
        {
            db.SpaceMembers.Add(new SpaceMember { SpaceId = space, UserId = readerId, Role = SpaceRoles.Reader });
            await db.SaveChangesAsync();
            await EventScopeFold.FoldAsync(db, CancellationToken.None);
        });

        Assert.Equal(SpaceRoles.Contributor, Assert.Single(await HeadsOf(alice), h => h.SpaceId == scope).Role);
        Assert.Equal(SpaceRoles.Reader, Assert.Single(await HeadsOf(reader), h => h.SpaceId == scope).Role);
        Assert.DoesNotContain(await HeadsOf(stranger), h => h.SpaceId == scope);
        var pulled = (await reader.GetFromJsonAsync<PullResponse>($"/sync/{scope}/pull?since=0"))!;
        var info = Assert.Single(pulled.Ops, o => o.Entity == EventScopes.InfoEntity);
        Assert.Equal("Trip", info.Fields["name"].GetString());
        Assert.Equal(HttpStatusCode.OK, (await reader.GetAsync($"/sync/{scope}/bootstrap")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await stranger.GetAsync($"/sync/{scope}/pull?since=0")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await stranger.GetAsync($"/sync/{scope}/bootstrap")).StatusCode);

        // a device of a writer moves the row it held the same way: the server keeps what it had
        var again = await Pushed(alice, scope, pulled.Ops);
        Assert.Equal(0, again.Accepted);
        Assert.Equal(pulled.LatestSeq, again.LastSeq);
        var gone = (await alice.GetFromJsonAsync<PullResponse>($"/sync/{space}/pull?since=0"))!.Ops.Where(o => o.Entity == EventScopeFold.OldEntity && o.Deleted).ToList();
        Assert.Equal(0, (await Pushed(alice, space, gone)).Accepted);
    }
}
