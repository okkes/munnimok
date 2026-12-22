using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

// #508: reserved rows nobody tracks any more stood beside their booked twins for good
public class ReservedRowRepairTests
{
    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"reserved-{Guid.NewGuid():N}").Options);

    private static async Task RowAsync(AppDbContext db, string feedId, string account, string id, bool pending)
    {
        var feed = await db.Spaces.FindAsync(feedId) ?? db.Spaces.Add(new Space { Id = feedId }).Entity;
        var fields = new Dictionary<string, JsonElement>
        {
            ["accountId"] = JsonSerializer.SerializeToElement(account),
            ["date"] = JsonSerializer.SerializeToElement("2026-10-06"),
            ["amountCents"] = JsonSerializer.SerializeToElement(-1300),
        };
        if (pending) fields["pending"] = JsonSerializer.SerializeToElement(1);
        await new SyncWriter(db).ApplyAsync(feed, null, [new SyncOpDto(Guid.NewGuid().ToString("N"), feedId, "transaction", id, fields, ServerHlc.Now())]);
        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task Untracked_reserved_rows_go_to_a_live_connection_of_their_account_or_are_tombstoned_once()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        db.ConnectorAccountRefs.Add(new ConnectorAccountRef
        {
            Id = "acc_live",
            UserId = Guid.NewGuid(),
            Provider = "enablebanking",
            ExternalId = "NL91MOCK0000000791",
            AccountRef = "NL91MOCK0000000791",
            FeedSpaceId = "feed-reached",
            AccountEntityId = "acct-reached",
            Currency = "EUR",
            ConnectionId = "conn-live",
        });
        db.ConnectorPendingTxs.Add(new ConnectorPendingTx { AccountRefId = "acc_live", EntityId = "tracked" });
        await db.SaveChangesAsync(ct);
        await RowAsync(db, "feed-reached", "acct-reached", "tracked", pending: true);
        await RowAsync(db, "feed-reached", "acct-reached", "orphan", pending: true);
        await RowAsync(db, "feed-reached", "acct-reached", "booked", pending: false);
        await RowAsync(db, "feed-gone", "acct-gone", "stranded", pending: true);

        Assert.Equal(1, await ReservedRowRepair.RunOnceAsync(db, NullLogger.Instance, ct));

        var tracked = await db.ConnectorPendingTxs.Where(p => p.AccountRefId == "acc_live").Select(p => p.EntityId).OrderBy(id => id).ToListAsync(ct);
        Assert.Equal(["orphan", "tracked"], tracked);
        Assert.False((await db.EntityRows.SingleAsync(r => r.EntityId == "orphan", ct)).Deleted);
        Assert.False((await db.EntityRows.SingleAsync(r => r.EntityId == "booked", ct)).Deleted);
        Assert.True((await db.EntityRows.SingleAsync(r => r.EntityId == "stranded", ct)).Deleted);
        Assert.True(await db.SyncOps.AnyAsync(o => o.SpaceId == "feed-gone" && o.EntityId == "stranded" && o.Deleted, ct));

        await RowAsync(db, "feed-gone", "acct-gone", "later", pending: true);
        Assert.Equal(0, await ReservedRowRepair.RunOnceAsync(db, NullLogger.Instance, ct));
        Assert.False((await db.EntityRows.SingleAsync(r => r.EntityId == "later", ct)).Deleted);
    }

    // an unfinished pass left reserved rows nobody remembered also after the first repair had run
    [Fact]
    public async Task A_database_the_first_repair_already_went_over_is_gone_over_once_more()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        db.AppSettings.Add(new AppSetting { Key = ReservedRowRepair.SettingKey, Value = "0 adopted, 0 tombstoned" });
        await db.SaveChangesAsync(ct);
        await RowAsync(db, "feed-gone", "acct-gone", "left-behind", pending: true);

        Assert.Equal(1, await ReservedRowRepair.RunOnceAsync(db, NullLogger.Instance, ct));

        Assert.True((await db.EntityRows.SingleAsync(r => r.EntityId == "left-behind", ct)).Deleted);
        Assert.NotNull(await db.AppSettings.FindAsync([ReservedRowRepair.UnfinishedPassKey], ct));
        await RowAsync(db, "feed-gone", "acct-gone", "after", pending: true);
        Assert.Equal(0, await ReservedRowRepair.RunOnceAsync(db, NullLogger.Instance, ct));
        Assert.False((await db.EntityRows.SingleAsync(r => r.EntityId == "after", ct)).Deleted);
    }
}
