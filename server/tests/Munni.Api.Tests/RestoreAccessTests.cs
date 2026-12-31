using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Events;
using Munni.Api.Push;
using Munni.Api.Social;
using Munni.Api.Splits;
using Munni.Api.Sync;
using Npgsql;

namespace Munni.Api.Tests;

/// <summary>
/// #829: a backup put back says who had access that night. Who lost it since stays without it; who was given it since is
/// let in again by hand. The rule on its own: what the night says and what the database from before says, to what is done.
/// </summary>
public class RestoreAccessRuleTests
{
    private const string Trip = "trip";
    private static readonly DateTimeOffset Night = new(2026, 12, 1, 3, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Restored = new(2026, 12, 4, 9, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset AfterRestore = new(2026, 12, 4, 10, 0, 0, TimeSpan.Zero);
    private static readonly Guid Ada = Guid.Parse("00000000-0000-0000-0000-00000000000a");
    private static readonly Guid Bo = Guid.Parse("00000000-0000-0000-0000-00000000000b");
    private static readonly Guid Cas = Guid.Parse("00000000-0000-0000-0000-00000000000c");

    public static readonly TheoryData<string> BothModes = [RestoreGenerations.Recover, RestoreGenerations.Rollback];

    private static MemberFact Member(Guid user, string role = SpaceRoles.Contributor, string space = Trip, DateTimeOffset? since = null) =>
        new(space, user, role, since ?? Night);

    /// Ada owns a shared space, Bo writes in it; nothing else on the server
    private static AccessState Shared(params MemberFact[] members) => new()
    {
        People = new Dictionary<Guid, string> { [Ada] = "ada", [Bo] = "bo", [Cas] = "cas" },
        Spaces = new HashSet<string> { Trip },
        ErasedSpaces = new HashSet<string>(),
        EventScopes = new HashSet<string>(),
        Erasures = [],
        Members = members.Length > 0 ? members : [Member(Ada, SpaceRoles.Owner), Member(Bo)],
        Devices = [],
        Grants = [],
        Invites = [],
        Friends = [],
        Pushes = [],
        SyncDevices = [],
        Ciphers = [],
        Connections = [],
        AccountRefs = [],
        Feeds = new Dictionary<string, Guid>(),
        Holders = [],
        AccountLinks = [],
        StoreLinks = [],
        EventLinks = [],
        SplitMembers = [],
        SplitLinks = [],
        SplitRequests = [],
        SplitFriendInvites = [],
    };

    private static ErasureFact Erased(Guid user, string sub, bool finished = true, bool deleteIdentity = true) =>
        new(Guid.NewGuid(), user, sub, deleteIdentity, finished, finished, Night, finished);

    private static AccessPlan Plan(AccessState night, AccessState before, string mode = RestoreGenerations.Recover) =>
        RestoreAccessRule.Plan(night, before, mode, Restored);

    private static void NothingToDo(AccessPlan plan)
    {
        Assert.Empty(plan.Actions);
        Assert.Empty(plan.LeftAlone);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void Nothing_changed_since_the_night_nothing_is_done(string mode) => NothingToDo(Plan(Shared(), Shared(), mode));

    [Theory, MemberData(nameof(BothModes))]
    public void Somebody_removed_since_is_removed_and_somebody_added_since_changes_nothing(string mode)
    {
        Assert.Equal([new RemoveMember(Trip, Bo)], Plan(Shared(), Shared(Member(Ada, SpaceRoles.Owner)), mode).Actions);
        NothingToDo(Plan(Shared(), Shared(Member(Ada, SpaceRoles.Owner), Member(Bo), Member(Cas)), mode));
    }

    [Fact]
    public void Somebody_let_in_again_by_hand_after_the_restore_stays()
    {
        var night = Shared(Member(Ada, SpaceRoles.Owner), Member(Bo, since: AfterRestore));
        NothingToDo(Plan(night, Shared(Member(Ada, SpaceRoles.Owner))));
    }

    [Theory, MemberData(nameof(BothModes))]
    public void A_role_narrowed_since_is_narrowed_and_one_widened_since_stays_as_the_night_had_it(string mode)
    {
        var reader = Shared(Member(Ada, SpaceRoles.Owner), Member(Bo, SpaceRoles.Reader));
        Assert.Equal([new NarrowRole(Trip, Bo, SpaceRoles.Reader)], Plan(Shared(), reader, mode).Actions);
        NothingToDo(Plan(reader, Shared(), mode));
        // a word this code does not know says neither
        NothingToDo(Plan(Shared(), Shared(Member(Ada, SpaceRoles.Owner), Member(Bo, "member")), mode));
    }

    [Fact]
    public void An_owner_who_left_is_followed_by_the_one_who_owned_the_space_since()
    {
        var night = Shared(Member(Ada, SpaceRoles.Owner), Member(Bo, SpaceRoles.Reader), Member(Cas));
        var before = Shared(Member(Bo, SpaceRoles.Reader), Member(Cas, SpaceRoles.Owner));
        Assert.Equal([new HandOver(Trip, Cas), new RemoveMember(Trip, Ada)], Plan(night, before).Actions);

        // the owner since is somebody the night does not know: nobody else is made one
        Assert.Equal([new RemoveMember(Trip, Ada)], Plan(Shared(), Shared(Member(Bo), Member(Cas, SpaceRoles.Owner))).Actions);
        // an owner stays: a second one named since is a right added since
        Assert.Equal(
            [new RemoveMember(Trip, Cas)],
            Plan(Shared(Member(Ada, SpaceRoles.Owner), Member(Bo), Member(Cas)), Shared(Member(Ada, SpaceRoles.Owner), Member(Bo, SpaceRoles.Owner))).Actions);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void An_account_erased_since_is_erased_and_one_the_night_does_not_know_only_finishes(string mode)
    {
        var people = new Dictionary<Guid, string> { [Ada] = "ada", [Cas] = "cas" };
        var before = Shared(Member(Ada, SpaceRoles.Owner)) with { People = people, Erasures = [Erased(Bo, "bo")] };
        Assert.Equal([new EraseAccount(Bo, true)], Plan(Shared(), before, mode).Actions);

        // came back with the same sign-in: that belongs to the new account
        var again = before with { People = new Dictionary<Guid, string>(people) { [Guid.NewGuid()] = "bo" } };
        Assert.Equal([new EraseAccount(Bo, false)], Plan(Shared(), again, mode).Actions);
        // went offline and kept the sign-in
        var kept = before with { Erasures = [Erased(Bo, "bo", deleteIdentity: false)] };
        Assert.Equal([new EraseAccount(Bo, false)], Plan(Shared(), kept, mode).Actions);

        var unknown = Erased(Guid.NewGuid(), "later", finished: false);
        Assert.Equal([new FinishErasure(unknown)], Plan(Shared(), Shared() with { Erasures = [unknown, Erased(Guid.NewGuid(), "done")] }, mode).Actions);
    }

    [Fact]
    public void An_account_that_is_gone_without_a_deletion_is_left_alone()
    {
        var before = Shared(Member(Ada, SpaceRoles.Owner)) with { People = new Dictionary<Guid, string> { [Ada] = "ada", [Cas] = "cas" } };
        var plan = Plan(Shared(), before);
        Assert.Empty(plan.Actions);
        Assert.Equal(1, plan.LeftAlone[AccessKinds.Accounts]);
        Assert.Equal(1, plan.LeftAlone[AccessKinds.Memberships]);
    }

    [Fact]
    public void A_space_erased_since_is_erased_after_a_loss_and_comes_back_with_a_rollback()
    {
        var before = Shared(Member(Cas, SpaceRoles.Owner, "other")) with { Spaces = new HashSet<string> { "other" }, ErasedSpaces = new HashSet<string> { Trip } };
        Assert.Contains(new EraseSpace(Trip), Plan(Shared(), before).Actions);

        var rollback = Plan(Shared(), before, RestoreGenerations.Rollback);
        Assert.DoesNotContain(rollback.Actions, a => a is EraseSpace or RemoveMember);
        // nothing says who was still in it when it was erased
        Assert.Equal(2, rollback.LeftAlone[AccessKinds.Memberships]);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void A_space_made_and_erased_since_stays_erased_and_a_feed_is_never_marked(string mode)
    {
        Assert.Equal([new KeepErased("short-lived")], Plan(Shared(), Shared() with { ErasedSpaces = new HashSet<string> { "short-lived" } }, mode).Actions);
        NothingToDo(Plan(
            Shared() with { Feeds = new Dictionary<string, Guid> { ["feed"] = Ada } },
            Shared() with { Feeds = new Dictionary<string, Guid> { ["feed"] = Ada }, ErasedSpaces = new HashSet<string> { "feed" } }, mode));
    }

    [Fact]
    public void A_space_made_since_is_kept_for_the_people_who_own_it()
    {
        var before = Shared(Member(Ada, SpaceRoles.Owner), Member(Bo), Member(Bo, SpaceRoles.Owner, "later"), Member(Ada, space: "later"))
            with { Spaces = new HashSet<string> { Trip, "later" } };
        var kept = Assert.IsType<KeepForOwners>(Assert.Single(Plan(Shared(), before).Actions));
        Assert.Equal("later", kept.SpaceId);
        Assert.Equal([Bo], kept.Owners);

        // its owner is new since the night and gets another id here
        var stranger = Shared(Member(Ada, SpaceRoles.Owner), Member(Bo), Member(Guid.NewGuid(), SpaceRoles.Owner, "later")) with { Spaces = before.Spaces };
        var plan = Plan(Shared(), stranger);
        Assert.Empty(plan.Actions);
        Assert.Equal(1, plan.LeftAlone[AccessKinds.Spaces]);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void A_space_that_went_with_its_last_members_account_had_lost_everybody_else_first(string mode)
    {
        var before = Shared(Member(Cas, SpaceRoles.Owner, "other")) with
        {
            People = new Dictionary<Guid, string> { [Bo] = "bo", [Cas] = "cas" },
            Spaces = new HashSet<string> { "other" },
            Erasures = [Erased(Ada, "ada")],
        };
        var plan = Plan(Shared(), before, mode);
        Assert.Equal([new RemoveMember(Trip, Bo), new EraseAccount(Ada, true)], plan.Actions.Take(2));

        var unexplained = Plan(Shared(), before with { Erasures = [], People = Shared().People }, mode);
        Assert.DoesNotContain(unexplained.Actions, a => a is RemoveMember);
        Assert.Equal(2, unexplained.LeftAlone[AccessKinds.Memberships]);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void A_device_disconnected_since_is_disconnected_with_its_sign_in(string mode)
    {
        var phone = new DeviceFact("phone", Bo, null, "grant-1", "session-1");
        var revoked = phone with { RevokedAt = Night.AddDays(1) };
        var night = Shared() with { Devices = [phone] };
        var grant = new GrantFact("grant-1", Bo, "session-1");
        Assert.Equal([new RevokeDevice(revoked), new EndGrant(grant)], Plan(night, Shared() with { Devices = [revoked], Grants = [grant] }, mode).Actions);
        // the record of the ended grant may be let go of by now
        Assert.Equal([new RevokeDevice(revoked), new EndGrant(grant)], Plan(night, Shared() with { Devices = [revoked] }, mode).Actions);
        // another device of the person goes on using the same sign-in
        Assert.Equal([new RevokeDevice(revoked)], Plan(night, Shared() with { Devices = [revoked, phone with { Id = "browser" }] }, mode).Actions);
        // signed in and disconnected since: the night has no row for it
        Assert.Equal([new RevokeDevice(revoked), new EndGrant(grant)], Plan(Shared(), Shared() with { Devices = [revoked], Grants = [grant] }, mode).Actions);
    }

    [Fact]
    public void A_device_that_only_gave_way_or_signed_in_since_is_not_disconnected()
    {
        var phone = new DeviceFact("phone", Bo, null, "grant-1", null);
        NothingToDo(Plan(Shared() with { Devices = [phone] }, Shared()));
        NothingToDo(Plan(Shared(), Shared() with { Devices = [phone] }));
        var revoked = phone with { RevokedAt = Night };
        NothingToDo(Plan(Shared() with { Devices = [revoked] }, Shared() with { Devices = [revoked] }));
    }

    [Theory, MemberData(nameof(BothModes))]
    public void An_invitation_that_was_withdrawn_or_used_since_is_gone_and_one_still_open_stays(string mode)
    {
        var (withdrawn, used, open) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        InviteFact Pending(Guid id) => new(id, "pending", Night);
        var night = Shared() with { Invites = [Pending(withdrawn), Pending(used), Pending(open)] };
        var before = Shared() with { Invites = [new(used, "accepted", Night), Pending(open), Pending(Guid.NewGuid())] };
        Assert.Equal([new EndInvite(withdrawn), new EndInvite(used)], Plan(night, before, mode).Actions);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void A_friendship_ended_since_is_ended_and_a_new_one_is_not_made(string mode)
    {
        var edge = new FriendFact(Guid.NewGuid(), Ada, Bo, "accepted", null, Night);
        var other = new FriendFact(Guid.NewGuid(), Ada, Cas, "accepted", null, Night);
        var night = Shared() with { Friends = [edge, other] };
        Assert.Equal([new EndFriendship(edge.Id)], Plan(night, Shared() with { Friends = [other] }, mode).Actions);
        // ended and asked for again: the asking was made since
        Assert.Equal([new EndFriendship(edge.Id)], Plan(night, Shared() with { Friends = [other, edge with { Id = Guid.NewGuid(), Status = "pending" }] }, mode).Actions);
        NothingToDo(Plan(Shared(), Shared() with { Friends = [edge] }, mode));
    }

    [Fact]
    public void A_friend_request_loses_the_way_into_a_space_once_that_was_used_or_withdrawn()
    {
        var request = new FriendFact(Guid.NewGuid(), Ada, Bo, "pending", Trip, Night);
        var night = Shared() with { Friends = [request] };
        Assert.Equal([new EmptyFriendRequest(request.Id)], Plan(night, Shared() with { Friends = [request with { SpaceId = null }] }).Actions);
        Assert.Equal([new EmptyFriendRequest(request.Id)], Plan(night, Shared() with { Friends = [request with { Status = "accepted", SpaceId = null }] }).Actions);
        NothingToDo(Plan(night, night));
    }

    [Theory, MemberData(nameof(BothModes))]
    public void A_connection_removed_since_is_ended_and_one_whose_sign_in_ran_out_is_not(string mode)
    {
        var bank = new ConnectionFact("session-1", Bo, "bank", Night);
        var shop = new ConnectionFact("session-2", Bo, "shop", Night);
        var night = Shared() with { Connections = [bank, shop], AccountRefs = [new("ref-1", Bo, "bank", false)] };
        Assert.Equal([new EndConnection("session-1")], Plan(night, Shared() with { Connections = [shop] }, mode).Actions);
        // signed in again since: another session of the same connection
        NothingToDo(Plan(night, night with { Connections = [bank with { SessionId = "session-9" }, shop] }, mode));

        // put on hold since, by another restore: it waits for its owner again; a hold only the night has is not lifted
        Assert.Equal([new HoldConnection("session-2")], Plan(night, night with { HeldSessions = new HashSet<string> { "session-2" } }, mode).Actions);
        NothingToDo(Plan(night with { HeldSessions = new HashSet<string> { "session-2" } }, night, mode));

        var expired = Plan(night, night with { Connections = [shop] }, mode);
        Assert.Empty(expired.Actions);
        Assert.Equal(1, expired.LeftAlone[AccessKinds.Connections]);

        // the account was deleted while the consent still reaches others
        Assert.Equal([new ExcludeAccount("ref-1")], Plan(night, night with { AccountRefs = [new("ref-1", Bo, "bank", true)] }, mode).Actions);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void An_account_or_shop_taken_out_of_a_space_since_is_taken_out_and_one_put_in_is_not(string mode)
    {
        var account = new AccountLinkFact(Guid.NewGuid(), Trip, "feed", "acc", "2026-01-01", false, Night);
        var shop = new StoreLinkFact(Guid.NewGuid(), Trip, "shop", Night);
        var night = Shared() with { AccountLinks = [account], StoreLinks = [shop] };
        Assert.Equal([new DetachAccount(account.Id), new DetachShop(shop.Id)], Plan(night, Shared(), mode).Actions);
        NothingToDo(Plan(Shared(), night, mode));

        Assert.Equal([new ArchiveAccount(account.Id)], Plan(night, night with { AccountLinks = [account with { Archived = true }] }, mode).Actions);
        Assert.Equal([new NarrowHistory(account.Id, "2026-06-01")], Plan(night, night with { AccountLinks = [account with { HistoryFrom = "2026-06-01" }] }, mode).Actions);
        NothingToDo(Plan(night, night with { AccountLinks = [account with { HistoryFrom = "2025-06-01" }] }, mode));
    }

    [Theory, MemberData(nameof(BothModes))]
    public void An_event_taken_out_of_a_space_since_is_taken_out_unless_the_event_itself_is_gone(string mode)
    {
        var night = Shared() with { EventScopes = new HashSet<string> { "ev-1" }, EventLinks = [new(Trip, "ev-1", Night)] };
        Assert.Equal([new UnlinkEvent(Trip, "ev-1")], Plan(night, night with { EventLinks = [] }, mode).Actions);
        NothingToDo(Plan(night, night with { EventLinks = [], EventScopes = new HashSet<string>() }, mode));
    }

    [Theory, MemberData(nameof(BothModes))]
    public void A_holder_of_a_shared_account_who_gave_it_up_or_was_capped_since_is_again(string mode)
    {
        var held = new HolderFact("feed", Bo, null, Night);
        var night = Shared() with { Feeds = new Dictionary<string, Guid> { ["feed"] = Ada }, Holders = [held] };
        Assert.Equal([new EndHolding("feed", Bo)], Plan(night, night with { Holders = [] }, mode).Actions);
        Assert.Equal([new CapHolding("feed", Bo, 7)], Plan(night, night with { Holders = [held with { ReadCapSeq = 7 }] }, mode).Actions);
        // became the owner since
        NothingToDo(Plan(night, night with { Feeds = new Dictionary<string, Guid> { ["feed"] = Bo }, Holders = [held with { UserId = Ada }] }, mode));

        var deleted = Plan(night, night with { Feeds = new Dictionary<string, Guid>(), Holders = [] }, mode);
        Assert.Empty(deleted.Actions);
        Assert.Equal(1, deleted.LeftAlone[AccessKinds.Holders]);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void What_a_device_was_given_ends_with_the_row_that_gave_it(string mode)
    {
        var push = new PushFact(Guid.NewGuid(), Bo, "https://push.test/1", Night);
        var device = new SyncDeviceFact(Guid.NewGuid(), Bo, "phone", "key-1", Night);
        var cipher = new CipherFact(Guid.NewGuid(), Bo, "bank", Night);
        var night = Shared() with { Pushes = [push], SyncDevices = [device], Ciphers = [cipher] };
        AccessAction[] all = [new EndPush(push.Id), new EndSyncDevice(device.Id), new EndCipher(cipher.Id)];
        Assert.Equal(all, Plan(night, Shared(), mode).Actions);
        // the browser is somebody else's by now, the device was installed again
        Assert.Equal(all[..2], Plan(night, night with { Pushes = [push with { UserId = Ada }], SyncDevices = [device with { PublicJwk = "key-2" }] }, mode).Actions);
        NothingToDo(Plan(Shared(), night, mode));
    }

    [Theory, MemberData(nameof(BothModes))]
    public void A_shared_event_keeps_out_who_left_it_and_keeps_an_owner(string mode)
    {
        SplitMemberFact In(Guid user, string role = SplitWords.Contributor, string state = SplitWords.Active) => new("dinner", user, role, state, Night);
        var night = Shared() with { SplitMembers = [In(Ada, SplitWords.Owner), In(Bo), In(Cas)] };
        Assert.Equal([new LeaveSplit("dinner", Bo, SplitWords.Removed)], Plan(night, night with { SplitMembers = [In(Ada, SplitWords.Owner), In(Bo, state: SplitWords.Removed), In(Cas)] }, mode).Actions);
        Assert.Equal(
            [new HandOverSplit("dinner", Cas), new LeaveSplit("dinner", Ada, SplitWords.Left)],
            Plan(night, night with { SplitMembers = [In(Ada, state: SplitWords.Left), In(Bo), In(Cas, SplitWords.Owner)] }, mode).Actions);

        var gone = Plan(night, Shared(), mode);
        Assert.Empty(gone.Actions);
        Assert.Equal(3, gone.LeftAlone[AccessKinds.Splits]);
    }

    [Theory, MemberData(nameof(BothModes))]
    public void An_open_door_to_a_shared_event_that_was_closed_since_is_closed(string mode)
    {
        var (refused, approved, cancelled) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var night = Shared() with
        {
            SplitLinks = [new("ended", 0, Night), new("once", 0, Night), new("open", 2, Night)],
            SplitRequests = [new(refused, "pending", Night), new(approved, "pending", Night)],
            SplitFriendInvites = [new(cancelled, "pending", Night)],
        };
        var before = Shared() with
        {
            SplitLinks = [new("once", 1, Night), new("open", 2, Night)],
            SplitRequests = [new(refused, "refused", Night), new(approved, "approved", Night)],
            SplitFriendInvites = [new(cancelled, "cancelled", Night)],
        };
        Assert.Equal(
            [new EndSplitLink("ended"), new SpendSplitLink("once", 1), new RefuseSplitRequest(refused), new CancelSplitInvite(cancelled)],
            Plan(night, before, mode).Actions);
    }

    [Fact]
    public void A_kind_that_could_not_be_read_or_lost_all_its_rows_is_not_acted_on()
    {
        var friends = new FriendFact[] { new(Guid.NewGuid(), Ada, Bo, "accepted", null, Night), new(Guid.NewGuid(), Ada, Cas, "accepted", null, Night) };
        var night = Shared() with { Friends = friends, Invites = [new(Guid.NewGuid(), "pending", Night)] };
        var plan = Plan(night, Shared() with { Invites = null, Unread = [AccessKinds.Invitations] });
        Assert.Empty(plan.Actions);
        Assert.Equal([AccessKinds.Friendships, AccessKinds.Invitations], plan.Unread);
    }

    [Fact]
    public void A_database_that_lost_its_people_spaces_or_members_says_nothing()
    {
        Assert.False(RestoreAccessRule.SaysNothing(Shared(), Shared()));
        Assert.True(RestoreAccessRule.SaysNothing(Shared(), Shared() with { People = new Dictionary<Guid, string>() }));
        Assert.True(RestoreAccessRule.SaysNothing(Shared(), Shared() with { Spaces = new HashSet<string>() }));
        Assert.True(RestoreAccessRule.SaysNothing(Shared(), Shared() with { Members = [] }));
        Assert.True(RestoreAccessRule.SaysNothing(Shared(), Shared() with { Members = null }));
        // its only space was erased: the mark says so
        Assert.False(RestoreAccessRule.SaysNothing(Shared(), Shared() with { Spaces = new HashSet<string>(), Members = [], ErasedSpaces = new HashSet<string> { Trip } }));
    }

    [Fact]
    public void The_name_of_a_restore_says_when_it_was_made()
    {
        Assert.Equal(new DateTimeOffset(2026, 12, 4, 9, 0, 5, TimeSpan.Zero), RestoreAccessRule.MomentOf("20261204T090005Z-run42-1"));
        Assert.Null(RestoreAccessRule.MomentOf("by-hand"));
    }
}

/// <summary>A server on a database of its own, so that one can go on while another is put back beside it.</summary>
public sealed class OwnDatabaseFactory(string name) : SyncApiFactory
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureServices(services => services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(name)));
    }

    public HttpClient ClientFor(string sub, string device = "phone", string? grant = null)
    {
        var client = CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", $"{sub}-{device}");
        if (grant is not null) client.DefaultRequestHeaders.Add("X-User-Grant", grant);
        return client;
    }

    public async Task<T> InDb<T>(Func<AppDbContext, Task<T>> work)
    {
        using var scope = Services.CreateScope();
        return await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    /// <summary>Every row of the database, in words that do not change with the order they were written in.</summary>
    public Task<List<string>> DumpAsync() => InDb(db => Task.FromResult(
        RowsOf(db).Select(row => $"{row.GetType().Name} {JsonSerializer.Serialize(row, row.GetType())}").Order(StringComparer.Ordinal).ToList()));

    /// <summary>The rows of these kinds, or of every kind.</summary>
    public static List<object> RowsOf(AppDbContext db, params Type[] kinds) =>
        [.. db.Model.GetEntityTypes().Where(type => kinds.Length == 0 || kinds.Contains(type.ClrType)).SelectMany(type => (IEnumerable<object>)typeof(OwnDatabaseFactory)
            .GetMethod(nameof(All), System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)!.MakeGenericMethod(type.ClrType).Invoke(null, [db])!)];

    private static List<T> All<T>(AppDbContext db) where T : class => [.. db.Set<T>().AsNoTracking()];
}

/// <summary>
/// #829: two people share a space, a backup is made, life goes on, and the backup is put back. Each story runs through
/// the real endpoints: the day on one server, the night on another, and the pass between them.
/// </summary>
public sealed class RestoreAccessStoryTests : IDisposable
{
    private const string Trip = "space_trip";
    private const string Generation = "29990101T000000Z-run1-1";
    private const string BeforeName = "munni__before_run1-1";
    private static readonly string[] Feeds = ["feed-1", "feed-2"];
    private static readonly string[] EventScopes = ["ev-one", "ev-two"];

    public static readonly TheoryData<string> BothModes = [RestoreGenerations.Recover, RestoreGenerations.Rollback];

    private readonly OwnDatabaseFactory _day = new($"day-{Guid.NewGuid():N}");
    private readonly OwnDatabaseFactory _night = new($"night-{Guid.NewGuid():N}");
    private readonly KeptLines _log = new();
    private int _reads;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        _day.Dispose();
        _night.Dispose();
    }

    private sealed class KeptLines : ILogger
    {
        public List<string> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add($"{logLevel}: {formatter(state, exception)}");
    }

    private sealed class Before(Func<string, Task<AccessState>> read) : IAccessBefore
    {
        public Task<AccessState> ReadAsync(string database, CancellationToken ct) => read(database);
    }

    private static SyncOpDto Row(string spaceId, string entity, string id, string hlc, string name = "x") =>
        new(Guid.NewGuid().ToString(), spaceId, entity, id, new() { ["name"] = JsonSerializer.SerializeToElement(name) }, hlc);

    private static Task<HttpResponseMessage> Push(HttpClient client, string spaceId, params SyncOpDto[] ops) =>
        client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev", [.. ops]), Ct);

    private static async Task Done(Task<HttpResponseMessage> call)
    {
        var answer = await call;
        Assert.True(answer.IsSuccessStatusCode, $"{answer.StatusCode} {await answer.Content.ReadAsStringAsync(Ct)}");
    }

    private static async Task<Guid> IdOf(HttpClient client) => (await client.GetFromJsonAsync<MeResponse>("/me", Ct))!.UserId;

    private static async Task<List<string>> Listed(HttpClient client) =>
        [.. (await client.GetFromJsonAsync<List<SpaceHead>>("/sync/heads", Ct))!.Select(h => h.SpaceId)];

    private static async Task<(HttpStatusCode Status, string Body)> Said(Task<HttpResponseMessage> call)
    {
        var answer = await call;
        return (answer.StatusCode, await answer.Content.ReadAsStringAsync(Ct));
    }

    private static async Task Befriend(HttpClient from, HttpClient to, string? spaceId = null, string? role = null)
    {
        await Done(from.PostAsJsonAsync("/friends/requests", new SendFriendRequest(await IdOf(to), spaceId, role, "Trip"), Ct));
        var asked = (await to.GetFromJsonAsync<FriendsResponse>("/friends", Ct))!.ReceivedPending.Single();
        await Done(to.PostAsync($"/friends/requests/{asked.Id}/accept", null, Ct));
    }

    /// Ada owns the trip and wrote in it, Bo is in it as a contributor and wrote too
    private async Task<(HttpClient Ada, HttpClient Bo)> SharedTripAsync(string role = SpaceRoles.Contributor)
    {
        var (ada, bo) = (_day.ClientFor("ada"), _day.ClientFor("bo"));
        await Done(Push(ada, Trip, Row(Trip, "space", Trip, "000000100-0000-ada", "Trip"), Row(Trip, "category", "c1", "000000101-0000-ada")));
        await Befriend(ada, bo, Trip, role);
        if (SpaceRoles.CanWrite(role)) await Done(Push(bo, Trip, Row(Trip, "category", "c2", "000000102-0000-bo")));
        return (ada, bo);
    }

    private async Task BackupAsync()
    {
        var rows = await _day.InDb(db => Task.FromResult(OwnDatabaseFactory.RowsOf(db)));
        await _night.InDb(async db =>
        {
            db.AddRange(rows);
            return await db.SaveChangesAsync(Ct);
        });
    }

    private Task<int> MarkAsync(string mode, string? before = BeforeName) => _night.InDb(async db =>
    {
        db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.KeyPrefix + Generation, Value = mode });
        if (before is not null) db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.BeforePrefix + Generation, Value = before });
        return await db.SaveChangesAsync(Ct);
    });

    private async Task<AccessCarried?> CarryAsync(IAccessBefore? before = null, bool again = false)
    {
        using var scope = _night.Services.CreateScope();
        var day = new Before(async name =>
        {
            Assert.Equal(BeforeName, name);
            _reads++;
            return await _day.InDb(db => LiveAccess.ReadAsync(db, Ct));
        });
        return await new RestoreAccessCarry(
            scope.ServiceProvider.GetRequiredService<AppDbContext>(), before ?? day, scope.ServiceProvider.GetRequiredService<AccountDeletion>(),
            null, TimeProvider.System, _log) { Again = again }.RunOnceAsync(Ct);
    }

    private async Task<AccessCarried> RestoreAsync(string mode)
    {
        await MarkAsync(mode);
        var carried = await CarryAsync();
        Assert.NotNull(carried);
        return carried;
    }

    private Task<List<string>> TripRowsAsync() => _night.InDb(db => db.EntityRows.Where(r => r.SpaceId == Trip)
        .OrderBy(r => r.EntityId).Select(r => $"{r.EntityId} {r.Deleted} {r.DataJson} {r.FieldVersionsJson}").ToListAsync(Ct));

    [Theory, MemberData(nameof(BothModes))]
    public async Task Somebody_removed_from_a_shared_space_after_the_backup_is_not_a_member_again(string mode)
    {
        var (ada, bo) = await SharedTripAsync();
        await BackupAsync();
        await Done(ada.DeleteAsync($"/spaces/{Trip}/members/{await IdOf(bo)}", Ct));

        var rows = await TripRowsAsync();
        var carried = await RestoreAsync(mode);

        Assert.Equal(1, carried.Done[AccessKinds.Memberships]);
        Assert.True(carried.Whole);
        await BoIsOutAsync(rows);
    }

    [Theory, MemberData(nameof(BothModes))]
    public async Task Somebody_who_left_a_shared_space_after_the_backup_is_not_a_member_again(string mode)
    {
        var (_, bo) = await SharedTripAsync();
        await BackupAsync();
        await Done(bo.DeleteAsync($"/spaces/{Trip}/members/{await IdOf(bo)}", Ct));

        var rows = await TripRowsAsync();
        await RestoreAsync(mode);
        await BoIsOutAsync(rows);
    }

    private async Task BoIsOutAsync(List<string> rowsOfTheNight)
    {
        var (ada, bo, stranger) = (_night.ClientFor("ada"), _night.ClientFor("bo"), _night.ClientFor("stranger"));
        var change = Row(Trip, "category", "c2", "000000900-0000-bo", "changed");
        Assert.Equal(await Said(Push(stranger, Trip, change)), await Said(Push(bo, Trip, change)));
        Assert.Equal(HttpStatusCode.Forbidden, (await Push(bo, Trip, change)).StatusCode);
        Assert.Equal(await Said(stranger.GetAsync($"/sync/{Trip}/pull?since=0", Ct)), await Said(bo.GetAsync($"/sync/{Trip}/pull?since=0", Ct)));
        Assert.DoesNotContain(Trip, await Listed(bo));

        Assert.Contains(Trip, await Listed(ada));
        Assert.Equal(rowsOfTheNight, await TripRowsAsync());
        await Done(Push(ada, Trip, Row(Trip, "category", "c1", "000000901-0000-ada", "still mine")));
        Assert.Equal([await IdOf(ada)], (await ada.GetFromJsonAsync<List<MemberDto>>($"/spaces/{Trip}/members", Ct))!.Select(m => m.UserId));
    }

    [Theory, MemberData(nameof(BothModes))]
    public async Task Somebody_who_joined_after_the_backup_is_not_added_and_nobody_goes_because_of_them(string mode)
    {
        var (ada, bo) = await SharedTripAsync();
        var cas = _day.ClientFor("cas");
        await IdOf(cas);
        await BackupAsync();
        await Befriend(ada, cas, Trip, SpaceRoles.Contributor);

        var carried = await RestoreAsync(mode);

        Assert.Empty(carried.Done);
        var members = await _night.ClientFor("ada").GetFromJsonAsync<List<MemberDto>>($"/spaces/{Trip}/members", Ct);
        Assert.Equal(new[] { await IdOf(ada), await IdOf(bo) }.Order(), members!.Select(m => m.UserId).Order());
        Assert.Equal(HttpStatusCode.Forbidden, (await Push(_night.ClientFor("cas"), Trip, Row(Trip, "category", "c3", "000000900-0000-cas"))).StatusCode);
        await Done(Push(_night.ClientFor("bo"), Trip, Row(Trip, "category", "c2", "000000900-0000-bo")));
    }

    [Theory, MemberData(nameof(BothModes))]
    public async Task A_member_who_may_only_read_since_the_backup_may_only_read_again(string mode)
    {
        var (ada, bo) = await SharedTripAsync();
        await BackupAsync();
        await Done(ada.PutAsJsonAsync($"/spaces/{Trip}/members/{await IdOf(bo)}/role", new ChangeRoleRequest(SpaceRoles.Reader), Ct));

        await RestoreAsync(mode);

        var reader = _night.ClientFor("bo");
        var (status, body) = await Said(Push(reader, Trip, Row(Trip, "category", "c2", "000000900-0000-bo")));
        Assert.Equal(HttpStatusCode.Forbidden, status);
        Assert.Contains(SpaceRoles.ReadOnlyError, body);
        await Done(reader.GetAsync($"/sync/{Trip}/pull?since=0", Ct));
    }

    [Fact]
    public async Task A_space_erased_after_the_backup_is_erased_again_when_the_server_was_lost()
    {
        var (ada, _) = await SharedTripAsync();
        await BackupAsync();
        await Done(Push(ada, Trip, new SyncOpDto(Guid.NewGuid().ToString(), Trip, "space", Trip, new(), "000000800-0000-ada", Deleted: true)));

        await RestoreAsync(RestoreGenerations.Recover);

        // the very answers the day gave
        foreach (var name in new[] { "ada", "bo" })
        {
            var (then, now) = (_day.ClientFor(name), _night.ClientFor(name));
            Assert.Contains(SpaceErasure.GoneError, (await Said(now.GetAsync($"/sync/{Trip}/pull?since=0", Ct))).Body);
            Assert.Equal(await Said(then.GetAsync($"/sync/{Trip}/pull?since=0", Ct)), await Said(now.GetAsync($"/sync/{Trip}/pull?since=0", Ct)));
            var again = Row(Trip, "category", "c1", "000000900-0000-dev");
            Assert.Equal(await Said(Push(then, Trip, again)), await Said(Push(now, Trip, again)));
            Assert.DoesNotContain(Trip, await Listed(now));
        }
        Assert.Empty(await TripRowsAsync());
    }

    [Fact]
    public async Task A_rollback_brings_an_erased_space_back_without_the_people_whose_account_is_gone()
    {
        var (ada, bo) = await SharedTripAsync();
        var cas = _day.ClientFor("cas");
        await Befriend(ada, cas, Trip, SpaceRoles.Contributor);
        await BackupAsync();
        await Done(bo.DeleteAsync("/me", Ct));
        await Done(Push(ada, Trip, new SyncOpDto(Guid.NewGuid().ToString(), Trip, "space", Trip, new(), "000000800-0000-ada", Deleted: true)));

        var carried = await RestoreAsync(RestoreGenerations.Rollback);

        var members = await _night.ClientFor("ada").GetFromJsonAsync<List<MemberDto>>($"/spaces/{Trip}/members", Ct);
        Assert.Equal(new[] { await IdOf(ada), await IdOf(cas) }.Order(), members!.Select(m => m.UserId).Order());
        Assert.NotEmpty(await TripRowsAsync());
        // nothing says who was still in it when it was erased, so the people in it are asked to look
        Assert.False(carried.Whole);
        Assert.Equal(2, carried.LeftAlone[AccessKinds.Memberships]);
    }

    [Theory, MemberData(nameof(BothModes))]
    public async Task An_account_erased_after_the_backup_is_erased_again_with_its_memberships(string mode)
    {
        var (ada, bo) = await SharedTripAsync();
        await Done(Push(bo, "space_bo", Row("space_bo", "space", "space_bo", "000000100-0000-bo", "Mine")));
        var gone = await IdOf(bo);
        await BackupAsync();
        await Done(bo.DeleteAsync("/me", Ct));

        var carried = await RestoreAsync(mode);

        Assert.Equal(1, carried.Done[AccessKinds.Accounts]);
        Assert.True(await _night.InDb(async db =>
            !await db.Users.AnyAsync(u => u.Id == gone, Ct) && !await db.SpaceMembers.AnyAsync(m => m.UserId == gone, Ct)
            && !await db.Friendships.AnyAsync(Ct) && !await db.Spaces.AnyAsync(s => s.Id == "space_bo", Ct)
            && await db.AccountErasures.AnyAsync(e => e.UserId == gone && e.Sub == "bo" && e.FinishedAt != null, Ct)));
        Assert.Equal([await IdOf(ada)], (await _night.ClientFor("ada").GetFromJsonAsync<List<MemberDto>>($"/spaces/{Trip}/members", Ct))!.Select(m => m.UserId));
        // the same sign-in is a new person
        Assert.Empty(await Listed(_night.ClientFor("bo")));
    }

    [Theory, MemberData(nameof(BothModes))]
    public async Task A_device_disconnected_after_the_backup_is_refused_again(string mode)
    {
        await SharedTripAsync();
        var (lost, browser) = (_day.ClientFor("bo", "lost", "grant-lost"), _day.ClientFor("bo", "browser", "grant-browser"));
        await IdOf(lost);
        await IdOf(browser);
        await BackupAsync();
        var late = _day.ClientFor("bo", "late", "grant-late");
        await IdOf(late);
        await Done(browser.PostAsync("/me/devices/bo-lost/revoke", null, Ct));
        await Done(browser.PostAsync("/me/devices/bo-late/revoke", null, Ct));

        await RestoreAsync(mode);

        foreach (var name in new[] { "lost", "late" })
        {
            Assert.Equal(HttpStatusCode.Gone, (await _night.ClientFor("bo", name, $"grant-{name}").GetAsync("/sync/heads", Ct)).StatusCode);
            // by its sign-in too, whatever it calls itself, and by its name without one
            Assert.Equal(HttpStatusCode.Gone, (await _night.ClientFor("bo", "renamed", $"grant-{name}").GetAsync("/sync/heads", Ct)).StatusCode);
            Assert.Equal(HttpStatusCode.Gone, (await _night.ClientFor("bo", name).GetAsync("/sync/heads", Ct)).StatusCode);
        }
        Assert.Contains(Trip, await Listed(_night.ClientFor("bo", "browser", "grant-browser")));
        // the sign-in service was put back too: it is told again
        Assert.True(await _night.InDb(db => db.RevokedGrants.AllAsync(g => g.EndedAt == null, Ct)));
    }

    [Theory, MemberData(nameof(BothModes))]
    public async Task Somebody_suspended_after_the_backup_is_suspended_again_and_a_lift_is_not_carried(string mode)
    {
        var (ada, _) = await SharedTripAsync();
        var cas = _day.ClientFor("cas");
        await IdOf(cas);
        Task<int> Suspend(string sub, DateTimeOffset? at) => _day.InDb(async db =>
        {
            var user = await db.Users.SingleAsync(u => u.Sub == sub, Ct);
            (user.SuspendedAt, user.SuspendedBy) = (at, at is null ? null : Munni.Api.Auth.AccessSuspensions.ByMunni);
            return await db.SaveChangesAsync(Ct);
        });
        await Suspend("cas", DateTimeOffset.UtcNow);
        await BackupAsync();
        await Suspend("cas", null);
        await Suspend("bo", DateTimeOffset.UtcNow);
        await IdOf(_day.ClientFor("dee"));
        await Suspend("dee", DateTimeOffset.UtcNow);

        var carried = await RestoreAsync(mode);

        Assert.Equal(2, carried.Done[AccessKinds.Suspensions]);
        Assert.True(carried.Whole);
        // dee came after the night and has no row in it
        foreach (var name in new[] { "bo", "cas", "dee" })
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, (await _night.ClientFor(name).GetAsync("/sync/heads", Ct)).StatusCode);
        }
        await Done(_night.ClientFor("ada").GetAsync("/sync/heads", Ct));
        // the sign-in service may have been put back too: it is told, also when it is away now
        Assert.Equal(2, await _night.InDb(db => db.OwedSteps.CountAsync(s => s.Kind == Munni.Api.Auth.SignInStandings.StepKind, Ct)));
        Assert.Equal(await IdOf(ada), await IdOf(_night.ClientFor("ada")));
    }

    [Theory, MemberData(nameof(BothModes))]
    public async Task An_invitation_withdrawn_after_the_backup_cannot_be_used(string mode)
    {
        var (ada, bo) = await SharedTripAsync();
        var cas = _day.ClientFor("cas");
        await Befriend(ada, cas);
        await Done(ada.PostAsJsonAsync($"/spaces/{Trip}/invites", new SendSpaceInvite(await IdOf(cas), SpaceRoles.Contributor, "Trip"), Ct));
        await Done(ada.PostAsJsonAsync("/splits", new { id = "split-dinner", name = "Dinner", currency = "EUR" }, Ct));
        var token = (await (await ada.PostAsJsonAsync("/splits/split-dinner/invites", new { maxUses = 0 }, Ct)).Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("token").GetString();
        await Done(bo.GetAsync($"/splits/invites/{token}", Ct));
        var invite = (await cas.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites", Ct))!.Single().Id;
        await BackupAsync();
        await Done(ada.DeleteAsync($"/spaces/invites/{invite}", Ct));
        await Done(ada.DeleteAsync("/splits/split-dinner/invites", Ct));

        await RestoreAsync(mode);

        var invited = _night.ClientFor("cas");
        Assert.Empty((await invited.GetFromJsonAsync<List<SpaceInviteDto>>("/me/invites", Ct))!);
        Assert.Equal(HttpStatusCode.NotFound, (await invited.PostAsync($"/spaces/invites/{invite}/accept", null, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await invited.PostAsJsonAsync($"/splits/invites/{token}/accept", new { }, Ct)).StatusCode);
        Assert.DoesNotContain(Trip, await Listed(invited));
    }

    [Theory, MemberData(nameof(BothModes))]
    public async Task An_account_taken_out_of_a_shared_space_after_the_backup_is_read_there_no_more(string mode)
    {
        var (ada, bo) = await SharedTripAsync();
        var feed = (await (await ada.PostAsJsonAsync("/feeds", new RegisterFeedRequest(null, "CASH:ADA-1"), Ct)).Content.ReadFromJsonAsync<RegisterFeedResponse>(Ct))!.FeedSpaceId;
        await Done(Push(ada, feed, Row(feed, "account", "acc-1", "000000110-0000-ada", "Savings")));
        var link = (await (await ada.PostAsJsonAsync($"/spaces/{Trip}/accounts", new AttachAccountRequest(feed, "acc-1", "2026-01-01"), Ct)).Content.ReadFromJsonAsync<AccountLinkDto>(Ct))!;
        await Done(Push(ada, Trip, Row(Trip, "accountLink", ImportIds.AccountLinkId(Trip, feed), "000000111-0000-ada")));
        await Done(bo.GetAsync($"/sync/{feed}/pull?since=0", Ct));
        await BackupAsync();
        await Done(ada.DeleteAsync($"/spaces/{Trip}/accounts/{link.Id}", Ct));

        await RestoreAsync(mode);

        Assert.Equal(HttpStatusCode.Forbidden, (await _night.ClientFor("bo").GetAsync($"/sync/{feed}/pull?since=0", Ct)).StatusCode);
        await Done(_night.ClientFor("ada").GetAsync($"/sync/{feed}/pull?since=0", Ct));
        // the space's own row for it goes too, so no device shows an account it cannot read
        Assert.True(await _night.InDb(db => db.EntityRows.Where(r => r.SpaceId == Trip && r.Entity == "accountLink").Select(r => r.Deleted).SingleAsync(Ct)));
    }

    [Fact]
    public async Task A_space_whose_new_owner_the_night_does_not_know_gets_no_owner_by_default()
    {
        var (ada, bo) = await SharedTripAsync();
        var cas = _day.ClientFor("cas");
        await IdOf(cas);
        await BackupAsync();
        await Befriend(ada, cas, Trip, SpaceRoles.Owner);
        await Done(ada.DeleteAsync($"/spaces/{Trip}/members/{await IdOf(ada)}", Ct));

        var carried = await RestoreAsync(RestoreGenerations.Recover);

        Assert.Equal(1, carried.WithoutOwner);
        var member = await _night.InDb(db => db.SpaceMembers.SingleAsync(m => m.SpaceId == Trip, Ct));
        Assert.Equal((await IdOf(bo), SpaceRoles.Contributor), (member.UserId, member.Role));
        Assert.Contains(_log.Lines, l => l.Contains("need one by hand", StringComparison.Ordinal));
    }

    [Fact]
    public async Task What_each_person_and_device_was_given_ends_by_the_path_that_ends_it()
    {
        var (ada, bo) = await SharedTripAsync();
        var (adaId, boId) = (await IdOf(ada), await IdOf(bo));
        await _day.InDb(async db =>
        {
            db.PushSubscriptions.Add(new PushSubscriptionRow { Id = Guid.NewGuid(), UserId = boId, Endpoint = "https://push.test/1" });
            db.ConnectionSyncDevices.Add(new ConnectionSyncDevice { Id = Guid.NewGuid(), UserId = boId, DeviceId = "bo-phone", PublicJwk = "{}", Name = "Phone" });
            db.ConnectionCiphers.Add(new ConnectionCipher { Id = Guid.NewGuid(), UserId = boId, ConnectionId = "bank", Cipher = "x" });
            db.ConnectorSessions.Add(new ConnectorSession { Id = "ses-1", UserId = boId, Provider = "mock", ConnectionId = "bank", State = "active" });
            db.ConnectorAccountRefs.Add(new ConnectorAccountRef
            {
                Id = "ref-1", UserId = boId, Provider = "mock", ExternalId = "1", AccountRef = "CONN:1", FeedSpaceId = "feed-1", AccountEntityId = "acc-1", Currency = "EUR", ConnectionId = "other",
            });
            foreach (var feed in Feeds)
            {
                db.Spaces.Add(new Space { Id = feed, LastSeq = 5 });
                db.FeedSpaces.Add(new FeedSpace { Id = feed, OwnerUserId = adaId, AccountRef = feed });
                db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feed, UserId = boId });
            }
            db.SpaceStoreLinks.Add(new SpaceStoreLink { Id = Guid.NewGuid(), SpaceId = Trip, FeedSpaceId = "feed-1", AttachedBy = adaId });
            db.SpaceAccountLinks.Add(new SpaceAccountLink { Id = Guid.NewGuid(), SpaceId = Trip, FeedSpaceId = "feed-2", AccountId = "acc-2", AttachedBy = adaId, HistoryFrom = "2026-01-01", Type = "checking" });
            db.EntityRows.Add(new EntityRow { SpaceId = Trip, Entity = "accountLink", EntityId = ImportIds.AccountLinkId(Trip, "feed-2"), DataJson = """{"historyFrom":"2026-01-01"}""", FieldVersionsJson = """{"historyFrom":"000000100-0000-ada"}""" });
            foreach (var scope in EventScopes)
            {
                db.Spaces.Add(new Space { Id = scope });
                db.EventSpaces.Add(new EventSpace { Id = scope, EventId = scope[3..] });
                db.SpaceEventLinks.Add(new SpaceEventLink { SpaceId = Trip, EventSpaceId = scope });
                db.SpaceEventLinks.Add(new SpaceEventLink { SpaceId = "space_else", EventSpaceId = scope });
            }
            db.Splits.Add(new Split { Id = "dinner", Name = "Dinner", Currency = "EUR" });
            db.SplitMembers.Add(new SplitMember { SplitId = "dinner", UserId = adaId, Role = SplitWords.Owner });
            db.SplitMembers.Add(new SplitMember { SplitId = "dinner", UserId = boId, Role = SplitWords.Contributor });
            db.SplitInvites.Add(new SplitInvite { Token = "once", SplitId = "dinner", MaxUses = 1 });
            db.SplitJoinRequests.Add(new SplitJoinRequest { Id = Guid.NewGuid(), SplitId = "dinner", UserId = Guid.NewGuid() });
            db.SplitFriendInvites.Add(new SplitFriendInvite { Id = Guid.NewGuid(), SplitId = "dinner", FromUserId = adaId, ToUserId = Guid.NewGuid() });
            return await db.SaveChangesAsync(Ct);
        });
        await BackupAsync();
        await _day.InDb(async db =>
        {
            db.RemoveRange(db.PushSubscriptions);
            db.RemoveRange(db.ConnectionSyncDevices);
            db.RemoveRange(db.ConnectionCiphers);
            db.RemoveRange(db.ConnectorSessions);
            db.RemoveRange(db.SpaceStoreLinks);
            db.RemoveRange(db.Friendships);
            (await db.ConnectorAccountRefs.SingleAsync(Ct)).Excluded = true;
            db.Remove(await db.FeedOwners.SingleAsync(o => o.FeedSpaceId == "feed-1", Ct));
            (await db.FeedOwners.SingleAsync(o => o.FeedSpaceId == "feed-2", Ct)).ReadCapSeq = 9;
            (await db.SpaceAccountLinks.SingleAsync(Ct)).HistoryFrom = "2026-06-01";
            db.Remove(await db.SpaceEventLinks.SingleAsync(l => l.SpaceId == Trip && l.EventSpaceId == "ev-one", Ct));
            var left = await db.SplitMembers.SingleAsync(m => m.UserId == adaId, Ct);
            (left.State, left.Role) = (SplitWords.Left, SplitWords.Contributor);
            (await db.SplitMembers.SingleAsync(m => m.UserId == boId, Ct)).Role = SplitWords.Owner;
            (await db.SplitInvites.SingleAsync(Ct)).Uses = 1;
            (await db.SplitJoinRequests.SingleAsync(Ct)).Status = "refused";
            (await db.SplitFriendInvites.SingleAsync(Ct)).Status = "cancelled";
            return await db.SaveChangesAsync(Ct);
        });

        var carried = await RestoreAsync(RestoreGenerations.Recover);

        Assert.Empty(carried.Unread);
        await _night.InDb(async db =>
        {
            Assert.False(await db.PushSubscriptions.AnyAsync(Ct));
            Assert.False(await db.ConnectionSyncDevices.AnyAsync(Ct));
            Assert.False(await db.ConnectionCiphers.AnyAsync(Ct));
            Assert.False(await db.ConnectorSessions.AnyAsync(Ct));
            Assert.False(await db.SpaceStoreLinks.AnyAsync(Ct));
            Assert.False(await db.Friendships.AnyAsync(Ct));
            Assert.True((await db.ConnectorAccountRefs.SingleAsync(Ct)).Excluded);
            // never past the shorter log of the night
            Assert.Equal(("feed-2", 5L), await db.FeedOwners.Select(o => new ValueTuple<string, long>(o.FeedSpaceId, o.ReadCapSeq!.Value)).SingleAsync(Ct));
            Assert.Equal("2026-06-01", (await db.SpaceAccountLinks.SingleAsync(Ct)).HistoryFrom);
            Assert.Contains("2026-06-01", (await db.EntityRows.SingleAsync(r => r.SpaceId == Trip && r.Entity == "accountLink", Ct)).DataJson);
            Assert.Equal(["ev-two"], await db.SpaceEventLinks.Where(l => l.SpaceId == Trip).Select(l => l.EventSpaceId).ToListAsync(Ct));
            Assert.Equal(2, await db.SpaceEventLinks.CountAsync(l => l.SpaceId == "space_else", Ct));
            Assert.Equal(SplitWords.Left, (await db.SplitMembers.SingleAsync(m => m.UserId == adaId, Ct)).State);
            Assert.Equal(SplitWords.Owner, (await db.SplitMembers.SingleAsync(m => m.UserId == boId, Ct)).Role);
            Assert.Equal(1, (await db.SplitInvites.SingleAsync(Ct)).Uses);
            Assert.Equal("refused", (await db.SplitJoinRequests.SingleAsync(Ct)).Status);
            return Assert.Single(await db.SplitFriendInvites.Where(i => i.Status == "cancelled").ToListAsync(Ct));
        });
    }

    [Fact]
    public async Task The_pass_runs_once_and_running_it_over_changes_nothing()
    {
        var (ada, bo) = await SharedTripAsync();
        await BackupAsync();
        await Done(ada.DeleteAsync($"/spaces/{Trip}/members/{await IdOf(bo)}", Ct));
        await RestoreAsync(RestoreGenerations.Recover);
        var after = await _night.DumpAsync();

        Assert.Null(await CarryAsync());
        Assert.Equal(1, _reads);
        Assert.Equal(after, await _night.DumpAsync());

        // cut short before its closing row: the next start finds everything done
        await _night.InDb(async db =>
        {
            db.Remove(await db.AppSettings.SingleAsync(s => s.Key.StartsWith(RestoreGenerations.CarriedPrefix), Ct));
            return await db.SaveChangesAsync(Ct);
        });
        Assert.Empty((await CarryAsync())!.Done);
        static bool Other(string row) => !row.Contains(RestoreGenerations.CarriedPrefix, StringComparison.Ordinal);
        Assert.Equal(after.Where(Other), (await _night.DumpAsync()).Where(Other));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Without_a_database_from_before_nothing_is_read_and_nothing_changes(bool madeAnew)
    {
        var (ada, bo) = await SharedTripAsync();
        await BackupAsync();
        await Done(ada.DeleteAsync($"/spaces/{Trip}/members/{await IdOf(bo)}", Ct));
        if (madeAnew) await MarkAsync(RestoreGenerations.Recover, before: null);
        var night = await _night.DumpAsync();

        Assert.Null(await CarryAsync());

        Assert.Equal(0, _reads);
        Assert.Equal(night, await _night.DumpAsync());
        Assert.Empty(_log.Lines);
    }

    [Fact]
    public async Task A_database_from_before_that_cannot_be_used_changes_nothing_and_is_tried_again()
    {
        var (ada, bo) = await SharedTripAsync();
        await BackupAsync();
        await Done(ada.DeleteAsync($"/spaces/{Trip}/members/{await IdOf(bo)}", Ct));
        await MarkAsync(RestoreGenerations.Recover);
        var night = await _night.DumpAsync();

        Assert.Null(await CarryAsync(new Before(_ => throw new InvalidOperationException("not there"))));
        // one that lost its own rows is no better
        Assert.Null(await CarryAsync(new Before(_ => Task.FromResult(new AccessState()))));

        Assert.Equal([$"Error: {RestoreAccessCarry.NotCarried}", $"Error: {RestoreAccessCarry.NotCarried}"], _log.Lines);
        Assert.Equal(night, await _night.DumpAsync());
        // asked again in the background, it is no second error
        Assert.Null(await CarryAsync(new Before(_ => throw new InvalidOperationException("not there")), again: true));
        Assert.Equal(2, _log.Lines.Count(l => l.StartsWith("Error", StringComparison.Ordinal)));
        Assert.Equal(1, (await CarryAsync())!.Done[AccessKinds.Memberships]);
    }

    private async Task<string?> AccessToldAsync() =>
        (await _night.ClientFor("ada").GetFromJsonAsync<JsonElement>("/sync/generation", Ct)).GetProperty("restores")[0].GetProperty("access").GetString();

    [Fact]
    public async Task An_app_is_told_whether_who_has_access_was_taken_over_or_stands_as_the_backup_had_it()
    {
        await SharedTripAsync();
        await BackupAsync();
        await MarkAsync(RestoreGenerations.Recover);
        Assert.Equal("as-of-backup", await AccessToldAsync());

        await CarryAsync(new Before(async _ => await _day.InDb(db => LiveAccess.ReadAsync(db, Ct)) with { Invites = null, Unread = [AccessKinds.Invitations] }));
        Assert.Equal("as-of-backup", await AccessToldAsync());

        await _night.InDb(async db =>
        {
            db.Remove(await db.AppSettings.SingleAsync(s => s.Key.StartsWith(RestoreGenerations.CarriedPrefix), Ct));
            return await db.SaveChangesAsync(Ct);
        });
        await CarryAsync();
        Assert.Equal("carried", await AccessToldAsync());
    }

    [Fact]
    public async Task What_the_pass_says_names_nobody()
    {
        var (ada, bo) = await SharedTripAsync();
        await BackupAsync();
        await Done(ada.DeleteAsync($"/spaces/{Trip}/members/{await IdOf(bo)}", Ct));
        await RestoreAsync(RestoreGenerations.Recover);

        Assert.Equal(["Information: restore access: memberships: 1 taken away since the backup, taken away again"], _log.Lines);
        var row = await _night.InDb(db => db.AppSettings.Where(s => s.Key == RestoreGenerations.CarriedPrefix + Generation).Select(s => s.Value).SingleAsync(Ct));
        Assert.DoesNotContain(Trip, row);
        Assert.DoesNotContain((await IdOf(bo)).ToString(), row);
    }
}

/// <summary>#829: an app sends back after a restore what the server lost, through the ordinary push. The ordinary checks
/// judge it, by who has access now.</summary>
public sealed class ResentAfterRestoreTests : IDisposable
{
    private const string Generation = "29990101T000000Z-run2-1";
    private readonly OwnDatabaseFactory _server = new($"resent-{Guid.NewGuid():N}");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose() => _server.Dispose();

    private static SyncOpDto Resent(string spaceId, string entity, string id) =>
        new(Guid.NewGuid().ToString(), spaceId, entity, id, new() { ["name"] = JsonSerializer.SerializeToElement("held") }, "000000500-0000-dev");

    private async Task<HttpResponseMessage> SendBack(string sub, string spaceId, params SyncOpDto[] ops)
    {
        var client = _server.ClientFor(sub);
        client.DefaultRequestHeaders.Add(RestoreGenerations.Header, Generation);
        return await client.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev", [.. ops]), Ct);
    }

    private async Task<Dictionary<string, Guid>> PeopleAsync(params string[] subs)
    {
        var ids = new Dictionary<string, Guid>(StringComparer.Ordinal);
        foreach (var sub in subs) ids[sub] = (await _server.ClientFor(sub).GetFromJsonAsync<MeResponse>("/me", Ct))!.UserId;
        await _server.InDb(async db =>
        {
            db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.KeyPrefix + Generation, Value = RestoreGenerations.Recover });
            db.Spaces.Add(new Space { Id = "space_trip" });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = "space_trip", UserId = ids["ada"], Role = SpaceRoles.Owner });
            return await db.SaveChangesAsync(Ct);
        });
        return ids;
    }

    [Fact]
    public async Task What_a_device_sends_back_is_judged_by_who_has_access_now()
    {
        var people = await PeopleAsync("ada", "bo", "cas");
        await _server.InDb(async db =>
        {
            db.SpaceMembers.Add(new SpaceMember { SpaceId = "space_trip", UserId = people["cas"], Role = SpaceRoles.Reader });
            return await db.SaveChangesAsync(Ct);
        });
        var change = Resent("space_trip", "category", "c1");

        Assert.Equal(HttpStatusCode.Forbidden, (await SendBack("bo", "space_trip", change)).StatusCode);
        var reader = await SendBack("cas", "space_trip", change);
        Assert.Equal(HttpStatusCode.Forbidden, reader.StatusCode);
        Assert.Contains(SpaceRoles.ReadOnlyError, await reader.Content.ReadAsStringAsync(Ct));
        Assert.False(await _server.InDb(db => db.EntityRows.AnyAsync(Ct)));
        Assert.Equal(HttpStatusCode.OK, (await SendBack("ada", "space_trip", change)).StatusCode);
    }

    [Fact]
    public async Task A_space_made_after_the_backup_is_made_again_by_its_owner_only()
    {
        var people = await PeopleAsync("ada", "bo");
        await _server.InDb(async db =>
        {
            await RestoreGenerations.KeepForOwnersAsync(db, "space_later", [people["ada"]], Ct);
            return await db.SaveChangesAsync(Ct);
        });
        var row = Resent("space_later", "space", "space_later");

        Assert.Equal(HttpStatusCode.Forbidden, (await SendBack("bo", "space_later", row)).StatusCode);
        Assert.False(await _server.InDb(db => db.Spaces.AnyAsync(s => s.Id == "space_later", Ct)));
        Assert.Equal(HttpStatusCode.OK, (await SendBack("ada", "space_later", row)).StatusCode);
        // from here on its members decide, as in any space
        Assert.Equal(HttpStatusCode.Forbidden, (await SendBack("bo", "space_later", row)).StatusCode);
        // a space no restore is known to have lost is made as ever
        Assert.Equal(HttpStatusCode.OK, (await SendBack("bo", "space_new", Resent("space_new", "space", "space_new"))).StatusCode);
    }
}

/// <summary>#829: the database a restore set aside stands on the app's own server: opened by its name, only ever read.</summary>
public class AccessBeforeNameTests
{
    [Theory]
    [InlineData("munni", "munni__before_run42-1", true)]
    [InlineData("munni", "munni__before_20261204.1_a", true)]
    [InlineData("munni", "other__before_run42-1", false)]
    [InlineData("munni", "munni", false)]
    [InlineData("munni", "munni__before_", false)]
    [InlineData("munni", "munni__before_a;Host=elsewhere", false)]
    [InlineData("munni", "munni__before_a b", false)]
    [InlineData("munni", "munni__before_a\n", false)]
    [InlineData("munni", null, false)]
    [InlineData("", "__before_a", false)]
    [InlineData(null, "__before_a", false)]
    public void Only_a_name_a_restore_gives_to_this_very_database_is_opened(string? live, string? name, bool fits) =>
        Assert.Equal(fits, PostgresAccessBefore.IsBeforeOf(live, name));

    [Fact]
    public async Task Another_name_is_refused_before_anything_is_opened()
    {
        var before = new PostgresAccessBefore("Host=192.0.2.1;Database=munni;Username=nobody");
        await Assert.ThrowsAsync<InvalidOperationException>(() => before.ReadAsync("postgres", TestContext.Current.CancellationToken));
    }
}

/// <summary>#829: the whole start on the engine production runs: a night and the database from before beside each other on
/// one server. MUNNI_TEST_POSTGRES names a throwaway server (Host=…;Username=…;Password=…); without one there is nothing to run on.</summary>
public sealed class RestoreAccessPostgresTests : IAsyncLifetime
{
    private const string Trip = "space_trip";
    private const string Club = "space_club";
    private const string Generation = "29990101T000000Z-run3-1";
    private static readonly string? TestServer = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");

    private readonly string _name = $"night_{Guid.NewGuid().ToString("N")[..12]}";
    private readonly Guid _ada = Guid.NewGuid();
    private readonly Guid _bo = Guid.NewGuid();
    private readonly Guid _cas = Guid.NewGuid();

    private string BeforeName => $"{_name}__before_run3-1";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static AppDbContext Db(string name) => new(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql($"{TestServer};Database={name}").Options);

    public async ValueTask InitializeAsync()
    {
        Assert.SkipWhen(string.IsNullOrEmpty(TestServer), "MUNNI_TEST_POSTGRES names no server");
        foreach (var name in new[] { _name, BeforeName })
        {
            await using var db = Db(name);
            await db.Database.MigrateAsync(Ct);
            await SeedAsync(db);
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (string.IsNullOrEmpty(TestServer)) return;
        // no FORCE for the one from before: it goes only when the pass left no connection to it behind
        await DropAsync($"drop database if exists \"{BeforeName}\"");
        await DropAsync($"drop database if exists \"{_name}\" with (force)");
    }

    private static async Task DropAsync(string statement)
    {
        await using var connection = new NpgsqlConnection($"{TestServer};Database=postgres");
        await connection.OpenAsync(CancellationToken.None);
        await using var command = connection.CreateCommand();
        command.CommandText = statement;
        // a drop waits for a checkpoint, and a busy runner takes longer over one than the default half minute
        command.CommandTimeout = 180;
        await command.ExecuteNonQueryAsync(CancellationToken.None);
    }

    /// Ada owns a trip with Bo and Cas in it, and a club with Bo; Cas has a phone, Bo an invitation of Ada's
    private async Task SeedAsync(AppDbContext db)
    {
        db.Users.AddRange(new User { Id = _ada, Sub = "ada" }, new User { Id = _bo, Sub = "bo" }, new User { Id = _cas, Sub = "cas" });
        foreach (var space in new[] { Trip, Club })
        {
            db.Spaces.Add(new Space { Id = space, LastSeq = 1 });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = space, UserId = _ada, Role = SpaceRoles.Owner });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = space, UserId = _bo, Role = SpaceRoles.Contributor });
            db.EntityRows.Add(new EntityRow { SpaceId = space, Entity = "category", EntityId = "c1", DataJson = """{"name":"Food"}""", FieldVersionsJson = """{"name":"000000100-0000-ada"}""" });
            db.SyncOps.Add(new SyncOpRow { SpaceId = space, Seq = 1, OpId = "op-1", Entity = "category", EntityId = "c1", Hlc = "000000100-0000-ada", PayloadJson = """{"name":"Food"}""" });
        }
        db.SpaceMembers.Add(new SpaceMember { SpaceId = Trip, UserId = _cas, Role = SpaceRoles.Contributor });
        db.UserDevices.Add(new UserDevice { Id = "ada-lost", UserId = _ada, GrantId = "grant-lost", CreatedAt = DateTimeOffset.UtcNow, LastSeenAt = DateTimeOffset.UtcNow });
        db.SplitInvites.Add(new SplitInvite { Token = "door", SplitId = "dinner" });
        db.ConnectorSessions.Add(new ConnectorSession { Id = "ses-1", UserId = _ada, Provider = "mock", ConnectionId = "bank", State = "active" });
        await db.SaveChangesAsync(Ct);
    }

    private async Task SinceTheNightAsync()
    {
        await using var db = Db(BeforeName);
        db.Remove(await db.SpaceMembers.SingleAsync(m => m.SpaceId == Trip && m.UserId == _bo, Ct));
        db.RemoveRange(await db.SpaceMembers.Where(m => m.SpaceId == Club || m.UserId == _cas).ToListAsync(Ct));
        db.Remove(await db.Spaces.SingleAsync(s => s.Id == Club, Ct));
        db.ErasedSpaces.Add(new ErasedSpace { SpaceId = Club });
        db.Remove(await db.Users.SingleAsync(u => u.Id == _cas, Ct));
        db.AccountErasures.Add(new AccountErasure
        {
            Id = Guid.NewGuid(), UserId = _cas, Sub = "cas", DeleteIdentity = true, DataDone = true, ControlPlaneDone = true, IdentityDone = true,
            CreatedAt = DateTimeOffset.UtcNow, NextAttemptAt = DateTimeOffset.UtcNow, FinishedAt = DateTimeOffset.UtcNow,
        });
        (await db.UserDevices.SingleAsync(Ct)).RevokedAt = DateTimeOffset.UtcNow;
        db.Users.Add(new User { Id = Guid.NewGuid(), Sub = "dee", SuspendedAt = DateTimeOffset.UtcNow, SuspendedBy = Munni.Api.Auth.AccessSuspensions.ByMunni });
        db.RevokedGrants.Add(new RevokedGrant { GrantId = "grant-lost", UserId = _ada, RevokedAt = DateTimeOffset.UtcNow });
        db.RemoveRange(db.SplitInvites);
        db.RemoveRange(db.ConnectorSessions);
        await db.SaveChangesAsync(Ct);
        // at another migration than this code: a table and a column that are not there
        await db.Database.ExecuteSqlRawAsync("""drop table "SplitInvites" """, Ct);
        await db.Database.ExecuteSqlRawAsync("""alter table "PushSubscriptions" drop column "Endpoint" """, Ct);
    }

    private async Task MarkAsync(string beforeName)
    {
        // the statement of deploy/nas/restore.sh
        await using var db = Db(_name);
        await db.Database.ExecuteSqlAsync(
            $"""insert into "AppSettings" ("Key", "Value") values ({RestoreGenerations.KeyPrefix + Generation}, 'recover'), ({RestoreGenerations.BeforePrefix + Generation}, {beforeName})""", Ct);
    }

    private sealed class Host(string database, List<string> errors) : MunniApiFactory
    {
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseSetting("Auth:TestMode", "true");
            builder.UseSetting("Db:AutoMigrate", "true");
            builder.UseSetting("environment", "Development");
            builder.UseSetting("ConnectionStrings:Db", $"{TestServer};Database={database}");
            builder.ConfigureServices(services => services.AddSingleton<ILoggerProvider>(new Errors(errors)));
        }

        private sealed class Errors(List<string> errors) : ILoggerProvider, ILogger
        {
            public ILogger CreateLogger(string categoryName) => this;

            public void Dispose()
            {
                // nothing is held
            }

            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

            public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Error;

            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
            {
                if (!IsEnabled(logLevel)) return;
                lock (errors) errors.Add(formatter(state, exception));
            }
        }
    }

    private static HttpClient ClientOf(Host host, string sub, string device = "phone")
    {
        var client = host.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", $"{sub}-{device}");
        return client;
    }

    private static async Task<List<string>> DumpAsync(string name, params Type[] kinds)
    {
        await using var db = Db(name);
        return [.. OwnDatabaseFactory.RowsOf(db, kinds).Select(row => $"{row.GetType().Name} {JsonSerializer.Serialize(row, row.GetType())}").Order(StringComparer.Ordinal)];
    }

    private static readonly Type[] Access = [typeof(User), typeof(Space), typeof(SpaceMember), typeof(ErasedSpace), typeof(AccountErasure), typeof(UserDevice), typeof(RevokedGrant), typeof(ConnectorSession), typeof(AppSetting), typeof(EntityRow), typeof(SyncOpRow)];

    [Fact]
    public async Task The_api_takes_over_who_lost_access_before_it_answers_anybody()
    {
        // every table and column it asks for is one this code's own migrations make
        Assert.Empty((await new PostgresAccessBefore($"{TestServer};Database={_name}").ReadAsync(BeforeName, Ct)).Unread);
        await SinceTheNightAsync();
        await MarkAsync(BeforeName);
        var before = await DumpAsync(BeforeName, Access);
        var errors = new List<string>();

        await using (var host = new Host(_name, errors))
        {
            var bo = ClientOf(host, "bo");
            Assert.Equal(HttpStatusCode.Forbidden, (await bo.GetAsync($"/sync/{Trip}/pull?since=0", Ct)).StatusCode);
            Assert.Contains(SpaceErasure.GoneError, await (await bo.GetAsync($"/sync/{Club}/pull?since=0", Ct)).Content.ReadAsStringAsync(Ct));
            Assert.Equal(HttpStatusCode.Gone, (await ClientOf(host, "ada", "lost").GetAsync("/sync/heads", Ct)).StatusCode);
            Assert.Equal([Trip], (await ClientOf(host, "ada").GetFromJsonAsync<List<SpaceHead>>("/sync/heads", Ct))!.Select(h => h.SpaceId));
            // suspended since the night, and new since: the first request makes the row and is refused on it
            for (var i = 0; i < 2; i++) Assert.Equal(HttpStatusCode.ServiceUnavailable, (await ClientOf(host, "dee").GetAsync("/sync/heads", Ct)).StatusCode);
            var told = (await ClientOf(host, "ada").GetFromJsonAsync<RestoreGenerationResponse>("/sync/generation", Ct))!;
            Assert.Equal([new ServerRestore(Generation, RestoreGenerations.Recover, RestoreGenerations.AsOfBackup)], told.Restores);
        }

        Assert.DoesNotContain(RestoreAccessCarry.NotCarried, errors);
        await using (var db = Db(_name))
        {
            Assert.Equal([_ada], await db.SpaceMembers.Select(m => m.UserId).ToListAsync(Ct));
            Assert.False(await db.Users.AnyAsync(u => u.Id == _cas, Ct));
            Assert.False(await db.ConnectorSessions.AnyAsync(Ct));
            // no control plane is configured here: its end waits for one
            Assert.Equal("ses-1", (await db.OwedSteps.SingleAsync(s => s.Kind == ConnectorEnds.StepKind, Ct)).Key);
            Assert.True(await db.SplitInvites.AnyAsync(Ct));
            var carried = JsonSerializer.Deserialize<AccessCarried>((await db.AppSettings.SingleAsync(s => s.Key == RestoreGenerations.CarriedPrefix + Generation, Ct)).Value)!;
            Assert.Equal([AccessKinds.Notifications, AccessKinds.SplitInvitations], carried.Unread);
            Assert.False(carried.Whole);
        }
        Assert.Equal(before, await DumpAsync(BeforeName, Access));

        // the next start has nothing left to do
        Type[] still = [typeof(SpaceMember), typeof(Space), typeof(ErasedSpace), typeof(AccountErasure), typeof(AppSetting)];
        var after = await DumpAsync(_name, still);
        await using (var host = new Host(_name, errors)) await ClientOf(host, "ada").GetAsync("/sync/heads", Ct);
        Assert.Equal(after, await DumpAsync(_name, still));
    }

    [Fact]
    public async Task On_a_server_made_anew_the_connections_wait_for_their_owner_and_a_later_start_leaves_a_confirmed_one_alone()
    {
        await using (var db = Db(_name))
        {
            // the statement of deploy/nas/restore.sh for a server made anew
            await db.Database.ExecuteSqlAsync(
                $"""insert into "AppSettings" ("Key", "Value") values ({RestoreGenerations.KeyPrefix + Generation}, 'recover'), ({RestoreGenerations.HoldPrefix + Generation}, 'connections')""", Ct);
        }
        var errors = new List<string>();
        await using (var host = new Host(_name, errors))
        {
            Assert.Equal(HttpStatusCode.OK, (await ClientOf(host, "ada").GetAsync("/sync/heads", Ct)).StatusCode);
        }
        await using (var db = Db(_name))
        {
            var held = await db.ConnectorSessions.SingleAsync(Ct);
            Assert.NotNull(held.HeldAt);
            held.HeldAt = null;
            await db.SaveChangesAsync(Ct);
        }
        await using (var host = new Host(_name, errors)) await ClientOf(host, "ada").GetAsync("/sync/heads", Ct);
        await using (var db = Db(_name)) Assert.Null((await db.ConnectorSessions.SingleAsync(Ct)).HeldAt);
        Assert.Empty(errors);
    }

    [Theory]
    [InlineData("{0}__before_gone-1")]
    [InlineData("postgres")]
    public async Task A_database_that_is_not_there_or_not_ours_leaves_the_night_as_it_is_and_lets_nobody_in_until_the_mark_is_written(string named)
    {
        await SinceTheNightAsync();
        await MarkAsync(string.Format(System.Globalization.CultureInfo.InvariantCulture, named, _name));
        var members = await DumpAsync(_name, typeof(SpaceMember), typeof(Space), typeof(User));
        var errors = new List<string>();

        await using var host = new Host(_name, errors);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await ClientOf(host, "ada").GetAsync("/sync/heads", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await host.CreateClient().GetAsync("/health", Ct)).StatusCode);

        Assert.Single(errors, RestoreAccessCarry.NotCarried);
        Assert.Equal(members, await DumpAsync(_name, typeof(SpaceMember), typeof(Space), typeof(User)));
        await using var db = Db(_name);
        Assert.False(await db.AppSettings.AnyAsync(s => s.Key.StartsWith(RestoreGenerations.CarriedPrefix), Ct));
        Assert.NotNull((await db.ConnectorSessions.SingleAsync(Ct)).HeldAt);

        // the statement of deploy/nas/README.md
        await db.Database.ExecuteSqlRawAsync(
            """insert into "AppSettings" ("Key", "Value") select replace("Key", 'restore:', 'restore-open:'), 'by hand' from "AppSettings" where "Key" like 'restore:%' order by "Key" desc limit 1 on conflict do nothing""", Ct);
        Assert.Equal(HttpStatusCode.OK, (await ClientOf(host, "ada").GetAsync("/sync/heads", Ct)).StatusCode);
    }
}
