using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

// the vectors in server/tests/fixtures/minor-units-vectors.json are read by apps/web/src/application/minorUnitFold.test.ts
// too: the server and every device must write the one identical change
public class MinorUnitFoldTests
{
    private const string Space = "space-fixture";
    private const string Seed = "0mj4k2a00-0000-seed";
    private static readonly JsonObject Vectors = Load();

    public static TheoryData<string> Cases
    {
        get
        {
            var data = new TheoryData<string>();
            foreach (var one in CaseList()) data.Add(one["id"]!.GetValue<string>());
            return data;
        }
    }

    private static JsonObject Load()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "fixtures", "minor-units-vectors.json");
            if (File.Exists(path)) return (JsonObject)JsonNode.Parse(File.ReadAllText(path))!;
        }
        throw new FileNotFoundException("server/tests/fixtures/minor-units-vectors.json");
    }

    private static IEnumerable<JsonObject> CaseList() => Vectors["cases"]!.AsArray().Select(c => c!.AsObject());

    private static JsonObject Case(string id) => CaseList().Single(c => c["id"]!.GetValue<string>() == id);

    /// MUNNI_TEST_POSTGRES names a server (Host=…;Username=…;Password=…): the fold and the migration then run on the engine
    /// production runs, each test in a database of its own
    private static AppDbContext Db()
    {
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        if (string.IsNullOrEmpty(server))
        {
            return new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"minor-units-{Guid.NewGuid():N}").Options);
        }
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql($"{server};Database=minor_units_{Guid.NewGuid():N}").Options);
        db.Database.Migrate();
        return db;
    }

    private static Dictionary<string, string> Stamps(JsonObject vector) =>
        vector["fieldVersions"]!.AsObject().ToDictionary(p => p.Key, p => p.Value!.GetValue<string>(), StringComparer.Ordinal);

    /// a row as devices wrote it: one change per stamp, each with the fields that stamp wrote
    private static async Task WriteAsync(AppDbContext db, string entity, string id, JsonObject row, IReadOnlyDictionary<string, string> stamps, bool deleted = false)
    {
        var space = await db.Spaces.FindAsync(Space) ?? db.Spaces.Add(new Space { Id = Space }).Entity;
        var ops = stamps.GroupBy(s => s.Value, StringComparer.Ordinal).OrderBy(g => g.Key, StringComparer.Ordinal).Select(g =>
            new SyncOpDto(Guid.NewGuid().ToString("N"), Space, entity, id,
                g.Where(s => row[s.Key] is not null).ToDictionary(s => s.Key, s => JsonSerializer.SerializeToElement(row[s.Key])), g.Key)).ToList();
        if (deleted) ops.Add(new SyncOpDto(Guid.NewGuid().ToString("N"), Space, entity, id, [], "0mj4k2a90-0000-devA", Deleted: true));
        await new SyncWriter(db).ApplyAsync(space, null, ops);
        await db.SaveChangesAsync();
    }

    private static Task WriteAsync(AppDbContext db, string entity, string id, object row, string stamp = Seed, bool deleted = false)
    {
        var fields = JsonSerializer.SerializeToNode(row)!.AsObject();
        return WriteAsync(db, entity, id, fields, fields.ToDictionary(p => p.Key, _ => stamp, StringComparer.Ordinal), deleted);
    }

    private static EntityRow Stored(AppDbContext db, string entity, string id) =>
        db.EntityRows.AsNoTracking().Single(r => r.SpaceId == Space && r.Entity == entity && r.EntityId == id);

    [Theory]
    [MemberData(nameof(Cases))]
    public void Each_vector_gives_the_pinned_change(string id)
    {
        var vector = Case(id);
        var row = vector["row"]!.AsObject();

        var change = MinorUnitFold.ChangeOf(Space, vector["entity"]!.GetValue<string>(), id, row, Stamps(vector), vector["currency"]!.GetValue<string>());

        Assert.NotNull(change);
        Assert.True(JsonNode.DeepEquals(vector["fields"], JsonSerializer.SerializeToNode(change.Op.Fields)), JsonSerializer.Serialize(change.Op.Fields));
        Assert.Equal(vector["rounded"]!.GetValue<int>(), change.Rounded);
        Assert.Equal(vector["opId"]!.GetValue<string>(), change.Op.OpId);
        Assert.Equal(vector["hlc"]!.GetValue<string>(), change.Op.Hlc);
        Assert.Equal(row.ToJsonString(), Load()["cases"]!.AsArray().Single(c => c!["id"]!.GetValue<string>() == id)!["row"]!.ToJsonString());
    }

    [Fact]
    public async Task Every_vector_row_is_rescaled_once_under_its_pinned_id_and_stamp()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        foreach (var vector in CaseList())
        {
            await WriteAsync(db, vector["entity"]!.GetValue<string>(), vector["id"]!.GetValue<string>(), vector["row"]!.AsObject(), Stamps(vector));
        }

        var tally = await MinorUnitFold.RunOnceAsync(db, NullLogger.Instance, ct);

        Assert.NotNull(tally);
        Assert.Equal("account 1, eventTx 1, receipt 1, transaction 1, txMeta 1", string.Join(", ", tally.Rows.OrderBy(r => r.Key, StringComparer.Ordinal).Select(r => $"{r.Key} {r.Value}")));
        Assert.Equal(11, tally.Rounded);
        Assert.Equal(["account", "eventTx", "receipt", "transaction", "txMeta"], tally.Rows.Keys.Order(StringComparer.Ordinal));
        Assert.All(tally.Rows.Values, rows => Assert.Equal(1, rows));
        foreach (var vector in CaseList())
        {
            var id = vector["id"]!.GetValue<string>();
            var stored = JsonNode.Parse(Stored(db, vector["entity"]!.GetValue<string>(), id).DataJson)!.AsObject();
            foreach (var (field, value) in vector["fields"]!.AsObject()) Assert.True(JsonNode.DeepEquals(value, stored[field]), $"{id}.{field}");
            var op = await db.SyncOps.SingleAsync(o => o.SpaceId == Space && o.OpId == vector["opId"]!.GetValue<string>(), ct);
            Assert.Equal(vector["hlc"]!.GetValue<string>(), op.Hlc);
        }
        Assert.Equal("123456#1", JsonNode.Parse(Stored(db, "eventTx", "claim-fixture-jpy").DataJson)!["key"]!.GetValue<string>());

        var opsBefore = await db.SyncOps.CountAsync(ct);
        Assert.Null(await MinorUnitFold.RunOnceAsync(db, NullLogger.Instance, ct));
        var (again, _) = await MinorUnitFold.FoldAsync(db, ct);
        Assert.Empty(again);
        Assert.Equal(opsBefore, await db.SyncOps.CountAsync(ct));
    }

    [Fact]
    public async Task Rows_in_two_decimals_marked_removed_or_without_a_currency_of_their_own_keep_what_they_hold()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        await WriteAsync(db, "transaction", "tx-eur", new { amountCents = -123456, currency = "EUR", cats = new[] { new { catId = "cat-a", amountCents = 123456 } } });
        await WriteAsync(db, "transaction", "tx-marked", new { amountCents = -1235, currency = "JPY", minorUnits = 0 });
        await WriteAsync(db, "txMeta", "meta-marked", new { txId = "tx-marked", splits = new[] { new { catId = "cat-a", amountCents = 1235 } } });
        await WriteAsync(db, "transaction", "tx-removed", new { amountCents = -123400, currency = "JPY" }, deleted: true);
        await WriteAsync(db, "receipt", "rcp-space", new { totalCents = 1550, items = new[] { new { name = "Made-up tea", totalCents = 1550 } } });
        await WriteAsync(db, "budget", "budget-1", new { amountCents = 50000 });
        var before = await db.EntityRows.AsNoTracking().ToDictionaryAsync(r => r.EntityId, r => r.DataJson, ct);
        var opsBefore = await db.SyncOps.CountAsync(ct);

        var tally = await MinorUnitFold.RunOnceAsync(db, NullLogger.Instance, ct);

        Assert.NotNull(tally);
        Assert.Empty(tally.Rows);
        Assert.Equal(0, tally.Rounded);
        Assert.Equal(opsBefore, await db.SyncOps.CountAsync(ct));
        Assert.Equal(before, await db.EntityRows.AsNoTracking().ToDictionaryAsync(r => r.EntityId, r => r.DataJson, ct));
    }

    // a receipt's missing figure is a null: no amount to rescale, and it stays a null rather than becoming a zero
    [Fact]
    public void Rescaling_passes_over_a_missing_receipt_figure_and_leaves_the_marks_alone()
    {
        var receipt = new JsonObject
        {
            ["totalCents"] = null,
            ["totalSure"] = "est",
            ["items"] = new JsonArray(
                new JsonObject { ["name"] = "Made-up tea", ["totalCents"] = null },
                new JsonObject { ["name"] = "Made-up rice", ["totalCents"] = 123400, ["sure"] = "est" }),
        };

        var rounded = MinorUnitFields.Rescale(receipt, MinorUnitFields.ByEntity["receipt"], "JPY");

        Assert.Equal(0, rounded);
        Assert.Equal(
            """{"totalCents":null,"totalSure":"est","items":[{"name":"Made-up tea","totalCents":null},{"name":"Made-up rice","totalCents":1234,"sure":"est"}]}""",
            receipt.ToJsonString());
    }

    [Fact]
    public void Rescaling_follows_the_currencys_decimals_and_leaves_what_a_device_cannot_hold()
    {
        Assert.Equal(1235, MinorUnitFields.Rescaled(123456, "JPY"));
        Assert.Equal(-1235, MinorUnitFields.Rescaled(-123450, "JPY"));
        Assert.Equal(123456, MinorUnitFields.Rescaled(123456, "EUR"));
        Assert.Equal(1234560, MinorUnitFields.Rescaled(123456, "KWD"));
        Assert.Equal(12345600, MinorUnitFields.Rescaled(123456, "CLF"));
        Assert.Null(MinorUnitFields.Rescaled(long.MaxValue, "JPY"));
        Assert.Null(MinorUnitFields.Rescaled(9_007_199_254_740_991 / 10 + 1, "KWD"));
        Assert.Null(MinorUnitFold.ChangeOf(Space, "transaction", "tx-1", new JsonObject { ["amountCents"] = 123456 }, new Dictionary<string, string>(), "EUR"));
        Assert.Null(MinorUnitFold.ChangeOf(Space, "budget", "b-1", new JsonObject { ["amountCents"] = 123456 }, new Dictionary<string, string>(), "JPY"));
    }

    [Fact]
    public void A_row_never_stamped_stands_right_behind_the_floor()
    {
        var change = MinorUnitFold.ChangeOf(Space, "holding", "holding-1", new JsonObject { ["currency"] = "JPY", ["manualPriceCents"] = 250000 }, new Dictionary<string, string>(), "JPY");

        Assert.NotNull(change);
        Assert.StartsWith("000000000-0000-derived~", change.Op.Hlc, StringComparison.Ordinal);
        Assert.Equal(2500, change.Op.Fields["manualPriceCents"].GetInt64());
        Assert.Equal(0, change.Op.Fields[MinorUnitFields.Marker].GetInt32());
    }

    [Fact]
    public async Task The_shares_of_an_entry_in_yen_move_with_it_and_still_add_up_to_it()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        var payer = Guid.NewGuid();
        var other = Guid.NewGuid();
        var third = Guid.NewGuid();
        db.Splits.AddRange(new Split { Id = "split-jpy", Name = "Made-up trip", Currency = "JPY" }, new Split { Id = "split-eur", Name = "Made-up dinner", Currency = "EUR" });
        var thirds = JsonSerializer.Serialize(new[] { new { UserId = payer, Cents = 41134L }, new { UserId = other, Cents = 41133L }, new { UserId = third, Cents = 41133L } });
        db.SplitEntries.AddRange(
            new SplitEntry { Id = "entry-jpy", SplitId = "split-jpy", PaidByUserId = payer, Description = "Made-up", AmountCents = 1234, Date = "2026-11-01", SharesJson = thirds },
            new SplitEntry { Id = "entry-eur", SplitId = "split-eur", PaidByUserId = payer, Description = "Made-up", AmountCents = 123400, Date = "2026-11-01", SharesJson = thirds });
        await db.SaveChangesAsync(ct);

        var tally = await MinorUnitFold.RunOnceAsync(db, NullLogger.Instance, ct);

        Assert.Equal(1, tally!.SplitEntries);
        var shares = await db.SplitEntries.AsNoTracking().ToDictionaryAsync(e => e.Id, e => e.SharesJson, ct);
        Assert.Equal([412L, 411L, 411L], JsonNode.Parse(shares["entry-jpy"])!.AsArray().Select(s => s!["Cents"]!.GetValue<long>()));
        Assert.Equal(thirds, shares["entry-eur"]);
        Assert.Null(await MinorUnitFold.RunOnceAsync(db, NullLogger.Instance, ct));
        Assert.Equal(shares["entry-jpy"], (await db.SplitEntries.AsNoTracking().SingleAsync(e => e.Id == "entry-jpy", ct)).SharesJson);
    }

    [Fact]
    public async Task The_migration_moves_split_amounts_by_their_currency_and_leaves_two_decimals_alone()
    {
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        if (string.IsNullOrEmpty(server)) return;
        var ct = CancellationToken.None;
        await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql($"{server};Database=minor_units_split_{Guid.NewGuid():N}").Options);
        var migrator = db.Database.GetService<IMigrator>();
        await migrator.MigrateAsync("20261222124759_AccountErasures", ct);
        var payer = Guid.NewGuid();
        db.Splits.AddRange(
            new Split { Id = "split-jpy", Name = "Made-up trip", Currency = "JPY" },
            new Split { Id = "split-kwd", Name = "Made-up trip", Currency = "KWD" },
            new Split { Id = "split-eur", Name = "Made-up dinner", Currency = "EUR" });
        db.SplitEntries.AddRange(
            Entry("entry-jpy", "split-jpy", 123456, null, null),
            Entry("entry-kwd", "split-kwd", 1550, null, null),
            Entry("entry-eur-in-jpy", "split-eur", 1500, "JPY", -123450),
            Entry("entry-eur-in-kwd", "split-eur", 1500, "kwd", 1550),
            Entry("entry-eur", "split-eur", 1500, "USD", 1620),
            Entry("entry-huge", "split-kwd", long.MaxValue, null, null));
        db.SplitPayments.AddRange(
            new SplitPayment { Id = Guid.NewGuid(), SplitId = "split-jpy", FromUserId = payer, ToUserId = Guid.NewGuid(), AmountCents = 61750 },
            new SplitPayment { Id = Guid.NewGuid(), SplitId = "split-eur", FromUserId = payer, ToUserId = Guid.NewGuid(), AmountCents = 61750 });
        await db.SaveChangesAsync(ct);

        await migrator.MigrateAsync(null, ct);

        var entries = await db.SplitEntries.AsNoTracking().ToDictionaryAsync(e => e.Id, ct);
        Assert.Equal(1235, entries["entry-jpy"].AmountCents);
        Assert.Equal(15500, entries["entry-kwd"].AmountCents);
        Assert.Equal((1500L, -1235L), (entries["entry-eur-in-jpy"].AmountCents, entries["entry-eur-in-jpy"].OriginalCents!.Value));
        Assert.Equal(15500, entries["entry-eur-in-kwd"].OriginalCents);
        Assert.Equal((1500L, 1620L), (entries["entry-eur"].AmountCents, entries["entry-eur"].OriginalCents!.Value));
        Assert.Equal(long.MaxValue, entries["entry-huge"].AmountCents);
        var payments = await db.SplitPayments.AsNoTracking().ToDictionaryAsync(p => p.SplitId, p => p.AmountCents, ct);
        Assert.Equal(618, payments["split-jpy"]);
        Assert.Equal(61750, payments["split-eur"]);

        SplitEntry Entry(string id, string splitId, long amount, string? originalCurrency, long? originalCents) => new()
        {
            Id = id, SplitId = splitId, PaidByUserId = payer, Description = "Made-up", AmountCents = amount, Date = "2026-11-01",
            SharesJson = "[]", OriginalCurrency = originalCurrency, OriginalCents = originalCents,
        };
    }
}
