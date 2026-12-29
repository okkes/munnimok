using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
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

    private static readonly ReceiptPhoto[] Pictures = [new([1, 2, 3], "image/jpeg")];

    private static ReceiptReadReply PhotoReply(string shop) =>
        new("ok", new ReceiptReadResult(shop, null, "EUR", 100, [new ReceiptLine("Melk", 1, null, 100, 100, "item", "cat", "groceryDairy")], true, null), null);

    /// <summary>Nobody asks for a clean-up: the service's own round removes what is past its time, of both kinds, and
    /// what may still be fetched stays. A picture a person kept is a row of their space and no business of it.</summary>
    [Fact]
    public async Task The_clean_up_removes_what_is_past_its_time_by_itself_and_leaves_kept_pictures_alone()
    {
        await using var factory = new ReceiptReadApiFactory();
        var now = factory.Clock.GetUtcNow();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            PhotoReads.Keep(db, Person, "photo-old", PhotoReads.MarkOf(Pictures), PhotoReply("Old Shop"), now - PhotoReads.Kept + TimeSpan.FromMinutes(30));
            PhotoReads.Keep(db, Person, "photo-new", PhotoReads.MarkOf(Pictures), PhotoReply("New Shop"), now);
            ReceiptReadOutcomes.Keep(db, Person, "lines-old", "m", Reply("groceries"), now - ReceiptReadOutcomes.Kept + TimeSpan.FromMinutes(30));
            ReceiptReadOutcomes.Keep(db, Person, "lines-new", "m", Reply("groceries"), now);
            db.EntityRows.Add(new EntityRow { SpaceId = "s", Entity = "receiptFile", EntityId = "file-1", DataJson = """{"ownerId":"r","dataUrl":"data:image/jpeg;base64,/9j/"}""", FieldVersionsJson = "{}" });
            await db.SaveChangesAsync(Ct);
        }

        async Task<(string[] Photos, string[] Lines, string File)> LeftAsync()
        {
            using var scope = factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            return (await db.PhotoReads.Select(r => r.ReadId).ToArrayAsync(Ct), await db.ReceiptReadOutcomes.Select(o => o.ReadId).ToArrayAsync(Ct), (await db.EntityRows.SingleAsync(Ct)).DataJson);
        }

        var cleaner = factory.Services.GetServices<IHostedService>().OfType<ReceiptReadCleaner>().Single();
        await cleaner.RunOnceAsync(Ct);
        Assert.Equal((2, 2), ((await LeftAsync()).Photos.Length, (await LeftAsync()).Lines.Length));

        factory.Clock.Advance(TimeSpan.FromHours(1));
        await cleaner.RunOnceAsync(Ct);
        var left = await LeftAsync();
        Assert.Equal(["photo-new"], left.Photos);
        Assert.Equal(["lines-new"], left.Lines);
        Assert.Contains("data:image/jpeg", left.File, StringComparison.Ordinal);
    }

    /// <summary>On the engine production runs as well (MUNNI_TEST_POSTGRES): kept, handed back to its person, emptied
    /// when taken, gone after its day and with the person.</summary>
    [Fact]
    public async Task A_photos_reading_is_kept_for_its_person_until_it_is_taken()
    {
        await using var db = await DbAsync();
        var mark = PhotoReads.MarkOf(Pictures);
        PhotoReads.Keep(db, Person, "photo-1", mark, PhotoReply("Corner Shop"), Now);
        PhotoReads.Keep(db, Other, "photo-2", mark, PhotoReply("Another Shop"), Now);
        await db.SaveChangesAsync(Ct);
        db.ChangeTracker.Clear();

        Assert.NotNull(await PhotoReads.KnownAsync(db, Person, "photo-1", mark, Now + PhotoReads.Kept, Ct));
        await PhotoReads.TakenAsync(db, Other, "photo-1", Ct);
        Assert.Contains("Corner Shop", (await db.PhotoReads.AsNoTracking().SingleAsync(r => r.ReadId == "photo-1", Ct)).ReplyJson, StringComparison.Ordinal);
        await PhotoReads.TakenAsync(db, Person, "photo-1", Ct);
        db.ChangeTracker.Clear();
        Assert.Empty((await db.PhotoReads.AsNoTracking().SingleAsync(r => r.ReadId == "photo-1", Ct)).ReplyJson);

        await PhotoReads.ForgetPersonAsync(db, Person, Ct);
        await db.SaveChangesAsync(Ct);
        Assert.Equal("photo-2", (await db.PhotoReads.AsNoTracking().SingleAsync(Ct)).ReadId);
        Assert.Null(await PhotoReads.KnownAsync(db, Other, "photo-2", mark, Now + PhotoReads.Kept + TimeSpan.FromSeconds(1), Ct));
    }

    /// <summary>The same bytes cut elsewhere are other pictures.</summary>
    [Fact]
    public void The_mark_of_pictures_tells_their_order_their_number_and_their_kind_apart()
    {
        ReceiptPhoto Of(string type, params byte[] bytes) => new(bytes, type);
        string[] marks =
        [
            PhotoReads.MarkOf([Of("image/jpeg", 1, 2)]), PhotoReads.MarkOf([Of("image/png", 1, 2)]), PhotoReads.MarkOf([Of("image/jpeg", 1), Of("image/jpeg", 2)]),
            PhotoReads.MarkOf([Of("image/jpeg", 2), Of("image/jpeg", 1)]),
        ];
        Assert.Equal(marks.Length, marks.Distinct().Count());
        Assert.All(marks, mark => Assert.True(mark.Length <= PhotoReads.MaxMark));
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
