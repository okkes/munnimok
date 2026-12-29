using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Shopping;
using Munni.Api.Social;

namespace Munni.Api.Tests;

/// the lines of a receipt munni holds are categorised with the whole receipt as context, one call per receipt;
/// every asked line gets exactly one checked outcome, and the server writes nothing on the receipt
public class ReceiptLinesTests
{
    private const string Home = "space-home";
    private const string ReceiptId = "receipt-basket";
    private const string Owner = "owner";
    private const string Watcher = "watcher";
    private const string Stranger = "stranger";
    private const string MonthKey = ReceiptReadEndpoints.MonthCountPrefix + "2026-11";

    private static readonly object[] Items =
    [
        new { name = "KRUIMELVLAAI", qty = 1, unitCents = 1299, totalCents = 1299 },
        new { name = "BONUS VLAAI", totalCents = -100 },
        new { name = "KIKKERERWTEN 400G", qty = 2, unitCents = 89, totalCents = 178 },
        new { name = "STATIEGELD", totalCents = 15, kind = "deposit" },
        new { name = "USB-C KABEL 1M", qty = 1, unitCents = 999, totalCents = 999 },
        new { name = "POSTZEGELS", qty = 1, unitCents = 1100, totalCents = 1100 },
        new { name = "DRAAGTAS", totalCents = 25, kind = "fee" },
    ];

    private static object Basket(object? lineCats = null, string merchant = "Buurtsuper Lindeboom", object[]? items = null) => new
    {
        source = "mock-store-simple",
        date = "2026-11-03",
        merchant,
        currency = "EUR",
        totalCents = 3516,
        items = items ?? Items,
        lineCats,
    };

    private static async Task SeedAsync(ReceiptReadApiFactory factory, object receipt, string spaceId = Home, string id = ReceiptId, bool deleted = false)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        if (!await db.Users.AnyAsync(u => u.Sub == Owner))
        {
            var owner = db.Users.Add(new User { Id = Guid.NewGuid(), Sub = Owner }).Entity;
            var watcher = db.Users.Add(new User { Id = Guid.NewGuid(), Sub = Watcher }).Entity;
            db.Users.Add(new User { Id = Guid.NewGuid(), Sub = Stranger });
            db.Spaces.Add(new Space { Id = Home });
            db.SpaceMembers.AddRange(
                new SpaceMember { SpaceId = Home, UserId = owner.Id, Role = SpaceRoles.Owner },
                new SpaceMember { SpaceId = Home, UserId = watcher.Id, Role = SpaceRoles.Reader });
        }
        db.EntityRows.Add(new EntityRow
        {
            SpaceId = spaceId, Entity = "receipt", EntityId = id, Deleted = deleted,
            DataJson = JsonSerializer.Serialize(receipt), FieldVersionsJson = "{}",
        });
        await db.SaveChangesAsync();
    }

    private static HttpClient ClientFor(ReceiptReadApiFactory factory, string sub, string? scope = null)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }

    private static async Task<JsonElement> AskAsync(HttpClient client, bool ai = true, int[]? lines = null, string spaceId = Home, string receiptId = ReceiptId)
    {
        var response = await client.PostAsJsonAsync("/receipts/lines", new { spaceId, receiptId, lines, ai });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static List<(int Line, string? Result, string? Key)> Outcomes(JsonElement reply) =>
        reply.GetProperty("lines").EnumerateArray()
            .Select(l => (l.GetProperty("line").GetInt32(), l.GetProperty("result").GetString(), l.GetProperty("key").GetString()))
            .ToList();

    private static async Task<string?> SettingAsync(ReceiptReadApiFactory factory, string key)
    {
        using var scope = factory.Services.CreateScope();
        return (await scope.ServiceProvider.GetRequiredService<AppDbContext>().AppSettings.FindAsync(key))?.Value;
    }

    private static async Task<string> RowAsync(ReceiptReadApiFactory factory)
    {
        using var scope = factory.Services.CreateScope();
        return (await scope.ServiceProvider.GetRequiredService<AppDbContext>().EntityRows.AsNoTracking().SingleAsync(r => r.EntityId == ReceiptId)).DataJson;
    }

    private static readonly int[] EveryLine = [0, 1, 2, 3, 4, 5, 6];

    private static readonly int[] RetryLines = [4, 0, 4, 99, -1];

    [Fact]
    public async Task A_receipt_is_asked_whole_once_and_each_line_gets_one_checked_outcome()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        var before = await RowAsync(factory);
        factory.Reader.Lines = (_, _) =>
        [
            new(0, "category", "grocerySnacks", null),
            // a discount is no purchase of its own: it takes off the products it names
            new(1, "category", "grocerySnacks", new ReadRelation("lines", [0, 1, 3, 9])),
            new(2, "category", "groceryVegetables", null),
            // a deposit is not bought, whatever the reader says
            new(3, "category", "groceryDrinks", null),
            // a supermarket sells electronics too: the answer is kept as given
            new(4, "category", "electronics", null),
            new(5, "no_matching_category", null, null),
            new(6, "category", "tips", null),
        ];

        var reply = await AskAsync(ClientFor(factory, Owner));

        Assert.Equal("ok", reply.GetProperty("state").GetString());
        Assert.Equal(ReaderCatalog.Bundled.Version, reply.GetProperty("catalog").GetString());
        Assert.False(reply.GetProperty("more").GetBoolean());
        Assert.Equal(
            [(0, "cat", "grocerySnacks"), (1, "na", null), (2, "cat", "groceryVegetables"), (3, "na", null), (4, "cat", "electronics"), (5, "none", null), (6, "cat", "tips")],
            Outcomes(reply));
        var discount = reply.GetProperty("lines")[1];
        Assert.Equal([0], discount.GetProperty("offLines").EnumerateArray().Select(l => l.GetInt32()));
        Assert.False(discount.GetProperty("offReceipt").GetBoolean());
        Assert.All(reply.GetProperty("lines").EnumerateArray(), line => Assert.False(line.GetProperty("cached").GetBoolean()));

        // one call for the whole receipt, which the reader saw whole
        Assert.Equal(1, factory.Reader.Reads);
        Assert.Equal(EveryLine, factory.Reader.LastAsked);
        var seen = factory.Reader.LastReceipt!;
        Assert.Equal(("Buurtsuper Lindeboom", "2026-11-03", "EUR", 3516, true), (seen.Merchant, seen.Date, seen.Currency, seen.TotalCents, seen.LinesAddUp));
        // the shop's negative line without a kind reads as the discount it is
        Assert.Equal("discount", seen.Lines[1].Kind);
        Assert.Equal("1", await SettingAsync(factory, MonthKey));
        // the device stores the answers: the server leaves the receipt as it was
        Assert.Equal(before, await RowAsync(factory));
    }

    /// <summary>A missing answer is never "no category fits": a line left out, named twice or answered with a key off the
    /// list failed and is asked again; answers for lines nobody asked about are ignored.</summary>
    [Fact]
    public async Task A_line_left_out_named_twice_or_answered_off_the_list_failed()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        factory.Reader.Lines = (_, _) =>
        [
            new(0, "category", "grocerySnacks", null),
            new(0, "category", "groceryBread", null),
            new(1, "not_applicable", null, new ReadRelation("unknown", null)),
            new(4, "category", "usbCables", null),
            new(5, "category", null, null),
            new(6, "not_applicable", "groceryHousehold", null),
            new(3, "no_matching_category", null, null),
            new(9, "category", "groceries", null),
            new(null, "category", "groceries", null),
        ];

        var reply = await AskAsync(ClientFor(factory, Owner));

        Assert.Equal("ok", reply.GetProperty("state").GetString());
        Assert.Equal(
            [(0, "failed", null), (1, "na", null), (2, "failed", null), (3, "na", null), (4, "failed", null), (5, "failed", null), (6, "na", null)],
            Outcomes(reply));
        var unknown = reply.GetProperty("lines")[1];
        Assert.Equal((JsonValueKind.Null, false), (unknown.GetProperty("offLines").ValueKind, unknown.GetProperty("offReceipt").GetBoolean()));
    }

    /// <summary>The device asks with ai=false for whatever munni knows without the reader: nothing is read, nothing spent.
    /// Nothing left to ask spends nothing either.</summary>
    [Fact]
    public async Task Without_the_reader_or_without_anything_to_ask_nothing_is_read_or_spent()
    {
        await using var factory = new ReceiptReadApiFactory();
        var version = ReaderCatalog.Bundled.Version;
        var answered = Enumerable.Range(0, Items.Length).ToDictionary(
            line => line.ToString(System.Globalization.CultureInfo.InvariantCulture),
            line => new { of = Mark(line), s = "na", v = version });
        await SeedAsync(factory, Basket());
        await SeedAsync(factory, Basket(answered), id: "receipt-done");
        var client = ClientFor(factory, Owner);

        var quiet = await AskAsync(client, ai: false);
        Assert.Equal(("ok", 0), (quiet.GetProperty("state").GetString(), quiet.GetProperty("lines").GetArrayLength()));
        var done = await AskAsync(client, receiptId: "receipt-done");
        Assert.Equal(("ok", 0), (done.GetProperty("state").GetString(), done.GetProperty("lines").GetArrayLength()));

        Assert.Equal(0, factory.Reader.Reads);
        Assert.Null(await SettingAsync(factory, MonthKey));
    }

    private static string Mark(int line)
    {
        var item = JsonSerializer.SerializeToElement(Items[line]);
        return ReceiptLineCats.Mark(item.GetProperty("name").GetString()!, item.GetProperty("totalCents").GetInt32());
    }

    /// <summary>Asked by default: lines never answered, answered for another version of the line, whose key left the
    /// list, or whose "none fits" or failure was said under another list. Kept: the rest, shown as context.</summary>
    [Fact]
    public async Task By_default_only_the_lines_without_a_current_answer_are_asked_and_the_rest_is_context()
    {
        await using var factory = new ReceiptReadApiFactory();
        var version = ReaderCatalog.Bundled.Version;
        var lineCats = new Dictionary<string, object>
        {
            ["0"] = new { of = Mark(0), s = "cat", k = "grocerySnacks", v = version },
            ["1"] = new { of = Mark(1), s = "na", v = "0", off = new[] { 0 } },
            ["2"] = new { of = "rewritten", s = "cat", k = "groceryVegetables", v = version },
            ["3"] = new { of = Mark(3), s = "none", v = "0" },
            ["4"] = new { of = Mark(4), s = "cat", k = "usbCables", v = version },
            ["5"] = new { of = Mark(5), s = "none", v = version },
            ["6"] = new { of = Mark(6), s = "failed", v = version, n = ReceiptLineCats.MostTries, at = "2026-11-11T10:00:00Z" },
        };
        await SeedAsync(factory, Basket(lineCats));

        await AskAsync(ClientFor(factory, Owner));

        Assert.Equal([2, 3, 4], factory.Reader.LastAsked);
        Assert.Equal(
            [new AnsweredLine(0, "grocerySnacks"), new AnsweredLine(1, "not_applicable"), new AnsweredLine(5, "no_matching_category")],
            factory.Reader.LastReceipt!.Answered);
    }

    /// <summary>A retry names its lines: only those the receipt has are asked, an answered one included, and the other
    /// answers stay context.</summary>
    [Fact]
    public async Task Named_lines_are_asked_with_the_rest_of_the_receipt_as_context()
    {
        await using var factory = new ReceiptReadApiFactory();
        var version = ReaderCatalog.Bundled.Version;
        var lineCats = new Dictionary<string, object>
        {
            ["0"] = new { of = Mark(0), s = "cat", k = "grocerySnacks", v = version },
            ["2"] = new { of = Mark(2), s = "cat", k = "groceryVegetables", v = version },
        };
        await SeedAsync(factory, Basket(lineCats));

        await AskAsync(ClientFor(factory, Owner), lines: RetryLines);

        Assert.Equal([0, 4], factory.Reader.LastAsked);
        Assert.Equal([new AnsweredLine(2, "groceryVegetables")], factory.Reader.LastReceipt!.Answered);
        Assert.Equal(7, factory.Reader.LastReceipt.Lines.Count);
    }

    [Fact]
    public async Task Only_who_may_change_the_receipts_space_or_feed_asks()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        await SeedAsync(factory, Basket(), id: "receipt-gone", deleted: true);
        async Task<HttpStatusCode> Status(HttpClient client, object body) => (await client.PostAsJsonAsync("/receipts/lines", body)).StatusCode;
        var owner = ClientFor(factory, Owner);

        Assert.Equal(HttpStatusCode.Unauthorized, await Status(factory.CreateClient(), new { spaceId = Home, receiptId = ReceiptId, ai = true }));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner, new { spaceId = Home, ai = true }));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner, new { spaceId = " ", receiptId = ReceiptId, ai = true }));
        Assert.Equal(HttpStatusCode.NotFound, await Status(owner, new { spaceId = Home, receiptId = "no-such-receipt", ai = true }));
        Assert.Equal(HttpStatusCode.NotFound, await Status(owner, new { spaceId = Home, receiptId = "receipt-gone", ai = true }));
        // a member who only reads the space, and somebody who is no member, cannot spend a read on it
        Assert.Equal(HttpStatusCode.Forbidden, await Status(ClientFor(factory, Watcher), new { spaceId = Home, receiptId = ReceiptId, ai = true }));
        Assert.Equal(HttpStatusCode.Forbidden, await Status(ClientFor(factory, Stranger), new { spaceId = Home, receiptId = ReceiptId, ai = true }));
        Assert.Equal(0, factory.Reader.Reads);
        Assert.Equal(HttpStatusCode.OK, await Status(owner, new { spaceId = Home, receiptId = ReceiptId, ai = true }));
    }

    /// <summary>A shop's receipts live in their holder's feed: its holder asks, a member of the feed who holds nothing
    /// does not.</summary>
    [Fact]
    public async Task In_a_feed_only_its_holder_asks()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        var feed = ImportIds.PersonalFeedSpaceId(ImportIds.ScansFeedRef, Owner);
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var owner = await db.Users.SingleAsync(u => u.Sub == Owner);
            var watcher = await db.Users.SingleAsync(u => u.Sub == Watcher);
            db.FeedSpaces.Add(new FeedSpace { Id = feed, OwnerUserId = owner.Id, AccountRef = ImportIds.ScansFeedRef });
            db.Spaces.Add(new Space { Id = feed });
            db.SpaceMembers.AddRange(
                new SpaceMember { SpaceId = feed, UserId = owner.Id, Role = SpaceRoles.Owner },
                new SpaceMember { SpaceId = feed, UserId = watcher.Id, Role = SpaceRoles.Contributor });
            await db.SaveChangesAsync();
        }
        await SeedAsync(factory, Basket(), spaceId: feed, id: "receipt-in-feed");

        var refused = await ClientFor(factory, Watcher).PostAsJsonAsync("/receipts/lines", new { spaceId = feed, receiptId = "receipt-in-feed", ai = true });
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Equal("ok", (await AskAsync(ClientFor(factory, Owner), spaceId: feed, receiptId: "receipt-in-feed")).GetProperty("state").GetString());
    }

    /// <summary>The same purse as a photo: a call that asks the reader spends one read of the person's day and of the
    /// month; when either is used up nothing is asked and nothing changes.</summary>
    [Fact]
    public async Task Asking_the_reader_spends_from_the_same_reads_as_a_photo()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        var admin = ClientFor(factory, "the-admin", "admin");
        await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 1, monthlyCap = 1000 });
        var owner = ClientFor(factory, Owner);

        Assert.Equal("ok", (await AskAsync(owner)).GetProperty("state").GetString());
        var limited = await AskAsync(owner);
        Assert.Equal(("limited", 0), (limited.GetProperty("state").GetString(), limited.GetProperty("lines").GetArrayLength()));
        Assert.Equal(new DateTimeOffset(2026, 11, 13, 0, 0, 0, TimeSpan.Zero), limited.GetProperty("until").GetDateTimeOffset());
        // without the reader nothing is spent, so nothing is refused either
        Assert.Equal("ok", (await AskAsync(owner, ai: false)).GetProperty("state").GetString());

        await admin.PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = (int?)null, monthlyCap = 1 });
        var capped = await AskAsync(owner);
        Assert.Equal(("capped", 0), (capped.GetProperty("state").GetString(), capped.GetProperty("lines").GetArrayLength()));
        Assert.Equal(new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.Zero), capped.GetProperty("until").GetDateTimeOffset());
        Assert.Equal(1, factory.Reader.Reads);
    }

    private static async Task<JsonElement> ReadOnceAsync(HttpClient client, string readId, string receiptId = ReceiptId, CancellationToken ct = default)
    {
        var response = await client.PostAsJsonAsync("/receipts/lines", new { spaceId = Home, receiptId, lines = BothEnds, ai = true, readId }, ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<JsonElement>(ct);
    }

    private static readonly int[] BothEnds = [0, 6];

    /// <summary>A device whose answer was lost asks again under the read's own id: the first answer comes back, whatever
    /// the reader would say now, and neither the day nor the month pays twice.</summary>
    [Fact]
    public async Task A_read_that_arrives_twice_is_read_once_and_answered_the_same()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        await ClientFor(factory, "the-admin", "admin").PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 2, monthlyCap = 1000 });
        var owner = ClientFor(factory, Owner);

        var first = await ReadOnceAsync(owner, "read-1");
        Assert.True(first.GetProperty("spent").GetBoolean());
        factory.Reader.Lines = (_, asked) => asked.Select(line => new LineAnswer(line, "category", "tips", null)).ToList();
        var second = await ReadOnceAsync(owner, "read-1");

        Assert.Equal(first.GetRawText(), second.GetRawText());
        Assert.Equal(1, factory.Reader.Reads);
        Assert.Equal("1", await SettingAsync(factory, MonthKey));
        // one of the two reads of the day is still there; with both gone the first answer still comes back
        Assert.Equal("ok", (await ReadOnceAsync(owner, "read-2")).GetProperty("state").GetString());
        Assert.Equal("limited", (await ReadOnceAsync(owner, "read-3")).GetProperty("state").GetString());
        Assert.Equal(first.GetRawText(), (await ReadOnceAsync(owner, "read-1")).GetRawText());
        // a refusal is no reading: the same id is read once there is room again
        factory.Clock.Advance(TimeSpan.FromDays(1));
        Assert.Equal("ok", (await ReadOnceAsync(owner, "read-3")).GetProperty("state").GetString());
        Assert.Equal(3, factory.Reader.Reads);
    }

    /// <summary>The line is cut while the reader is at work: the read is finished and kept, and the device that comes
    /// back for it, even before it is done, gets it.</summary>
    [Fact]
    public async Task A_read_whose_device_went_away_is_finished_and_kept_for_it()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        var owner = ClientFor(factory, Owner);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var answer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        factory.Reader.AtWork = ct =>
        {
            started.TrySetResult();
            return answer.Task.WaitAsync(ct);
        };

        using var line = new CancellationTokenSource();
        var lost = ReadOnceAsync(owner, "read-1", ct: line.Token);
        await started.Task;
        await line.CancelAsync();
        var again = ReadOnceAsync(owner, "read-1");
        answer.SetResult();

        // the test host lets go of a cut request only once its handler is done
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => lost);
        Assert.Equal("ok", (await again).GetProperty("state").GetString());
        Assert.Equal(1, factory.Reader.Reads);
        Assert.Equal("1", await SettingAsync(factory, MonthKey));
    }

    /// <summary>Cut before the provider answered anything: nothing was paid, so nothing is kept and the read is made.</summary>
    [Fact]
    public async Task A_read_that_never_came_to_an_answer_is_made_under_the_same_id()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        var owner = ClientFor(factory, Owner);
        factory.Reader.AtWork = _ => throw new HttpRequestException("the provider is away");
        var away = await ReadOnceAsync(owner, "read-1");
        Assert.Equal(("unavailable", false), (away.GetProperty("state").GetString(), away.GetProperty("spent").GetBoolean()));

        factory.Reader.AtWork = _ => Task.CompletedTask;
        Assert.Equal("ok", (await ReadOnceAsync(owner, "read-1")).GetProperty("state").GetString());
        Assert.Equal("1", await SettingAsync(factory, MonthKey));
    }

    [Fact]
    public async Task A_read_id_belongs_to_one_person_and_one_question()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        await SeedAsync(factory, Basket(), id: "receipt-other");
        var owner = ClientFor(factory, Owner);
        await ReadOnceAsync(owner, "read-1");

        async Task<HttpStatusCode> Status(HttpClient client, object body) => (await client.PostAsJsonAsync("/receipts/lines", body)).StatusCode;
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner, new { spaceId = Home, receiptId = "receipt-other", lines = BothEnds, ai = true, readId = "read-1" }));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner, new { spaceId = Home, receiptId = ReceiptId, lines = EveryLine, ai = true, readId = "read-1" }));
        Assert.Equal(HttpStatusCode.BadRequest, await Status(owner, new { spaceId = Home, receiptId = ReceiptId, ai = true, readId = "not an id" }));
        // knowing the id opens nothing for somebody else
        Assert.Equal(HttpStatusCode.Forbidden, await Status(ClientFor(factory, Stranger), new { spaceId = Home, receiptId = ReceiptId, lines = BothEnds, ai = true, readId = "read-1" }));
        Assert.Equal(1, factory.Reader.Reads);
    }

    /// <summary>No usable answer fails every asked line: a provider that is away costs nobody a read, an answer that
    /// came but says nothing usable was paid for.</summary>
    [Fact]
    public async Task No_usable_answer_fails_every_asked_line()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket());
        var owner = ClientFor(factory, Owner);

        factory.Reader.Lines = (_, _) => throw new HttpRequestException("the provider is away");
        var away = await AskAsync(owner);
        Assert.Equal("unavailable", away.GetProperty("state").GetString());
        Assert.Equal(EveryLine, Outcomes(away).Select(o => o.Line));
        Assert.All(Outcomes(away), o => Assert.Equal(("failed", null), (o.Result, o.Key)));
        Assert.Null(await SettingAsync(factory, MonthKey));

        factory.Reader.Lines = (_, _) => null;
        var empty = await AskAsync(owner);
        Assert.Equal("unavailable", empty.GetProperty("state").GetString());
        Assert.All(Outcomes(empty), o => Assert.Equal("failed", o.Result));
        Assert.Equal("1", await SettingAsync(factory, MonthKey));
    }

    [Fact]
    public async Task A_long_receipt_is_asked_in_parts()
    {
        await using var factory = new ReceiptReadApiFactory();
        var items = Enumerable.Range(0, ReceiptLineCats.MostAskedPerCall + 10).Select(line => (object)new { name = $"ARTIKEL {line}", totalCents = 100 + line }).ToArray();
        await SeedAsync(factory, Basket(items: items));

        var reply = await AskAsync(ClientFor(factory, Owner));

        Assert.True(reply.GetProperty("more").GetBoolean());
        Assert.Equal(ReceiptLineCats.MostAskedPerCall, factory.Reader.LastAsked!.Count);
        Assert.Equal(ReceiptLineCats.MostAskedPerCall, reply.GetProperty("lines").GetArrayLength());
    }

    /// <summary>A pizza from a supermarket and one from a restaurant: the merchant reaches the reader as context, and
    /// what it answers for either is kept as said — no merchant decides a category on munni's side.</summary>
    [Fact]
    public async Task The_merchant_is_context_and_never_a_filter()
    {
        await using var factory = new ReceiptReadApiFactory();
        object[] pizza = [new { name = "PIZZA MARGHERITA", qty = 1, unitCents = 1450, totalCents = 1450 }];
        await SeedAsync(factory, Basket(items: pizza, merchant: "Buurtsuper Lindeboom"), id: "receipt-shop");
        await SeedAsync(factory, Basket(items: pizza, merchant: "Trattoria Bella Vista"), id: "receipt-restaurant");
        var owner = ClientFor(factory, Owner);

        factory.Reader.Lines = (receipt, _) => [new(0, "category", receipt.Merchant!.StartsWith("Trattoria", StringComparison.Ordinal) ? "restaurants" : "groceryReadyMeals", null)];
        var shop = await AskAsync(owner, receiptId: "receipt-shop");
        Assert.Contains("Merchant: Buurtsuper Lindeboom\n", ClaudeReceiptReader.ReceiptText(factory.Reader.LastReceipt!, factory.Reader.LastAsked!));
        var restaurant = await AskAsync(owner, receiptId: "receipt-restaurant");
        Assert.Contains("Merchant: Trattoria Bella Vista\n", ClaudeReceiptReader.ReceiptText(factory.Reader.LastReceipt!, factory.Reader.LastAsked!));

        Assert.Equal("groceryReadyMeals", Outcomes(shop)[0].Key);
        Assert.Equal("restaurants", Outcomes(restaurant)[0].Key);
    }

    private static readonly object[] Groceries =
    [
        new { name = "KAAS JONG BELEGEN", qty = 1, unitCents = 549, totalCents = 549, productId = "mock-p-1003" },
        new { name = "OPLAADKABEL", qty = 1, unitCents = 399, totalCents = 399, productId = "mock-p-1004" },
        new { name = "VOLKOREN BROOD", qty = 1, unitCents = 249, totalCents = 249, productId = "mock-p-1005" },
        new { name = "PLASTIC TAS", qty = 1, unitCents = 15, totalCents = 15, productId = "mock-p-1006" },
        new { name = "BOODSCHAPPENTAS", qty = 1, unitCents = 250, totalCents = 250, productId = "mock-p-1007" },
    ];

    /// <summary>The reader names the products and says which lines are bags to carry the purchase in.</summary>
    private static List<LineAnswer> Shopping(IReadOnlyList<int> asked) => asked.Select(line => line switch
    {
        0 => new LineAnswer(0, "category", "groceryDairy", null),
        1 => new LineAnswer(1, "category", "electronics", null),
        2 => new LineAnswer(2, "category", "groceryBread", null),
        _ => new LineAnswer(line, "category", "homeGoods", null, Bag: true),
    }).ToList();

    /// <summary>A cheap bag takes the Other of the main most of the money is in — the cable is outweighed by the cheese
    /// and the bread; a bag of 2.00 or more keeps the reader's answer; the app learns nothing about bags.</summary>
    [Fact]
    public async Task A_cheap_carrier_bag_on_a_stored_receipt_goes_with_the_basket()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket(items: Groceries));
        factory.Reader.Lines = (_, asked) => Shopping(asked);

        var reply = await AskAsync(ClientFor(factory, Owner));

        Assert.Equal([(0, "cat", "groceryDairy"), (1, "cat", "electronics"), (2, "cat", "groceryBread"), (3, "cat", "groceries"), (4, "cat", "homeGoods")], Outcomes(reply));
        Assert.All(reply.GetProperty("lines").EnumerateArray(), line => Assert.DoesNotContain(line.EnumerateObject(), p => p.Name.Contains("bag", StringComparison.OrdinalIgnoreCase)));
    }

    /// <summary>Asked again for the bag alone, the money is weighed with what was answered before.</summary>
    [Fact]
    public async Task A_retry_of_the_bag_alone_weighs_the_lines_answered_before()
    {
        await using var factory = new ReceiptReadApiFactory();
        var version = ReaderCatalog.Bundled.Version;
        string Mark(int line) => ReceiptLineCats.Mark(JsonSerializer.SerializeToElement(Groceries[line]).GetProperty("name").GetString()!, JsonSerializer.SerializeToElement(Groceries[line]).GetProperty("totalCents").GetInt32());
        var lineCats = new Dictionary<string, object>
        {
            ["0"] = new { of = Mark(0), s = "cat", k = "groceryDairy", v = version },
            ["1"] = new { of = Mark(1), s = "cat", k = "electronics", v = version },
            ["2"] = new { of = Mark(2), s = "cat", k = "groceryBread", v = version },
            ["4"] = new { of = Mark(4), s = "cat", k = "homeGoods", v = version },
        };
        await SeedAsync(factory, Basket(lineCats, items: Groceries));
        factory.Reader.Lines = (_, asked) => Shopping(asked);

        var reply = await AskAsync(ClientFor(factory, Owner), lines: [3]);

        Assert.Equal([3], factory.Reader.LastAsked);
        Assert.Equal([(3, "cat", "groceries")], Outcomes(reply));
    }

    /// <summary>A bag carries another basket next time: a line the reader called a bag never teaches the product memory,
    /// whatever it cost, while the products beside it do.</summary>
    [Fact]
    public async Task A_carrier_bag_is_never_remembered_as_a_product()
    {
        await using var factory = new ReceiptReadApiFactory();
        await SeedAsync(factory, Basket(items: Groceries));
        using (var scope = factory.Services.CreateScope())
        {
            // fetched by this environment, its lines as the fetch wrote them
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var row = await db.EntityRows.SingleAsync(r => r.EntityId == ReceiptId);
            row.FieldVersionsJson = """{"items":"000000100-0000-server"}""";
            db.ReceiptProvenances.Add(new ReceiptProvenance { SpaceId = Home, ReceiptId = ReceiptId, ItemsStamp = "000000100-0000-server", RanOn = AccountSourceBook.RanOnEnvironment });
            await db.SaveChangesAsync();
        }
        factory.Reader.Lines = (_, asked) => Shopping(asked);

        await AskAsync(ClientFor(factory, Owner));

        using var check = factory.Services.CreateScope();
        var remembered = await check.ServiceProvider.GetRequiredService<AppDbContext>().ProductCategoryCache.Select(e => e.ProductKey).OrderBy(key => key).ToListAsync();
        Assert.Equal(["id:mock-p-1003", "id:mock-p-1004", "id:mock-p-1005"], remembered);
    }

    /// <summary>The line's mark is the device's own: the same name and amount give the same text on both sides.</summary>
    [Fact]
    public void A_line_mark_is_the_devices_own()
    {
        Assert.Equal("1n2ur4j", ReceiptLineCats.Mark("KRUIMELVLAAI", 1299));
        Assert.Equal("8lu99t", ReceiptLineCats.Mark("Crème fraîche 200 ml", 189));
        Assert.Equal("1vi15kw", ReceiptLineCats.Mark("USB-C KABEL 1M", 999));
        Assert.Equal("1d5vp65", ReceiptLineCats.Mark("BONUS", -100));
    }

    /// <summary>An amount in fils or yen can pass what an int holds: the mark is made from its digits all the same.</summary>
    [Fact]
    public void A_line_mark_takes_an_amount_past_the_int_range()
    {
        Assert.Equal(ReceiptLineCats.Hash("MADE-UP CAR\u00013000000000"), ReceiptLineCats.Mark("MADE-UP CAR", 3_000_000_000L));
    }

    /// <summary>A line whose price is missing is marked as the device writes a null into its text, and an answer said
    /// for it is found again.</summary>
    [Fact]
    public void A_line_without_a_price_is_marked_as_the_device_marks_it()
    {
        var catalog = ReaderCatalog.Bundled;
        Assert.Equal(ReceiptLineCats.Hash("MADE-UP TEA\u0001null"), ReceiptLineCats.Mark("MADE-UP TEA", null));
        Assert.Equal("y5cgk6", ReceiptLineCats.Mark("MADE-UP TEA", null));

        var mark = ReceiptLineCats.Mark("MADE-UP TEA", null);
        var row = "{\"items\":[{\"name\":\"MADE-UP TEA\",\"totalCents\":null}],\"lineCats\":{\"0\":{\"of\":\"" + mark + "\",\"s\":\"na\"}}}";

        Assert.Empty(ReceiptLineCats.Load(row, catalog).Open);
    }

    /// <summary>A failed line is tried again until it failed too often under this list; a new list starts it afresh.</summary>
    [Fact]
    public void A_failed_line_is_open_until_it_failed_too_often_under_the_same_list()
    {
        var catalog = ReaderCatalog.Bundled;
        string Row(int tries, string version) => JsonSerializer.Serialize(new
        {
            totalCents = 1299,
            items = new[] { new { name = "KRUIMELVLAAI", totalCents = 1299 } },
            lineCats = new Dictionary<string, object> { ["0"] = new { of = "1n2ur4j", s = "failed", n = tries, v = version } },
        });

        Assert.Equal([0], ReceiptLineCats.Load(Row(2, catalog.Version), catalog).Open);
        Assert.Empty(ReceiptLineCats.Load(Row(ReceiptLineCats.MostTries, catalog.Version), catalog).Open);
        Assert.Equal([0], ReceiptLineCats.Load(Row(ReceiptLineCats.MostTries, "0"), catalog).Open);
    }

    [Fact]
    public void A_row_the_server_cannot_read_has_nothing_to_ask_and_lines_that_do_not_add_up_are_said_so()
    {
        var catalog = ReaderCatalog.Bundled;
        Assert.Empty(ReceiptLineCats.Load("{\"items\": \"not a list\"}", catalog).Context.Lines);

        var unreconciled = ReceiptLineCats.Load(JsonSerializer.Serialize(new { totalCents = 500, reconciled = false, items = new[] { new { name = "A", totalCents = 500 } } }), catalog);
        Assert.False(unreconciled.Context.LinesAddUp);
        var shortOf = ReceiptLineCats.Load(JsonSerializer.Serialize(new { totalCents = 900, items = new[] { new { name = "A", totalCents = 500 } } }), catalog);
        Assert.False(shortOf.Context.LinesAddUp);
        // a missing price or a worked-out total gives nothing to add up, and is shown to the reader as not known
        var missing = ReceiptLineCats.Load("""{"totalCents":null,"items":[{"name":"A","totalCents":500},{"name":"B","totalCents":null}]}""", catalog);
        Assert.False(missing.Context.LinesAddUp);
        Assert.Equal(((int?)null, (int?)null), (missing.Context.TotalCents, missing.Context.Lines[1].TotalCents));
        var estimated = ReceiptLineCats.Load("""{"totalCents":500,"totalSure":"est","items":[{"name":"A","totalCents":500}]}""", catalog);
        Assert.False(estimated.Context.LinesAddUp);
        // a line's own discount counts towards what it adds up to
        var discounted = ReceiptLineCats.Load(JsonSerializer.Serialize(new { totalCents = 450, items = new[] { new { name = "A", totalCents = 500, discountCents = -50 } } }), catalog);
        Assert.True(discounted.Context.LinesAddUp);
    }
}
