using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

// a registry's debt was written as the plain amount it states; every other liability is stored below zero
public class RegistryDebtSignRepairTests
{
    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"registry-sign-{Guid.NewGuid():N}").Options);

    private static async Task<string> FeedAsync(AppDbContext db, string reference, string sub)
    {
        var feedId = ImportIds.PersonalFeedSpaceId(reference, sub);
        db.Spaces.Add(new Space { Id = feedId });
        db.FeedSpaces.Add(new FeedSpace { Id = feedId, OwnerUserId = Guid.NewGuid(), AccountRef = ImportIds.Normalize(reference) });
        await db.SaveChangesAsync();
        return feedId;
    }

    private static async Task AccountAsync(AppDbContext db, string feedId, string id, long balanceCents)
    {
        var feed = (await db.Spaces.FindAsync(feedId))!;
        var fields = new Dictionary<string, JsonElement>
        {
            ["name"] = JsonSerializer.SerializeToElement("a debt"),
            ["type"] = JsonSerializer.SerializeToElement("loan"),
            ["balanceCents"] = JsonSerializer.SerializeToElement(balanceCents),
        };
        await new SyncWriter(db).ApplyAsync(feed, null, [new SyncOpDto(Guid.NewGuid().ToString("N"), feedId, "account", id, fields, ServerHlc.Now())]);
        await db.SaveChangesAsync();
    }

    private static long BalanceOf(AppDbContext db, string feedId, string id) =>
        JsonDocument.Parse(db.EntityRows.Single(r => r.SpaceId == feedId && r.EntityId == id).DataJson).RootElement.GetProperty("balanceCents").GetInt64();

    [Fact]
    public async Task A_registry_debt_stored_above_zero_is_turned_once_and_every_device_is_told()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        var registry = await FeedAsync(db, ConnectorIngest.RegistryFeedRef, "debtor");
        var bank = await FeedAsync(db, "NL00TEST0000000001", "debtor");
        await AccountAsync(db, registry, "acct:duo:debt", 1_243_477);
        await AccountAsync(db, registry, "acct:bkr:ended", 0);
        await AccountAsync(db, registry, "acct:bkr:right", -50_000);
        await AccountAsync(db, bank, "acct:bank:savings", 9_999_999_999_99);
        var opsBefore = await db.SyncOps.CountAsync(ct);

        Assert.Equal(1, await RegistryDebtSignRepair.RunOnceAsync(db, NullLogger.Instance, ct));

        Assert.Equal(-1_243_477, BalanceOf(db, registry, "acct:duo:debt"));
        Assert.Equal(0, BalanceOf(db, registry, "acct:bkr:ended"));
        Assert.Equal(-50_000, BalanceOf(db, registry, "acct:bkr:right"));
        Assert.Equal(9_999_999_999_99, BalanceOf(db, bank, "acct:bank:savings"));
        var told = Assert.Single(await db.SyncOps.Where(o => o.SpaceId == registry).OrderByDescending(o => o.Seq).Take(1).ToListAsync(ct));
        Assert.Equal("acct:duo:debt", told.EntityId);
        Assert.Equal("""{"balanceCents":-1243477}""", told.PayloadJson);
        Assert.Equal(opsBefore + 1, await db.SyncOps.CountAsync(ct));

        // a second start, or a balance a later fetch wrote above zero by the old rule, is left alone: the repair ran
        await AccountAsync(db, registry, "acct:duo:later", 700);
        Assert.Equal(0, await RegistryDebtSignRepair.RunOnceAsync(db, NullLogger.Instance, ct));
        Assert.Equal(700, BalanceOf(db, registry, "acct:duo:later"));
        Assert.Equal(-1_243_477, BalanceOf(db, registry, "acct:duo:debt"));
    }
}
