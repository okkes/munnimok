using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Data;
using Munni.Api.Shopping;

namespace Munni.Api.Tests;

internal sealed class ScriptedReceiptReader : IReceiptReader
{
    public int Reads;
    public IReadOnlyList<ReceiptPhoto>? LastPhotos;
    public ReaderCatalog? LastCatalog;
    public Func<ReadReceipt?> Answer = () => new ReadReceipt("Corner Shop", "2026-11-12", "eur", 1000,
        [new ReadLine("Melk", 1, 129, 129, "item", "category", "groceryDairy"), new ReadLine("Brood", 1, 871, 871, "item", "no_matching_category")]);

    public string? LastModel;

    public ReceiptContext? LastReceipt;
    public IReadOnlyList<int>? LastAsked;
    /// <summary>By default every asked line is a product of the catch-all of groceries.</summary>
    public Func<ReceiptContext, IReadOnlyList<int>, IReadOnlyList<LineAnswer>?> Lines = (_, asked) =>
        asked.Select(line => new LineAnswer(line, "category", "groceries", null)).ToList();

    public string Provider => "scripted";

    public string DefaultModel => "scripted-default";

    public async Task<ReadReceipt?> ReadAsync(IReadOnlyList<ReceiptPhoto> photos, ReaderCatalog catalog, string? model, CancellationToken ct)
    {
        Reads++;
        LastModel = model;
        LastPhotos = photos;
        LastCatalog = catalog;
        await AtWork(ct);
        return Answer();
    }

    /// <summary>The model the answers name as theirs.</summary>
    public string AnsweredBy = "scripted-model";

    /// <summary>Held open by a test that cuts the line while the reader is at work.</summary>
    public Func<CancellationToken, Task> AtWork = _ => Task.CompletedTask;

    public async Task<ReaderLines?> AnswerLinesAsync(ReceiptContext receipt, IReadOnlyList<int> asked, ReaderCatalog catalog, string? model, CancellationToken ct)
    {
        Reads++;
        LastModel = model;
        LastReceipt = receipt;
        LastAsked = asked;
        LastCatalog = catalog;
        await AtWork(ct);
        return Lines(receipt, asked) is { } said ? new ReaderLines(said, AnsweredBy) : null;
    }
}

public class ReceiptReadApiFactory : MunniApiFactory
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
    private static readonly object[] Categories = [new { id = "groceries", name = "Groceries" }, new { id = "household", name = "Household" }];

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
    /// says what came of it.</summary>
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
        Assert.Equal(("cat", "groceryDairy"), (lines[0].GetProperty("result").GetString(), lines[0].GetProperty("key").GetString()));
        Assert.Equal(("none", JsonValueKind.Null), (lines[1].GetProperty("result").GetString(), lines[1].GetProperty("key").ValueKind));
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

    private static readonly string[] OneJpeg = [Jpeg];
    private static readonly string[] OtherJpeg = ["data:image/jpeg;base64,/9j/4AAR"];

    private static Task<HttpResponseMessage> PostReadAsync(HttpClient client, string readId, string[]? images = null, CancellationToken ct = default) =>
        client.PostAsJsonAsync("/receipts/read", new { images = images ?? OneJpeg, readId }, ct);

    private static async Task<string> ReadOnceAsync(HttpClient client, string readId, CancellationToken ct = default)
    {
        var response = await PostReadAsync(client, readId, ct: ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadAsStringAsync(ct);
    }

    private static string? StateOf(string reply) => JsonDocument.Parse(reply).RootElement.GetProperty("state").GetString();

    private static async Task<string?> MonthCountAsync(ReceiptReadApiFactory factory)
    {
        using var scope = factory.Services.CreateScope();
        return (await scope.ServiceProvider.GetRequiredService<AppDbContext>().AppSettings.FindAsync(ReceiptReadEndpoints.MonthCountPrefix + "2026-11"))?.Value;
    }

    /// <summary>A device whose answer was lost sends the picture again under the read's id: the first answer comes
    /// back, whatever the reader would say now, and neither the day nor the month pays twice.</summary>
    [Fact]
    public async Task A_photo_read_that_arrives_twice_is_read_once_and_answered_the_same()
    {
        await using var factory = new ReceiptReadApiFactory();
        await ClientFor(factory, "the-admin", "admin").PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 2, monthlyCap = 1000 });
        var shopper = ClientFor(factory, "shopper");

        var first = await ReadOnceAsync(shopper, "photo-1");
        factory.Reader.Answer = () => new ReadReceipt("Another Shop", null, null, 100, [new ReadLine("Thing", null, null, 100, "item", null)]);
        Assert.Equal(first, await ReadOnceAsync(shopper, "photo-1"));
        Assert.Contains("Corner Shop", first, StringComparison.Ordinal);
        Assert.Equal((1, "1"), (factory.Reader.Reads, await MonthCountAsync(factory)));

        // a photo no receipt was made of was read, and paid for, as well
        factory.Reader.Answer = () => null;
        Assert.Equal("unreadable", StateOf(await ReadOnceAsync(shopper, "photo-2")));
        Assert.Equal("unreadable", StateOf(await ReadOnceAsync(shopper, "photo-2")));
        Assert.Equal(2, factory.Reader.Reads);

        // a refusal is no reading: the same id is read once there is room again
        Assert.Equal("limited", StateOf(await ReadOnceAsync(shopper, "photo-3")));
        Assert.Equal(first, await ReadOnceAsync(shopper, "photo-1"));
        factory.Clock.Advance(TimeSpan.FromHours(14.5));
        Assert.Equal("unreadable", StateOf(await ReadOnceAsync(shopper, "photo-3")));
        Assert.Equal(3, factory.Reader.Reads);
    }

    /// <summary>The line is cut while the reader is at work: the read is finished and kept, and both tries that come
    /// back for it, even before it is done, get it.</summary>
    [Fact]
    public async Task A_photo_read_whose_device_went_away_is_finished_once_for_every_try()
    {
        await using var factory = new ReceiptReadApiFactory();
        var shopper = ClientFor(factory, "shopper");
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var answer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        factory.Reader.AtWork = ct =>
        {
            started.TrySetResult();
            return answer.Task.WaitAsync(ct);
        };

        using var line = new CancellationTokenSource();
        var lost = PostReadAsync(shopper, "photo-1", ct: line.Token);
        await started.Task;
        await line.CancelAsync();
        var (again, beside) = (ReadOnceAsync(shopper, "photo-1"), ReadOnceAsync(shopper, "photo-1"));
        answer.SetResult();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => lost);
        Assert.Equal("ok", StateOf(await again));
        Assert.Equal(await again, await beside);
        Assert.Equal((1, "1"), (factory.Reader.Reads, await MonthCountAsync(factory)));
    }

    /// <summary>Nothing was paid for a reader that is away, so nothing is kept and the same id is read later.</summary>
    [Fact]
    public async Task A_photo_read_that_never_came_to_an_answer_is_made_under_the_same_id()
    {
        await using var factory = new ReceiptReadApiFactory();
        var shopper = ClientFor(factory, "shopper");
        factory.Reader.AtWork = _ => throw new HttpRequestException("the provider is away");
        Assert.Equal("unavailable", StateOf(await ReadOnceAsync(shopper, "photo-1")));

        factory.Reader.AtWork = _ => Task.CompletedTask;
        Assert.Equal("ok", StateOf(await ReadOnceAsync(shopper, "photo-1")));
        Assert.Equal("1", await MonthCountAsync(factory));
    }

    [Fact]
    public async Task A_photo_reads_id_belongs_to_one_person_and_one_set_of_pictures()
    {
        await using var factory = new ReceiptReadApiFactory();
        var (shopper, other) = (ClientFor(factory, "shopper"), ClientFor(factory, "somebody-else"));
        var first = await ReadOnceAsync(shopper, "photo-1");

        var asked = await PostReadAsync(other, "photo-1");
        Assert.Equal(HttpStatusCode.NotFound, asked.StatusCode);
        Assert.DoesNotContain("Corner Shop", await asked.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        // nor does another person's word that it is taken touch it
        await other.DeleteAsync("/receipts/read/photo-1");
        Assert.Equal(first, await ReadOnceAsync(shopper, "photo-1"));

        Assert.Equal(HttpStatusCode.BadRequest, (await PostReadAsync(shopper, "photo-1", OtherJpeg)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await PostReadAsync(shopper, "not an id")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await factory.CreateClient().DeleteAsync("/receipts/read/photo-1")).StatusCode);
        Assert.Equal(1, factory.Reader.Reads);
    }

    [Fact]
    public async Task A_photo_reads_answer_is_there_for_a_day_and_the_id_is_new_after_it()
    {
        await using var factory = new ReceiptReadApiFactory();
        var shopper = ClientFor(factory, "shopper");
        var first = await ReadOnceAsync(shopper, "photo-1");
        factory.Reader.Answer = () => new ReadReceipt("Another Shop", null, null, 100, [new ReadLine("Thing", null, null, 100, "item", null)]);

        factory.Clock.Advance(TimeSpan.FromHours(24) - TimeSpan.FromSeconds(1));
        Assert.Equal(first, await ReadOnceAsync(shopper, "photo-1"));
        factory.Clock.Advance(TimeSpan.FromSeconds(2));
        Assert.Contains("Another Shop", await ReadOnceAsync(shopper, "photo-1"), StringComparison.Ordinal);
        Assert.Equal(2, factory.Reader.Reads);
    }

    /// <summary>The receipt has the reading: what it said goes at once, and a try still on its way is told so rather
    /// than read, and paid, again.</summary>
    [Fact]
    public async Task A_photo_read_that_was_taken_keeps_nothing_of_the_receipt_and_is_not_made_again()
    {
        await using var factory = new ReceiptReadApiFactory();
        var shopper = ClientFor(factory, "shopper");
        await ReadOnceAsync(shopper, "photo-1");

        Assert.Equal(HttpStatusCode.NoContent, (await shopper.DeleteAsync("/receipts/read/photo-1")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await shopper.DeleteAsync("/receipts/read/photo-1")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await shopper.DeleteAsync("/receipts/read/never-asked")).StatusCode);
        Assert.Equal(HttpStatusCode.Gone, (await PostReadAsync(shopper, "photo-1")).StatusCode);
        Assert.Equal(1, factory.Reader.Reads);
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
        Assert.Equal(("2026-11-12", "EUR"), (summed.Date, summed.Currency));
        // an answer that says nothing of the line is no answer either
        Assert.Equal("failed", summed.Lines[0].Result);
        Assert.Null(ReceiptReadCheck.Normalize(null, Catalog));
        Assert.Null(ReceiptReadCheck.Normalize(new ReadReceipt("Shop", null, null, 100, []), Catalog));
    }

    /// <summary>A receipt without a printed total is worth what its lines are, said as an estimate; lines summed into
    /// the total they make cannot be checked against it.</summary>
    [Fact]
    public void A_receipt_without_a_printed_total_is_worth_its_lines_as_an_estimate()
    {
        var read = ReceiptReadCheck.Normalize(
            new ReadReceipt("Shop", "2026-11-12", "EUR", null, [new ReadLine("A", null, null, 300, "item"), new ReadLine("B", null, null, 150, "item")]), Catalog)!;

        Assert.Equal((450, "est", (bool?)null), (read.TotalCents, read.TotalSure, read.Reconciled));
    }

    /// <summary>A line whose price cannot be read is kept for its name with the price missing, never a zero; a total
    /// is then not summed from the lines, and the printed one cannot be checked.</summary>
    [Fact]
    public void A_line_whose_price_cannot_be_read_is_kept_with_the_price_missing()
    {
        ReadLine[] lines = [new ReadLine("Kaas", null, null, 547, "item", "category", "groceryDairy"), new ReadLine("Brood", null, null, null, "item", "category", "groceryBread")];

        var printed = ReceiptReadCheck.Normalize(new ReadReceipt("Shop", "2026-11-12", "EUR", 1000, lines), Catalog)!;
        var unprinted = ReceiptReadCheck.Normalize(new ReadReceipt("Shop", "2026-11-12", "EUR", null, lines), Catalog)!;

        Assert.Equal(2, printed.Lines.Count);
        var bread = printed.Lines[1];
        Assert.Equal(("Brood", (int?)null, (int?)null, (string?)null), (bread.Name, bread.TotalCents, bread.UnitCents, bread.Sure));
        Assert.Equal((1000, (string?)null, (bool?)null), (printed.TotalCents, printed.TotalSure, printed.Reconciled));
        Assert.Equal(((int?)null, (string?)null, (bool?)null), (unprinted.TotalCents, unprinted.TotalSure, unprinted.Reconciled));
    }

    /// <summary>A line that shows its quantity and unit price but no total of its own is worth the two together, said as
    /// an estimate.</summary>
    [Fact]
    public void A_line_without_its_own_total_is_its_quantity_times_its_unit_price_as_an_estimate()
    {
        var read = ReceiptReadCheck.Normalize(
            new ReadReceipt("Shop", "2026-11-12", "EUR", 300, [new ReadLine("Appels", 2, 150, null, "item", "category", "groceryFruit")]), Catalog)!;

        var apples = Assert.Single(read.Lines);
        Assert.Equal((300, 150, "est"), (apples.TotalCents, apples.UnitCents, apples.Sure));
        Assert.True(read.Reconciled);
    }

    /// <summary>Fuel and weighed goods are priced finer than a cent: the printed price is kept whole, the estimate is
    /// worked out from it and rounded once, and a printed line total is never replaced.</summary>
    [Fact]
    public void A_price_printed_finer_than_a_cent_is_kept_whole_and_works_out_an_unread_line_total()
    {
        var read = ReceiptReadCheck.Normalize(
            new ReadReceipt("Tankstation", "2026-11-12", "EUR", null,
            [
                new ReadLine("Euro 95", 41.237m, 186, null, "item", Unit: "l", UnitPrice: "1.859"),
                new ReadLine("Diesel", 41.237m, 186, 7670, "item", Unit: "l", UnitPrice: "1.859"),
                new ReadLine("Koffie", 2, 199, null, "item", UnitPrice: "1.99"),
            ]), Catalog)!;

        Assert.Equal(
            [(7666, 186, "1.859", "est"), (7670, 186, "1.859", null), (398, 199, null, "est")],
            read.Lines.Select(l => (l.TotalCents!.Value, l.UnitCents!.Value, l.UnitExact, l.Sure)));
        Assert.Equal(41.237m, read.Lines[0].Quantity);
    }

    /// <summary>A printed price that does not read, or says another price than the minor units beside it, is left out.</summary>
    [Theory]
    [InlineData("1,859", 186, 186, null)]
    [InlineData("€1.859", 186, 186, null)]
    [InlineData("about 1.86", 186, 186, null)]
    [InlineData("18.59", 186, 186, null)]
    [InlineData("-1.859", 186, 186, null)]
    [InlineData("1.859", 185, 185, "1.859")]
    [InlineData(" 1.859 ", null, 186, "1.859")]
    [InlineData("99999999999.999", null, null, null)]
    [InlineData(null, 186, 186, null)]
    public void A_printed_unit_price_is_never_guessed(string? printed, int? cents, int? kept, string? exact)
    {
        var line = Assert.Single(ReceiptReadCheck.Normalize(
            new ReadReceipt("Tankstation", null, "EUR", null, [new ReadLine("Euro 95", 10, cents, null, "item", Unit: "l", UnitPrice: printed)]), Catalog)!.Lines);

        Assert.Equal((kept, exact), (line.UnitCents, line.UnitExact));
        // an estimate only from a price that was read
        Assert.Equal(kept is null, line.TotalCents is null);
    }

    /// <summary>bottles handed in and a product brought back lower the receipt: turned into a charge, the lines would
    /// add up to more than was paid.</summary>
    [Fact]
    public void What_the_shop_hands_back_stays_below_zero()
    {
        var checkedReceipt = ReceiptReadCheck.Normalize(
            new ReadReceipt("Buurtsuper", "2026-11-12", "EUR", 325,
            [
                new ReadLine("Melk", null, null, 125, "item", "category", "groceryDairy"),
                new ReadLine("Statiegeld retour", 6, 25, -150, "deposit", "not_applicable"),
                new ReadLine("Pan retour", null, null, -1000, "item", "category", "groceryDairy"),
                new ReadLine("Pan", null, null, 1250, "item", "category", "groceryDairy"),
                new ReadLine("Bezorgkosten retour", null, null, -200, "fee", "not_applicable"),
                new ReadLine("Bezorgkosten", null, null, 400, "fee", "not_applicable"),
                new ReadLine("Korting", null, null, -100, "discount", "not_applicable"),
            ]),
            Catalog)!;

        Assert.Equal([125, -150, -1000, 1250, -200, 400, -100], checkedReceipt.Lines.Select(l => l.TotalCents).ToArray());
        // a price per piece is a price, whichever way the line went
        Assert.Equal(25, checkedReceipt.Lines[1].UnitCents);
        Assert.Equal(1000, checkedReceipt.Lines[2].UnitCents);
        Assert.True(checkedReceipt.Reconciled);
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
        Assert.All(others.Lines, line => Assert.Null(line.Key));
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

    /// <summary>The line between a cheap and a dear bag is two of the receipt's own currency, in its own minor units.</summary>
    [Theory]
    [InlineData("JPY", 1, 2)]
    [InlineData("EUR", 199, 200)]
    [InlineData("KWD", 1999, 2000)]
    public void A_carrier_bag_is_cheap_or_dear_by_the_receipts_own_currency(string currency, int cheap, int dear)
    {
        static string BagKey(string currency, int bag) => ReceiptReadCheck.Normalize(
            new ReadReceipt("Shop", "2026-11-12", currency, null, [Product("Bouwset kasteel", 4999, "hobby"), Bag(bag)]), Catalog)!.Lines[1].Key!;

        Assert.Equal("entertainmentOther", BagKey(currency, cheap));
        Assert.Equal("homeGoods", BagKey(currency, dear));
    }

    /// <summary>A unit price the receipt leaves out is the line's total per unit, in the receipt's own minor units.</summary>
    [Theory]
    [InlineData("JPY", 1000, 3, 333)]
    [InlineData("EUR", 1000, 3, 333)]
    [InlineData("KWD", 1000, 0.8, 1250)]
    public void A_unit_price_left_out_is_the_total_per_unit_in_minor_units(string currency, int total, decimal quantity, int unit)
    {
        var read = ReceiptReadCheck.Normalize(
            new ReadReceipt("Shop", "2026-11-12", currency, null, [new ReadLine("Made-up rice", quantity, null, total, "item", "category", "hobby")]), Catalog)!;

        Assert.Equal(unit, Assert.Single(read.Lines).UnitCents);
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

    [Fact]
    public void The_models_answer_is_read_only_as_the_agreed_json()
    {
        var read = ClaudeReceiptReader.Parse(
            """{"merchant":"Shop","date":"2026-11-12","currency":"EUR","total_cents":229,"lines":[{"name":"Bananen","quantity":0.85,"quantity_unit":"kg","unit_cents":199,"total_cents":169,"kind":"item","result":"category","category":"groceryFruit","discount_of":null},{"name":"Bonus","quantity":null,"quantity_unit":null,"unit_cents":null,"total_cents":20,"kind":"discount","result":"not_applicable","category":null,"discount_of":{"scope":"lines","lines":[0]}}]}""")!;
        Assert.Equal("Shop", read.Merchant);
        Assert.Equal(new ReadLine("Bananen", 0.85m, 199, 169, "item", "category", "groceryFruit", null, "kg"), read.Lines![0]);
        Assert.Equal(("lines", 0), (read.Lines[1].DiscountOf!.Scope, Assert.Single(read.Lines[1].DiscountOf!.Lines!)));
        var fuel = ClaudeReceiptReader.Parse(
            """{"merchant":null,"date":null,"currency":"EUR","total_cents":null,"lines":[{"name":"Euro 95","quantity":41.237,"quantity_unit":"l","unit_cents":186,"unit_price":"1.859","total_cents":null,"kind":"item","result":"category","category":"fuel","discount_of":null}]}""")!;
        Assert.Equal((41.237m, "1.859"), (Assert.Single(fuel.Lines!).Quantity, fuel.Lines![0].UnitPrice));
        var unread = ClaudeReceiptReader.Parse(
            """{"merchant":null,"date":null,"currency":null,"total_cents":null,"lines":[{"name":"Brood","quantity":null,"quantity_unit":null,"unit_cents":null,"total_cents":null,"kind":"item","result":"category","category":"groceryBread","discount_of":null}]}""")!;
        Assert.Equal(((int?)null, (int?)null), (unread.TotalCents, Assert.Single(unread.Lines!).TotalCents));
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
        // an estimate is made for the model that is asked, so a read another model stepped in for counts there
        Assert.Equal(new ReadTokens(2, 1624, 4096, 512, 128), usage.UnsavedOf("lines", ClaudeReceiptReader.Model));
        Assert.Null(usage.UnsavedOf("lines", "claude-opus-4-8"));
    }

    private static readonly ReadTokens OneRead = new(1, 1000, 8000, 400, 500);

    /// <summary>One read of the reader on this route, as the provider's reader notes it.</summary>
    private static void Took(ReceiptReadApiFactory factory, string model, ReadTokens took) =>
        factory.Services.GetRequiredService<ReaderUsage>().Add("lines", model, model, took);

    private static async Task<JsonElement> AllowanceAsync(HttpClient client) => await client.GetFromJsonAsync<JsonElement>("/receipts/allowance");

    /// <summary>What a person may still have read: their own day, everybody's month, when each is back; no limit reads as
    /// none, and a limit that was lowered below what is used leaves nothing, never less.</summary>
    [Fact]
    public async Task The_allowance_says_what_is_left_of_the_persons_day_and_of_the_month()
    {
        await using var factory = new ReceiptReadApiFactory();
        var admin = ClientFor(factory, "the-admin", "admin");
        var shopper = ClientFor(factory, "shopper");
        Assert.Equal(HttpStatusCode.Unauthorized, (await factory.CreateClient().GetAsync("/receipts/allowance")).StatusCode);

        var fresh = await AllowanceAsync(shopper);
        Assert.Equal((20, 1000), (fresh.GetProperty("dayLeft").GetInt32(), fresh.GetProperty("monthLeft").GetInt32()));
        Assert.Equal(new DateTimeOffset(2026, 11, 13, 0, 0, 0, TimeSpan.Zero), fresh.GetProperty("dayBack").GetDateTimeOffset());
        Assert.Equal(new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.Zero), fresh.GetProperty("monthBack").GetDateTimeOffset());

        await ReadAsync(shopper, Jpeg);
        await ReadAsync(shopper, Jpeg);
        var used = await AllowanceAsync(shopper);
        Assert.Equal((18, 998), (used.GetProperty("dayLeft").GetInt32(), used.GetProperty("monthLeft").GetInt32()));
        // the day is each person's own, the month is shared
        var other = await AllowanceAsync(ClientFor(factory, "somebody-else"));
        Assert.Equal((20, 998), (other.GetProperty("dayLeft").GetInt32(), other.GetProperty("monthLeft").GetInt32()));

        await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 1, monthlyCap = 1 });
        var lowered = await AllowanceAsync(shopper);
        Assert.Equal((0, 0), (lowered.GetProperty("dayLeft").GetInt32(), lowered.GetProperty("monthLeft").GetInt32()));
        await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = (int?)null, monthlyCap = (int?)null });
        var open = await AllowanceAsync(shopper);
        Assert.Equal((JsonValueKind.Null, JsonValueKind.Null), (open.GetProperty("dayLeft").ValueKind, open.GetProperty("monthLeft").ValueKind));
        Assert.Equal(2, factory.Reader.Reads);
    }

    /// <summary>The estimate is what a read took so far times the price of the model in use, counted from above; without
    /// a measured read or without a price there is none.</summary>
    [Fact]
    public async Task The_estimate_needs_a_measured_read_and_a_price()
    {
        await using var factory = new ReceiptReadApiFactory();
        var admin = ClientFor(factory, "the-admin", "admin");
        var shopper = ClientFor(factory, "shopper");
        async Task<JsonElement> Cost() => (await AllowanceAsync(shopper)).GetProperty("cost");
        Task<HttpResponseMessage> Save(object body) => admin.PutAsJsonAsync("/admin/receipt-reading", body);

        // measured, but nobody said what this model costs
        Took(factory, "scripted-default", OneRead);
        Assert.Equal(JsonValueKind.Null, (await Cost()).ValueKind);
        // a price, for a model that has not read anything yet
        await Save(new { model = "claude-sonnet-5-6" });
        Assert.Equal(JsonValueKind.Null, (await Cost()).ValueKind);

        // (1000 + 8000 + 400 x 1.25) x 2 + 500 x 10 = 24 000 millionths
        Took(factory, "claude-sonnet-5-6", OneRead);
        var known = await Cost();
        Assert.Equal(("USD", 0.024m), (known.GetProperty("currency").GetString(), known.GetProperty("perRead").GetDecimal()));

        // the operator's own price stands for the model it was given for, and goes again when it is taken back
        Assert.Equal(HttpStatusCode.OK, (await Save(new { model = "claude-sonnet-5-6", priceIn = 4m, priceOut = 20.5m })).StatusCode);
        Assert.Equal(0.04825m, (await Cost()).GetProperty("perRead").GetDecimal());
        var page = await admin.GetFromJsonAsync<JsonElement>("/admin/receipt-reading");
        Assert.Equal("USD", page.GetProperty("priceCurrency").GetString());
        Assert.Equal(0.04825m, page.GetProperty("perRead").GetDecimal());
        var prices = page.GetProperty("prices");
        Assert.Equal((4m, 20.5m, true), (prices.GetProperty("claude-sonnet-5-6").GetProperty("input").GetDecimal(), prices.GetProperty("claude-sonnet-5-6").GetProperty("output").GetDecimal(), prices.GetProperty("claude-sonnet-5-6").GetProperty("set").GetBoolean()));
        Assert.False(prices.GetProperty("claude-opus-5-6").GetProperty("set").GetBoolean());
        Assert.False(prices.TryGetProperty("scripted-default", out _));
        await Save(new { model = "claude-sonnet-5-6" });
        Assert.Equal(0.024m, (await Cost()).GetProperty("perRead").GetDecimal());

        // without a chosen model the price is the reader's default model's
        await Save(new { priceIn = 1m, priceOut = 1m });
        Assert.Equal(0.01m, (await Cost()).GetProperty("perRead").GetDecimal());
        foreach (var half in HalfPrices) Assert.Equal(HttpStatusCode.BadRequest, (await Save(half)).StatusCode);
    }

    private static readonly object[] HalfPrices = [new { priceIn = 1m }, new { priceOut = 1m }, new { priceIn = 0m, priceOut = 1m }, new { priceIn = 1m, priceOut = 100_000m }];

    /// <summary>The average outlives a restart: the first read of a model is kept at once, later ones ten at a time.</summary>
    [Fact]
    public async Task What_a_read_takes_is_kept_across_a_restart_and_written_rarely()
    {
        await using var factory = new ReceiptReadApiFactory();
        var shopper = ClientFor(factory, "shopper");
        async Task ReadWith(ReadTokens took)
        {
            Took(factory, "claude-opus-5-6", took);
            await ReadAsync(shopper, Jpeg);
        }
        async Task<ReadTokens> Kept()
        {
            using var scope = factory.Services.CreateScope();
            return JsonSerializer.Deserialize<ReadTokens>((await scope.ServiceProvider.GetRequiredService<AppDbContext>().AppSettings.FindAsync("receiptAi.average.lines.claude-opus-5-6"))!.Value)!;
        }

        await ReadWith(OneRead);
        Assert.Equal(OneRead, await Kept());
        for (var n = 1; n < ReaderAverages.SaveEvery; n++) await ReadWith(OneRead);
        Assert.Equal(1, (await Kept()).Requests);
        await ReadWith(new ReadTokens(1, 1000, 8000, 400, 1600));
        Assert.Equal(new ReadTokens(11, 11_000, 88_000, 4400, 6600), await Kept());

        // a server that just started has counted nothing itself
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var cost = await ReaderAverages.CostAsync(db, new ReaderUsage(), "lines", "claude-opus-5-6", CancellationToken.None);
            Assert.Equal(new ReadCost("USD", 0.05m), cost);
        }
    }

    [Fact]
    public async Task The_reading_page_lists_what_the_reader_used()
    {
        await using var factory = new ReceiptReadApiFactory();
        var admin = ClientFor(factory, "the-admin", "admin");
        Assert.Equal(0, (await admin.GetFromJsonAsync<JsonElement>("/admin/receipt-reading")).GetProperty("usage").GetArrayLength());

        factory.Services.GetRequiredService<ReaderUsage>().Add("lines", "claude-opus-5-5", "claude-opus-5-5", new ReadTokens(1, 812, 2048, 256, 64));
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
        Assert.NotEqual(JsonValueKind.Null, body.GetProperty("fallbacks").ValueKind);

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
        // not even as null
        Assert.False(body.TryGetProperty("fallbacks", out _));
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

    [Theory]
    [InlineData("JPY", "Total paid: 2468 ", "0 | item | MADE-UP TEA | 2 | 1234 | 2468 | -10")]
    [InlineData("EUR", "Total paid: 24.68 ", "0 | item | MADE-UP TEA | 2 | 12.34 | 24.68 | -0.10")]
    [InlineData("KWD", "Total paid: 2.468 ", "0 | item | MADE-UP TEA | 2 | 1.234 | 2.468 | -0.010")]
    public void The_receipt_text_prints_amounts_with_the_decimals_of_the_receipts_currency(string currency, string total, string line)
    {
        var receipt = new ReceiptContext("Made-up shop", "2026-03-02", null, currency, 2468, true, [new(0, "item", "MADE-UP TEA", 2, null, 1234, 2468, -10)], []);

        var text = ClaudeReceiptReader.ReceiptText(receipt, [0]);

        Assert.Contains($"Currency: {currency}   {total}", text);
        Assert.Contains(line + "\n", text);
    }

    /// <summary>The answer is in minor units of the receipt's own currency, with a worked example for each number of decimals.</summary>
    [Fact]
    public async Task A_read_asks_for_money_in_minor_units_of_the_receipts_currency()
    {
        var (reader, provider, _) = Reader(EmptyRead);

        await reader.ReadAsync([new ReceiptPhoto([1], "image/jpeg")], Catalog, null, CancellationToken.None);

        var body = Assert.Single(provider.Bodies);
        var task = body.GetProperty("system")[1].GetProperty("text").GetString()!;
        Assert.Contains("minor units of the receipt's currency", task);
        Assert.Contains("1234 yen is 1234", task);
        Assert.Contains("12.50 euro is 1250", task);
        Assert.Contains("1.250 Kuwaiti dinar is 1250", task);
        Assert.DoesNotContain("cents", task.Replace("_cents", "", StringComparison.Ordinal));
        var schema = body.GetProperty("output_config").GetProperty("format").GetProperty("schema");
        var line = schema.GetProperty("properties").GetProperty("lines").GetProperty("items").GetProperty("properties");
        foreach (var amount in new[] { schema.GetProperty("properties").GetProperty("total_cents"), line.GetProperty("unit_cents"), line.GetProperty("total_cents") })
        {
            Assert.Contains("minor units of the receipt's currency", amount.GetProperty("description").GetString());
            // a figure the model cannot read may be left out rather than guessed
            Assert.Equal(["integer", "null"], amount.GetProperty("type").EnumerateArray().Select(t => t.GetString()));
        }
        Assert.Contains("never a guess", task);

        // the price per unit is the one amount asked as printed, beside its minor units
        Assert.Contains("unit_price \"1.859\" and unit_cents 186", task);
        var price = line.GetProperty("unit_price");
        Assert.Equal(["string", "null"], price.GetProperty("type").EnumerateArray().Select(t => t.GetString()));
        Assert.Contains("exactly as printed", price.GetProperty("description").GetString());
        Assert.Contains("unit_price", schema.GetProperty("properties").GetProperty("lines").GetProperty("items").GetProperty("required").EnumerateArray().Select(t => t.GetString()));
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
        // an answer the provider could not hold to the list may read as valid and name anything
        var (unheld, _, _) = Reader("""{"lines":[{"line":5,"result":"category","category":"electronics","discount_of":null}]}""", "schema_enforcement_failed");
        Assert.Null(await unheld.AnswerLinesAsync(Basket, AskedLines, Catalog, null, CancellationToken.None));
    }

    /// <summary>A model the provider re-runs a declined request for is asked with that fallback, by whatever name it was chosen.</summary>
    [Theory]
    [InlineData("claude-opus-5-6")]
    [InlineData("claude-sonnet-5-6")]
    [InlineData("claude-opus-5-5")]
    public async Task A_model_with_the_providers_fallback_is_asked_with_it(string model)
    {
        var (reader, provider, _) = Reader(EmptyRead);

        await reader.ReadAsync([new ReceiptPhoto([1], "image/jpeg")], Catalog, model, CancellationToken.None);

        var body = Assert.Single(provider.Bodies);
        Assert.Equal(model, body.GetProperty("model").GetString());
        Assert.Contains("server-side-fallback-2026-07-01", string.Join(',', provider.Betas));
        Assert.NotEqual(JsonValueKind.Null, body.GetProperty("fallbacks").ValueKind);
    }

    private static AppDbContext SettingsDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"reader-model-{Guid.NewGuid():N}").Options);

    /// <summary>A model chosen by name before its successor came moves to the successor, once per database; a model
    /// without one stays, and a later choice of the older model is the operator's own.</summary>
    [Theory]
    [InlineData("claude-opus-5-5", "claude-opus-5-6")]
    [InlineData("claude-sonnet-5-5", "claude-sonnet-5-6")]
    [InlineData("claude-haiku-5-5", "claude-haiku-5-5")]
    [InlineData("", "")]
    public async Task A_chosen_model_moves_to_its_successor_once(string stored, string expected)
    {
        using var db = SettingsDb();
        db.AppSettings.Add(new AppSetting { Key = ReceiptReadEndpoints.ModelKey, Value = stored });
        await db.SaveChangesAsync();

        Assert.Equal(stored != expected, await ReaderModelFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));
        Assert.Equal(expected, (await db.AppSettings.FindAsync(ReceiptReadEndpoints.ModelKey))!.Value);

        (await db.AppSettings.FindAsync(ReceiptReadEndpoints.ModelKey))!.Value = stored;
        await db.SaveChangesAsync();
        Assert.False(await ReaderModelFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));
        Assert.Equal(stored, (await db.AppSettings.FindAsync(ReceiptReadEndpoints.ModelKey))!.Value);
    }

    [Fact]
    public async Task No_chosen_model_stays_the_readers_default()
    {
        using var db = SettingsDb();

        Assert.False(await ReaderModelFold.RunOnceAsync(db, NullLogger.Instance, CancellationToken.None));

        Assert.Null(await db.AppSettings.FindAsync(ReceiptReadEndpoints.ModelKey));
    }
}
