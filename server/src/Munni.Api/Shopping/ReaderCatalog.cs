using System.Data.Common;
using System.Globalization;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Munni.Api.Admin;
using Munni.Api.Data;

namespace Munni.Api.Shopping;

/// <summary>A category the reader may answer with: a sub of an everyday expense main, named in English.</summary>
public sealed record ReaderEntry(string Key, string Main, string MainName, string Name, bool Other, string? About);

/// one list for every space, person and language, so one answer per line holds wherever the receipt is read; a space's
/// own categories never reach the reader
public sealed class ReaderCatalog
{
    private const string Resource = "Munni.Api.Shopping.reader-categories.json";
    private const string OtherSuffix = "Other";

    private static readonly Lazy<CatalogFile> Bundle = new(() =>
    {
        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(Resource)
            ?? throw new InvalidOperationException("reader-categories.json resource missing");
        return JsonSerializer.Deserialize<CatalogFile>(stream)!;
    });

    private static readonly Lazy<ReaderCatalog> BundledCatalog = new(() => Build(null));

    private readonly Dictionary<string, ReaderEntry> _byKey;

    private ReaderCatalog(int rules, List<ReaderEntry> entries)
    {
        Entries = entries;
        _byKey = entries.ToDictionary(e => e.Key, StringComparer.Ordinal);
        Keys = entries.Select(e => e.Key).ToList();
        KeyEnum = JsonSerializer.SerializeToElement(Keys);
        PromptText = Prompt(entries);
        Version = VersionOf(rules, entries);
    }

    /// <summary>The list as the app bundles it, without what the operator published since.</summary>
    public static ReaderCatalog Bundled => BundledCatalog.Value;

    public IReadOnlyList<ReaderEntry> Entries { get; }

    public IReadOnlyList<string> Keys { get; }

    /// <summary>The keys as a JSON array, for the answer's schema: the model cannot name a key outside it.</summary>
    public JsonElement KeyEnum { get; }

    public string PromptText { get; }

    /// <summary>Changes with every entry and with the rules: an answer given under another version may be asked again.</summary>
    public string Version { get; }

    public bool Has(string? key) => key is not null && _byKey.ContainsKey(key);

    public bool IsOther(string key) => _byKey.TryGetValue(key, out var entry) && entry.Other;

    public string? MainOf(string key) => _byKey.TryGetValue(key, out var entry) ? entry.Main : null;

    /// <summary>The key that stands for a main as a whole; null when the list has none for it.</summary>
    public string? OtherOf(string main) => Entries.FirstOrDefault(e => e.Main == main && e.Other)?.Key;

    /// <summary>The bundled list with the operator's published catalogue over it: a name it gives wins, a category it
    /// hides or tombstones leaves, a sub it adds under one of these mains joins before the main's Other.</summary>
    public static ReaderCatalog Build(string? publishedJson)
    {
        var file = Bundle.Value;
        var published = Published.Read(publishedJson);
        var known = file.Mains.SelectMany(m => m.Subs.Select(s => s.Key).Prepend(m.Key)).ToHashSet(StringComparer.Ordinal);
        var entries = new List<ReaderEntry>();
        foreach (var main in file.Mains)
        {
            var over = published.Of(main.Key);
            if (over?.Gone == true) continue;
            var mainName = over?.Name ?? main.Name;
            var kept = main.Subs
                .Where(sub => published.Of(sub.Key)?.Gone != true)
                .Select(sub => new ReaderEntry(sub.Key, main.Key, mainName, published.Of(sub.Key)?.Name ?? sub.Name, sub.Other, sub.About));
            var added = published.AddedUnder(main.Key, known)
                .Select(add => new ReaderEntry(add.Id, main.Key, mainName, add.Name!, add.Id.EndsWith(OtherSuffix, StringComparison.Ordinal), null));
            var subs = kept.Concat(added).ToList();
            // a main's Other closes its list, as the app's pickers order it
            entries.AddRange(subs.Where(s => !s.Other).Concat(subs.Where(s => s.Other)));
        }
        return new ReaderCatalog(file.Rules, entries);
    }

    private static string Prompt(List<ReaderEntry> entries)
    {
        var text = new StringBuilder("Categories (key — Main › Sub: what it covers). [Other] marks a main's Other key, which stands for the main as a whole.\n");
        foreach (var entry in entries)
        {
            text.Append("- ").Append(entry.Key).Append(" — ").Append(entry.MainName).Append(" › ").Append(entry.Name);
            if (entry.Other) text.Append(" [Other]");
            if (entry.About is { } about) text.Append(": ").Append(about);
            text.Append('\n');
        }
        return text.ToString();
    }

    private static string VersionOf(int rules, List<ReaderEntry> entries)
    {
        var canonical = new StringBuilder("rules ").Append(rules.ToString(CultureInfo.InvariantCulture)).Append('\n');
        foreach (var e in entries)
        {
            canonical.Append(e.Key).Append('\u001f').Append(e.Main).Append('\u001f').Append(e.MainName).Append('\u001f')
                .Append(e.Name).Append('\u001f').Append(e.About).Append('\u001f').Append(e.Other ? '1' : '0').Append('\n');
        }
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(canonical.ToString())))[..8];
    }

    private sealed record CatalogFile(
        [property: JsonPropertyName("rules")] int Rules,
        [property: JsonPropertyName("mains")] List<FileMain> Mains);

    private sealed record FileMain(
        [property: JsonPropertyName("key")] string Key,
        [property: JsonPropertyName("name")] string Name,
        [property: JsonPropertyName("subs")] List<FileSub> Subs);

    private sealed record FileSub(
        [property: JsonPropertyName("key")] string Key,
        [property: JsonPropertyName("name")] string Name,
        [property: JsonPropertyName("other")] bool Other = false,
        [property: JsonPropertyName("about")] string? About = null);

    /// <summary>One category of the operator's document, as far as the reader's list cares.</summary>
    private sealed record Change(string Id, string? ParentId, string? Name, bool Gone, bool Main, bool Expense);

    /// the operator's document is the admin console's, read leniently: a document the reader cannot read changes nothing
    private sealed class Published(List<Change> changes)
    {
        private readonly Dictionary<string, Change> _byId = changes.GroupBy(c => c.Id, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.Last(), StringComparer.Ordinal);

        public Change? Of(string id) => _byId.GetValueOrDefault(id);

        public IEnumerable<Change> AddedUnder(string main, HashSet<string> known) =>
            _byId.Values.Where(c => c.ParentId == main && !known.Contains(c.Id) && !c.Gone && !c.Main && c.Expense && c.Name is not null);

        public static Published Read(string? json)
        {
            if (string.IsNullOrWhiteSpace(json)) return new Published([]);
            try
            {
                using var doc = JsonDocument.Parse(json);
                if (doc.RootElement.ValueKind != JsonValueKind.Object
                    || !doc.RootElement.TryGetProperty("categories", out var categories)
                    || categories.ValueKind != JsonValueKind.Array) return new Published([]);
                return new Published(categories.EnumerateArray().Select(ChangeOf).OfType<Change>().ToList());
            }
            catch (JsonException)
            {
                return new Published([]);
            }
        }

        private static Change? ChangeOf(JsonElement category)
        {
            if (category.ValueKind != JsonValueKind.Object || Text(category, "id") is not { } id) return null;
            var name = category.TryGetProperty("names", out var names) && names.ValueKind == JsonValueKind.Object ? Text(names, "en") : null;
            var expense = !category.TryGetProperty("txTypes", out var types) || types.ValueKind != JsonValueKind.Array
                || types.EnumerateArray().Any(t => t.ValueKind == JsonValueKind.String && t.GetString() == "expense");
            return new Change(id, Text(category, "parentId"), name, Flag(category, "deleted") || Flag(category, "hidden"), Flag(category, "isParent"), expense);
        }

        private static string? Text(JsonElement element, string property) =>
            element.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 0 } text ? text.Trim() : null;

        private static bool Flag(JsonElement element, string property) =>
            element.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.True;
    }
}

/// the operator's document changes only when published; a publish drops the cached list (CatalogEndpoints)
public sealed class ReaderCatalogSource(IMemoryCache cache)
{
    public const string CacheKey = "readerCatalog";

    public async Task<ReaderCatalog> CurrentAsync(AppDbContext db, CancellationToken ct) =>
        (await cache.GetOrCreateAsync(CacheKey, async entry =>
        {
            // a row that changed behind the api's back (a restore) is picked up without a restart
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
            var json = await db.AppSettings.AsNoTracking().Where(s => s.Key == CatalogEndpoints.SettingKey).Select(s => s.Value).FirstOrDefaultAsync(ct);
            return ReaderCatalog.Build(json);
        }))!;

    /// <summary>The version /health names, none where the reader is off: a database that does not answer leaves it
    /// unsaid rather than failing the health check, which works without one.</summary>
    public async Task<string?> VersionAsync(bool reading, AppDbContext db, CancellationToken ct)
    {
        if (!reading) return null;
        try
        {
            return (await CurrentAsync(db, ct)).Version;
        }
        catch (Exception e) when (e is DbException or InvalidOperationException or TimeoutException)
        {
            return null;
        }
    }
}
