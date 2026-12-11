using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Data;

namespace Munni.Api.Tests;

// feeds shared before sources decided who may share one: a holder nobody verified keeps what the feed held before the
// server first wrote the bank's rows into it, and reads no further
public class FeedReadCapFoldTests
{
    private const string Joint = "NL00TEST0000000401";
    private const string Proven = "NL00TEST0000000402";
    private const string Unproven = "NL00TEST0000000403";

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"read-caps-{Guid.NewGuid():N}").Options);

    private static Guid Person(AppDbContext db, string sub)
    {
        var user = new User { Id = Guid.NewGuid(), Sub = sub };
        db.Users.Add(user);
        return user.Id;
    }

    private static void Feed(AppDbContext db, string iban, Guid owner, long head, params Guid[] coOwners)
    {
        var feedId = ImportIds.FeedSpaceId(iban);
        db.FeedSpaces.Add(new FeedSpace { Id = feedId, OwnerUserId = owner, AccountRef = iban });
        db.Spaces.Add(new Space { Id = feedId, LastSeq = head });
        foreach (var coOwner in coOwners) db.FeedOwners.Add(new FeedOwner { FeedSpaceId = feedId, UserId = coOwner });
    }

    private static void Op(AppDbContext db, string iban, long seq, Guid? user, string payload) =>
        db.SyncOps.Add(new SyncOpRow
        {
            SpaceId = ImportIds.FeedSpaceId(iban),
            Seq = seq,
            OpId = Guid.NewGuid().ToString("N"),
            UserId = user,
            Entity = "account",
            EntityId = ImportIds.AccountId(iban),
            Hlc = $"00000000{seq}-0000-dev",
            PayloadJson = payload,
        });

    private static void Source(AppDbContext db, string iban, Guid user, string proof) =>
        db.AccountSources.Add(new AccountSource
        {
            Id = Guid.NewGuid(),
            FeedSpaceId = ImportIds.FeedSpaceId(iban),
            AccountEntityId = ImportIds.AccountId(iban),
            UserId = user,
            Kind = proof == SourceProofs.Verified ? SourceKinds.Aggregator : SourceKinds.File,
            Proof = proof,
            Provider = proof == SourceProofs.Verified ? "enablebanking" : AccountSourceBook.FileProvider,
            ConnectionId = proof == SourceProofs.Verified ? $"conn-{user:N}" : null,
            Role = SourceRoles.Primary,
            ProvenAt = proof == SourceProofs.Verified ? DateTimeOffset.UnixEpoch : null,
        });

    private static long? CapOf(AppDbContext db, string iban, Guid user) =>
        db.FeedOwners.Single(o => o.FeedSpaceId == ImportIds.FeedSpaceId(iban) && o.UserId == user).ReadCapSeq;

    [Fact]
    public async Task Holders_nobody_verified_beside_a_verified_one_keep_what_was_there_before_the_bank_and_nothing_else_changes()
    {
        using var db = Db();
        var (importer, bank, partner, alone, unverified) =
            (Person(db, "importer"), Person(db, "bank"), Person(db, "partner"), Person(db, "alone"), Person(db, "unverified"));
        // the importer registered the feed first and imported twice; then the bank's rows came, then a later import
        Feed(db, Joint, importer, head: 6, bank, partner);
        Op(db, Joint, 1, importer, """{"source":"camt053"}""");
        Op(db, Joint, 2, importer, """{"source":"camt053"}""");
        Op(db, Joint, 3, null, """{"source":"connector","provider":"enablebanking"}""");
        Op(db, Joint, 6, importer, """{"source":"camt053"}""");
        Source(db, Joint, importer, SourceProofs.Asserted);
        Source(db, Joint, bank, SourceProofs.Verified);
        Source(db, Joint, partner, SourceProofs.Verified);
        // only verified holders, and only unverified ones: neither is touched
        Feed(db, Proven, alone, head: 4);
        Source(db, Proven, alone, SourceProofs.Verified);
        Feed(db, Unproven, unverified, head: 4);
        Source(db, Unproven, unverified, SourceProofs.Asserted);
        await db.SaveChangesAsync();
        var rowsBefore = await db.SyncOps.CountAsync();

        var counts = await FeedReadCapFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None);

        Assert.Equal(new FeedReadCapCounts(Feeds: 1, Holders: 1, OwnersHandedOver: 1), counts);
        var joint = await db.FeedSpaces.SingleAsync(f => f.Id == ImportIds.FeedSpaceId(Joint));
        Assert.Equal(bank, joint.OwnerUserId);
        Assert.Equal(2, CapOf(db, Joint, importer));
        Assert.Null(CapOf(db, Joint, partner));
        Assert.False(await db.FeedOwners.AnyAsync(o => o.FeedSpaceId == joint.Id && o.UserId == bank));
        Assert.Equal(alone, (await db.FeedSpaces.SingleAsync(f => f.Id == ImportIds.FeedSpaceId(Proven))).OwnerUserId);
        Assert.Equal(unverified, (await db.FeedSpaces.SingleAsync(f => f.Id == ImportIds.FeedSpaceId(Unproven))).OwnerUserId);
        Assert.Equal(rowsBefore, await db.SyncOps.CountAsync());

        Assert.Null(await FeedReadCapFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));
        Assert.Equal(new FeedReadCapCounts(0, 0, 0), await FeedReadCapFold.FoldAsync(db, CancellationToken.None));
    }

    [Fact]
    public async Task A_holder_nobody_verified_on_a_feed_the_connector_never_wrote_keeps_all_it_holds()
    {
        using var db = Db();
        var (owner, joiner) = (Person(db, "owner"), Person(db, "joiner"));
        Feed(db, Joint, owner, head: 5, joiner);
        Source(db, Joint, owner, SourceProofs.Verified);
        Source(db, Joint, joiner, SourceProofs.Asserted);
        await db.SaveChangesAsync();

        Assert.Equal(new FeedReadCapCounts(1, 1, 0), await FeedReadCapFold.FoldAsync(db, CancellationToken.None));

        Assert.Equal(5, CapOf(db, Joint, joiner));
    }
}
