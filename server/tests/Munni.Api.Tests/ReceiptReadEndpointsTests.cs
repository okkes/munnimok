using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Munni.Api.Data;
using Munni.Api.Shopping;

namespace Munni.Api.Tests;

internal sealed class ScriptedReceiptReader : IReceiptReader
{
    public int Reads;
    public IReadOnlyList<ReceiptPhoto>? LastPhotos;
    public IReadOnlyList<ReadCategory>? LastCategories;
    public ReaderCatalog? LastCatalog;
    public Func<ReadReceipt?> Answer = () => new ReadReceipt("Corner Shop", "2026-11-12", "eur", 1000,
        [new ReadLine("Melk", 1, 129, 129, "item", "category", "groceryDairy"), new ReadLine("Brood", 1, 871, 871, "item", "no_matching_category")]);

    public string? LastModel;
    public string? LastMerchant;
    public IReadOnlyList<string>? LastNames;
    public Func<IReadOnlyList<string>, IReadOnlyList<string?>?> Categorised = names => names.Select(name => name == "Melk" ? "groceries" : name == "Mystery" ? "not-a-category" : (string?)null).ToList();

    public ReceiptContext? LastReceipt;
    public IReadOnlyList<int>? LastAsked;
    /// <summary>By default every asked line is a product of the catch-all of groceries.</summary>
    public Func<ReceiptContext, IReadOnlyList<int>, IReadOnlyList<LineAnswer>?> Lines = (_, asked) =>
        asked.Select(line => new LineAnswer(line, "category", "groceries", null)).ToList();

    public string Provider => "scripted";

    public string DefaultModel => "scripted-default";

    public Task<ReadReceipt?> ReadAsync(IReadOnlyList<ReceiptPhoto> photos, ReaderCatalog catalog, string? model, CancellationToken ct)
    {
        Reads++;
        LastModel = model;
        LastPhotos = photos;
        LastCatalog = catalog;
        return Task.FromResult(Answer());
    }

    /// <summary>The model the answers name as theirs.</summary>
    public string AnsweredBy = "scripted-model";

    public Task<ReaderLines?> AnswerLinesAsync(ReceiptContext receipt, IReadOnlyList<int> asked, ReaderCatalog catalog, string? model, CancellationToken ct)
    {
        Reads++;
        LastModel = model;
        LastReceipt = receipt;
        LastAsked = asked;
        LastCatalog = catalog;
        return Task.FromResult(Lines(receipt, asked) is { } said ? new ReaderLines(said, AnsweredBy) : null);
    }

    public Task<IReadOnlyList<string?>?> CategoriseAsync(string? merchant, IReadOnlyList<string> names, IReadOnlyList<ReadCategory> categories, string? model, CancellationToken ct)
    {
        Reads++;
        LastModel = model;
        LastMerchant = merchant;
        LastNames = names;
        LastCategories = categories;
        return Task.FromResult(Categorised(names));
    }
}

public class ReceiptReadApiFactory : WebApplicationFactory<Program>
{
    private readonly string _databaseName = $"receipt-read-tests-{Guid.NewGuid():N}";
    internal ScriptedReceiptReader Reader { get; } = new();
    internal HandClock Clock { get; } = new(new DateTimeOffset(2026, 11, 12, 10, 0, 0, TimeSpan.Zero));
    public string? Key { get; init; } = "test-key";

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("Auth:TestMode", "true");
        builder.UseSetting("Db:AutoMigrate", "false");
        builder.UseSetting("ReceiptAi:ApiKey", Key);
        builder.ConfigureServices(services =>
        {
            foreach (var d in services
                         .Where(d =>
                             d.ServiceType == typeof(DbContextOptions<AppDbContext>) ||
                             d.ServiceType == typeof(DbContextOptions) ||
                             d.ServiceType == typeof(AppDbContext) ||
                             d.ServiceType == typeof(TimeProvider) ||
                             d.ServiceType == typeof(IReceiptReader) ||
                             d.ServiceType.Name.Contains("IDbContextOptionsConfiguration"))
                         .ToList())
            {
                services.Remove(d);
            }
            services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase(_databaseName));
            services.AddSingleton<TimeProvider>(Clock);
            if (!string.IsNullOrEmpty(Key)) services.AddSingleton<IReceiptReader>(Reader);
        });
    }
}

// #567: one factory per test: the per-person counts live in the API's memory
public class ReceiptReadEndpointsTests
{
    private const string Jpeg = "data:image/jpeg;base64,/9j/4AAQ";
    private static readonly string[] Milk = ["Melk"];
    private static readonly string[] MilkAndBread = ["Melk", "Brood"];
    private static readonly string[] ThreeLines = ["Melk", " Mystery ", "Zegels"];
    private static readonly string[] OneBlank = ["Melk", " "];
    private static readonly object[] Categories = [new { id = "groceries", name = "Groceries" }, new { id = "household", name = "Household" }];
    private static readonly string[] MadeUpLines = ["Steak Pack", "Bean Jar", "Crumb Tart"];
    private static readonly object[] GroupedCategories = [new { id = "groceries", name = "Groceries" }, new { id = "groceryMeat", name = "Groceries › Meat" }];

    private static HttpClient ClientFor(ReceiptReadApiFactory factory, string sub, string? scope = null)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }

    private static async Task<JsonElement> ReadAsync(HttpClient client, params string[] images)
    {
        var response = await client.PostAsJsonAsync("/receipts/read", new { images, categories = Categories });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    /// <summary>the categories an app sends are not read — the reader answers from munni's own list, and each line
    /// says what came of it; the old category field carries the same key for an app that reads only that.</summary>
    [Fact]
    public async Task The_reader_gets_the_photos_and_munnis_own_list_and_the_app_gets_a_checked_receipt()
    {
        await using var factory = new ReceiptReadApiFactory();
        var client = ClientFor(factory, "shopper");

        var reply = await ReadAsync(client, Jpeg, "data:image/png;base64,iVBORw0KGgo=");
        Assert.Equal("ok", reply.GetProperty("state").GetString());
        var receipt = reply.GetProperty("receipt");
        Assert.Equal("Corner Shop", receipt.GetProperty("merchant").GetString());
        Assert.Equal("2026-11-12", receipt.GetProperty("date").GetString());
        Assert.Equal("EUR", receipt.GetProperty("currency").GetString());
        Assert.Equal(1000, receipt.GetProperty("totalCents").GetInt32());
        Assert.True(receipt.GetProperty("reconciled").GetBoolean());
        Assert.Equal(ReaderCatalog.Bundled.Version, receipt.GetProperty("catalog").GetString());
        var lines = receipt.GetProperty("lines").EnumerateArray().ToList();
        Assert.Equal(2, lines.Count);
        Assert.Equal(("cat", "groceryDairy", "groceryDairy"), (lines[0].GetProperty("result").GetString(), lines[0].GetProperty("key").GetString(), lines[0].GetProperty("categoryId").GetString()));
        Assert.Equal(("none", JsonValueKind.Null, JsonValueKind.Null), (lines[1].GetProperty("result").GetString(), lines[1].GetProperty("key").ValueKind, lines[1].GetProperty("categoryId").ValueKind));
        Assert.Equal(JsonValueKind.Null, lines[0].GetProperty("unit").ValueKind);
        Assert.Equal(JsonValueKind.Null, lines[0].GetProperty("offLines").ValueKind);
        Assert.False(lines[0].GetProperty("offReceipt").GetBoolean());

        Assert.Equal(2, factory.Reader.LastPhotos!.Count);
        Assert.Equal(["image/jpeg", "image/png"], factory.Reader.LastPhotos.Select(p => p.MediaType));
        Assert.Equal(ReaderCatalog.Bundled.Version, factory.Reader.LastCatalog!.Version);
        Assert.False(factory.Reader.LastCatalog.Has("household"));
        var health = await factory.CreateClient().GetFromJsonAsync<JsonElement>("/health");
        Assert.True(health.GetProperty("capabilities").GetProperty("receiptAi").GetBoolean());
    }

    private static readonly string[] NotPhotos = ["data:application/pdf;base64,JVBERi0=", "data:image/jpeg;base64,not base64!", "https://example.com/receipt.jpg"];

    [Fact]
    public async Task What_is_no_receipt_photo_is_refused_before_a_read_is_spent()
    {
        await using var factory = new ReceiptReadApiFactory();
        var client = ClientFor(factory, "shopper");
        async Task<HttpStatusCode> Post(object body) => (await client.PostAsJsonAsync("/receipts/read", body)).StatusCode;

        Assert.Equal(HttpStatusCode.Unauthorized, (await factory.CreateClient().PostAsJsonAsync("/receipts/read", new { images = new[] { Jpeg } })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, await Post(new { images = Array.Empty<string>() }));
        Assert.Equal(HttpStatusCode.BadRequest, await Post(new { images = Enumerable.Repeat(Jpeg, ReceiptReadEndpoints.MaxPhotos + 1) }));
        foreach (var notAPhoto in NotPhotos)
        {
            Assert.Equal(HttpStatusCode.BadRequest, await Post(new { images = new[] { notAPhoto } }));
        }
        Assert.Equal(0, factory.Reader.Reads);
    }

    private static string JpegOf(int size, byte mark)
    {
        var bytes = new byte[size];
        bytes[0] = 0xFF;
        bytes[1] = 0xD8;
        bytes[^1] = mark;
        return "data:image/jpeg;base64," + Convert.ToBase64String(bytes);
    }

    /// <summary>#722: a long receipt photographed in parts is one reading of all its parts, in the order taken.</summary>
    [Fact]
    public async Task The_parts_of_one_long_receipt_are_read_together_in_order_and_count_as_one_read()
    {
        await using var factory = new ReceiptReadApiFactory();
        var client = ClientFor(factory, "shopper");
        var parts = Enumerable.Range(1, ReceiptReadEndpoints.MaxPhotos).Select(part => JpegOf(16, (byte)part)).ToArray();

        Assert.Equal("ok", (await ReadAsync(client, parts)).GetProperty("state").GetString());
        Assert.Equal([1, 2, 3, 4, 5, 6], factory.Reader.LastPhotos!.Select(photo => (int)photo.Bytes[^1]));
        Assert.Equal(1, factory.Reader.Reads);

        // each part may be large; together they stay under what one request to the provider may carry
        var heavy = Enumerable.Range(1, 5).Select(part => JpegOf(4_300_000, (byte)part)).ToArray();
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/receipts/read", new { images = heavy, categories = Categories })).StatusCode);
        Assert.Equal(1, factory.Reader.Reads);

        Assert.Equal("Part 2 of 3 of the receipt:", ClaudeReceiptReader.PartLabel(1, 3));
    }

    [Fact]
    public async Task A_person_reads_as_many_receipts_a_day_as_the_operator_allows_twenty_unless_set()
    {
        await using var factory = new ReceiptReadApiFactory();
        var shopper = ClientFor(factory, "shopper");
        var admin = ClientFor(factory, "the-admin", "admin");

        var before = await admin.GetFromJsonAsync<JsonElement>("/admin/receipt-reading");
        Assert.True(before.GetProperty("enabled").GetBoolean());
        Assert.Equal("scripted", before.GetProperty("provider").GetString());
        Assert.Equal(20, before.GetProperty("dailyPerUser").GetInt32());
        Assert.Equal(1000, before.GetProperty("monthlyCap").GetInt32());
        Assert.Equal(HttpStatusCode.Forbidden, (await shopper.GetAsync("/admin/receipt-reading")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 0, monthlyCap = 5 })).StatusCode);

        Assert.Equal("scripted-default", before.GetProperty("defaultModel").GetString());
        Assert.Equal(JsonValueKind.Null, before.GetProperty("model").ValueKind);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 2, monthlyCap = 1000, model = "the cheap one please" })).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 2, monthlyCap = 1000, model = "claude-haiku-5-5" })).StatusCode);
        Assert.Equal("claude-haiku-5-5", (await admin.GetFromJsonAsync<JsonElement>("/admin/receipt-reading")).GetProperty("model").GetString());
        Assert.Equal("ok", (await ReadAsync(shopper, Jpeg)).GetProperty("state").GetString());
        Assert.Equal("claude-haiku-5-5", factory.Reader.LastModel);
        Assert.Equal("ok", (await ReadAsync(shopper, Jpeg)).GetProperty("state").GetString());
        var limited = await ReadAsync(shopper, Jpeg);
        Assert.Equal("limited", limited.GetProperty("state").GetString());
        Assert.Equal(new DateTimeOffset(2026, 11, 13, 0, 0, 0, TimeSpan.Zero), limited.GetProperty("until").GetDateTimeOffset());
        Assert.Equal("ok", (await ReadAsync(ClientFor(factory, "somebody-else"), Jpeg)).GetProperty("state").GetString());
        factory.Clock.Advance(TimeSpan.FromDays(1));
        Assert.Equal("ok", (await ReadAsync(shopper, Jpeg)).GetProperty("state").GetString());

        // no limit at all is an answer too — told apart from "never set"
        Assert.Equal(HttpStatusCode.OK, (await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = (int?)null, monthlyCap = (int?)null })).StatusCode);
        var open = await admin.GetFromJsonAsync<JsonElement>("/admin/receipt-reading");
        Assert.Equal(JsonValueKind.Null, open.GetProperty("dailyPerUser").ValueKind);
        Assert.Equal(JsonValueKind.Null, open.GetProperty("monthlyCap").ValueKind);
        Assert.Equal(4, open.GetProperty("readThisMonth").GetInt32());
    }

    [Fact]
    public async Task The_month_is_capped_for_the_whole_environment_and_the_count_is_kept_in_the_database()
    {
        await using var factory = new ReceiptReadApiFactory();
        var admin = ClientFor(factory, "the-admin", "admin");
        await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = (int?)null, monthlyCap = 2 });

        Assert.Equal("ok", (await ReadAsync(ClientFor(factory, "one"), Jpeg)).GetProperty("state").GetString());
        // a photo the reader makes no receipt of was still read: it is paid for and counts
        factory.Reader.Answer = () => new ReadReceipt(null, null, null, null, []);
        Assert.Equal("unreadable", (await ReadAsync(ClientFor(factory, "two"), Jpeg)).GetProperty("state").GetString());
        factory.Reader.Answer = () => null;
        var capped = await ReadAsync(ClientFor(factory, "three"), Jpeg);
        Assert.Equal("capped", capped.GetProperty("state").GetString());
        Assert.Equal(new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.Zero), capped.GetProperty("until").GetDateTimeOffset());
        Assert.Equal(2, factory.Reader.Reads);

        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            Assert.Equal("2", (await db.AppSettings.FindAsync(ReceiptReadEndpoints.MonthCountPrefix + "2026-11"))?.Value);
        }

        factory.Clock.Advance(TimeSpan.FromDays(20));
        Assert.Equal("unreadable", (await ReadAsync(ClientFor(factory, "three"), Jpeg)).GetProperty("state").GetString());
    }

    [Fact]
    public async Task A_reader_that_fails_is_not_available_and_costs_nobody_a_read()
    {
        await using var factory = new ReceiptReadApiFactory();
        var shopper = ClientFor(factory, "shopper");
        var admin = ClientFor(factory, "the-admin", "admin");
        await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 1, monthlyCap = 1000 });

        factory.Reader.Answer = () => throw new HttpRequestException("the provider is away");
        Assert.Equal("unavailable", (await ReadAsync(shopper, Jpeg)).GetProperty("state").GetString());
        // a provider that takes too long reports a cancelled call nobody asked for: the same answer, not an error
        factory.Reader.Answer = () => throw new TaskCanceledException("The request was canceled due to the configured HttpClient.Timeout of 60 seconds elapsing.");
        Assert.Equal("unavailable", (await ReadAsync(shopper, Jpeg)).GetProperty("state").GetString());
        Assert.Equal(0, (await admin.GetFromJsonAsync<JsonElement>("/admin/receipt-reading")).GetProperty("readThisMonth").GetInt32());
        factory.Reader.Answer = () => new ReadReceipt("Shop", null, null, 100, [new ReadLine("Thing", null, null, 100, "item", null)]);
        Assert.Equal("ok", (await ReadAsync(shopper, Jpeg)).GetProperty("state").GetString());
    }

    [Fact]
    public async Task Without_a_key_there_is_no_reader_and_the_portal_can_say_so()
    {
        await using var factory = new ReceiptReadApiFactory { Key = "" };
        Assert.Equal(HttpStatusCode.NotFound, (await ClientFor(factory, "shopper").PostAsJsonAsync("/receipts/read", new { images = new[] { Jpeg } })).StatusCode);
        var health = await factory.CreateClient().GetFromJsonAsync<JsonElement>("/health");
        Assert.False(health.GetProperty("capabilities").GetProperty("receiptAi").GetBoolean());
        var status = await ClientFor(factory, "the-admin", "admin").GetFromJsonAsync<JsonElement>("/admin/receipt-reading");
        Assert.False(status.GetProperty("enabled").GetBoolean());
        Assert.Equal(JsonValueKind.Null, status.GetProperty("provider").ValueKind);
    }

    private static ReaderCatalog Catalog => ReaderCatalog.Bundled;

    [Fact]
    public void Nothing_a_reader_says_is_taken_at_its_word()
    {
        var checkedReceipt = ReceiptReadCheck.Normalize(
            new ReadReceipt("  Buurtsuper \n Lindeboom ", "12-11-2026", "euro", 1500,
            [
                new ReadLine("  Kaas   jong  belegen ", 0.456m, null, 547, "item", "category", "groceryDairy", Unit: "kg"),
                new ReadLine("Korting", null, null, 100, "discount", "category", "groceryDairy"),
                new ReadLine("Statiegeld", 2, 25, 50, "deposit", "category", "made-up"),
                new ReadLine("Tas", null, null, 25, "bag", "category", "nowhere"),
                new ReadLine("", null, null, 999, "item", "category", "groceries"),
                new ReadLine("No amount", null, null, null, "item", "category", "groceries"),
            ]),
            Catalog)!;

        Assert.Equal("Buurtsuper Lindeboom", checkedReceipt.Merchant);
        // not a date, not a currency code: left out rather than guessed
        Assert.Null(checkedReceipt.Date);
        Assert.Null(checkedReceipt.Currency);
        Assert.Equal(4, checkedReceipt.Lines.Count);
        Assert.Equal(new ReceiptLine("Kaas jong belegen", 0.456m, "kg", 1200, 547, "item", "cat", "groceryDairy"), checkedReceipt.Lines[0]);
        // whatever was said of it, a discount is no purchase of its own and a deposit none at all
        Assert.Equal(new ReceiptLine("Korting", 1, null, 100, -100, "discount", "na", null), checkedReceipt.Lines[1]);
        Assert.Equal(new ReceiptLine("Statiegeld", 2, null, 25, 50, "deposit", "na", null), checkedReceipt.Lines[2]);
        // a kind the reader made up is an item; a key it made up is a failed answer, asked again — never "none fits"
        Assert.Equal(new ReceiptLine("Tas", 1, null, 25, 25, "item", "failed", null), checkedReceipt.Lines[3]);
        // 547 − 100 + 50 + 25 is not the printed 1500: said, never hidden
        Assert.False(checkedReceipt.Reconciled);
        Assert.Equal(1500, checkedReceipt.TotalCents);

        var summed = ReceiptReadCheck.Normalize(new ReadReceipt(null, "2026-11-12", "EUR", null, [new ReadLine("A", null, null, 300, "item")]), Catalog)!;
        Assert.Equal((300, true, "2026-11-12", "EUR"), (summed.TotalCents, summed.Reconciled, summed.Date, summed.Currency));
        // an answer that says nothing of the line is no answer either
        Assert.Equal("failed", summed.Lines[0].Result);
        Assert.Null(ReceiptReadCheck.Normalize(null, Catalog));
        Assert.Null(ReceiptReadCheck.Normalize(new ReadReceipt("Shop", null, null, 100, []), Catalog));
    }

    /// <summary>a weight or a volume says its unit; a count, and a quantity the reader did not give, say none.</summary>
    [Fact]
    public void A_quantity_keeps_its_unit_only_when_the_reader_gave_both()
    {
        var read = ReceiptReadCheck.Normalize(
            new ReadReceipt("Shop", null, null, null,
            [
                new ReadLine("Bananen", 0.85m, 199, 169, "item", "category", "groceryFruit", Unit: "kg"),
                new ReadLine("Melk", 2, 109, 218, "item", "category", "groceryDairy", Unit: "count"),
                new ReadLine("Kaas", null, null, 450, "item", "category", "groceryDairy", Unit: "kg"),
                new ReadLine("Olie", 1, 399, 399, "item", "category", "groceryCooking", Unit: "litres"),
            ]),
            Catalog)!;

        Assert.Equal(["kg", null, null, null], read.Lines.Select(line => line.Unit));
    }

    /// <summary>a discount names the products it belongs to by their places in the reply, after the server dropped
    /// the lines it could not use; a place that is gone, that is no product or that is the discount itself is not kept.</summary>
    [Fact]
    public void A_discount_names_its_products_by_their_places_in_the_reply()
    {
        var read = ReceiptReadCheck.Normalize(
            new ReadReceipt("Shop", null, null, null,
            [
                new ReadLine("", null, null, 99, "item", "category", "groceries"),
                new ReadLine("Koffie", 1, 1000, 1000, "item", "category", "groceryCoffee"),
                new ReadLine("Thee", 1, 500, 500, "item", "category", "groceryCoffee"),
                new ReadLine("Bonus koffie", null, null, 100, "discount", "not_applicable", null, new ReadRelation("lines", [1, 0, 1, 3, 4])),
                new ReadLine("Statiegeld", null, null, 15, "deposit", "not_applicable"),
                new ReadLine("10% members", null, null, 150, "discount", "not_applicable", null, new ReadRelation("receipt", null)),
                new ReadLine("Mystery off", null, null, 50, "discount", "not_applicable", null, new ReadRelation("lines", [3])),
                new ReadLine("Guess", null, null, 10, "discount", "not_applicable", null, new ReadRelation("unknown", [1])),
            ]),
            Catalog)!;

        Assert.Equal(7, read.Lines.Count);
        // the model's line 1 is the reply's line 0; its 0 was dropped, its 3 is the discount itself, its 4 a deposit
        Assert.Equal([0], read.Lines[2].OffLines!);
        Assert.False(read.Lines[2].OffReceipt);
        Assert.Equal((null, true), (read.Lines[4].OffLines, read.Lines[4].OffReceipt));
        // naming no product of the receipt, or not knowing, is the same: not known
        Assert.Equal((null, false), (read.Lines[5].OffLines, read.Lines[5].OffReceipt));
        Assert.Equal((null, false), (read.Lines[6].OffLines, read.Lines[6].OffReceipt));
        Assert.All(read.Lines.Where(line => line.Kind == "discount"), line => Assert.Equal("na", line.Result));
    }

    /// <summary>#726: the time and the receipt's own number tell two equal purchases apart; what is neither is left out.</summary>
    [Fact]
    public void The_time_and_the_receipt_number_are_kept_only_when_they_are_one()
    {
        ReadLine[] lines = [new("Melk", 1, 129, 129, "item", "category", "groceryDairy")];
        var read = ReceiptReadCheck.Normalize(new ReadReceipt("Shop", "2026-11-12", "EUR", 129, lines, "14:32:10", " 0042 / 1187 "), Catalog)!;
        Assert.Equal(("14:32", "0042/1187"), (read.Time, read.Number));
        var vague = ReceiptReadCheck.Normalize(new ReadReceipt("Shop", null, null, 129, lines, "afternoon", "no number"), Catalog)!;
        Assert.Null(vague.Time);
        Assert.Null(vague.Number);

        var parsed = ClaudeReceiptReader.Parse("""{"merchant":"Shop","date":"2026-11-12","time":"09:05","receipt_number":"T-7781","currency":"EUR","total_cents":129,"lines":[]}""")!;
        Assert.Equal(("09:05", "T-7781"), (parsed.Time, parsed.Number));
    }

    /// <summary>#710: a restaurant's service charge is a fee and a category of its own; no other line that is not a product is one.</summary>
    [Fact]
    public void A_fee_may_name_a_category_and_a_discount_or_a_deposit_may_not()
    {
        var bill = ReceiptReadCheck.Normalize(
            new ReadReceipt("Bistro", "2026-11-12", "GBP", 4950,
            [
                new ReadLine("Set menu", 2, 2200, 4400, "item", "category", "restaurants"),
                new ReadLine("Service charge 12.5%", null, null, 550, "fee", "category", "tips"),
            ]),
            Catalog)!;

        Assert.Equal(new ReceiptLine("Service charge 12.5%", 1, null, 550, 550, "fee", "cat", "tips"), bill.Lines[1]);
        Assert.True(bill.Reconciled);

        var others = ReceiptReadCheck.Normalize(
            new ReadReceipt("Shop", null, null, null,
            [
                new ReadLine("Bag", null, null, 25, "fee", "category", "nowhere"),
                new ReadLine("Deposit", null, null, 15, "deposit", "category", "tips"),
                new ReadLine("Discount", null, null, 10, "discount", "category", "tips"),
            ]),
            Catalog)!;
        Assert.All(others.Lines, line => Assert.Null(line.CategoryId));
        Assert.Equal(["failed", "na", "na"], others.Lines.Select(line => line.Result));
    }

    /// <summary>kruimelvlaai and kikkererwten — the list the reader gets names Snacks and Vegetables under Groceries
    /// with what they cover; what it answers from that list is kept as said (whether it chooses well is the live run's).</summary>
    [Fact]
    public void A_snack_and_a_legume_are_on_the_list_and_kept_as_answered()
    {
        var shared = ClaudeReceiptReader.SystemBlocks(Catalog, "task")[0].Text;
        Assert.Contains("- grocerySnacks — Groceries › Snacks: biscuits, cookies, cakes, tarts and pies", shared);
        Assert.Contains("- groceryVegetables — Groceries › Vegetables: fresh, frozen or tinned vegetables, potatoes, fresh herbs, beans, chickpeas and lentils", shared);

        var read = ReceiptReadCheck.Normalize(
            new ReadReceipt("Shop", null, null, null,
            [
                new ReadLine("KRUIMELVLAAI", 1, 1299, 1299, "item", "category", "grocerySnacks"),
                new ReadLine("KIKKERERWTEN", 2, 89, 178, "item", "category", "groceryVegetables"),
            ]),
            Catalog)!;
        Assert.Equal(["grocerySnacks", "groceryVegetables"], read.Lines.Select(line => line.Key));
        Assert.All(read.Lines, line => Assert.Equal("cat", line.Result));
    }

    private static ReceiptReadResult Read(params ReadLine[] lines) => Read(Catalog, lines);

    private static ReceiptReadResult Read(ReaderCatalog catalog, params ReadLine[] lines) =>
        ReceiptReadCheck.Normalize(new ReadReceipt("Shop", "2026-11-12", "EUR", null, lines), catalog)!;

    private static ReadLine Product(string name, int cents, string key) => new(name, 1, cents, cents, "item", "category", key);

    /// <summary>A bag the reader flagged, answered as the home goods it also is.</summary>
    private static ReadLine Bag(int cents, decimal? quantity = null, int? unitCents = null, string kind = "item") =>
        new("Draagtas", quantity, unitCents, cents, kind, "category", "homeGoods", Bag: true);

    private static string[] Keys(ReceiptReadResult read) => [.. read.Lines.Select(line => line.Key ?? "-")];

    /// <summary>A bag to carry the purchase home in, under 2.00 a bag, is part of what the purchase is mostly about:
    /// the Other of the main most of the receipt's money is in.</summary>
    [Fact]
    public void A_cheap_carrier_bag_goes_with_the_main_most_of_the_money_is_in()
    {
        // a toy shop's bag
        Assert.Equal(["hobby", "entertainmentOther"], Keys(Read(Product("Bouwset kasteel", 4999, "hobby"), Bag(25))));
        // a supermarket's: the groceries outweigh the cable bought beside them
        Assert.Equal(
            ["groceryDairy", "groceryBread", "electronics", "groceries"],
            Keys(Read(Product("Kaas jong", 549, "groceryDairy"), Product("Volkoren brood", 249, "groceryBread"), Product("Oplaadkabel", 399, "electronics"), Bag(15))));
        // two bags on one line, 1.50 each
        Assert.Equal("entertainmentOther", Read(Product("Bouwset kasteel", 4999, "hobby"), Bag(300, quantity: 2)).Lines[1].Key);
        // a tie goes to the main whose first line is printed first
        Assert.Equal("entertainmentOther", Read(Product("Puzzel", 1000, "hobby"), Product("Sokken", 1000, "clothing"), Bag(25)).Lines[2].Key);
        Assert.Equal("shoppingOther", Read(Product("Sokken", 1000, "clothing"), Product("Puzzel", 1000, "hobby"), Bag(25)).Lines[2].Key);
        // the same line without the reader's word is read as before
        var plain = Read(Product("Bouwset kasteel", 4999, "hobby"), new ReadLine("Draagtas", 1, 25, 25, "item", "category", "homeGoods"));
        Assert.Equal(new ReceiptLine("Draagtas", 1, null, 25, 25, "item", "cat", "homeGoods"), plain.Lines[1]);
    }

    /// <summary>From 2.00 a bag a bag is a product of its own; a bag with nothing categorised beside it, one whose main
    /// has no Other, and a line that is no product keep what the reader said.</summary>
    [Fact]
    public void A_dear_or_lonely_carrier_bag_keeps_the_readers_answer()
    {
        var toy = Product("Bouwset kasteel", 4999, "hobby");
        Assert.Equal(["hobby", "homeGoods", "homeGoods"], Keys(Read(toy, Bag(200), Bag(250))));
        // the printed price of one bag decides, else the line by its whole count of bags
        Assert.Equal("homeGoods", Read(toy, Bag(400, quantity: 2, unitCents: 200)).Lines[1].Key);
        Assert.Equal("homeGoods", Read(toy, Bag(300, quantity: 1.5m)).Lines[1].Key);
        Assert.Equal(["homeGoods"], Keys(Read(Bag(25))));
        Assert.Equal("homeGoods", Read(new ReadLine("Postzegels", 1, 1100, 1100, "item", "no_matching_category", null), Bag(25)).Lines[1].Key);
        var noOther = ReaderCatalog.Build("""{"categories":[{"id":"entertainmentOther","deleted":true}]}""");
        Assert.Equal("homeGoods", Read(noOther, toy, Bag(25)).Lines[1].Key);
        Assert.Equal("homeGoods", Read(toy, Bag(25, kind: "fee")).Lines[1].Key);
    }

    /// <summary>The app gets the bag's final category and nothing that says it was a bag.</summary>
    [Fact]
    public async Task A_read_carrier_bag_reaches_the_app_as_its_final_category_only()
    {
        await using var factory = new ReceiptReadApiFactory();
        factory.Reader.Answer = () => new ReadReceipt("Speelgoedwinkel De Draaitol", "2026-11-12", "EUR", 5024, [Product("Bouwset kasteel", 4999, "hobby"), Bag(25)]);

        var line = (await ReadAsync(ClientFor(factory, "shopper"), Jpeg)).GetProperty("receipt").GetProperty("lines")[1];

        Assert.Equal(("cat", "entertainmentOther"), (line.GetProperty("result").GetString(), line.GetProperty("key").GetString()));
        Assert.DoesNotContain(line.EnumerateObject(), property => property.Name.Contains("bag", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>#648: a shop's own receipts carry no categories; their line names are categorised without any photo.</summary>
    [Fact]
    public async Task Line_names_are_categorised_in_the_order_asked_and_only_with_categories_the_app_knows()
    {
        await using var factory = new ReceiptReadApiFactory();
        var client = ClientFor(factory, "shopper");

        var response = await client.PostAsJsonAsync("/receipts/categorise", new { merchant = "  Corner Shop ", names = ThreeLines, categories = Categories });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var reply = await response.Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal("ok", reply.GetProperty("state").GetString());
        // an id the app did not offer counts for nothing: no category, and named as no answer — unlike a null, which is none fits
        Assert.Equal(["groceries", null, null], reply.GetProperty("categories").EnumerateArray().Select(id => id.GetString()).ToList());
        Assert.Equal([1], reply.GetProperty("unanswered").EnumerateArray().Select(index => index.GetInt32()).ToList());
        Assert.Equal("Corner Shop", factory.Reader.LastMerchant);
        Assert.Equal(["Melk", "Mystery", "Zegels"], factory.Reader.LastNames);
        Assert.Equal(["groceries", "household"], factory.Reader.LastCategories!.Select(c => c.Id));

        // an answer for another number of lines than was asked is no answer; the provider was still paid
        factory.Reader.Categorised = _ => ["groceries"];
        var tooShort = await (await client.PostAsJsonAsync("/receipts/categorise", new { names = MilkAndBread, categories = Categories })).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("unavailable", tooShort.GetProperty("state").GetString());
        Assert.Equal(2, factory.Reader.Reads);
    }

    /// <summary>#724: a main as a whole is an entry of the list beside its subcategories; an id made up from the group is none.</summary>
    [Fact]
    public async Task A_main_offered_as_a_whole_comes_back_and_an_id_made_up_from_its_group_does_not()
    {
        await using var factory = new ReceiptReadApiFactory();
        var client = ClientFor(factory, "shopper");
        factory.Reader.Categorised = _ => ["groceryMeat", "groceries", "groceryPantry"];

        var reply = await (await client.PostAsJsonAsync("/receipts/categorise", new { names = MadeUpLines, categories = GroupedCategories })).Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal("ok", reply.GetProperty("state").GetString());
        Assert.Equal(["groceryMeat", "groceries", null], reply.GetProperty("categories").EnumerateArray().Select(id => id.GetString()).ToList());
        Assert.Equal([2], reply.GetProperty("unanswered").EnumerateArray().Select(index => index.GetInt32()).ToList());
        Assert.Equal(["groceries", "groceryMeat"], factory.Reader.LastCategories!.Select(c => c.Id));
    }

    [Fact]
    public async Task Categorising_spends_from_the_same_reads_and_refuses_what_it_cannot_ask()
    {
        await using var factory = new ReceiptReadApiFactory();
        var client = ClientFor(factory, "shopper");
        async Task<HttpStatusCode> Post(object body) => (await client.PostAsJsonAsync("/receipts/categorise", body)).StatusCode;

        Assert.Equal(HttpStatusCode.Unauthorized, (await factory.CreateClient().PostAsJsonAsync("/receipts/categorise", new { names = Milk, categories = Categories })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, await Post(new { names = Array.Empty<string>(), categories = Categories }));
        Assert.Equal(HttpStatusCode.BadRequest, await Post(new { names = OneBlank, categories = Categories }));
        Assert.Equal(HttpStatusCode.BadRequest, await Post(new { names = Enumerable.Repeat("Melk", ReceiptReadCheck.MaxLines + 1), categories = Categories }));
        Assert.Equal(HttpStatusCode.BadRequest, await Post(new { names = new[] { new string('x', ReceiptReadCheck.MaxNameLength + 1) }, categories = Categories }));
        Assert.Equal(HttpStatusCode.BadRequest, await Post(new { names = Milk, categories = Array.Empty<object>() }));
        Assert.Equal(0, factory.Reader.Reads);

        // a failing provider costs nobody a read
        factory.Reader.Categorised = _ => throw new HttpRequestException("away");
        var failed = await (await client.PostAsJsonAsync("/receipts/categorise", new { names = Milk, categories = Categories })).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("unavailable", failed.GetProperty("state").GetString());

        // the day's reads are one purse: twenty calls, photos or names alike
        factory.Reader.Categorised = names => names.Select(_ => (string?)null).ToList();
        for (var call = 0; call < ReceiptReadEndpoints.DefaultDailyPerUser; call++)
        {
            Assert.Equal(HttpStatusCode.OK, await Post(new { names = Milk, categories = Categories }));
        }
        var over = await (await client.PostAsJsonAsync("/receipts/categorise", new { names = Milk, categories = Categories })).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("limited", over.GetProperty("state").GetString());
        Assert.Equal("limited", (await ReadAsync(client, Jpeg)).GetProperty("state").GetString());
    }

    [Fact]
    public void The_model_gets_the_lines_numbered_and_its_answer_is_laid_out_by_those_numbers()
    {
        Assert.Equal("Shop: Corner Shop\nLines (number — name):\n0 — Melk\n1 — Brood\n", ClaudeReceiptReader.LineList("Corner Shop", ["Melk", "Brood"]));
        Assert.StartsWith("Shop: unknown\n", ClaudeReceiptReader.LineList(null, ["Melk"]));

        // a line it skipped has no answer — unlike null, its "none fits" — and a number it invented is ignored
        var laidOut = ClaudeReceiptReader.ParseCategories(
            """{"lines":[{"index":2,"category_id":"household"},{"index":0,"category_id":"groceries"},{"index":7,"category_id":"groceries"}]}""", 3);
        Assert.Equal(["groceries", "", "household"], laidOut);
        var checkedAnswer = ReceiptReadCheck.Categories(laidOut, 3, [new("groceries", "Groceries"), new("household", "Household")])!;
        Assert.Equal(["groceries", null, "household"], checkedAnswer.Ids);
        Assert.Equal([1], checkedAnswer.Unanswered);
        Assert.Null(ClaudeReceiptReader.ParseCategories("no json", 3));
        Assert.Null(ClaudeReceiptReader.ParseCategories("{}", 3));
    }

    [Fact]
    public void The_model_reads_the_categories_as_a_list_and_its_answer_only_as_the_agreed_json()
    {
        Assert.Equal("Categories (id — name):\n- groceries — Groceries\n", ClaudeReceiptReader.CategoryList([new("groceries", "Groceries")]));
        Assert.Contains("no category list", ClaudeReceiptReader.CategoryList([]));

        var read = ClaudeReceiptReader.Parse(
            """{"merchant":"Shop","date":"2026-11-12","currency":"EUR","total_cents":229,"lines":[{"name":"Bananen","quantity":0.85,"quantity_unit":"kg","unit_cents":199,"total_cents":169,"kind":"item","result":"category","category":"groceryFruit","discount_of":null},{"name":"Bonus","quantity":null,"quantity_unit":null,"unit_cents":null,"total_cents":20,"kind":"discount","result":"not_applicable","category":null,"discount_of":{"scope":"lines","lines":[0]}}]}""")!;
        Assert.Equal("Shop", read.Merchant);
        Assert.Equal(new ReadLine("Bananen", 0.85m, 199, 169, "item", "category", "groceryFruit", null, "kg"), read.Lines![0]);
        Assert.Equal(("lines", 0), (read.Lines[1].DiscountOf!.Scope, Assert.Single(read.Lines[1].DiscountOf!.Lines!)));
        Assert.Null(ClaudeReceiptReader.Parse("I could not read this receipt."));
        Assert.Null(ClaudeReceiptReader.Parse(""));

        var answered = ClaudeReceiptReader.ParseLines("""{"lines":[{"line":3,"result":"category","category":"electronics","discount_of":null}]}""")!;
        Assert.Equal(new LineAnswer(3, "category", "electronics", null), Assert.Single(answered));
        Assert.Null(ClaudeReceiptReader.ParseLines("{}"));
        Assert.Null(ClaudeReceiptReader.ParseLines("not json"));
    }

    private sealed class CapturingLogger : ILogger<ClaudeReceiptReader>
    {
        public List<string> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception));
    }

    /// <summary>Stands in for the provider: keeps every request as sent and answers with the given text, as the given
    /// model; away, it answers nothing at all.</summary>
    private sealed class RecordingProvider(string answer, string stop = "end_turn", string model = "claude-opus-5-5", bool away = false) : HttpMessageHandler
    {
        public List<JsonElement> Bodies { get; } = [];

        public List<string> Betas { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (away) throw new HttpRequestException("the provider is away");
            Bodies.Add(JsonDocument.Parse(await request.Content!.ReadAsStringAsync(cancellationToken)).RootElement.Clone());
            if (request.Headers.TryGetValues("anthropic-beta", out var betas)) Betas.AddRange(betas);
            var reply = new
            {
                id = "msg_test",
                type = "message",
                role = "assistant",
                model,
                content = new[] { new { type = "text", text = answer } },
                stop_reason = stop,
                stop_sequence = (string?)null,
                usage = new { input_tokens = 812, output_tokens = 64, cache_read_input_tokens = 2048, cache_creation_input_tokens = 256 },
            };
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(reply) };
        }
    }

    private static (ClaudeReceiptReader Reader, RecordingProvider Provider, CapturingLogger Log) Reader(
        string answer, string stop = "end_turn", ReaderUsage? usage = null, string model = "claude-opus-5-5", bool away = false)
    {
        var provider = new RecordingProvider(answer, stop, model, away);
        var log = new CapturingLogger();
        var client = new Anthropic.AnthropicClient { ApiKey = "test-key", HttpClient = new HttpClient(provider), BaseUrl = "https://reader.test", MaxRetries = 0 };
        return (new ClaudeReceiptReader(client, log, usage ?? new ReaderUsage()), provider, log);
    }

    private const string EmptyRead = """{"merchant":"Shop","date":null,"time":null,"receipt_number":null,"currency":null,"total_cents":129,"lines":[]}""";

    /// <summary>The operator's view of what the reader used since the API started, so the live check can see whether
    /// the cached part of the prompt is read back: per route and per model that answered, a failed call adds nothing.</summary>
    [Fact]
    public async Task What_the_reader_used_adds_up_per_route_and_per_model_that_answered()
    {
        var usage = new ReaderUsage();
        var (opus, _, _) = Reader(EmptyRead, usage: usage);
        var (fallback, _, _) = Reader("""{"lines":[]}""", usage: usage, model: "claude-opus-4-8");
        var (away, _, _) = Reader(EmptyRead, usage: usage, away: true);
        ReceiptPhoto[] photo = [new([1], "image/jpeg")];

        await opus.ReadAsync(photo, Catalog, null, CancellationToken.None);
        await opus.ReadAsync(photo, Catalog, null, CancellationToken.None);
        await opus.AnswerLinesAsync(Basket, AskedLines, Catalog, null, CancellationToken.None);
        await fallback.AnswerLinesAsync(Basket, AskedLines, Catalog, null, CancellationToken.None);
        await Assert.ThrowsAnyAsync<Exception>(() => away.ReadAsync(photo, Catalog, null, CancellationToken.None));

        Assert.Equal(
            [
                new ReaderUse("lines", "claude-opus-4-8", 1, 812, 2048, 256, 64),
                new ReaderUse("lines", "claude-opus-5-5", 1, 812, 2048, 256, 64),
                new ReaderUse("read", "claude-opus-5-5", 2, 1624, 4096, 512, 128),
            ],
            usage.Rows());
    }

    [Fact]
    public async Task The_reading_page_lists_what_the_reader_used()
    {
        await using var factory = new ReceiptReadApiFactory();
        var admin = ClientFor(factory, "the-admin", "admin");
        Assert.Equal(0, (await admin.GetFromJsonAsync<JsonElement>("/admin/receipt-reading")).GetProperty("usage").GetArrayLength());

        factory.Services.GetRequiredService<ReaderUsage>().Add("lines", "claude-opus-5-5", 812, 2048, 256, 64);
        var row = Assert.Single((await admin.GetFromJsonAsync<JsonElement>("/admin/receipt-reading")).GetProperty("usage").EnumerateArray());

        Assert.Equal(
            ("lines", "claude-opus-5-5", 1L, 812L, 2048L, 256L, 64L),
            (row.GetProperty("route").GetString(), row.GetProperty("model").GetString(), row.GetProperty("requests").GetInt64(), row.GetProperty("inputTokens").GetInt64(),
                row.GetProperty("cacheReadTokens").GetInt64(), row.GetProperty("cacheWriteTokens").GetInt64(), row.GetProperty("outputTokens").GetInt64()));
    }

    private static readonly ReceiptContext Basket = new(
        "Buurtsuper Lindeboom", "2026-11-03", "14:05", "EUR", 2321, true,
        [
            new(0, "item", "KRUIMELVLAAI", 1, null, 1299, 1299, null),
            new(1, "discount", "BONUS VLAAI", null, null, null, -100, null),
            new(2, "item", "KIKKERERWTEN 400G", 2, null, 89, 178, null),
            new(3, "deposit", "STATIEGELD", null, null, null, 15, null),
            new(4, "item", "BANANEN", 0.85m, "kg", 199, 169, -20),
            new(5, "item", "USB-C KABEL 1M", 1, null, 999, 999, null),
        ],
        [new(2, "groceryVegetables")]);

    private static readonly int[] AskedLines = [0, 1, 3, 4, 5];

    /// <summary>the rules and the whole list come first and are the same bytes for every receipt, each block a cache
    /// breakpoint of its own; the photos come after them. The answer is held to the list by its schema.</summary>
    [Fact]
    public async Task A_read_sends_the_cached_list_first_and_the_photos_after_it()
    {
        var (reader, provider, log) = Reader("""{"merchant":"Shop","date":null,"time":null,"receipt_number":null,"currency":null,"total_cents":129,"lines":[]}""");

        var read = await reader.ReadAsync([new ReceiptPhoto([1, 2, 3], "image/jpeg"), new ReceiptPhoto([4, 5], "image/png")], Catalog, null, CancellationToken.None);

        Assert.Equal("Shop", read!.Merchant);
        var body = Assert.Single(provider.Bodies);
        Assert.Equal(ClaudeReceiptReader.Model, body.GetProperty("model").GetString());
        var system = body.GetProperty("system").EnumerateArray().ToList();
        Assert.Equal(2, system.Count);
        Assert.All(system, block => Assert.Equal("ephemeral", block.GetProperty("cache_control").GetProperty("type").GetString()));
        Assert.Contains(Catalog.PromptText, system[0].GetProperty("text").GetString());
        Assert.Contains("read the photos of ONE shop receipt", system[1].GetProperty("text").GetString());
        // no automatic breakpoint: it would sit after the photos and write a cache nobody reads
        Assert.False(body.TryGetProperty("cache_control", out _));
        Assert.False(body.TryGetProperty("thinking", out _));
        Assert.Equal("low", body.GetProperty("output_config").GetProperty("effort").GetString());

        var content = Assert.Single(body.GetProperty("messages").EnumerateArray()).GetProperty("content").EnumerateArray().ToList();
        Assert.Equal(["text", "image", "text", "image"], content.Select(block => block.GetProperty("type").GetString()));
        Assert.Equal("Part 1 of 2 of the receipt:", content[0].GetProperty("text").GetString());

        var line = body.GetProperty("output_config").GetProperty("format").GetProperty("schema").GetProperty("properties").GetProperty("lines").GetProperty("items");
        var keys = line.GetProperty("properties").GetProperty("category").GetProperty("anyOf")[0].GetProperty("enum").EnumerateArray().Select(key => key.GetString()!).ToList();
        Assert.Equal(Catalog.Keys, keys);
        Assert.Contains("quantity_unit", line.GetProperty("required").EnumerateArray().Select(name => name.GetString()));
        Assert.Contains("server-side-fallback-2026-07-01", string.Join(',', provider.Betas));

        var usage = Assert.Single(log.Lines);
        Assert.Contains("input 812", usage);
        Assert.Contains("cache read 2048", usage);
        Assert.Contains("output 64", usage);
    }

    /// <summary>a receipt munni holds is shown whole — the merchant, every line, what was answered before — and only
    /// the asked lines are to be answered; the shared prefix is the same bytes as a read's.</summary>
    [Fact]
    public async Task A_stored_receipt_is_sent_whole_after_the_same_cached_list()
    {
        var (reader, provider, log) = Reader("""{"lines":[{"line":5,"result":"category","category":"electronics","discount_of":null}]}""");

        var answer = await reader.AnswerLinesAsync(Basket, AskedLines, Catalog, "claude-haiku-5-5", CancellationToken.None);

        Assert.Equal(new LineAnswer(5, "category", "electronics", null), Assert.Single(answer!.Lines));
        // the model that answered, as the provider names it, not the one asked for
        Assert.Equal("claude-opus-5-5", answer.Model);
        var body = Assert.Single(provider.Bodies);
        Assert.Equal("claude-haiku-5-5", body.GetProperty("model").GetString());
        // a model without the provider's fallback is asked without it
        Assert.DoesNotContain("server-side-fallback", string.Join(',', provider.Betas));
        var system = body.GetProperty("system").EnumerateArray().ToList();
        Assert.Equal(ClaudeReceiptReader.SystemBlocks(Catalog, "task")[0].Text, system[0].GetProperty("text").GetString());
        Assert.All(system, block => Assert.Equal("ephemeral", block.GetProperty("cache_control").GetProperty("type").GetString()));
        var text = Assert.Single(Assert.Single(body.GetProperty("messages").EnumerateArray()).GetProperty("content").EnumerateArray()).GetProperty("text").GetString();
        Assert.Equal(ClaudeReceiptReader.ReceiptText(Basket, AskedLines), text);
        // what a receipt holds stays out of the log
        var usage = Assert.Single(log.Lines);
        Assert.DoesNotContain("KRUIMELVLAAI", usage);
        Assert.DoesNotContain("Lindeboom", usage);

        var schema = body.GetProperty("output_config").GetProperty("format").GetProperty("schema");
        Assert.Equal(["line", "result", "category", "discount_of", "carrier_bag"], schema.GetProperty("properties").GetProperty("lines").GetProperty("items").GetProperty("required").EnumerateArray().Select(name => name.GetString()));
    }

    /// <summary>Both answers say of every line whether it is a bag to carry the purchase in, as a boolean the schema
    /// requires; what follows from it is munni's own rule, so the prompt asks for nothing more.</summary>
    [Fact]
    public async Task The_reader_says_of_every_line_whether_it_is_a_carrier_bag()
    {
        var (reader, provider, _) = Reader("""{"merchant":"Shop","date":null,"time":null,"receipt_number":null,"currency":null,"total_cents":25,"lines":[{"name":"Draagtas","quantity":1,"quantity_unit":"count","unit_cents":25,"total_cents":25,"kind":"item","result":"category","category":"homeGoods","discount_of":null,"carrier_bag":true}]}""");
        var read = await reader.ReadAsync([new ReceiptPhoto([1], "image/jpeg")], Catalog, null, CancellationToken.None);
        await reader.AnswerLinesAsync(Basket, AskedLines, Catalog, null, CancellationToken.None);

        Assert.True(Assert.Single(read!.Lines!).Bag);
        foreach (var body in provider.Bodies)
        {
            var line = body.GetProperty("output_config").GetProperty("format").GetProperty("schema").GetProperty("properties").GetProperty("lines").GetProperty("items");
            Assert.Equal("boolean", line.GetProperty("properties").GetProperty("carrier_bag").GetProperty("type").GetString());
            Assert.Contains("carrier_bag", line.GetProperty("required").EnumerateArray().Select(name => name.GetString()));
            var rules = body.GetProperty("system")[0].GetProperty("text").GetString()!;
            Assert.Contains("carrier_bag is true only for a bag sold to carry this purchase in", rules);
            Assert.Contains("never a fee, a deposit or an adjustment", rules);
        }
        Assert.DoesNotContain("for a bag", provider.Bodies[0].GetProperty("system")[1].GetProperty("text").GetString());

        Assert.True(Assert.Single(ClaudeReceiptReader.ParseLines("""{"lines":[{"line":2,"result":"category","category":"homeGoods","discount_of":null,"carrier_bag":true}]}""")!).Bag);
        Assert.False(Assert.Single(ClaudeReceiptReader.ParseLines("""{"lines":[{"line":2,"result":"category","category":"homeGoods","discount_of":null}]}""")!).Bag);
    }

    [Fact]
    public void The_receipt_text_names_the_shop_every_line_and_the_lines_to_answer()
    {
        Assert.Equal(
            """
            Merchant: Buurtsuper Lindeboom
            Date: 2026-11-03 14:05   Currency: EUR   Total paid: 23.21   Lines add up: yes
            Lines (line | kind | name | quantity | unit price | line total | discount on the line):
            0 | item | KRUIMELVLAAI | 1 | 12.99 | 12.99 |
            1 | discount | BONUS VLAAI |  |  | -1.00 |
            2 | item | KIKKERERWTEN 400G | 2 | 0.89 | 1.78 |
            3 | deposit | STATIEGELD |  |  | 0.15 |
            4 | item | BANANEN | 0.85 kg | 1.99 | 1.69 | -0.20
            5 | item | USB-C KABEL 1M | 1 | 9.99 | 9.99 |
            Already answered (context, do not answer): 2 → groceryVegetables
            Answer for lines: 0, 1, 3, 4, 5

            """.ReplaceLineEndings("\n"),
            ClaudeReceiptReader.ReceiptText(Basket, AskedLines));
    }

    /// <summary>a refusal or an answer cut off is no answer at all — every asked line then failed.</summary>
    [Fact]
    public async Task A_declined_or_cut_off_answer_is_no_answer()
    {
        var (refused, _, _) = Reader("{}", "refusal");
        Assert.Null(await refused.AnswerLinesAsync(Basket, AskedLines, Catalog, null, CancellationToken.None));
        var (cut, _, _) = Reader("""{"lines":[{"line":0""", "max_tokens");
        Assert.Null(await cut.ReadAsync([new ReceiptPhoto([1], "image/jpeg")], Catalog, null, CancellationToken.None));
        var (garbled, _, _) = Reader("not json");
        Assert.Null(await garbled.AnswerLinesAsync(Basket, AskedLines, Catalog, null, CancellationToken.None));
    }
}
