using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Data;
using Munni.Api.Shopping;

namespace Munni.Api.Tests;

/// the reader answers from one English list of munni's own — every everyday expense main with its subs, the same
/// for every space, person and language — which the operator's published catalogue may rename, thin or extend
public class ReaderCatalogTests
{
    private static readonly string[] Bookkeeping = ["grocery", "reimbursed", "expenseReimburse", "fundingOut", "salary", "savingDeposit", "transferOut", "uncategorized", "balanceAdjustment"];

    private static readonly string[] EveryMain =
        ["Housing", "Transportation", "Groceries", "Eating out", "Personal Care", "Entertainment", "Sport", "Shopping", "Holiday", "Education", "Healthcare", "Pet", "Extra"];

    private static readonly string[] Overlapping =
        ["groceryCoffee", "coffee", "groceryAlcohol", "alcohol", "groceryBreakfast", "breakfast", "grocerySnacks", "sweets", "groceryToiletries", "toiletry", "beautyProduct", "groceryHousehold", "homeGoods", "groceryBread", "groceryVegetables", "groceryCooking"];

    [Fact]
    public void The_list_is_every_everyday_expense_main_with_its_subs_and_none_of_munnis_bookkeeping()
    {
        var catalog = ReaderCatalog.Bundled;

        Assert.Equal(104, catalog.Keys.Count);
        Assert.Equal(catalog.Keys.Count, catalog.Keys.Distinct().Count());
        Assert.Equal(EveryMain, catalog.Entries.Select(e => e.MainName).Distinct());
        // every main can be answered as a whole: its Other, and only one
        Assert.All(catalog.Entries.GroupBy(e => e.Main), main => Assert.Single(main, e => e.Other));
        Assert.All(Bookkeeping, key => Assert.False(catalog.Has(key)));
        Assert.False(catalog.Has(null));

        Assert.True(catalog.IsOther("groceries"));
        Assert.True(catalog.IsOther("consumptionOther"));
        Assert.False(catalog.IsOther("grocerySnacks"));
        Assert.Equal("grocery", catalog.MainOf("grocerySnacks"));
        Assert.Equal("shopping", catalog.MainOf("electronics"));
        Assert.Null(catalog.MainOf("made-up"));
        Assert.Equal(JsonSerializer.Serialize(catalog.Keys), catalog.KeyEnum.GetRawText());
        // the categories whose meanings overlap say what they cover
        Assert.All(Overlapping, key => Assert.NotNull(catalog.Entries.Single(e => e.Key == key).About));
    }

    /// <summary>A USB cable from a supermarket: whatever the merchant, every main is on the list the reader gets, each sub
    /// under its full path.</summary>
    [Fact]
    public void Every_main_is_offered_whatever_the_merchant_and_each_key_under_its_full_path()
    {
        var prompt = ReaderCatalog.Bundled.PromptText;

        Assert.Contains("- electronics — Shopping › Electronic: cables, chargers", prompt);
        Assert.Contains("- groceries — Groceries › Other [Other]\n", prompt);
        Assert.Contains("- restaurants — Eating out › Dining out: meals", prompt);
        Assert.Contains("- groceryReadyMeals — Groceries › Ready-to-Eat Meals: ready meals, frozen pizza", prompt);
        Assert.All(ReaderCatalog.Bundled.Keys, key => Assert.Contains($"- {key} — ", prompt));
    }

    [Fact]
    public void The_version_is_the_same_for_the_same_list_and_moves_with_it()
    {
        var bundled = ReaderCatalog.Bundled.Version;

        Assert.Matches("^[0-9a-f]{8}$", bundled);
        Assert.Equal(bundled, ReaderCatalog.Build(null).Version);
        // a document the reader cannot read, or one that changes nothing of its list, leaves it as it is
        Assert.Equal(bundled, ReaderCatalog.Build("not json").Version);
        Assert.Equal(bundled, ReaderCatalog.Build("""{"version":3,"categories":[{"id":"salary","names":{"en":"Pay"}}]}""").Version);
        Assert.NotEqual(bundled, ReaderCatalog.Build("""{"categories":[{"id":"groceryFruit","names":{"en":"Fresh fruit"}}]}""").Version);
    }

    private const string Published =
        """
        {
          "version": 4,
          "categories": [
            { "id": "grocerySnacks", "names": { "en": "Sweet snacks", "nl": "Zoete snacks", "tr": "Tatlı atıştırmalık" } },
            { "id": "grocery", "names": { "en": "Food shopping" } },
            { "id": "tobacco", "deleted": true },
            { "id": "pet", "hidden": true },
            { "id": "groceryBaby", "parentId": "grocery", "names": { "en": "Baby food" }, "txTypes": ["expense"] },
            { "id": "groceryExtraOther", "parentId": "grocery", "names": { "en": "Leftovers" } },
            { "id": "groceryGone", "parentId": "grocery", "names": { "en": "Gone" }, "deleted": true },
            { "id": "groceryNameless", "parentId": "grocery" },
            { "id": "groceryEarned", "parentId": "grocery", "names": { "en": "Earned" }, "txTypes": ["income"] },
            { "id": "fundingGift", "parentId": "funding", "names": { "en": "Gift" } },
            { "id": "brandNewMain", "isParent": true, "names": { "en": "New" }, "txTypes": ["expense"] }
          ]
        }
        """;

    [Fact]
    public void The_operators_catalogue_renames_hides_and_adds_under_the_same_mains()
    {
        var catalog = ReaderCatalog.Build(Published);

        Assert.NotEqual(ReaderCatalog.Bundled.Version, catalog.Version);
        Assert.Contains("- grocerySnacks — Food shopping › Sweet snacks: biscuits", catalog.PromptText);
        Assert.False(catalog.Has("tobacco"));
        Assert.False(catalog.Has("petFood"));
        Assert.DoesNotContain(catalog.Entries, e => e.Main == "pet");
        // an addition joins before the main's Other; one named as an Other closes the list after it
        Assert.Equal(GroceryTail, catalog.Entries.Where(e => e.Main == "grocery").Select(e => e.Key).TakeLast(4));
        Assert.True(catalog.IsOther("groceryExtraOther"));
        Assert.Equal("grocery", catalog.MainOf("groceryBaby"));
        // a tombstone, a nameless entry, income, munni's bookkeeping and a main of its own stay off the list
        Assert.All(OffTheList, key => Assert.False(catalog.Has(key)));
    }

    private static readonly string[] GroceryTail = ["groceryVegetables", "groceryBaby", "groceries", "groceryExtraOther"];

    private static readonly string[] OnePhoto = ["data:image/jpeg;base64,/9j/4AAQ"];

    private static readonly string[] OffTheList = ["groceryGone", "groceryNameless", "groceryEarned", "fundingGift", "brandNewMain"];

    /// <summary>/health names the list the reader answers from; the operator's publish moves it at once, and the next
    /// reading is asked with the new list.</summary>
    [Fact]
    public async Task The_health_check_names_the_list_and_a_publish_moves_it()
    {
        await using var factory = new ReceiptReadApiFactory();
        var anonymous = factory.CreateClient();
        async Task<string?> ListAsync() =>
            (await anonymous.GetFromJsonAsync<JsonElement>("/health")).GetProperty("capabilities").GetProperty("receiptAiCatalog").GetString();

        Assert.Equal(ReaderCatalog.Bundled.Version, await ListAsync());

        var admin = factory.CreateClient();
        admin.DefaultRequestHeaders.Add("X-User-Sub", "the-admin");
        admin.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        admin.DefaultRequestHeaders.Add("X-User-Scope", "admin");
        var publish = await admin.PutAsJsonAsync("/admin/catalog", new
        {
            expectedVersion = 0,
            categories = new[] { new { id = "groceryBaby", parentId = "grocery", names = new { en = "Baby food", nl = "Babyvoeding", tr = "Bebek maması" }, icon = "baby-bottle-outline" } },
            keywords = Array.Empty<object>(),
            stores = Array.Empty<object>(),
        });
        Assert.Equal(HttpStatusCode.OK, publish.StatusCode);

        string stored;
        using (var scope = factory.Services.CreateScope())
        {
            stored = (await scope.ServiceProvider.GetRequiredService<AppDbContext>().AppSettings.FindAsync("catalog"))!.Value;
        }
        var expected = ReaderCatalog.Build(stored).Version;
        Assert.NotEqual(ReaderCatalog.Bundled.Version, expected);
        Assert.Equal(expected, await ListAsync());

        admin.DefaultRequestHeaders.Remove("X-User-Scope");
        var read = await admin.PostAsJsonAsync("/receipts/read", new { images = OnePhoto });
        var receipt = (await read.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("receipt");
        Assert.Equal(expected, receipt.GetProperty("catalog").GetString());
        Assert.True(factory.Reader.LastCatalog!.Has("groceryBaby"));
    }

    [Fact]
    public async Task Without_a_reader_the_health_check_names_no_list()
    {
        await using var factory = new ReceiptReadApiFactory { Key = "" };
        var health = await factory.CreateClient().GetFromJsonAsync<JsonElement>("/health");
        Assert.Equal(JsonValueKind.Null, health.GetProperty("capabilities").GetProperty("receiptAiCatalog").ValueKind);
    }
}
