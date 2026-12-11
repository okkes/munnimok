using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

// #238: a statement import attached its own account beside the bank's to the same space; the space shows one of them
public class TwinLinkRepairTests
{
    private const string BankFirst = "NL69INGB0123456789";
    private const string ImportFirst = "NL02ABNA0123456789";
    private const string Stray = "NL03RABO0123456789";

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"twin-links-{Guid.NewGuid():N}").Options);

    private static async Task FeedAsync(AppDbContext db, string iban)
    {
        db.FeedSpaces.Add(new FeedSpace { Id = ImportIds.FeedSpaceId(iban), OwnerUserId = Guid.NewGuid(), AccountRef = iban });
        db.Spaces.Add(new Space { Id = ImportIds.FeedSpaceId(iban) });
        await db.SaveChangesAsync();
    }

    private static async Task AccountAsync(AppDbContext db, string iban, string id, string source, bool deleted = false)
    {
        var feed = await db.Spaces.FindAsync(ImportIds.FeedSpaceId(iban));
        var fields = new Dictionary<string, JsonElement>
        {
            ["name"] = JsonSerializer.SerializeToElement("ING"),
            ["source"] = JsonSerializer.SerializeToElement(source),
            ["iban"] = JsonSerializer.SerializeToElement(iban),
        };
        var ops = new List<SyncOpDto> { new(Guid.NewGuid().ToString("N"), feed!.Id, "account", id, fields, ServerHlc.Now()) };
        if (deleted) ops.Add(new SyncOpDto(Guid.NewGuid().ToString("N"), feed.Id, "account", id, new Dictionary<string, JsonElement>(), ServerHlc.Now(1), Deleted: true));
        await new SyncWriter(db).ApplyAsync(feed, null, ops);
        await db.SaveChangesAsync();
    }

    private static void Link(AppDbContext db, string spaceId, string iban, string accountId, bool archived = false) =>
        db.SpaceAccountLinks.Add(new SpaceAccountLink
        {
            Id = Guid.NewGuid(),
            SpaceId = spaceId,
            FeedSpaceId = ImportIds.FeedSpaceId(iban),
            AccountId = accountId,
            HistoryFrom = "2026-01-01",
            Type = "checking",
            Archived = archived,
        });

    private static async Task<List<string>> LinkedAsync(AppDbContext db, string spaceId) =>
        await db.SpaceAccountLinks.Where(l => l.SpaceId == spaceId).Select(l => l.AccountId).OrderBy(id => id).ToListAsync();

    [Fact]
    public async Task The_import_beside_the_bank_fed_account_of_the_same_feed_lets_go_and_nothing_else_does()
    {
        using var db = Db();
        await FeedAsync(db, BankFirst);
        await AccountAsync(db, BankFirst, ImportIds.AccountId(BankFirst), "connector");
        await AccountAsync(db, BankFirst, ImportIds.ImportAccountId(BankFirst), "camt053");
        await FeedAsync(db, ImportFirst);
        await AccountAsync(db, ImportFirst, ImportIds.AccountId(ImportFirst), "camt053");
        await AccountAsync(db, ImportFirst, ImportIds.BankAccountId(ImportFirst), "connector");
        await FeedAsync(db, Stray);
        await AccountAsync(db, Stray, ImportIds.AccountId(Stray), "connector");
        await AccountAsync(db, Stray, ImportIds.ImportAccountId(Stray), "camt053", deleted: true);
        await AccountAsync(db, Stray, "typed-elsewhere", "camt053");

        Link(db, "both", BankFirst, ImportIds.AccountId(BankFirst));
        Link(db, "both", BankFirst, ImportIds.ImportAccountId(BankFirst));
        Link(db, "forked", ImportFirst, ImportIds.BankAccountId(ImportFirst));
        Link(db, "forked", ImportFirst, ImportIds.AccountId(ImportFirst));
        Link(db, "merged", Stray, ImportIds.AccountId(Stray));
        Link(db, "merged", Stray, ImportIds.ImportAccountId(Stray));
        // no bank link beside it, a bank link that no longer reads, an account the ids do not name: each stays
        Link(db, "alone", BankFirst, ImportIds.ImportAccountId(BankFirst));
        Link(db, "archived", BankFirst, ImportIds.AccountId(BankFirst), archived: true);
        Link(db, "archived", BankFirst, ImportIds.ImportAccountId(BankFirst));
        Link(db, "unproven", Stray, ImportIds.AccountId(Stray));
        Link(db, "unproven", Stray, "typed-elsewhere");
        await db.SaveChangesAsync();

        Assert.Equal(3, await TwinLinkRepair.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));

        Assert.Equal([ImportIds.AccountId(BankFirst)], await LinkedAsync(db, "both"));
        Assert.Equal([ImportIds.BankAccountId(ImportFirst)], await LinkedAsync(db, "forked"));
        Assert.Equal([ImportIds.AccountId(Stray)], await LinkedAsync(db, "merged"));
        Assert.Equal([ImportIds.ImportAccountId(BankFirst)], await LinkedAsync(db, "alone"));
        Assert.Equal(2, (await LinkedAsync(db, "archived")).Count);
        Assert.Equal(2, (await LinkedAsync(db, "unproven")).Count);

        // once per database: a pair made later waits for the app's own rule
        Link(db, "later", BankFirst, ImportIds.AccountId(BankFirst));
        Link(db, "later", BankFirst, ImportIds.ImportAccountId(BankFirst));
        await db.SaveChangesAsync();
        Assert.Equal(0, await TwinLinkRepair.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));
        Assert.Equal(2, (await LinkedAsync(db, "later")).Count);
    }
}
