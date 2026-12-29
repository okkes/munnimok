using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Push;
using Munni.Api.Social;
using Munni.Api.Tests.Admin;

namespace Munni.Api.Tests;

/// decisions: shared spaces leave-and-archive, immediate, Logto optional;
/// a bank's consent ending at its party is ConnectorOpenBankingTests' walk
public class AccountDeletionTests : IClassFixture<AdminApiFactory>
{
    private readonly AdminApiFactory _factory;

    public AccountDeletionTests(AdminApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub, string? scope = null)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }

    private sealed class CountingHttpFactory(HttpMessageHandler? handler = null) : IHttpClientFactory
    {
        public int Created;
        public HttpClient CreateClient(string name)
        {
            Created++;
            return new HttpClient(handler ?? new HttpClientHandler(), disposeHandler: false);
        }
    }

    private static IConfiguration LogtoSettings(bool deleteIdentity = true) =>
        new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Logto:DeleteIdentityOnAccountDeletion"] = deleteIdentity ? "true" : "false",
                ["Logto:M2mAppId"] = "m2m-app",
                ["Logto:M2mAppSecret"] = "m2m-secret",
                ["Auth:Authority"] = "https://logto.test/oidc",
            })
            .Build();

    [Fact]
    public async Task Identity_deletion_can_be_disabled_per_environment()
    {
        // staging shares Logto with production — with the knob off, the
        // Logto Management API must never even be contacted
        var factory = new CountingHttpFactory();
        var config = LogtoSettings(deleteIdentity: false);
        var logto = new LogtoManagement(factory, config, TimeProvider.System);
        await AccountDeletion.DeleteLogtoUserAsync(
            logto, config, Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance, "sub-shared");
        Assert.Equal(0, factory.Created);
    }

    [Fact]
    public async Task The_identity_goes_through_the_shared_Logto_session_minted_once()
    {
        // one minting path with the admin portal's invitations: two deletions ride one token
        var logto = new FakeLogtoHandler();
        var config = LogtoSettings();
        var management = new LogtoManagement(new CountingHttpFactory(logto), config, TimeProvider.System);
        await AccountDeletion.DeleteLogtoUserAsync(management, config, Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance, "sub-gone");
        await AccountDeletion.DeleteLogtoUserAsync(management, config, Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance, "sub-gone-too");
        Assert.Equal(1, logto.TokenMints);
        Assert.Contains(logto.Requests, r => r.Method == HttpMethod.Delete && r.Path == "/api/users/sub-gone" && r.Bearer == "tok-1");
        Assert.Contains(logto.Requests, r => r.Method == HttpMethod.Delete && r.Path == "/api/users/sub-gone-too" && r.Bearer == "tok-1");
    }

    private async Task<(Guid LeaverId, Guid FriendId)> SeedWorldAsync(string leaverSub, string friendSub, string prefix)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var leaver = new User { Id = Guid.NewGuid(), Sub = leaverSub };
        var friend = new User { Id = Guid.NewGuid(), Sub = friendSub };
        db.Users.AddRange(leaver, friend);

        // solo space (dies) + shared space where the leaver is the only owner
        db.Spaces.AddRange(new Space { Id = $"{prefix}-solo" }, new Space { Id = $"{prefix}-shared" });
        db.SpaceMembers.AddRange(
            new SpaceMember { SpaceId = $"{prefix}-solo", UserId = leaver.Id, Role = SpaceRoles.Owner },
            new SpaceMember { SpaceId = $"{prefix}-shared", UserId = leaver.Id, Role = SpaceRoles.Owner },
            new SpaceMember { SpaceId = $"{prefix}-shared", UserId = friend.Id, Role = SpaceRoles.Contributor });
        db.EntityRows.Add(new EntityRow { SpaceId = $"{prefix}-solo", Entity = "transaction", EntityId = "t1", DataJson = "{}", FieldVersionsJson = "{}" });
        db.SyncOps.Add(new SyncOpRow { SpaceId = $"{prefix}-solo", Seq = 1, OpId = $"{prefix}-op1", Entity = "transaction", EntityId = "t1", Hlc = "1", PayloadJson = "{}" });

        // two owned feeds: one attached to the shared space (survives),
        // one only to the solo space (dies)
        db.FeedSpaces.AddRange(
            new FeedSpace { Id = $"{prefix}-feed-shared", OwnerUserId = leaver.Id, AccountRef = "NL01" },
            new FeedSpace { Id = $"{prefix}-feed-solo", OwnerUserId = leaver.Id, AccountRef = "NL02" });
        db.Spaces.AddRange(new Space { Id = $"{prefix}-feed-shared" }, new Space { Id = $"{prefix}-feed-solo" });
        db.EntityRows.Add(new EntityRow { SpaceId = $"{prefix}-feed-shared", Entity = "transaction", EntityId = "f1", DataJson = "{}", FieldVersionsJson = "{}" });
        db.SpaceAccountLinks.AddRange(
            new SpaceAccountLink { Id = Guid.NewGuid(), SpaceId = $"{prefix}-shared", FeedSpaceId = $"{prefix}-feed-shared", AccountId = "a1", AttachedBy = leaver.Id, HistoryFrom = "2026-01-01", Type = "checking" },
            new SpaceAccountLink { Id = Guid.NewGuid(), SpaceId = $"{prefix}-solo", FeedSpaceId = $"{prefix}-feed-solo", AccountId = "a2", AttachedBy = leaver.Id, HistoryFrom = "2026-01-01", Type = "checking" });
        db.ReceiptProvenances.AddRange(
            new Shopping.ReceiptProvenance { SpaceId = $"{prefix}-feed-solo", ReceiptId = "r1", ItemsStamp = "1", RanOn = "environment" },
            new Shopping.ReceiptProvenance { SpaceId = $"{prefix}-feed-shared", ReceiptId = "r2", ItemsStamp = "1", RanOn = "environment" });

        db.ReceiptReadOutcomes.Add(new Shopping.ReceiptReadOutcome { UserId = leaver.Id, ReadId = "read-1", Asked = "mark", ReplyJson = "{}", At = DateTimeOffset.UtcNow });
        db.ReceiptReadOutcomes.Add(new Shopping.ReceiptReadOutcome { UserId = friend.Id, ReadId = "read-1", Asked = "mark", ReplyJson = "{}", At = DateTimeOffset.UtcNow });
        db.PhotoReads.Add(new Shopping.PhotoRead { UserId = leaver.Id, ReadId = $"photo-{leaver.Id:N}", Pictures = "mark", ReplyJson = "{}", At = DateTimeOffset.UtcNow });
        db.PhotoReads.Add(new Shopping.PhotoRead { UserId = friend.Id, ReadId = $"photo-{friend.Id:N}", Pictures = "mark", ReplyJson = "{}", At = DateTimeOffset.UtcNow });
        db.PushSubscriptions.Add(new PushSubscriptionRow
        {
            Id = Guid.NewGuid(), UserId = leaver.Id, Endpoint = $"https://push/{prefix}",
            P256dh = "k", Auth = "a", Kind = "webpush",
        });
        db.Friendships.Add(new Friendship { Id = Guid.NewGuid(), UserAId = leaver.Id, UserBId = friend.Id, Status = "accepted" });
        await db.SaveChangesAsync();
        return (leaver.Id, friend.Id);
    }

    [Fact]
    public async Task A_deletion_whose_identity_step_fails_is_picked_up_again_and_a_further_run_changes_nothing()
    {
        var (leaverId, _) = await SeedWorldAsync("retry-leaver", "retry-friend", "d7");
        var logtoDown = new FakeLogtoHandler { ManagementAnswer = HttpStatusCode.InternalServerError };
        var config = LogtoSettings();
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var deletion = new AccountDeletion(
                db,
                new LogtoManagement(new CountingHttpFactory(logtoDown), config, TimeProvider.System),
                config,
                Microsoft.Extensions.Logging.Abstractions.NullLogger<AccountDeletion>.Instance,
                TimeProvider.System);

            Assert.False(await deletion.DeleteUserAsync(await db.Users.SingleAsync(u => u.Id == leaverId)));
        }

        var waiting = ErasureOf(leaverId);
        Assert.True(waiting.DataDone);
        Assert.False(waiting.IdentityDone);
        Assert.Null(waiting.FinishedAt);
        Assert.True(waiting.NextAttemptAt > DateTimeOffset.UtcNow, "a failed step waits before it is tried again");
        Assert.False(Read(db => db.Users.Any(u => u.Id == leaverId)), "the person's data does not wait for the identity");

        Write(db => db.AccountErasures.Single(e => e.UserId == leaverId).NextAttemptAt = DateTimeOffset.UtcNow.AddMinutes(-1));
        var retries = ActivatorUtilities.CreateInstance<AccountErasureService>(_factory.Services);
        await retries.RunOnceAsync(CancellationToken.None);

        var finished = ErasureOf(leaverId);
        Assert.True(finished.IdentityDone);
        Assert.NotNull(finished.FinishedAt);

        await retries.RunOnceAsync(CancellationToken.None);
        var again = ErasureOf(leaverId);
        Assert.Equal(finished.FinishedAt, again.FinishedAt);
        Assert.Equal(finished.Attempts, again.Attempts);
    }

    [Fact]
    public async Task A_sign_in_while_the_data_step_is_still_owed_meets_a_fresh_account()
    {
        var (leaverId, _) = await SeedWorldAsync("owed-leaver", "owed-friend", "d8");
        var config = LogtoSettings(deleteIdentity: false);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            // the data step's last save fails, as a database that drops out half-way would
            db.SavingChanges += (_, _) =>
            {
                if (db.ChangeTracker.Entries<User>().Any(e => e.State == EntityState.Deleted))
                {
                    throw new DbUpdateException("the database dropped out");
                }
            };
            var deletion = new AccountDeletion(
                db,
                new LogtoManagement(new CountingHttpFactory(new FakeLogtoHandler()), config, TimeProvider.System),
                config,
                Microsoft.Extensions.Logging.Abstractions.NullLogger<AccountDeletion>.Instance,
                TimeProvider.System);

            Assert.False(await deletion.DeleteUserAsync(await db.Users.SingleAsync(u => u.Id == leaverId), deleteIdentity: false));
        }

        Assert.False(ErasureOf(leaverId).DataDone);
        Assert.False(Read(db => db.Users.Any(u => u.Sub == "owed-leaver")), "the login still opens the account being deleted");

        // the person signs in again before the retry: a fresh account, which the retry must leave alone
        var freshId = Guid.NewGuid();
        Write(db => db.Users.Add(new User { Id = freshId, Sub = "owed-leaver" }));
        Write(db => db.AccountErasures.Single(e => e.UserId == leaverId).NextAttemptAt = DateTimeOffset.UtcNow.AddMinutes(-1));
        await ActivatorUtilities.CreateInstance<AccountErasureService>(_factory.Services).RunOnceAsync(CancellationToken.None);

        Assert.NotNull(ErasureOf(leaverId).FinishedAt);
        Assert.False(Read(db => db.Users.Any(u => u.Id == leaverId)));
        Assert.True(Read(db => db.Users.Any(u => u.Id == freshId && u.Sub == "owed-leaver")));
        Write(db => db.Users.Remove(db.Users.Single(u => u.Id == freshId)));
    }

    [Fact]
    public async Task A_deletion_the_database_drops_out_of_is_taken_up_and_goes_on_by_itself()
    {
        var (leaverId, _) = await SeedWorldAsync("away-leaver", "away-friend", "d9");
        var config = LogtoSettings(deleteIdentity: false);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            // everything after the save that keeps the deletion
            db.SavingChanges += (_, _) =>
            {
                if (!db.ChangeTracker.Entries<AccountErasure>().Any(e => e.State == EntityState.Added)) throw TestOutage.Refused;
            };
            var deletion = new AccountDeletion(
                db,
                new LogtoManagement(new CountingHttpFactory(new FakeLogtoHandler()), config, TimeProvider.System),
                config,
                Microsoft.Extensions.Logging.Abstractions.NullLogger<AccountDeletion>.Instance,
                TimeProvider.System);

            Assert.False(await deletion.DeleteUserAsync(await db.Users.SingleAsync(u => u.Id == leaverId), deleteIdentity: false));
        }

        await ActivatorUtilities.CreateInstance<AccountErasureService>(_factory.Services).RunOnceAsync(CancellationToken.None);
        Assert.NotNull(ErasureOf(leaverId).FinishedAt);
        Assert.False(Read(db => db.Users.Any(u => u.Id == leaverId)));
    }

    private AccountErasure ErasureOf(Guid userId) => Read(db => db.AccountErasures.AsNoTracking().Single(e => e.UserId == userId));

    private T Read<T>(Func<AppDbContext, T> read)
    {
        using var scope = _factory.Services.CreateScope();
        return read(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private void Write(Action<AppDbContext> write)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        write(db);
        db.SaveChanges();
    }

    [Fact]
    public async Task DeleteMe_ErasesSoloData_LeavesSharedBehindForOthers()
    {
        var (leaverId, friendId) = await SeedWorldAsync("del-user", "del-friend", "d1");
        var client = ClientFor("del-user");

        var response = await client.DeleteAsync("/me");
        Assert.True(response.IsSuccessStatusCode);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        Assert.False(await db.Users.AnyAsync(u => u.Id == leaverId));
        Assert.False(await db.Spaces.AnyAsync(s => s.Id == "d1-solo"));
        Assert.False(await db.EntityRows.AnyAsync(r => r.SpaceId == "d1-solo"));
        Assert.False(await db.SyncOps.AnyAsync(o => o.SpaceId == "d1-solo"));
        Assert.False(await db.FeedSpaces.AnyAsync(f => f.Id == "d1-feed-solo"));
        Assert.Equal(["d1-feed-shared"], await db.ReceiptProvenances.Where(p => p.SpaceId.StartsWith("d1-")).Select(p => p.SpaceId).ToListAsync());

        var friendMembership = await db.SpaceMembers.SingleAsync(m => m.SpaceId == "d1-shared");
        Assert.Equal(friendId, friendMembership.UserId);
        Assert.Equal(SpaceRoles.Owner, friendMembership.Role);
        // the shared feed stays readable (archived link)
        Assert.True(await db.FeedSpaces.AnyAsync(f => f.Id == "d1-feed-shared"));
        Assert.True(await db.EntityRows.AnyAsync(r => r.SpaceId == "d1-feed-shared"));
        var sharedLink = await db.SpaceAccountLinks.SingleAsync(l => l.FeedSpaceId == "d1-feed-shared");
        Assert.True(sharedLink.Archived);

        Assert.False(await db.PushSubscriptions.AnyAsync(p => p.UserId == leaverId));
        Assert.Equal([friendId], await db.ReceiptReadOutcomes.Where(o => o.UserId == leaverId || o.UserId == friendId).Select(o => o.UserId).ToListAsync());
        Assert.Equal([friendId], await db.PhotoReads.Where(r => r.UserId == leaverId || r.UserId == friendId).Select(r => r.UserId).ToListAsync());
        Assert.False(await db.Friendships.AnyAsync(f => f.UserAId == leaverId || f.UserBId == leaverId));
    }

    [Fact]
    public async Task A_bank_feed_a_shared_space_still_reads_keeps_its_history_when_its_owner_leaves()
    {
        var (leaverId, _) = await SeedWorldAsync("feed-leaver", "feed-reader", "d5");
        using (var seed = _factory.Services.CreateScope())
        {
            // the way a feed is born: its owner is a member of the feed space, and its only one
            var db = seed.ServiceProvider.GetRequiredService<AppDbContext>();
            db.SpaceMembers.Add(new SpaceMember { SpaceId = "d5-feed-shared", UserId = leaverId, Role = SpaceRoles.Owner });
            await db.SaveChangesAsync();
        }

        Assert.True((await ClientFor("feed-leaver").DeleteAsync("/me")).IsSuccessStatusCode);

        using var scope = _factory.Services.CreateScope();
        var after = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.True(await after.FeedSpaces.AnyAsync(f => f.Id == "d5-feed-shared"));
        Assert.True(await after.EntityRows.AnyAsync(r => r.SpaceId == "d5-feed-shared" && r.EntityId == "f1"));
        Assert.False(await after.SpaceMembers.AnyAsync(m => m.SpaceId == "d5-feed-shared" && m.UserId == leaverId));
    }

    [Fact]
    public async Task A_bank_feed_two_people_connected_passes_to_the_other_when_its_owner_leaves()
    {
        Guid leaverId, partnerId;
        using (var seed = _factory.Services.CreateScope())
        {
            var db = seed.ServiceProvider.GetRequiredService<AppDbContext>();
            var leaver = new User { Id = Guid.NewGuid(), Sub = "joint-leaver" };
            var partner = new User { Id = Guid.NewGuid(), Sub = "joint-partner" };
            (leaverId, partnerId) = (leaver.Id, partner.Id);
            db.Users.AddRange(leaver, partner);
            db.Spaces.AddRange(new Space { Id = "d6-leaver-own" }, new Space { Id = "d6-partner-own" }, new Space { Id = "d6-feed" });
            db.FeedSpaces.Add(new FeedSpace { Id = "d6-feed", OwnerUserId = leaver.Id, AccountRef = "NL06" });
            db.FeedOwners.Add(new FeedOwner { FeedSpaceId = "d6-feed", UserId = partner.Id });
            db.SpaceMembers.AddRange(
                new SpaceMember { SpaceId = "d6-leaver-own", UserId = leaver.Id, Role = SpaceRoles.Owner },
                new SpaceMember { SpaceId = "d6-partner-own", UserId = partner.Id, Role = SpaceRoles.Owner },
                new SpaceMember { SpaceId = "d6-feed", UserId = leaver.Id, Role = SpaceRoles.Owner },
                new SpaceMember { SpaceId = "d6-feed", UserId = partner.Id, Role = SpaceRoles.Contributor });
            db.EntityRows.Add(new EntityRow { SpaceId = "d6-feed", Entity = "transaction", EntityId = "j1", DataJson = "{}", FieldVersionsJson = "{}" });
            db.SpaceAccountLinks.AddRange(
                new SpaceAccountLink { Id = Guid.NewGuid(), SpaceId = "d6-leaver-own", FeedSpaceId = "d6-feed", AccountId = "a6", AttachedBy = leaver.Id, HistoryFrom = "2026-01-01", Type = "checking" },
                new SpaceAccountLink { Id = Guid.NewGuid(), SpaceId = "d6-partner-own", FeedSpaceId = "d6-feed", AccountId = "a6", AttachedBy = partner.Id, HistoryFrom = "2026-01-01", Type = "checking" });
            await db.SaveChangesAsync();
        }

        Assert.True((await ClientFor("joint-leaver").DeleteAsync("/me")).IsSuccessStatusCode);

        using var scope = _factory.Services.CreateScope();
        var after = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var feed = await after.FeedSpaces.SingleAsync(f => f.Id == "d6-feed");
        Assert.Equal(partnerId, feed.OwnerUserId);
        Assert.True(await after.EntityRows.AnyAsync(r => r.SpaceId == "d6-feed" && r.EntityId == "j1"));
        Assert.False(await after.FeedOwners.AnyAsync(o => o.FeedSpaceId == "d6-feed"));
        var member = await after.SpaceMembers.SingleAsync(m => m.SpaceId == "d6-feed");
        Assert.Equal(partnerId, member.UserId);
        Assert.Equal(SpaceRoles.Owner, member.Role);
        var link = await after.SpaceAccountLinks.SingleAsync(l => l.FeedSpaceId == "d6-feed");
        Assert.Equal("d6-partner-own", link.SpaceId);
    }

    [Fact]
    public async Task AdminDeletesAUser_ButNeverThemselves()
    {
        await SeedWorldAsync("del-target", "del-witness", "d2");
        var admin = ClientFor("the-admin", "admin");

        Assert.Equal(HttpStatusCode.BadRequest, (await admin.DeleteAsync("/admin/users/the-admin")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.DeleteAsync("/admin/users/no-such-sub")).StatusCode);
        Assert.True((await admin.DeleteAsync("/admin/users/del-target")).IsSuccessStatusCode);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.Users.AnyAsync(u => u.Sub == "del-target"));
        Assert.True(await db.Users.AnyAsync(u => u.Sub == "del-witness"));

        var user = ClientFor("del-witness");
        Assert.Equal(HttpStatusCode.Forbidden, (await user.DeleteAsync("/admin/users/del-witness")).StatusCode);
    }
}
