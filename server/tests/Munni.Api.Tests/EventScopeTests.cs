using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Events;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

/// an event lives in a scope of its own: a member of a space that links it reads it, a writer of such a space writes it,
/// and nobody else does — read as a stranger, as a reader and as a writer
public class EventScopeTests : IClassFixture<SyncApiFactory>
{
    private readonly SyncApiFactory _factory;

    public EventScopeTests(SyncApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub)
    {
        var client = _factory.CreateClient();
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

    private static SyncOpDto InfoGone(string eventId, string hlc) =>
        Op(EventScopes.ScopeId(eventId), EventScopes.InfoEntity, eventId, hlc, deleted: true);

    private static SyncOpDto Link(string eventId, string spaceId, string hlc) =>
        Op(EventScopes.ScopeId(eventId), EventScopes.LinkEntity, EventScopes.EventSpaceId(eventId, spaceId), hlc,
            new() { ["eventId"] = J(eventId), ["linkedSpaceId"] = J(spaceId), ["spaceName"] = J("Home") });

    private static SyncOpDto Unlink(string eventId, string spaceId, string hlc) =>
        Op(EventScopes.ScopeId(eventId), EventScopes.LinkEntity, EventScopes.EventSpaceId(eventId, spaceId), hlc, deleted: true);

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

    private static async Task<HttpStatusCode> Status(HttpClient client, string path) => (await client.GetAsync(path)).StatusCode;

    private static async Task<HttpStatusCode> PullStatus(HttpClient client, string spaceId) => await Status(client, $"/sync/{spaceId}/pull?since=0");

    private static async Task<HttpStatusCode> BootstrapStatus(HttpClient client, string spaceId) => await Status(client, $"/sync/{spaceId}/bootstrap");

    private async Task InDb(Func<AppDbContext, Task> work)
    {
        using var scope = _factory.Services.CreateScope();
        await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private async Task<T> FromDb<T>(Func<AppDbContext, Task<T>> read)
    {
        using var scope = _factory.Services.CreateScope();
        return await read(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    /// an ordinary space, born the way a device births one
    private static async Task<string> SpaceOf(HttpClient owner)
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        await Pushed(owner, spaceId, Op(spaceId, "space", spaceId, "000000050-0000-devA", new() { ["name"] = J("Home") }));
        return spaceId;
    }

    private async Task Join(string spaceId, HttpClient person, string role)
    {
        var userId = await UserIdOf(person);
        await InDb(async db =>
        {
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = userId, Role = role });
            await db.SaveChangesAsync();
        });
    }

    /// a feed the person holds, the way the registry knows one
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

    private sealed record World(string EventId, string Scope, string X, HttpClient Alice);

    /// Alice owns space X and makes an event in it
    private async Task<World> EventInXAsync(string tag)
    {
        var alice = ClientFor($"alice-{tag}");
        var x = await SpaceOf(alice);
        var eventId = Guid.NewGuid().ToString();
        var pushed = await Pushed(alice, EventScopes.ScopeId(eventId), Info(eventId, "000000100-0000-devA"), Link(eventId, x, "000000101-0000-devA"));
        Assert.Equal(2, pushed.Accepted);
        return new World(eventId, EventScopes.ScopeId(eventId), x, alice);
    }

    private Task<bool> LinkedAsync(string scope, string spaceId) =>
        FromDb(db => db.SpaceEventLinks.AnyAsync(l => l.EventSpaceId == scope && l.SpaceId == spaceId));

    private Task<EntityRow?> RowAsync(string scope, string entity, string entityId) =>
        FromDb(db => db.EntityRows.AsNoTracking().FirstOrDefaultAsync(r => r.SpaceId == scope && r.Entity == entity && r.EntityId == entityId));

    private static async Task<List<SpaceHead>> HeadsOf(HttpClient client) => (await client.GetFromJsonAsync<List<SpaceHead>>("/sync/heads"))!;

    [Fact]
    public async Task Heads_list_the_scope_for_a_member_of_a_linked_space_with_the_role_that_space_gives()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var writer = ClientFor($"writer-{tag}");
        var reader = ClientFor($"reader-{tag}");
        await Join(world.X, writer, SpaceRoles.Contributor);
        await Join(world.X, reader, SpaceRoles.Reader);

        var forWriter = Assert.Single(await HeadsOf(writer), h => h.SpaceId == world.Scope);
        Assert.Equal(SpaceRoles.Contributor, forWriter.Role);
        Assert.True(forWriter.LatestSeq >= 2);
        Assert.Null(forWriter.ReadableFrom);
        Assert.Equal(SpaceRoles.Reader, Assert.Single(await HeadsOf(reader), h => h.SpaceId == world.Scope).Role);
        Assert.Equal(SpaceRoles.Contributor, Assert.Single(await HeadsOf(world.Alice), h => h.SpaceId == world.Scope).Role);
    }

    [Fact]
    public async Task Heads_leave_the_scope_out_for_someone_in_no_linked_space()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var stranger = ClientFor($"stranger-{tag}");
        await SpaceOf(stranger);

        Assert.DoesNotContain(await HeadsOf(stranger), h => h.SpaceId == world.Scope);
    }

    [Fact]
    public async Task A_reader_of_a_linked_space_pulls_and_bootstraps_the_scope_and_a_stranger_is_refused()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var reader = ClientFor($"reader-{tag}");
        var stranger = ClientFor($"stranger-{tag}");
        await Join(world.X, reader, SpaceRoles.Reader);

        var pull = await reader.GetFromJsonAsync<PullResponse>($"/sync/{world.Scope}/pull?since=0");
        Assert.Contains(pull!.Ops, o => o.Entity == EventScopes.InfoEntity && o.EntityId == world.EventId);
        var bootstrap = await reader.GetFromJsonAsync<BootstrapResponse>($"/sync/{world.Scope}/bootstrap");
        Assert.Contains(bootstrap!.Rows, r => r.Entity == EventScopes.LinkEntity && r.EntityId == EventScopes.EventSpaceId(world.EventId, world.X));

        Assert.Equal(HttpStatusCode.Forbidden, await PullStatus(stranger, world.Scope));
        Assert.Equal(HttpStatusCode.Forbidden, await BootstrapStatus(stranger, world.Scope));
    }

    [Fact]
    public async Task A_member_of_a_space_the_event_left_reads_nothing_more_while_the_other_space_still_reads()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var y = await SpaceOf(world.Alice);
        var inY = ClientFor($"y-{tag}");
        var inX = ClientFor($"x-{tag}");
        await Join(y, inY, SpaceRoles.Contributor);
        await Join(world.X, inX, SpaceRoles.Reader);
        await Pushed(world.Alice, world.Scope, Link(world.EventId, y, "000000200-0000-devA"));
        Assert.Equal(HttpStatusCode.OK, await PullStatus(inY, world.Scope));

        await Pushed(world.Alice, world.Scope, Unlink(world.EventId, y, "000000300-0000-devA"));

        Assert.False(await LinkedAsync(world.Scope, y));
        Assert.Equal(HttpStatusCode.Forbidden, await PullStatus(inY, world.Scope));
        Assert.Equal(HttpStatusCode.Forbidden, await BootstrapStatus(inY, world.Scope));
        Assert.Equal(HttpStatusCode.OK, await PullStatus(inX, world.Scope));
        Assert.Equal(HttpStatusCode.OK, await BootstrapStatus(inX, world.Scope));
    }

    [Fact]
    public async Task Leaving_the_linked_space_or_being_removed_from_it_ends_the_reading()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var leaver = ClientFor($"leaver-{tag}");
        var removed = ClientFor($"removed-{tag}");
        await Join(world.X, leaver, SpaceRoles.Contributor);
        await Join(world.X, removed, SpaceRoles.Reader);
        Assert.Equal(HttpStatusCode.OK, await PullStatus(leaver, world.Scope));
        Assert.Equal(HttpStatusCode.OK, await PullStatus(removed, world.Scope));

        Assert.True((await leaver.DeleteAsync($"/spaces/{world.X}/members/{await UserIdOf(leaver)}")).IsSuccessStatusCode);
        Assert.True((await world.Alice.DeleteAsync($"/spaces/{world.X}/members/{await UserIdOf(removed)}")).IsSuccessStatusCode);

        Assert.Equal(HttpStatusCode.Forbidden, await PullStatus(leaver, world.Scope));
        Assert.Equal(HttpStatusCode.Forbidden, await PullStatus(removed, world.Scope));
        Assert.Equal(HttpStatusCode.Forbidden, (await Push(leaver, world.Scope, Info(world.EventId, "000000400-0000-devL"))).StatusCode);
        Assert.DoesNotContain(await HeadsOf(leaver), h => h.SpaceId == world.Scope);
    }

    [Fact]
    public async Task Deleting_a_linked_space_keeps_the_event_for_the_others_and_deleting_the_last_one_erases_it()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var y = await SpaceOf(world.Alice);
        var inY = ClientFor($"y-{tag}");
        await Join(y, inY, SpaceRoles.Reader);
        await Pushed(world.Alice, world.Scope, Link(world.EventId, y, "000000200-0000-devA"));

        await Pushed(world.Alice, y, Op(y, "space", y, "000000300-0000-devA", deleted: true));

        Assert.False(await LinkedAsync(world.Scope, y));
        Assert.True((await RowAsync(world.Scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(world.EventId, y)))!.Deleted);
        Assert.Equal(HttpStatusCode.Forbidden, await PullStatus(inY, world.Scope));
        Assert.Equal(HttpStatusCode.OK, await PullStatus(world.Alice, world.Scope));

        await Pushed(world.Alice, world.X, Op(world.X, "space", world.X, "000000400-0000-devA", deleted: true));

        var pull = await world.Alice.GetAsync($"/sync/{world.Scope}/pull?since=0");
        Assert.Equal(HttpStatusCode.Forbidden, pull.StatusCode);
        Assert.Equal(SpaceErasure.GoneError, await ErrorOf(pull));
        var push = await Push(world.Alice, world.Scope, Info(world.EventId, "000000500-0000-devA"));
        Assert.Equal(HttpStatusCode.Forbidden, push.StatusCode);
        Assert.Equal(SpaceErasure.GoneError, await ErrorOf(push));
        Assert.False(await FromDb(db => db.Spaces.AnyAsync(s => s.Id == world.Scope)));
        Assert.False(await FromDb(db => db.EventSpaces.AnyAsync(e => e.Id == world.Scope)));
        Assert.False(await FromDb(db => db.EntityRows.AnyAsync(r => r.SpaceId == world.Scope)));
        Assert.False(await FromDb(db => db.SyncOps.AnyAsync(o => o.SpaceId == world.Scope)));
        Assert.DoesNotContain(await HeadsOf(world.Alice), h => h.SpaceId == world.Scope);
    }

    [Fact]
    public async Task A_push_to_an_unborn_scope_creates_it_without_a_member_row_and_names_its_maker()
    {
        var tag = Tag();
        var maker = ClientFor($"maker-{tag}");
        var makerId = await UserIdOf(maker);
        var eventId = Guid.NewGuid().ToString();
        var scope = EventScopes.ScopeId(eventId);

        Assert.Equal(1, (await Pushed(maker, scope, Info(eventId, "000000100-0000-devM"))).Accepted);

        var registry = await FromDb(db => db.EventSpaces.SingleAsync(e => e.Id == scope));
        Assert.Equal(eventId, registry.EventId);
        Assert.Equal(makerId, registry.CreatedBy);
        Assert.True(await FromDb(db => db.Spaces.AnyAsync(s => s.Id == scope)));
        Assert.False(await FromDb(db => db.SpaceMembers.AnyAsync(m => m.SpaceId == scope)));
    }

    [Fact]
    public async Task A_push_to_an_erased_scope_answers_that_it_is_deleted_and_never_births_it_again()
    {
        var world = await EventInXAsync(Tag());
        await Pushed(world.Alice, world.Scope, Unlink(world.EventId, world.X, "000000200-0000-devA"));

        var push = await Push(world.Alice, world.Scope, Info(world.EventId, "000000300-0000-devA"), Link(world.EventId, world.X, "000000301-0000-devA"));

        Assert.Equal(HttpStatusCode.Forbidden, push.StatusCode);
        Assert.Equal(SpaceErasure.GoneError, await ErrorOf(push));
        Assert.True(await FromDb(db => db.ErasedSpaces.AnyAsync(e => e.SpaceId == world.Scope)));
        Assert.False(await FromDb(db => db.Spaces.AnyAsync(s => s.Id == world.Scope)));
        Assert.False(await LinkedAsync(world.Scope, world.X));
    }

    [Fact]
    public async Task Its_maker_reads_and_writes_a_scope_only_until_a_space_links_it()
    {
        var tag = Tag();
        var alice = ClientFor($"alice-{tag}");
        var maker = ClientFor($"maker-{tag}");
        var x = await SpaceOf(alice);
        await Join(x, maker, SpaceRoles.Contributor);
        var eventId = Guid.NewGuid().ToString();
        var scope = EventScopes.ScopeId(eventId);

        await Pushed(maker, scope, Info(eventId, "000000100-0000-devM"));
        Assert.Equal(HttpStatusCode.OK, await PullStatus(maker, scope));
        Assert.Equal(SpaceRoles.Contributor, Assert.Single(await HeadsOf(maker), h => h.SpaceId == scope).Role);
        Assert.Equal(2, (await Pushed(maker, scope, Info(eventId, "000000200-0000-devM", "Trip 2"), Link(eventId, x, "000000201-0000-devM"))).Accepted);
        Assert.True(await LinkedAsync(scope, x));

        Assert.True((await alice.DeleteAsync($"/spaces/{x}/members/{await UserIdOf(maker)}")).IsSuccessStatusCode);

        Assert.Equal(HttpStatusCode.Forbidden, await PullStatus(maker, scope));
        Assert.Equal(HttpStatusCode.Forbidden, (await Push(maker, scope, Info(eventId, "000000300-0000-devM", "Mine"))).StatusCode);
        Assert.Contains("Trip 2", (await RowAsync(scope, EventScopes.InfoEntity, eventId))!.DataJson);
        Assert.Equal(HttpStatusCode.OK, await PullStatus(alice, scope));
    }

    [Fact]
    public async Task A_reader_of_the_only_linked_space_is_refused_on_push_and_nothing_is_kept()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var reader = ClientFor($"reader-{tag}");
        await Join(world.X, reader, SpaceRoles.Reader);
        var before = await FromDb(db => db.Spaces.Where(s => s.Id == world.Scope).Select(s => s.LastSeq).SingleAsync());

        var push = await Push(reader, world.Scope, Info(world.EventId, "000000900-0000-devR", "Changed"));

        Assert.Equal(HttpStatusCode.Forbidden, push.StatusCode);
        Assert.Equal(SpaceRoles.ReadOnlyError, await ErrorOf(push));
        Assert.Equal(before, await FromDb(db => db.Spaces.Where(s => s.Id == world.Scope).Select(s => s.LastSeq).SingleAsync()));
        Assert.DoesNotContain("Changed", (await RowAsync(world.Scope, EventScopes.InfoEntity, world.EventId))!.DataJson);
    }

    [Fact]
    public async Task A_strangers_push_is_refused_and_nothing_is_kept()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var stranger = ClientFor($"stranger-{tag}");
        var theirs = await SpaceOf(stranger);

        var push = await Push(stranger, world.Scope, Info(world.EventId, "000000900-0000-devS", "Changed"), Link(world.EventId, theirs, "000000901-0000-devS"));

        Assert.Equal(HttpStatusCode.Forbidden, push.StatusCode);
        Assert.DoesNotContain("Changed", (await RowAsync(world.Scope, EventScopes.InfoEntity, world.EventId))!.DataJson);
        Assert.False(await LinkedAsync(world.Scope, theirs));
        Assert.Null(await RowAsync(world.Scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(world.EventId, theirs)));
    }

    [Fact]
    public async Task A_link_registers_only_when_its_pusher_writes_the_space_it_names()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var bob = ClientFor($"bob-{tag}");
        var y = await SpaceOf(world.Alice);
        await Join(world.X, bob, SpaceRoles.Contributor);
        await Join(y, bob, SpaceRoles.Reader);

        var pushed = await Pushed(bob, world.Scope, Link(world.EventId, y, "000000200-0000-devB"));

        Assert.Equal(0, pushed.Accepted);
        Assert.False(await LinkedAsync(world.Scope, y));
        Assert.Null(await RowAsync(world.Scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(world.EventId, y)));

        var bobs = await SpaceOf(bob);
        Assert.Equal(1, (await Pushed(bob, world.Scope, Link(world.EventId, bobs, "000000300-0000-devB"))).Accepted);
        Assert.True(await LinkedAsync(world.Scope, bobs));
        var registry = await FromDb(db => db.SpaceEventLinks.SingleAsync(l => l.EventSpaceId == world.Scope && l.SpaceId == bobs));
        Assert.Equal(await UserIdOf(bob), registry.AttachedBy);
    }

    [Fact]
    public async Task A_link_to_a_space_the_server_has_not_seen_holds_the_whole_push_back()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var notYet = $"space_{Guid.NewGuid():N}";

        var push = await Push(world.Alice, world.Scope, Info(world.EventId, "000000200-0000-devA", "Renamed"), Link(world.EventId, notYet, "000000201-0000-devA"));

        Assert.Equal(HttpStatusCode.Conflict, push.StatusCode);
        Assert.Equal(EventScopes.UnbornError, await ErrorOf(push));
        Assert.DoesNotContain("Renamed", (await RowAsync(world.Scope, EventScopes.InfoEntity, world.EventId))!.DataJson);
        Assert.False(await LinkedAsync(world.Scope, notYet));

        // an unborn scope is not born by such a push either
        var eventId = Guid.NewGuid().ToString();
        var fresh = await Push(world.Alice, EventScopes.ScopeId(eventId), Info(eventId, "000000300-0000-devA"), Link(eventId, notYet, "000000301-0000-devA"));
        Assert.Equal(HttpStatusCode.Conflict, fresh.StatusCode);
        Assert.False(await FromDb(db => db.Spaces.AnyAsync(s => s.Id == EventScopes.ScopeId(eventId))));
        Assert.False(await FromDb(db => db.EventSpaces.AnyAsync(e => e.Id == EventScopes.ScopeId(eventId))));

        // once the space is born the same push goes through
        await Pushed(world.Alice, notYet, Op(notYet, "space", notYet, "000000050-0000-devA"));
        Assert.Equal(2, (await Pushed(world.Alice, EventScopes.ScopeId(eventId), Info(eventId, "000000300-0000-devA"), Link(eventId, notYet, "000000301-0000-devA"))).Accepted);
    }

    [Fact]
    public async Task A_link_to_a_feed_a_scope_or_an_erased_space_is_left_out()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var feed = await FeedOfAsync(world.Alice, tag);
        var other = await EventInXAsync($"{tag}-other");
        var erased = await SpaceOf(world.Alice);
        await Pushed(world.Alice, erased, Op(erased, "space", erased, "000000100-0000-devA", deleted: true));

        var pushed = await Pushed(world.Alice, world.Scope,
            Link(world.EventId, feed, "000000200-0000-devA"),
            Link(world.EventId, other.Scope, "000000201-0000-devA"),
            Link(world.EventId, erased, "000000202-0000-devA"));

        Assert.Equal(0, pushed.Accepted);
        Assert.Equal([world.X], await FromDb(db => db.SpaceEventLinks.Where(l => l.EventSpaceId == world.Scope).Select(l => l.SpaceId).ToListAsync()));
    }

    [Fact]
    public async Task A_link_is_ended_only_by_a_writer_of_the_space_it_names()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var bob = ClientFor($"bob-{tag}");
        var y = await SpaceOf(world.Alice);
        await Join(world.X, bob, SpaceRoles.Contributor);
        await Join(y, bob, SpaceRoles.Reader);
        await Pushed(world.Alice, world.Scope, Link(world.EventId, y, "000000200-0000-devA"));

        Assert.Equal(0, (await Pushed(bob, world.Scope, Unlink(world.EventId, y, "000000300-0000-devB"))).Accepted);
        Assert.True(await LinkedAsync(world.Scope, y));
        Assert.False((await RowAsync(world.Scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(world.EventId, y)))!.Deleted);

        Assert.Equal(1, (await Pushed(world.Alice, world.Scope, Unlink(world.EventId, y, "000000400-0000-devA"))).Accepted);
        Assert.False(await LinkedAsync(world.Scope, y));
        Assert.True(await LinkedAsync(world.Scope, world.X));
    }

    [Fact]
    public async Task An_event_that_moves_from_one_space_to_another_in_one_push_is_never_erased()
    {
        var world = await EventInXAsync(Tag());
        var y = await SpaceOf(world.Alice);

        await Pushed(world.Alice, world.Scope, Unlink(world.EventId, world.X, "000000200-0000-devA"), Link(world.EventId, y, "000000201-0000-devA"));

        Assert.False(await LinkedAsync(world.Scope, world.X));
        Assert.True(await LinkedAsync(world.Scope, y));
        Assert.Equal(HttpStatusCode.OK, await PullStatus(world.Alice, world.Scope));
    }

    [Fact]
    public async Task A_link_whose_id_does_not_follow_from_its_space_or_that_names_another_space_is_left_out()
    {
        var world = await EventInXAsync(Tag());
        var y = await SpaceOf(world.Alice);
        var stray = Op(world.Scope, EventScopes.LinkEntity, Guid.NewGuid().ToString(), "000000200-0000-devA",
            new() { ["eventId"] = J(world.EventId), ["linkedSpaceId"] = J(y) });
        var moved = Op(world.Scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(world.EventId, world.X), "000000201-0000-devA",
            new() { ["eventId"] = J(world.EventId), ["linkedSpaceId"] = J(y) });
        var otherEvent = Op(world.Scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(world.EventId, y), "000000202-0000-devA",
            new() { ["eventId"] = J(Guid.NewGuid().ToString()), ["linkedSpaceId"] = J(y) });

        Assert.Equal(0, (await Pushed(world.Alice, world.Scope, stray, moved, otherEvent)).Accepted);

        Assert.False(await LinkedAsync(world.Scope, y));
        Assert.Contains(world.X, (await RowAsync(world.Scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(world.EventId, world.X)))!.DataJson);
    }

    [Fact]
    public async Task The_event_row_is_its_own_and_removing_it_waits_until_one_space_is_left()
    {
        var world = await EventInXAsync(Tag());
        var y = await SpaceOf(world.Alice);
        await Pushed(world.Alice, world.Scope, Link(world.EventId, y, "000000200-0000-devA"));
        var foreign = Guid.NewGuid().ToString();

        Assert.Equal(0, (await Pushed(world.Alice, world.Scope, Info(foreign, "000000300-0000-devA"))).Accepted);
        Assert.Null(await RowAsync(world.Scope, EventScopes.InfoEntity, foreign));
        Assert.Equal(0, (await Pushed(world.Alice, world.Scope, InfoGone(world.EventId, "000000301-0000-devA"))).Accepted);
        Assert.False((await RowAsync(world.Scope, EventScopes.InfoEntity, world.EventId))!.Deleted);

        await Pushed(world.Alice, world.Scope, Unlink(world.EventId, y, "000000400-0000-devA"));
        Assert.Equal(1, (await Pushed(world.Alice, world.Scope, InfoGone(world.EventId, "000000401-0000-devA"))).Accepted);
        Assert.True((await RowAsync(world.Scope, EventScopes.InfoEntity, world.EventId))!.Deleted);
    }

    [Fact]
    public async Task Only_the_scope_entities_go_into_a_scope_and_they_go_nowhere_else()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var others = new[] { "category", "space", "transaction", "txMeta", EventScopes.TxEntity, EventScopes.FileEntity }
            .Select((entity, i) => Op(world.Scope, entity, entity == "space" ? world.Scope : $"row-{i}", $"00000020{i}-0000-devA", new() { ["name"] = J("x") }))
            .ToArray();
        Assert.Equal(0, (await Pushed(world.Alice, world.Scope, others)).Accepted);
        Assert.Equal(2, (await Pushed(world.Alice, world.Scope,
            Op(world.Scope, EventScopes.SplitEntity, EventScopes.EventSplitId(world.EventId, "split-0001"), "000000300-0000-devA", new() { ["splitId"] = J("split-0001") }),
            Op(world.Scope, "activity", "act-1", "000000301-0000-devA", new() { ["kind"] = J("eventEdit") }))).Accepted);

        var feed = await FeedOfAsync(world.Alice, tag);
        var names = EventScopes.ScopeEntities.ToList();
        foreach (var target in new[] { world.X, feed })
        {
            var scoped = names.Select((entity, i) => Op(target, entity, $"{entity}-{i}", $"00000040{i}-0000-devA", new() { ["name"] = J("x") })).ToArray();
            Assert.Equal(0, (await Pushed(world.Alice, target, scoped)).Accepted);
            Assert.False(await FromDb(db => db.EntityRows.AnyAsync(r => r.SpaceId == target && names.Contains(r.Entity))));
        }
    }

    [Fact]
    public async Task No_path_makes_anyone_a_member_of_a_scope()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var friend = ClientFor($"friend-{tag}");
        var friendId = await UserIdOf(friend);

        var invite = await world.Alice.PostAsJsonAsync($"/spaces/{world.Scope}/invites", new SendSpaceInvite(friendId, SpaceRoles.Contributor, "Trip"));
        Assert.Equal(HttpStatusCode.Forbidden, invite.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, await Status(world.Alice, $"/spaces/{world.Scope}/invites"));
        Assert.Equal(HttpStatusCode.Forbidden, await Status(world.Alice, $"/spaces/{world.Scope}/members"));
        var role = await world.Alice.PutAsJsonAsync($"/spaces/{world.Scope}/members/{friendId}/role", new ChangeRoleRequest(SpaceRoles.Owner, "Trip"));
        Assert.Equal(HttpStatusCode.Forbidden, role.StatusCode);
        var request = await world.Alice.PostAsJsonAsync("/friends/requests", new SendFriendRequest(friendId, world.Scope, SpaceRoles.Contributor, "Trip"));
        Assert.Equal(HttpStatusCode.Forbidden, request.StatusCode);

        Assert.False(await FromDb(db => db.SpaceMembers.AnyAsync(m => m.SpaceId == world.Scope)));
        Assert.False(await FromDb(db => db.SpaceInvites.AnyAsync(i => i.SpaceId == world.Scope)));
    }

    [Fact]
    public async Task Accounts_shops_and_notification_settings_refuse_a_scope()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        // a feed Alice holds: what refuses is the scope, not the feed
        var feed = await FeedOfAsync(world.Alice, tag);

        var account = await world.Alice.PostAsJsonAsync($"/spaces/{world.Scope}/accounts", new AttachAccountRequest(feed, "account-1", "2026-01-01"));
        Assert.Equal(HttpStatusCode.Forbidden, account.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, await Status(world.Alice, $"/spaces/{world.Scope}/accounts"));
        var store = await world.Alice.PostAsJsonAsync($"/spaces/{world.Scope}/stores", new AttachStoreRequest(feed));
        Assert.Equal(HttpStatusCode.Forbidden, store.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, await Status(world.Alice, $"/spaces/{world.Scope}/stores"));
        var notify = await world.Alice.PutAsJsonAsync($"/me/space-notifications/{world.Scope}", new Munni.Api.Push.SpaceNotifyRequest(false));
        Assert.Equal(HttpStatusCode.NotFound, notify.StatusCode);
    }

    [Fact]
    public async Task The_space_list_and_the_live_stream_carry_the_scope_for_a_reader_and_not_for_a_stranger()
    {
        var tag = Tag();
        var world = await EventInXAsync(tag);
        var reader = ClientFor($"reader-{tag}");
        var stranger = ClientFor($"stranger-{tag}");
        await Join(world.X, reader, SpaceRoles.Reader);
        var theirs = await SpaceOf(stranger);

        Assert.Contains(world.Scope, (await reader.GetFromJsonAsync<List<string>>("/me/spaces"))!);
        Assert.DoesNotContain(world.Scope, (await stranger.GetFromJsonAsync<List<string>>("/me/spaces"))!);

        using var readerStream = new StreamReader(await reader.GetStreamAsync("/sync/events"));
        using var strangerStream = new StreamReader(await stranger.GetStreamAsync("/sync/events"));
        Assert.Equal(": connected", await readerStream.ReadLineAsync());
        Assert.Equal(": connected", await strangerStream.ReadLineAsync());

        await Pushed(world.Alice, world.Scope, Info(world.EventId, "000000200-0000-devA", "Renamed"));
        await Pushed(stranger, theirs, Op(theirs, "category", "c1", "000000201-0000-devS"));

        Assert.Contains(world.Scope, await FirstDataLine(readerStream));
        Assert.Contains(theirs, await FirstDataLine(strangerStream));
    }

    private static async Task<string> FirstDataLine(StreamReader reader)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        while (true)
        {
            var line = await reader.ReadLineAsync(cts.Token) ?? throw new InvalidOperationException("the stream ended");
            if (line.StartsWith("data:", StringComparison.Ordinal)) return line;
        }
    }

    [Fact]
    public async Task An_older_ordinary_space_whose_id_starts_like_a_scope_stays_an_ordinary_space()
    {
        var tag = Tag();
        var alice = ClientFor($"alice-{tag}");
        var stranger = ClientFor($"stranger-{tag}");
        var aliceId = await UserIdOf(alice);
        var spaceId = $"ev-older-{tag}";
        await InDb(async db =>
        {
            db.Spaces.Add(new Space { Id = spaceId });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = spaceId, UserId = aliceId, Role = SpaceRoles.Owner });
            await db.SaveChangesAsync();
        });

        var pushed = await Pushed(alice, spaceId,
            Op(spaceId, "category", "c1", "000000100-0000-devA", new() { ["name"] = J("Food") }),
            Op(spaceId, EventScopes.InfoEntity, spaceId[3..], "000000101-0000-devA", new() { ["name"] = J("Trip") }));

        Assert.Equal(1, pushed.Accepted);
        Assert.False(await FromDb(db => db.EventSpaces.AnyAsync(e => e.Id == spaceId)));
        Assert.Equal(SpaceRoles.Owner, Assert.Single(await HeadsOf(alice), h => h.SpaceId == spaceId).Role);
        Assert.Equal(HttpStatusCode.OK, await PullStatus(alice, spaceId));
        Assert.Equal(HttpStatusCode.Forbidden, await PullStatus(stranger, spaceId));
        Assert.Equal(HttpStatusCode.Forbidden, (await Push(stranger, spaceId, Op(spaceId, "category", "c2", "000000200-0000-devS"))).StatusCode);
    }

    [Fact]
    public async Task Deleting_an_account_takes_its_name_off_events_and_leaves_the_events_other_spaces_link()
    {
        var tag = Tag();
        var alice = ClientFor($"alice-{tag}");
        var leaver = ClientFor($"leaver-{tag}");
        var x = await SpaceOf(alice);
        await Join(x, leaver, SpaceRoles.Contributor);
        var own = await SpaceOf(leaver);
        var eventId = Guid.NewGuid().ToString();
        var scope = EventScopes.ScopeId(eventId);
        await Pushed(leaver, scope, Info(eventId, "000000100-0000-devL"), Link(eventId, x, "000000101-0000-devL"), Link(eventId, own, "000000102-0000-devL"));
        var unlinkedEvent = Guid.NewGuid().ToString();
        var unlinked = EventScopes.ScopeId(unlinkedEvent);
        await Pushed(leaver, unlinked, Info(unlinkedEvent, "000000103-0000-devL"));

        Assert.True((await leaver.DeleteAsync("/me")).IsSuccessStatusCode);

        var registry = await FromDb(db => db.EventSpaces.SingleAsync(e => e.Id == scope));
        Assert.Null(registry.CreatedBy);
        var link = await FromDb(db => db.SpaceEventLinks.SingleAsync(l => l.EventSpaceId == scope));
        Assert.Equal(x, link.SpaceId);
        Assert.Null(link.AttachedBy);
        Assert.True((await RowAsync(scope, EventScopes.LinkEntity, EventScopes.EventSpaceId(eventId, own)))!.Deleted);
        Assert.Equal(HttpStatusCode.OK, await PullStatus(alice, scope));

        Assert.False(await FromDb(db => db.EventSpaces.AnyAsync(e => e.Id == unlinked)));
        Assert.False(await FromDb(db => db.Spaces.AnyAsync(s => s.Id == unlinked)));
        Assert.False(await FromDb(db => db.EntityRows.AnyAsync(r => r.SpaceId == unlinked)));
        Assert.True(await FromDb(db => db.ErasedSpaces.AnyAsync(e => e.SpaceId == unlinked)));
    }

    [Fact]
    public void The_ids_match_the_apps_vectors()
    {
        const string eventId = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
        Assert.Equal("ev-0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", EventScopes.ScopeId(eventId));
        Assert.Equal("ev-ee1770d7-2999-5934-af76-e91cf8a0da13", EventScopes.ScopeId("trip:2026.summer"));
        Assert.Equal("ev-" + new string('a', 61), EventScopes.ScopeId(new string('a', 61)));
        Assert.Equal("ev-09935994-4bfc-57ed-96ea-5c2a9a45919e", EventScopes.ScopeId(new string('a', 62)));
        Assert.Equal("a1fb92df-1b7f-5fb9-800b-9ae264afaaf6", EventScopes.EventSpaceId(eventId, "space-family"));
        var claim = EventScopes.EventTxId(eventId, "tx-0001", "1250#0", "space-family");
        Assert.Equal("cc8c254e-159b-5746-a1ac-ca91841d0a00", claim);
        Assert.Equal("72864481-5a2d-5dc5-9447-14658daf3dfe", EventScopes.EventFileId(claim, "image"));
        Assert.Equal("533bb7a1-cbd2-5fe7-99e9-b35a98aa0871", EventScopes.EventSplitId(eventId, "split-0001"));
        Assert.True(EventScopes.IsScopeShaped("ev-anything"));
        Assert.False(EventScopes.IsScopeShaped("space-ev-1"));
    }

    [Fact]
    public void A_hashed_scope_id_reads_its_event_back_from_the_push_that_names_it()
    {
        const string odd = "trip:2026.summer";
        var scope = EventScopes.ScopeId(odd);
        Assert.Equal(odd, EventScopes.EventIdOf(scope, [Info(odd, "000000100-0000-devA")]));
        Assert.Equal("0190a1b2", EventScopes.EventIdOf("ev-0190a1b2", []));
        Assert.Null(EventScopes.EventIdOf("ev-", []));
    }
}
