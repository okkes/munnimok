using Munni.Api.Social;
using Munni.Api.Splits;
using Munni.Api.Sync;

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
