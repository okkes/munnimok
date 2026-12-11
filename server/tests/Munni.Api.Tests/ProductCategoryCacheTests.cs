using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Shopping;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

/// one environment's memory of fetched products: read by whoever may ask about a receipt, filled only from receipts the
/// environment fetched and nobody rewrote since, and holding nothing of anybody's purchase
public class ProductCategoryCacheTests
{
    private const string Shop = "mock-store-simple";
    private const string MonthKey = ReceiptReadEndpoints.MonthCountPrefix + "2026-11";
    private const string Crumble = "KRUIMELVLAAI";
    private const string Stamps = "POSTZEGELS";
    private const string Chickpeas = "KIKKERERWTEN 400G";
    private const string Cable = "USB-C KABEL 1M";
    private static readonly DateOnly Today = new(2026, 11, 12);

    private sealed record Sold(string Name, int Cents, string? ProductId = null);

    private static readonly Dictionary<string, (string Result, string? Key)> Answers = new()
    {
        [Crumble] = ("category", "grocerySnacks"),
        [Stamps] = ("no_matching_category", null),
        [Chickpeas] = ("category", "groceryVegetables"),
        [Cable] = ("category", "electronics"),
    };

    /// <summary>The reader answers every line it is asked by the product's name.</summary>
    private static ReceiptReadApiFactory Factory()
    {
        var factory = new ReceiptReadApiFactory();
        factory.Reader.Lines = (receipt, asked) => asked
            .Select(line => Answers.TryGetValue(receipt.Lines[line].Name, out var said)
                ? new LineAnswer(line, said.Result, said.Key, null)
                : new LineAnswer(line, "category", "groceries", null))
            .ToList();
        return factory;
    }

    private static object Money(int cents) => new { value = cents, currency = "EUR" };

    /// <summary>A shop's receipt as a machine fetched it; <c>ranOn</c> is the control plane's word for where.</summary>
    private static async Task<(string Feed, string Receipt)> FetchAsync(ReceiptReadApiFactory factory, string sub, string externalId, string? ranOn, params Sold[] lines)
    {
        var record = JsonNode.Parse(JsonSerializer.Serialize(new
        {
            id = $"rcp_{externalId}",
            external_id = externalId,
            purchased_at = "2026-11-03T10:15:00+01:00",
            total = Money(lines.Sum(l => l.Cents)),
            merchant = new { name = "Buurtsuper Lindeboom" },
            items = lines.Select(l => new { name = l.Name, kind = "product", quantity = 1, unit_price = Money(l.Cents), total = Money(l.Cents), product_id = l.ProductId }),
        }))!.AsObject();
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var user = await db.Users.FirstOrDefaultAsync(u => u.Sub == sub) ?? db.Users.Add(new User { Id = Guid.NewGuid(), Sub = sub }).Entity;
        await db.SaveChangesAsync();
        var connection = $"conn-{sub}";
        var ingest = new ConnectorIngest(db, TimeProvider.System, NullLogger<ConnectorIngest>.Instance);
        await ingest.IngestAsync(new ConnectorFetch(user.Id, Shop, "Mock shop", connection, ranOn), "receipt", [record], CancellationToken.None);
        return (ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef(connection), sub), $"{ImportIds.FetchedReceiptPrefix}{Shop}:{connection}:{externalId}");
    }

    private static Task<(string Feed, string Receipt)> FetchedHereAsync(ReceiptReadApiFactory factory, string sub, string externalId, params Sold[] lines) =>
        FetchAsync(factory, sub, externalId, AccountSourceBook.RanOnEnvironment, lines);

    /// <summary>A receipt row a device wrote itself, in a space of the person's own.</summary>
    private static async Task<(string Space, string Receipt)> DeviceReceiptAsync(ReceiptReadApiFactory factory, string sub, string source, params Sold[] lines)
    {
        var space = $"space-{sub}-{source}";
        var receipt = $"receipt-{sub}-{source}";
        await InDbAsync(factory, async db =>
        {
            var user = await db.Users.FirstOrDefaultAsync(u => u.Sub == sub) ?? db.Users.Add(new User { Id = Guid.NewGuid(), Sub = sub }).Entity;
            db.Spaces.Add(new Space { Id = space });
            db.SpaceMembers.Add(new SpaceMember { SpaceId = space, UserId = user.Id, Role = SpaceRoles.Owner });
            db.EntityRows.Add(new EntityRow
            {
                SpaceId = space, Entity = "receipt", EntityId = receipt, FieldVersionsJson = "{}",
                DataJson = JsonSerializer.Serialize(new
                {
                    source, totalCents = lines.Sum(l => l.Cents),
                    items = lines.Select(l => new { name = l.Name, qty = 1, totalCents = l.Cents, productId = l.ProductId }),
                }),
            });
            await db.SaveChangesAsync();
        });
        return (space, receipt);
    }

    private static async Task InDbAsync(ReceiptReadApiFactory factory, Func<AppDbContext, Task> work)
    {
        using var scope = factory.Services.CreateScope();
        await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    private static async Task<List<CachedProductCategory>> MemoryAsync(ReceiptReadApiFactory factory)
    {
        using var scope = factory.Services.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<AppDbContext>().ProductCategoryCache.AsNoTracking()
            .OrderBy(e => e.ProductKey).ThenBy(e => e.NameMark).ToListAsync();
    }

    private static async Task<string?> MonthCountAsync(ReceiptReadApiFactory factory)
    {
        using var scope = factory.Services.CreateScope();
        return (await scope.ServiceProvider.GetRequiredService<AppDbContext>().AppSettings.FindAsync(MonthKey))?.Value;
    }

    private static HttpClient ClientFor(ReceiptReadApiFactory factory, string sub, string? scope = null)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }

    private static async Task<JsonElement> AskAsync(ReceiptReadApiFactory factory, string sub, (string Space, string Receipt) receipt, bool ai = true)
    {
        var response = await ClientFor(factory, sub).PostAsJsonAsync("/receipts/lines", new { spaceId = receipt.Space, receiptId = receipt.Receipt, ai });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static List<(int Line, string? Result, string? Key, bool Cached)> Outcomes(JsonElement reply) =>
        reply.GetProperty("lines").EnumerateArray()
            .Select(l => (l.GetProperty("line").GetInt32(), l.GetProperty("result").GetString(), l.GetProperty("key").GetString(), l.GetProperty("cached").GetBoolean()))
            .ToList();

    [Fact]
    public async Task What_one_person_had_categorised_answers_the_same_product_for_another_without_a_read()
    {
        await using var factory = Factory();
        var version = ReaderCatalog.Bundled.Version;
        var alices = await FetchedHereAsync(factory, "alice", "A-1", new Sold(Crumble, 1299, "mock-p-1001"), new Sold(Stamps, 1100, "mock-p-1002"), new Sold(Chickpeas, 178));

        var first = await AskAsync(factory, "alice", alices);
        Assert.Equal([(0, "cat", "grocerySnacks", false), (1, "none", null, false), (2, "cat", "groceryVegetables", false)], Outcomes(first));
        var learned = await MemoryAsync(factory);
        // a line that names no product is never kept: a name is no id
        Assert.Equal(
            [("id:mock-p-1001", ProductCategoryCache.NameMarkOf(Crumble), "cat", "grocerySnacks"), ("id:mock-p-1002", ProductCategoryCache.NameMarkOf(Stamps), "none", null)],
            learned.Select(e => (e.ProductKey, e.NameMark, e.Outcome, e.CategoryKey)));
        Assert.All(learned, e => Assert.Equal((Shop, version, "scripted-model", 0, Today), (e.Provider, e.CatalogVersion, e.Model, e.Hits, e.UpdatedAt)));
        // nothing of the purchase: not who, where, when, the name, the price or the rest of the basket
        var kept = JsonSerializer.Serialize(learned);
        foreach (var personal in new[] { Crumble, "1299", "Lindeboom", "2026-11-03", "alice", alices.Feed, alices.Receipt, Chickpeas })
        {
            Assert.DoesNotContain(personal, kept, StringComparison.OrdinalIgnoreCase);
        }

        var bobs = await FetchedHereAsync(factory, "bob", "B-1", new Sold(Crumble, 1349, "mock-p-1001"), new Sold("BANANEN", 169, "mock-p-2001"), new Sold(Stamps, 1100, "mock-p-1002"));
        // without the reader: what the memory knows, and nothing else — the rest is not failed, only not answered
        var known = await AskAsync(factory, "bob", bobs, ai: false);
        Assert.Equal("ok", known.GetProperty("state").GetString());
        Assert.Equal([(0, "cat", "grocerySnacks", true), (2, "none", null, true)], Outcomes(known));
        Assert.Equal(1, factory.Reader.Reads);
        Assert.Equal("1", await MonthCountAsync(factory));

        // with it: only the unknown line is asked, the known ones are its context
        var rest = await AskAsync(factory, "bob", bobs);
        Assert.Equal([1], factory.Reader.LastAsked);
        Assert.Equal([new AnsweredLine(0, "grocerySnacks"), new AnsweredLine(2, "no_matching_category")], factory.Reader.LastReceipt!.Answered);
        Assert.Equal([(0, "cat", "grocerySnacks", true), (1, "cat", "groceries", false), (2, "none", null, true)], Outcomes(rest));
        Assert.Equal("2", await MonthCountAsync(factory));
        var now = await MemoryAsync(factory);
        Assert.Equal([("id:mock-p-1001", 2), ("id:mock-p-1002", 2), ("id:mock-p-2001", 0)], now.Select(e => (e.ProductKey, e.Hits)));
    }

    [Fact]
    public async Task Answers_from_memory_spend_neither_the_days_nor_the_months_reads()
    {
        await using var factory = Factory();
        await ClientFor(factory, "the-admin", "admin").PutAsJsonAsync("/admin/receipt-reading", new { dailyPerUser = 1, monthlyCap = 1000 });
        await AskAsync(factory, "alice", await FetchedHereAsync(factory, "alice", "A-1", new Sold(Crumble, 1299, "mock-p-1001")));
        Assert.Equal((1, "1"), (factory.Reader.Reads, await MonthCountAsync(factory)));

        // alice's day is used up; what the memory knows still comes back, asked with the reader on
        var again = await AskAsync(factory, "alice", await FetchedHereAsync(factory, "alice", "A-2", new Sold(Crumble, 1299, "mock-p-1001")));
        Assert.Equal(("ok", true), (again.GetProperty("state").GetString(), Outcomes(again)[0].Cached));
        var bobs = await AskAsync(factory, "bob", await FetchedHereAsync(factory, "bob", "B-1", new Sold(Crumble, 1299, "mock-p-1001")));
        Assert.Equal(("ok", true), (bobs.GetProperty("state").GetString(), Outcomes(bobs)[0].Cached));
        Assert.Equal((1, "1"), (factory.Reader.Reads, await MonthCountAsync(factory)));

        // bob's one read of the day is still his
        var read = await AskAsync(factory, "bob", await FetchedHereAsync(factory, "bob", "B-2", new Sold(Cable, 999, "mock-p-3001")));
        Assert.Equal(("ok", false), (read.GetProperty("state").GetString(), Outcomes(read)[0].Cached));
        Assert.Equal((2, "2"), (factory.Reader.Reads, await MonthCountAsync(factory)));
        var limited = await AskAsync(factory, "bob", await FetchedHereAsync(factory, "bob", "B-3", new Sold(Crumble, 1299, "mock-p-1001"), new Sold(Chickpeas, 178)));
        // refused a read, the known line still comes back
        Assert.Equal(("limited", 2), (limited.GetProperty("state").GetString(), factory.Reader.Reads));
        Assert.Equal([(0, "cat", "grocerySnacks", true)], Outcomes(limited));
    }

    /// <summary>The memory is everybody's: a person's own machine, a device that rewrote the lines, or a fetch that says
    /// nothing of where it ran cannot fill it — and every one of them may still read it.</summary>
    [Fact]
    public async Task Only_a_receipt_the_environment_fetched_and_nobody_rewrote_since_teaches_the_memory()
    {
        await using var factory = Factory();
        var own = await FetchAsync(factory, "alice", "A-1", AccountSourceBook.RanOnOwnMachine, new Sold(Crumble, 1299, "mock-p-1001"));
        var unsaid = await FetchAsync(factory, "dave", "D-1", null, new Sold(Crumble, 1299, "mock-p-1001"));
        var rewritten = await FetchedHereAsync(factory, "carol", "C-1", new Sold(Crumble, 1299, "mock-p-1001"));
        await InDbAsync(factory, async db =>
        {
            // a device's push of the same lines: newer than the fetch, so they are no longer what the fetch wrote
            var later = ServerHlc.Encode(DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeMilliseconds(), 0);
            var items = JsonSerializer.SerializeToElement(new[] { new { name = Crumble, qty = 1, totalCents = 1299, productId = "mock-p-1001" } });
            await new SyncWriter(db).ApplyAsync((await db.Spaces.FindAsync(rewritten.Feed))!, null, [new SyncOpDto("device-op", rewritten.Feed, "receipt", rewritten.Receipt, new() { ["items"] = items }, later)]);
            await db.SaveChangesAsync();
        });

        foreach (var (sub, receipt) in new[] { ("alice", own), ("dave", unsaid), ("carol", rewritten) })
        {
            Assert.Equal("ok", (await AskAsync(factory, sub, receipt)).GetProperty("state").GetString());
        }
        Assert.Equal(3, factory.Reader.Reads);
        Assert.Empty(await MemoryAsync(factory));

        await AskAsync(factory, "erin", await FetchedHereAsync(factory, "erin", "E-1", new Sold(Crumble, 1299, "mock-p-1001")));
        Assert.Single(await MemoryAsync(factory));
        // reading needs no provenance: the receipts that could not teach, and one a device made, are answered from it
        foreach (var (sub, receipt) in new[] { ("alice", own), ("dave", unsaid), ("carol", rewritten) })
        {
            Assert.Equal([(0, "cat", "grocerySnacks", true)], Outcomes(await AskAsync(factory, sub, receipt, ai: false)));
        }
        var made = await DeviceReceiptAsync(factory, "frank", Shop, new Sold(Crumble, 1299, "mock-p-1001"));
        Assert.Equal([(0, "cat", "grocerySnacks", true)], Outcomes(await AskAsync(factory, "frank", made, ai: false)));
        Assert.Equal(4, factory.Reader.Reads);
    }

    [Fact]
    public async Task An_id_given_to_another_product_is_another_entry()
    {
        await using var factory = Factory();
        await AskAsync(factory, "alice", await FetchedHereAsync(factory, "alice", "A-1", new Sold(Crumble, 1299, "mock-p-1001")));

        // the same id on a cable: not the crumble cake's answer
        var bobs = await FetchedHereAsync(factory, "bob", "B-1", new Sold(Cable, 999, "mock-p-1001"));
        Assert.Empty(Outcomes(await AskAsync(factory, "bob", bobs, ai: false)));
        Assert.Equal([(0, "cat", "electronics", false)], Outcomes(await AskAsync(factory, "bob", bobs)));
        Assert.Equal(["grocerySnacks", "electronics"], (await MemoryAsync(factory)).OrderBy(e => e.CategoryKey == "electronics").Select(e => e.CategoryKey));

        // the same name in other letters is the same product
        var lower = await FetchedHereAsync(factory, "carol", "C-1", new Sold(Crumble.ToLowerInvariant(), 1299, "mock-p-1001"));
        Assert.Equal([(0, "cat", "grocerySnacks", true)], Outcomes(await AskAsync(factory, "carol", lower, ai: false)));
    }

    /// <summary>A plain sub keeps serving across lists; a main's Other and a "none fits" only under the list they were
    /// given under, for a new sub may fit better; a key that left the list serves nothing.</summary>
    [Fact]
    public void A_kept_answer_serves_only_as_long_as_the_list_allows()
    {
        var now = ReaderCatalog.Bundled;
        var grown = ReaderCatalog.Build("""{"categories":[{"id":"groceryNuts","parentId":"grocery","names":{"en":"Nuts & Seeds"},"txTypes":["expense"]}]}""");
        var shrunk = ReaderCatalog.Build("""{"categories":[{"id":"grocerySnacks","deleted":true}]}""");
        Assert.NotEqual(now.Version, grown.Version);
        CachedProductCategory Entry(string outcome, string? key, string version) => new()
        {
            Provider = Shop, ProductKey = "id:mock-p-1001", NameMark = "x", Outcome = outcome, CategoryKey = key, CatalogVersion = version, Model = "m",
        };

        var sub = Entry("cat", "grocerySnacks", now.Version);
        Assert.Equal((true, true, false), (ProductCategoryCache.Serves(sub, now), ProductCategoryCache.Serves(sub, grown), ProductCategoryCache.Serves(sub, shrunk)));
        var other = Entry("cat", "groceries", now.Version);
        Assert.Equal((true, false), (ProductCategoryCache.Serves(other, now), ProductCategoryCache.Serves(other, grown)));
        var none = Entry("none", null, now.Version);
        Assert.Equal((true, false), (ProductCategoryCache.Serves(none, now), ProductCategoryCache.Serves(none, grown)));
        Assert.False(ProductCategoryCache.Serves(Entry("cat", "made-up", now.Version), now));
        Assert.False(ProductCategoryCache.Serves(Entry("failed", null, now.Version), now));
    }

    [Fact]
    public async Task An_answer_the_memory_no_longer_serves_is_asked_again_and_written_over()
    {
        await using var factory = Factory();
        await InDbAsync(factory, async db =>
        {
            db.ProductCategoryCache.Add(new CachedProductCategory
            {
                Provider = Shop, ProductKey = "id:mock-p-1002", NameMark = ProductCategoryCache.NameMarkOf(Stamps),
                Outcome = "none", CatalogVersion = "0", Model = "an-older-model", UpdatedAt = new DateOnly(2026, 1, 5), Hits = 7,
            });
            await db.SaveChangesAsync();
        });
        var alices = await FetchedHereAsync(factory, "alice", "A-1", new Sold(Stamps, 1100, "mock-p-1002"));

        Assert.Empty(Outcomes(await AskAsync(factory, "alice", alices, ai: false)));
        Assert.Equal([(0, "none", null, false)], Outcomes(await AskAsync(factory, "alice", alices)));
        var entry = Assert.Single(await MemoryAsync(factory));
        Assert.Equal(("none", ReaderCatalog.Bundled.Version, "scripted-model", 0, Today), (entry.Outcome, entry.CatalogVersion, entry.Model, entry.Hits, entry.UpdatedAt));
    }

    /// <summary>The counts are statistics: another request that dropped the entry meanwhile never fails this one.</summary>
    [Fact]
    public async Task Saving_what_the_memory_served_never_fails_the_request()
    {
        await using var factory = Factory();
        await AskAsync(factory, "alice", await FetchedHereAsync(factory, "alice", "A-1", new Sold(Crumble, 1299, "mock-p-1001")));
        var bobs = await FetchedHereAsync(factory, "bob", "B-1", new Sold(Crumble, 1299, "mock-p-1001"), new Sold(Chickpeas, 178, "mock-p-2001"));
        var answer = factory.Reader.Lines;
        factory.Reader.Lines = (receipt, asked) =>
        {
            using var scope = factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.ProductCategoryCache.RemoveRange(db.ProductCategoryCache.ToList());
            db.SaveChanges();
            return answer(receipt, asked);
        };

        var reply = await AskAsync(factory, "bob", bobs);

        Assert.Equal("ok", reply.GetProperty("state").GetString());
        Assert.Equal([(0, "cat", "grocerySnacks", true), (1, "cat", "groceryVegetables", false)], Outcomes(reply));
    }

    /// <summary>A scan is read afresh every time; a line whose id is no id names no product.</summary>
    [Fact]
    public async Task A_photo_or_a_line_without_a_real_product_id_never_reads_the_memory()
    {
        await using var factory = Factory();
        await AskAsync(factory, "alice", await FetchedHereAsync(factory, "alice", "A-1", new Sold(Crumble, 1299, "mock-p-1001")));

        var photo = await DeviceReceiptAsync(factory, "bob", ProductCategoryCache.PhotoSource, new Sold(Crumble, 1299, "mock-p-1001"));
        var unclean = await DeviceReceiptAsync(factory, "carol", Shop, new Sold(Crumble, 1299, "mock p 1001"));
        Assert.Empty(Outcomes(await AskAsync(factory, "bob", photo, ai: false)));
        Assert.Empty(Outcomes(await AskAsync(factory, "carol", unclean, ai: false)));
        Assert.Equal([(0, "cat", "grocerySnacks", false)], Outcomes(await AskAsync(factory, "bob", photo)));
        Assert.Equal(2, factory.Reader.Reads);
    }

    [Fact]
    public void A_product_id_is_checked_and_never_repaired()
    {
        Assert.Equal("mock-p-1001", ProductCategoryCache.ProductIdOf("  mock-p-1001 "));
        Assert.Equal("sku:12/34_5.6", ProductCategoryCache.ProductIdOf("sku:12/34_5.6"));
        Assert.Equal(new string('7', ProductCategoryCache.MaxProductId), ProductCategoryCache.ProductIdOf(new string('7', ProductCategoryCache.MaxProductId)));
        foreach (var bad in new[] { null, "", "   ", "mock p 1001", "mock-p-1001?", "äpfel-1", new string('7', ProductCategoryCache.MaxProductId + 1) })
        {
            Assert.Null(ProductCategoryCache.ProductIdOf(bad));
        }
    }
}
