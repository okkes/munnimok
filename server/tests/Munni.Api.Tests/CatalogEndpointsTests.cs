using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Munni.Api.Admin;

namespace Munni.Api.Tests;

public class CatalogEndpointsTests : IClassFixture<AdminApiFactory>
{
    private readonly AdminApiFactory _factory;

    public CatalogEndpointsTests(AdminApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string? sub, string? scope = null)
    {
        var client = _factory.CreateClient();
        if (sub is not null)
        {
            client.DefaultRequestHeaders.Add("X-User-Sub", sub);
            client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        }
        if (scope is not null) client.DefaultRequestHeaders.Add("X-User-Scope", scope);
        return client;
    }

    private static readonly string[] AhPatterns = ["albert heijn", "AH to go"];
    private static readonly string[] ShippedAh = ["albert\\s*heijn", "\\bah\\b"];
    private static readonly string[] ShippedBol = ["bol\\.com", "\\bbol\\b"];
    private static readonly string[] ShippedMediaMarkt = ["media\\s*markt"];
    private static readonly string[] ShippedAmazon = ["amazon", "\\bamzn\\b"];

    private static object Category(string id = "groceries") =>
        new { id, names = new { en = "Groceries", nl = "Boodschappen", tr = "Market" }, icon = "cart-outline", txTypes = new[] { "expense" } };

    private static object Payload(int expectedVersion, string keyword = "padel") => new
    {
        expectedVersion,
        categories = new[] { Category() },
        keywords = new[] { new { catId = "hobby", keywords = new[] { keyword } } },
        stores = new[] { new { id = "ah", patterns = AhPatterns } },
    };

    private async Task<int> CurrentVersionAsync()
    {
        var read = await ClientFor(null).GetAsync("/catalog");
        return read.StatusCode == HttpStatusCode.NoContent
            ? 0
            : JsonDocument.Parse(await read.Content.ReadAsStringAsync()).RootElement.GetProperty("version").GetInt32();
    }

    private async Task<HttpResponseMessage> PublishAsync(HttpClient admin, string keyword = "padel") =>
        await admin.PutAsJsonAsync("/admin/catalog", Payload(await CurrentVersionAsync(), keyword));

    // its own host: the class's shared one has a document as soon as another test has published
    [Fact]
    public async Task NoDocumentYet_ReadIsNoContent()
    {
        await using var untouched = new AdminApiFactory();
        using var client = untouched.CreateClient();
        var response = await client.GetAsync("/catalog");
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
    }

    [Fact]
    public async Task NonAdmin_CannotPublish()
    {
        var client = ClientFor("plain-user");
        await client.GetAsync("/me");
        var response = await client.PutAsJsonAsync("/admin/catalog", Payload(0));
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Publish_BumpsVersion_AndServesWithEtag()
    {
        var admin = ClientFor("the-admin", "admin");
        var first = await PublishAsync(admin);
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        var second = await PublishAsync(admin, "tennis");
        var v2 = JsonDocument.Parse(await second.Content.ReadAsStringAsync()).RootElement.GetProperty("version").GetInt32();

        var read = await ClientFor(null).GetAsync("/catalog");
        Assert.Equal(HttpStatusCode.OK, read.StatusCode);
        var etag = read.Headers.ETag!.Tag;
        Assert.Contains($"catalog-v{v2}", etag);
        var doc = JsonDocument.Parse(await read.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(v2, doc.GetProperty("version").GetInt32());
        Assert.Equal("tennis", doc.GetProperty("keywords")[0].GetProperty("keywords")[0].GetString());
        var store = doc.GetProperty("stores")[0];
        Assert.Equal("ah", store.GetProperty("id").GetString());
        Assert.Equal(2, store.GetProperty("patterns").GetArrayLength());

        var cached = ClientFor(null);
        cached.DefaultRequestHeaders.TryAddWithoutValidation("If-None-Match", etag);
        var revalidated = await cached.GetAsync("/catalog");
        Assert.Equal(HttpStatusCode.NotModified, revalidated.StatusCode);
    }

    [Fact]
    public async Task APublishReplacesTheAnswerTheReadKeeps()
    {
        var admin = ClientFor("the-admin", "admin");
        await PublishAsync(admin, "padel");
        // the read keeps its answer between publishes: this one is what a later read must not serve again
        var before = await ClientFor(null).GetAsync("/catalog");

        var published = await PublishAsync(admin, "squash");
        var version = JsonDocument.Parse(await published.Content.ReadAsStringAsync()).RootElement.GetProperty("version").GetInt32();

        var after = await ClientFor(null).GetAsync("/catalog");
        Assert.Contains($"catalog-v{version}", after.Headers.ETag!.Tag);
        Assert.NotEqual(before.Headers.ETag!.Tag, after.Headers.ETag!.Tag);
        var doc = JsonDocument.Parse(await after.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal("squash", doc.GetProperty("keywords")[0].GetProperty("keywords")[0].GetString());
    }

    [Fact]
    public async Task Publish_IsTheWholeDocument_EverySectionAnArray()
    {
        var admin = ClientFor("the-admin", "admin");
        var empty = Array.Empty<object>();
        var expectedVersion = await CurrentVersionAsync();
        Assert.Equal(HttpStatusCode.BadRequest,
            (await admin.PutAsJsonAsync("/admin/catalog", new { expectedVersion, categories = "nope", keywords = empty, stores = empty })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await admin.PutAsJsonAsync("/admin/catalog", new { expectedVersion, categories = empty, keywords = empty, stores = "ah" })).StatusCode);
        // a publish that leaves a section out would silently erase it
        Assert.Equal(HttpStatusCode.BadRequest,
            (await admin.PutAsJsonAsync("/admin/catalog", new { expectedVersion, categories = empty, keywords = empty })).StatusCode);
        Assert.Equal(HttpStatusCode.OK,
            (await admin.PutAsJsonAsync("/admin/catalog", new { expectedVersion, categories = empty, keywords = empty, stores = empty })).StatusCode);
    }

    [Fact]
    public async Task A_publish_from_an_older_version_is_refused_with_the_current_one()
    {
        var admin = ClientFor("the-admin", "admin");
        var opened = await CurrentVersionAsync();
        Assert.Equal(HttpStatusCode.OK, (await admin.PutAsJsonAsync("/admin/catalog", Payload(opened, "first"))).StatusCode);

        var second = await admin.PutAsJsonAsync("/admin/catalog", Payload(opened, "second"));

        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        var body = JsonDocument.Parse(await second.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(CatalogEndpoints.VersionConflict, body.GetProperty("error").GetString());
        Assert.Equal(opened + 1, body.GetProperty("version").GetInt32());
        var served = JsonDocument.Parse(await (await ClientFor(null).GetAsync("/catalog")).Content.ReadAsStringAsync()).RootElement;
        Assert.Equal("first", served.GetProperty("keywords")[0].GetProperty("keywords")[0].GetString());
    }

    [Fact]
    public async Task A_publish_that_names_no_version_is_refused()
    {
        var admin = ClientFor("the-admin", "admin");
        var response = await admin.PutAsJsonAsync("/admin/catalog", new
        {
            categories = new[] { Category() },
            keywords = Array.Empty<object>(),
            stores = Array.Empty<object>(),
        });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task An_invalid_entry_is_refused_with_its_name_and_reason_and_nothing_is_stored()
    {
        var admin = ClientFor("the-admin", "admin");
        var version = await CurrentVersionAsync();

        var response = await admin.PutAsJsonAsync("/admin/catalog", new
        {
            expectedVersion = version,
            categories = Array.Empty<object>(),
            keywords = Array.Empty<object>(),
            stores = new[] { new { id = "jumbo" } },
        });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.GetProperty("error").GetString();
        Assert.Equal("store \"jumbo\" needs a list of patterns", error);
        Assert.Equal(version, await CurrentVersionAsync());
    }

    private static string? Problem(object? categories = null, object? keywords = null, object? stores = null) =>
        CatalogValidation.Problem(
            JsonSerializer.SerializeToElement(categories ?? Array.Empty<object>()),
            JsonSerializer.SerializeToElement(keywords ?? Array.Empty<object>()),
            JsonSerializer.SerializeToElement(stores ?? Array.Empty<object>()));

    private static object[] Stores(params string[] patterns) => [new { id = "ah", patterns }];

    private static readonly string[] Padel = ["padel"];

    [Fact]
    public void Every_entry_kind_is_checked_for_what_the_app_needs()
    {
        Assert.Null(Problem(new[] { Category() }, new[] { new { catId = "hobby", keywords = Padel } }, Stores("albert heijn")));

        Assert.Contains("needs names in en, nl and tr", Problem(new[] { new { id = "groceries", icon = "cart" } }));
        Assert.Contains("needs a name in tr", Problem(new[] { new { id = "groceries", names = new { en = "Groceries", nl = "Boodschappen" }, icon = "cart" } }));
        Assert.Contains("needs an icon", Problem(new[] { new { id = "groceries", names = new { en = "G", nl = "B", tr = "M" } } }));
        Assert.Contains("needs an id", Problem(new[] { new { id = "no spaces", names = new { en = "G", nl = "B", tr = "M" }, icon = "cart" } }));
        Assert.Equal("category \"groceries\" is listed twice", Problem(new[] { Category(), Category() }));
        Assert.Contains("parentId", Problem(new[] { new { id = "groceries", parentId = "groceries", names = new { en = "G", nl = "B", tr = "M" }, icon = "cart" } }));
        Assert.Contains("deleted", Problem(new[] { new { id = "groceries", names = new { en = "G", nl = "B", tr = "M" }, icon = "cart", deleted = "yes" } }));

        Assert.Contains("needs a list of keywords", Problem(keywords: new[] { new { catId = "hobby" } }));
        Assert.Contains("needs a catId", Problem(keywords: new[] { new { keywords = Padel } }));

        Assert.Equal("store \"ah\" is listed twice", Problem(stores: new[] { new { id = "ah", patterns = AhPatterns }, new { id = "ah", patterns = AhPatterns } }));
        Assert.Contains("not a valid regular expression", Problem(stores: Stores("albert (heijn")));
        Assert.Contains("longer than", Problem(stores: Stores(new string('a', CatalogValidation.MaxPatternLength + 1))));
        Assert.Contains("repeats a group", Problem(stores: Stores("(a+)+$")));
    }

    [Theory]
    [InlineData("(a+)+", true)]
    [InlineData("(\\s*ah)*", true)]
    [InlineData("(?:x|y{2,})+", true)]
    [InlineData("((a)+)+", true)]
    [InlineData("(a|b)+", false)]
    [InlineData("(?:media)?\\s*markt", false)]
    [InlineData("albert\\s*heijn|\\bah\\b", false)]
    [InlineData("\\(a+\\)+", false)]
    [InlineData("[(a+)]+", false)]
    public void A_repeated_group_that_repeats_inside_is_the_refused_shape(string pattern, bool refused) =>
        Assert.Equal(refused, CatalogValidation.RepeatsARepeatingGroup(pattern));

    /// <summary>The catalog every app ships with, as the console keeps it; read from the checkout, so it is the real one.</summary>
    private static JsonElement BundledCatalog()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "apps", "admin", "src", "generated", "bundledCatalog.json");
            if (File.Exists(path)) return JsonDocument.Parse(File.ReadAllText(path)).RootElement;
        }
        throw new FileNotFoundException("apps/admin/src/generated/bundledCatalog.json is not above the test's folder");
    }

    [Fact]
    public void The_default_catalog_and_the_apps_own_store_patterns_validate()
    {
        var bundled = BundledCatalog();
        // the merchant fingerprints the app ships (apps/web/src/domain/storeReceipts.ts)
        var stores = JsonSerializer.SerializeToElement(new[]
        {
            new { id = "ah", patterns = ShippedAh },
            new { id = "bol", patterns = ShippedBol },
            new { id = "mediamarkt-nl", patterns = ShippedMediaMarkt },
            new { id = "amazon-nl", patterns = ShippedAmazon },
        });

        Assert.Null(CatalogValidation.Problem(bundled.GetProperty("categories"), bundled.GetProperty("keywords"), stores));
    }
}
