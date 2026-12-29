using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Munni.Api.Data;
using Munni.Api.Shopping;

namespace Munni.Api.Tests;

/// the outcome of a read, kept under the device's own id for it
public class ReceiptReadOutcomesTests
{
    private const string Before = "20261227193245_ConnectorShopHistory";
    private static readonly DateTimeOffset Now = new(2026, 12, 28, 10, 0, 0, TimeSpan.Zero);
    private static readonly Guid Person = Guid.Parse("11111111-1111-4111-8111-111111111111");
    private static readonly Guid Other = Guid.Parse("22222222-2222-4222-8222-222222222222");
    private static readonly CancellationToken Ct = CancellationToken.None;

    /// MUNNI_TEST_POSTGRES names a server: a database that holds data from before the table then takes the migration
    /// that adds it, on the engine production runs
    private static async Task<AppDbContext> DbAsync()
    {
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        if (string.IsNullOrEmpty(server))
        {
            return new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"read-outcomes-{Guid.NewGuid():N}").Options);
        }
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql($"{server};Database=read_outcomes_{Guid.NewGuid():N}").Options);
        await db.GetService<IMigrator>().MigrateAsync(Before, Ct);
        db.AppSettings.Add(new AppSetting { Key = ReceiptReadEndpoints.MonthCountPrefix + "2026-12", Value = "7" });
        await db.SaveChangesAsync(Ct);
        await db.Database.MigrateAsync(Ct);
        db.ChangeTracker.Clear();
        Assert.Equal("7", (await db.AppSettings.FindAsync([ReceiptReadEndpoints.MonthCountPrefix + "2026-12"], Ct))?.Value);
        return db;
    }

    private static ReceiptLinesReply Reply(string key) =>
        new("ok", "c1", [new LineResult(0, "cat", key, null, false, false), new LineResult(1, "na", null, [0], false, false)], false, null, true);

    [Fact]
    public async Task An_outcome_is_kept_per_person_comes_back_whole_and_goes_after_its_time()
    {
        await using var db = await DbAsync();
        ReceiptReadOutcomes.Keep(db, Person, "read-old", "m", Reply("groceries"), Now - ReceiptReadOutcomes.Kept - TimeSpan.FromMinutes(1));
        ReceiptReadOutcomes.Keep(db, Person, "read-1", "m", Reply("electronics"), Now - ReceiptReadOutcomes.Kept + TimeSpan.FromMinutes(1));
        ReceiptReadOutcomes.Keep(db, Other, "read-1", "m", Reply("tips"), Now);
        await db.SaveChangesAsync(Ct);
        db.ChangeTracker.Clear();

        await ReceiptReadOutcomes.ForgetOldAsync(db, Now, Ct);

        var kept = await db.ReceiptReadOutcomes.AsNoTracking().OrderBy(o => o.At).ToListAsync(Ct);
        Assert.Equal([(Person, "read-1"), (Other, "read-1")], kept.Select(o => (o.UserId, o.ReadId)));
        var reply = ReceiptReadOutcomes.ReplyOf(kept[0])!;
        Assert.Equal(("ok", "c1", true), (reply.State, reply.Catalog, reply.Spent));
        Assert.Equal("electronics", reply.Lines[0].Key);
        Assert.Equal([0], reply.Lines[1].OffLines);

        await ReceiptReadOutcomes.ForgetPersonAsync(db, Person, Ct);
        await db.SaveChangesAsync(Ct);
        Assert.Equal(Other, (await db.ReceiptReadOutcomes.AsNoTracking().SingleAsync(Ct)).UserId);
    }

    /// <summary>The question's mark tells every other question apart, "every open line" included.</summary>
    [Fact]
    public void The_mark_of_a_question_names_the_receipt_and_its_lines()
    {
        int[] one = [1], both = [1, 2];
        string[] marks =
        [
            ReceiptReadOutcomes.AskedMark("s", "r", one), ReceiptReadOutcomes.AskedMark("s", "r", both), ReceiptReadOutcomes.AskedMark("s", "r", null),
            ReceiptReadOutcomes.AskedMark("s", "r2", one), ReceiptReadOutcomes.AskedMark("s2", "r", one),
        ];
        Assert.Equal(marks.Length, marks.Distinct().Count());
        Assert.All(marks, mark => Assert.True(mark.Length <= ReceiptReadOutcomes.MaxAsked));
    }
}
