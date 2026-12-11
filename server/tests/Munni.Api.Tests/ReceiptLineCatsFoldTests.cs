using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Shopping;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

/// the reader's answers kept on a photo's lines and by a fetched receipt's line names move to one answer per line
public class ReceiptLineCatsFoldTests
{
    private const string Space = "space-1";
    private const string Feed = "feed-ah";
    private const string Photo = "photo-1";
    private const string Fetched = "rcp2:ah:conn-1:o-1";
    private const string Old = "000000100-0000-devA";
    private const string Later = "000000200-0000-devB";
    /// the ids the app's receiptLineCatsMove.test.ts pins for the same rows
    private const string PhotoOpId = "478d2844-5141-59f6-a21e-e88179714c42";
    private const string FetchedOpId = "836de319-a7a9-51d6-aad0-9271cc1a7164";

    private const string PhotoMove =
        """
        {
          "items": [
            { "name": "KRUIMELVLAAI", "totalCents": 1299 },
            { "name": "Appels", "qty": 0.75, "unitCents": 1200, "totalCents": 900, "unit": "kg" },
            { "name": "BONUS VLAAI", "totalCents": -100, "kind": "discount" }
          ],
          "lineCats": { "0": { "of": "1n2ur4j", "s": "cat", "k": "grocerySnacks", "v": "0" } }
        }
        """;

    private const string FetchedMove =
        """
        {
          "lineCats": {
            "0": { "of": "1qvtuh7", "s": "cat", "k": "groceryVegetables", "v": "0" },
            "1": { "of": "1neusk4", "s": "none", "v": "0" }
          },
          "itemCats": null,
          "itemCatsFor": null
        }
        """;

    private static readonly CancellationToken Ct = CancellationToken.None;
    private static readonly string[] FirstTwoLines = ["0", "1"];

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"receipt-line-cats-{Guid.NewGuid():N}").Options);

    private static Dictionary<string, JsonElement> Fields(string json) =>
        JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json)!;

    private static async Task<int> ApplyAsync(AppDbContext db, SyncOpDto op)
    {
        var space = await db.Spaces.FindAsync([op.SpaceId]) ?? db.Spaces.Add(new Space { Id = op.SpaceId }).Entity;
        var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, [op]);
        await db.SaveChangesAsync();
        return accepted;
    }

    /// a row as the older builds wrote it, arriving as any change does
    private static Task<int> ArriveAsync(AppDbContext db, string spaceId, string receiptId, string fields, string hlc = Old, bool removed = false) =>
        ApplyAsync(db, new SyncOpDto(Guid.NewGuid().ToString("N"), spaceId, "receipt", receiptId, Fields(fields), hlc, removed));

    private static Task<int> OldPhotoAsync(AppDbContext db) => ArriveAsync(db, Space, Photo,
        """
        {
          "source": "photo", "date": "2026-11-03", "totalCents": 2099,
          "items": [
            { "name": "KRUIMELVLAAI", "totalCents": 1299, "catId": "grocerySnacks" },
            { "name": "Appels", "qty": 0.75, "unitCents": 1200, "totalCents": 900, "catId": "c-own-fruit" },
            { "name": "BONUS VLAAI", "totalCents": -100, "kind": "discount" }
          ]
        }
        """);

    private static Task<int> OldFetchedAsync(AppDbContext db) => ArriveAsync(db, Feed, Fetched,
        """
        {
          "source": "ah", "date": "2026-11-03", "totalCents": 2292,
          "items": [
            { "name": "KIKKERERWTEN  400G", "qty": 2, "totalCents": 178 },
            { "name": "POSTZEGELS", "totalCents": 1100 },
            { "name": "BONUS", "totalCents": -50 },
            { "name": "STATIEGELD", "totalCents": 15, "kind": "deposit" },
            { "name": "USB-C KABEL 1M", "totalCents": 999 },
            { "name": "Melk", "totalCents": 50 }
          ],
          "itemCats": { "kikkererwten 400g": "groceryVegetables", "postzegels": "", "statiegeld": "groceries", "usb-c kabel 1m": "c-own-gadgets" },
          "itemCatsFor": ["list-a"]
        }
        """);

    private static EntityRow Row(AppDbContext db, string receiptId) =>
        db.EntityRows.AsNoTracking().Single(r => r.Entity == "receipt" && r.EntityId == receiptId);

    private static JsonObject Data(AppDbContext db, string receiptId) => (JsonObject)JsonNode.Parse(Row(db, receiptId).DataJson)!;

    private static string Stamp(AppDbContext db, string receiptId, string field) =>
        JsonSerializer.Deserialize<Dictionary<string, string>>(Row(db, receiptId).FieldVersionsJson)![field];

    private static SyncOpRow SavedOp(AppDbContext db, string opId) => db.SyncOps.AsNoTracking().Single(o => o.OpId == opId);

    private static void SameJson(string expected, string actual) =>
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(expected), JsonNode.Parse(actual)), actual);

    /// <summary>The op a device that moved the row first has pushed: the same id, stamp and contents.</summary>
    private static SyncOpDto DeviceOp(string spaceId, string receiptId, string opId, string contents) =>
        new(opId, spaceId, "receipt", receiptId, Fields(contents), Old + "~");

    [Fact]
    public async Task A_photo_hands_its_lines_answers_to_one_answer_per_line_with_the_op_a_device_writes()
    {
        using var db = Db();
        await OldPhotoAsync(db);

        Assert.Equal(new ReceiptLineCatsFoldCounts(1, 0, 1), await ReceiptLineCatsFold.FoldAsync(db, Ct));

        var op = SavedOp(db, PhotoOpId);
        Assert.Equal((Space, "receipt", Photo, Old + "~"), (op.SpaceId, op.Entity, op.EntityId, op.Hlc));
        // a key of munni's own list is the line's answer; a space's own category leaves the line to be asked again; a
        // weighed quantity the old reader gave without a unit was kilograms
        SameJson(PhotoMove, op.PayloadJson);
        var data = Data(db, Photo);
        Assert.DoesNotContain("catId", data["items"]!.ToJsonString());
        Assert.Equal("grocerySnacks", data["lineCats"]!["0"]!["k"]!.GetValue<string>());
    }

    [Fact]
    public async Task A_fetched_receipts_answers_by_name_go_to_its_product_lines_and_its_lines_are_never_rewritten()
    {
        using var db = Db();
        await OldFetchedAsync(db);

        Assert.Equal(new ReceiptLineCatsFoldCounts(0, 1, 2), await ReceiptLineCatsFold.FoldAsync(db, Ct));

        var op = SavedOp(db, FetchedOpId);
        Assert.Equal((Feed, "receipt", Fetched, Old + "~"), (op.SpaceId, op.Entity, op.EntityId, op.Hlc));
        // a deposit and a discount take no answer, a space's own category none either; "none fits" is asked once more
        SameJson(FetchedMove, op.PayloadJson);
        Assert.Equal(Old, Stamp(db, Fetched, "items"));
        Assert.Equal(1, await db.SyncOps.CountAsync(o => o.EntityId == Fetched && o.PayloadJson.Contains("\"items\""), Ct));
    }

    /// <summary>The product memory learns only from a fetched receipt whose lines still carry the stamp the ingest wrote.</summary>
    [Fact]
    public async Task A_fetched_receipt_still_teaches_the_product_memory_after_the_move()
    {
        using var db = Db();
        await OldFetchedAsync(db);
        db.ReceiptProvenances.Add(new ReceiptProvenance { SpaceId = Feed, ReceiptId = Fetched, ItemsStamp = Old, RanOn = AccountSourceBook.RanOnEnvironment });
        await db.SaveChangesAsync();

        await ReceiptLineCatsFold.FoldAsync(db, Ct);

        Assert.True(await new ProductCategoryCache(db, NullLogger.Instance).MayLearnFromAsync(Row(db, Fetched), Ct));
    }

    [Fact]
    public async Task A_second_run_writes_nothing()
    {
        using var db = Db();
        await OldPhotoAsync(db);
        await OldFetchedAsync(db);
        await ReceiptLineCatsFold.FoldAsync(db, Ct);
        var ops = await db.SyncOps.CountAsync(Ct);

        Assert.Equal(new ReceiptLineCatsFoldCounts(0, 0, 0), await ReceiptLineCatsFold.FoldAsync(db, Ct));
        Assert.Equal(ops, await db.SyncOps.CountAsync(Ct));
    }

    [Fact]
    public async Task Whichever_of_a_device_and_the_server_moves_a_row_first_the_other_changes_nothing()
    {
        using var db = Db();
        await OldPhotoAsync(db);
        await OldFetchedAsync(db);
        // the device moved the photo before the server
        Assert.Equal(1, await ApplyAsync(db, DeviceOp(Space, Photo, PhotoOpId, PhotoMove)));
        var photo = Row(db, Photo).DataJson;

        Assert.Equal(new ReceiptLineCatsFoldCounts(0, 1, 2), await ReceiptLineCatsFold.FoldAsync(db, Ct));
        Assert.Equal(photo, Row(db, Photo).DataJson);

        // the server moved the fetched receipt before the device: the device's op is one the feed already holds
        var fetched = Row(db, Fetched).DataJson;
        Assert.Equal(0, await ApplyAsync(db, DeviceOp(Feed, Fetched, FetchedOpId, FetchedMove)));
        Assert.Equal(fetched, Row(db, Fetched).DataJson);
    }

    [Fact]
    public async Task A_later_write_of_the_answers_wins_over_the_move_whenever_it_arrives()
    {
        using var db = Db();
        const string newer = """{ "lineCats": { "1": { "of": "x", "s": "cat", "k": "extraOther", "v": "c1" } } }""";
        await OldFetchedAsync(db);
        await ReceiptLineCatsFold.FoldAsync(db, Ct);
        await ArriveAsync(db, Feed, Fetched, newer, Later);
        SameJson(JsonNode.Parse(newer)!["lineCats"]!.ToJsonString(), Data(db, Fetched)["lineCats"]!.ToJsonString());

        // a row that already holds the newer answers when it moves keeps them; its lines still lose their old answers
        await OldPhotoAsync(db);
        await ArriveAsync(db, Space, Photo, newer, Later);
        await ReceiptLineCatsFold.FoldAsync(db, Ct);
        var photo = Data(db, Photo);
        SameJson(JsonNode.Parse(newer)!["lineCats"]!.ToJsonString(), photo["lineCats"]!.ToJsonString());
        SameJson("""{ "name": "KRUIMELVLAAI", "totalCents": 1299 }""", photo["items"]![0]!.ToJsonString());
    }

    [Fact]
    public async Task A_removed_receipt_stays_removed_and_nothing_of_it_is_written()
    {
        using var db = Db();
        await OldPhotoAsync(db);
        await ArriveAsync(db, Space, Photo, "{}", Later, removed: true);
        var ops = await db.SyncOps.CountAsync(Ct);

        Assert.Equal(new ReceiptLineCatsFoldCounts(0, 0, 0), await ReceiptLineCatsFold.FoldAsync(db, Ct));
        Assert.True(Row(db, Photo).Deleted);
        Assert.Equal(ops, await db.SyncOps.CountAsync(Ct));
    }

    [Fact]
    public async Task Kilograms_go_only_to_an_old_photos_quantity_that_is_no_whole_number_and_names_no_unit()
    {
        using var db = Db();
        // read by a build that keeps answers per line: a whole count, a weight that names its unit, a fraction it read without one
        await ArriveAsync(db, Space, "photo-new", """{ "source": "photo", "date": "2026-11-03", "totalCents": 348, "items": [{ "name": "Melk", "qty": 2, "totalCents": 258 }, { "name": "Peren", "qty": 0.5, "unit": "kg", "totalCents": 90 }], "lineCats": {} }""");
        await ArriveAsync(db, Space, "photo-half", """{ "source": "photo", "date": "2026-11-03", "totalCents": 125, "items": [{ "name": "Brood", "qty": 0.5, "unitCents": 250, "totalCents": 125 }], "lineCats": {} }""");
        // a shop's own fraction stays as the shop wrote it
        await ArriveAsync(db, Feed, "rcp2:ah:conn-1:o-3", """{ "source": "ah", "date": "2026-11-03", "totalCents": 169, "items": [{ "name": "BANANEN", "qty": 0.85, "totalCents": 169 }], "itemCats": {} }""");

        Assert.Equal(new ReceiptLineCatsFoldCounts(0, 1, 0), await ReceiptLineCatsFold.FoldAsync(db, Ct));
        Assert.Equal(2, await db.SyncOps.CountAsync(o => o.EntityId == "photo-new" || o.EntityId == "photo-half", Ct));
        Assert.False(Data(db, "rcp2:ah:conn-1:o-3")["items"]![0]!.AsObject().ContainsKey("unit"));
    }

    /// <summary>The app's receiptLineCatsMove.test.ts pins the same vectors.</summary>
    [Fact]
    public void A_name_is_keyed_as_the_device_keys_it()
    {
        Assert.Equal("kikkererwten", ReceiptLineCatsFold.PlainNameKey("KIKKERERWTEN"));
        Assert.Equal("i\u0307skender d\u00F6ner", ReceiptLineCatsFold.PlainNameKey("\u0130SKENDER D\u00D6NER"));
        Assert.Equal("\u03BA\u03B1\u03C6\u03B5\u03C3", ReceiptLineCatsFold.PlainNameKey("\u039A\u0391\u03A6\u0395\u03A3"));
        Assert.Equal("k\u0131kkererwten", ReceiptLineCatsFold.TurkishNameKey("KIKKERERWTEN"));
        Assert.Equal("iskender d\u00F6ner", ReceiptLineCatsFold.TurkishNameKey("\u0130SKENDER D\u00D6NER"));
        Assert.Equal("melk halfvol vers 1l", ReceiptLineCatsFold.PlainNameKey("\u3000Melk\u00A0Halfvol\tVers  1L\u2028"));
        Assert.Equal("melk halfvol vers 1l", ReceiptLineCatsFold.TurkishNameKey(" \uFEFFMelk\u00A0Halfvol\tVers  1L "));
    }

    [Fact]
    public async Task A_name_kept_by_a_device_set_to_Turkish_finds_its_answer_and_one_kept_with_a_final_sigma_is_asked_again()
    {
        using var db = Db();
        await ArriveAsync(db, Feed, "rcp2:ah:conn-1:o-2",
            """
            {
              "source": "ah", "date": "2026-11-04", "totalCents": 628,
              "items": [{ "name": "KIKKERERWTEN", "totalCents": 178 }, { "name": "SIMIT", "totalCents": 150 }, { "name": "\u039A\u0391\u03A6\u0395\u03A3", "totalCents": 300 }],
              "itemCats": { "k\u0131kkererwten": "groceryVegetables", "simit": "groceryBread", "\u03BA\u03B1\u03C6\u03B5\u03C2": "groceryCoffee" }
            }
            """);

        await ReceiptLineCatsFold.FoldAsync(db, Ct);

        var lineCats = Data(db, "rcp2:ah:conn-1:o-2")["lineCats"]!.AsObject();
        Assert.Equal(FirstTwoLines, lineCats.Select(entry => entry.Key).ToArray());
        Assert.Equal(ReceiptLineCats.Mark("KIKKERERWTEN", 178), lineCats["0"]!["of"]!.GetValue<string>());
        Assert.Equal(("groceryVegetables", "groceryBread"), (lineCats["0"]!["k"]!.GetValue<string>(), lineCats["1"]!["k"]!.GetValue<string>()));
    }

    [Fact]
    public async Task Receipts_of_spaces_and_feeds_are_read_a_batch_at_a_time()
    {
        using var db = Db();
        for (var index = 0; index < 60; index++)
        {
            await ArriveAsync(db, index % 2 == 0 ? Space : Feed, $"photo-{index}",
                $$"""{ "source": "photo", "date": "2026-11-03", "totalCents": 129, "items": [{ "name": "Melk", "totalCents": 129, "catId": "groceryDairy" }] }""");
        }

        Assert.Equal(new ReceiptLineCatsFoldCounts(60, 0, 60), await ReceiptLineCatsFold.FoldAsync(db, Ct));
        Assert.DoesNotContain(await db.EntityRows.AsNoTracking().Select(r => r.DataJson).ToListAsync(Ct), data => data.Contains("catId"));
    }

    private sealed class CapturingLogger : ILogger
    {
        public List<string> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception));
    }

    [Fact]
    public async Task It_runs_once_per_database_and_logs_counts_only()
    {
        using var db = Db();
        await OldPhotoAsync(db);
        await OldFetchedAsync(db);
        var log = new CapturingLogger();

        Assert.Equal(new ReceiptLineCatsFoldCounts(1, 1, 3), await ReceiptLineCatsFold.RunOnceAsync(db, log, Ct));
        Assert.Null(await ReceiptLineCatsFold.RunOnceAsync(db, log, Ct));

        Assert.NotNull(await db.AppSettings.FindAsync([ReceiptLineCatsFold.SettingKey], Ct));
        var said = Assert.Single(log.Lines);
        Assert.Contains("1 receipt(s) whose lines carried answers", said);
        Assert.DoesNotContain("KRUIMELVLAAI", said);
        Assert.DoesNotContain(Space, said);
    }
}
