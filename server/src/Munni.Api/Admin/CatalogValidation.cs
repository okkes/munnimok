using System.Text.Json;
using System.Text.RegularExpressions;

namespace Munni.Api.Admin;

// every device takes the published catalog as it is: an entry the app cannot use is refused here, whichever console sent
// it, and the refusal names the entry and the reason
public static partial class CatalogValidation
{
    public const int MaxPatternLength = 200;
    public const int MaxNameLength = 100;
    public const int MaxKeywordLength = 100;
    private const int MaxIconLength = 64;

    private static readonly string[] Languages = ["en", "nl", "tr"];
    private static readonly string[] Flags = ["deleted", "hidden", "isParent", "positive"];
    private static readonly string[] Texts = ["color", "direction"];

    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")]
    private static partial Regex IdFormat();

    private const string IdRule = "letters, digits, '-' or '_', at most 64";

    public static string? Problem(JsonElement categories, JsonElement keywords, JsonElement stores)
    {
        if (categories.ValueKind != JsonValueKind.Array || keywords.ValueKind != JsonValueKind.Array || stores.ValueKind != JsonValueKind.Array)
            return "categories, keywords and stores must be arrays";
        return CategoriesProblem(categories) ?? KeywordsProblem(keywords) ?? StoresProblem(stores);
    }

    private static string? Id(JsonElement value) =>
        value.ValueKind == JsonValueKind.String && value.GetString() is { } id && IdFormat().IsMatch(id) ? id : null;

    private static string? Id(JsonElement entry, string property) =>
        entry.TryGetProperty(property, out var value) ? Id(value) : null;

    private static bool Absent(JsonElement entry, string property, out JsonElement value) =>
        !entry.TryGetProperty(property, out value) || value.ValueKind == JsonValueKind.Null;

    private static bool IsText(JsonElement value, int maxLength) =>
        value.ValueKind == JsonValueKind.String && value.GetString() is { } text && !string.IsNullOrWhiteSpace(text) && text.Length <= maxLength;

    private static string? CategoriesProblem(JsonElement categories)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var index = 0;
        foreach (var category in categories.EnumerateArray())
        {
            index++;
            if (category.ValueKind != JsonValueKind.Object) return $"category {index} is not an object";
            if (Id(category, "id") is not { } id) return $"category {index} needs an id ({IdRule})";
            var at = $"category \"{id}\"";
            if (!seen.Add(id)) return $"{at} is listed twice";
            if (!Absent(category, "parentId", out var parent) && (Id(parent) is not { } parentId || parentId == id))
                return $"{at} has a parentId that is not another category's id";
            if (!category.TryGetProperty("names", out var names) || names.ValueKind != JsonValueKind.Object)
                return $"{at} needs names in en, nl and tr";
            foreach (var lang in Languages)
            {
                if (!names.TryGetProperty(lang, out var name) || !IsText(name, MaxNameLength))
                    return $"{at} needs a name in {lang} of at most {MaxNameLength} characters";
            }
            if (!category.TryGetProperty("icon", out var icon) || !IsText(icon, MaxIconLength)) return $"{at} needs an icon name";
            if (!Absent(category, "txTypes", out var types) &&
                (types.ValueKind != JsonValueKind.Array || types.EnumerateArray().Any(t => Id(t) is null)))
                return $"{at} has txTypes that are not a list of type names";
            foreach (var flag in Flags)
            {
                if (!Absent(category, flag, out var value) && value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                    return $"{at} has a {flag} that is not true or false";
            }
            foreach (var text in Texts)
            {
                if (!Absent(category, text, out var value) && !IsText(value, MaxIconLength)) return $"{at} has a {text} that is not a short text";
            }
        }
        return null;
    }

    private static string? KeywordsProblem(JsonElement keywords)
    {
        var index = 0;
        foreach (var rule in keywords.EnumerateArray())
        {
            index++;
            if (rule.ValueKind != JsonValueKind.Object) return $"keyword rule {index} is not an object";
            if (Id(rule, "catId") is not { } catId) return $"keyword rule {index} needs a catId ({IdRule})";
            var at = $"keyword rule {index} (\"{catId}\")";
            if (!rule.TryGetProperty("keywords", out var words) || words.ValueKind != JsonValueKind.Array) return $"{at} needs a list of keywords";
            if (words.EnumerateArray().Any(w => !IsText(w, MaxKeywordLength)))
                return $"{at} has a keyword that is empty or longer than {MaxKeywordLength} characters";
        }
        return null;
    }

    private static string? StoresProblem(JsonElement stores)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var index = 0;
        foreach (var rule in stores.EnumerateArray())
        {
            index++;
            if (rule.ValueKind != JsonValueKind.Object) return $"store rule {index} is not an object";
            if (Id(rule, "id") is not { } id) return $"store rule {index} needs an id ({IdRule})";
            var at = $"store \"{id}\"";
            if (!seen.Add(id)) return $"{at} is listed twice";
            if (!rule.TryGetProperty("patterns", out var patterns) || patterns.ValueKind != JsonValueKind.Array) return $"{at} needs a list of patterns";
            foreach (var pattern in patterns.EnumerateArray())
            {
                if (!IsText(pattern, int.MaxValue)) return $"{at} has an empty pattern";
                var text = pattern.GetString()!;
                if (text.Length > MaxPatternLength) return $"{at} has a pattern longer than {MaxPatternLength} characters";
                if (!Compiles(text)) return $"{at} has a pattern that is not a valid regular expression: {text}";
                if (RepeatsARepeatingGroup(text)) return $"{at} has a pattern that repeats a group which repeats itself, which can run without end: {text}";
            }
        }
        return null;
    }

    // compiled only, never run here; the app matches with JavaScript's engine, whose syntax ECMAScript mode is closest to
    private static bool Compiles(string pattern)
    {
        try
        {
            _ = new Regex(pattern, RegexOptions.ECMAScript | RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(100));
            return true;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    /// <summary>A group that is repeated (*, + or {n}) while it holds a quantifier itself, as in (a+)+: the shape that
    /// backtracks without end on a near miss in the app's regular expression engine, which has no time limit.</summary>
    public static bool RepeatsARepeatingGroup(string pattern)
    {
        ArgumentNullException.ThrowIfNull(pattern);
        var holds = new Stack<bool>();
        var inClass = false;
        for (var i = 0; i < pattern.Length; i++)
        {
            var c = pattern[i];
            if (c == '\\')
            {
                i++;
                continue;
            }
            if (inClass)
            {
                inClass = c != ']';
                continue;
            }
            switch (c)
            {
                case '[':
                    inClass = true;
                    break;
                case '(':
                    holds.Push(false);
                    // (?: (?= (?<name> — the ? opens the group's kind, it quantifies nothing
                    if (i + 1 < pattern.Length && pattern[i + 1] == '?') i++;
                    break;
                case ')':
                    var inner = holds.Count > 0 && holds.Pop();
                    if (inner && Repeats(pattern, i + 1)) return true;
                    if (inner) MarkQuantified(holds);
                    break;
                case '*' or '+' or '?':
                    MarkQuantified(holds);
                    break;
                case '{' when i + 1 < pattern.Length && char.IsAsciiDigit(pattern[i + 1]):
                    MarkQuantified(holds);
                    break;
            }
        }
        return false;
    }

    private static bool Repeats(string pattern, int at) =>
        at < pattern.Length &&
        (pattern[at] is '*' or '+' || (pattern[at] == '{' && at + 1 < pattern.Length && char.IsAsciiDigit(pattern[at + 1])));

    private static void MarkQuantified(Stack<bool> holds)
    {
        if (holds.Count == 0) return;
        holds.Pop();
        holds.Push(true);
    }
}
