using System.Globalization;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Munni.Api.Accounts;

/// twin of apps/web/src/domain/predictCategory.ts and keyword-match.ts on the same generated keyword data; both suites
/// read server/tests/fixtures/keyword-prediction-vectors.json
public static class KeywordPredictor
{
    public sealed record Rule(
        [property: JsonPropertyName("lang")] string Lang,
        [property: JsonPropertyName("catId")] string CatId,
        [property: JsonPropertyName("keywords")] List<string> Keywords,
        [property: JsonPropertyName("direction")] string Direction,
        [property: JsonPropertyName("txType")] string TxType);

    public sealed record Prediction(string CatId, string TxType);

    /// up to here a keyword is an abbreviation ("ns", "bus"): it counts only between spaces, or a reference code holds it
    private const int Abbreviation = 3;
    /// from here a keyword may open or close a longer word: Dutch writes compounds as one ("buurtsupermarkt").
    /// A shorter one sits inside unrelated words too ("action" in "transaction")
    private const int Compound = 8;

    private static readonly Lazy<List<(string Keyword, Rule Rule)>> Candidates = new(() =>
    {
        using var stream = Assembly.GetExecutingAssembly()
            .GetManifestResourceStream("Munni.Api.Accounts.keyword-rules.json")
            ?? throw new InvalidOperationException("keyword-rules.json resource missing");
        var rules = JsonSerializer.Deserialize<List<Rule>>(stream)!;
        return rules
            .SelectMany(rule => rule.Keywords.Select(k => (Keyword: Plain(k), Rule: rule)))
            .OrderByDescending(c => c.Keyword.Length)
            .ToList();
    });

    /// longest-keyword match; direction is "credit" (money in) or "debit"
    public static Prediction? Predict(string text, string direction)
    {
        var haystack = Plain(text);
        var words = haystack.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.Ordinal);

        foreach (var (keyword, rule) in Candidates.Value)
        {
            if (rule.Direction != "both" && rule.Direction != direction) continue;
            var hit = keyword.Length <= Abbreviation ? words.Contains(keyword) : Stands(haystack, keyword);
            if (hit) return new Prediction(rule.CatId, rule.TxType);
        }
        return null;
    }

    /// a bank writes capitals and drops the marks on letters: "PATHÉ" and "pathe" read the same
    private static string Plain(string text)
    {
        var whole = new StringBuilder(text.Length);
        // rune by rune: half a character, which a cut text can end in, would make the normalizing throw
        foreach (var rune in text.EnumerateRunes()) whole.Append(rune.ToString());
        var plain = new StringBuilder(whole.Length);
        foreach (var c in whole.ToString().Normalize(NormalizationForm.FormD))
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark) plain.Append(c == 'ı' ? 'i' : char.ToLowerInvariant(c));
        }
        return plain.ToString();
    }

    private static bool Stands(string haystack, string keyword)
    {
        for (var at = haystack.IndexOf(keyword, StringComparison.Ordinal); at >= 0; at = haystack.IndexOf(keyword, at + 1, StringComparison.Ordinal))
        {
            var end = at + keyword.Length;
            var opens = at == 0 || IsEdge(haystack[at - 1], keyword[0]);
            var closes = end == haystack.Length || IsEdge(haystack[end], keyword[^1]);
            if ((opens && closes) || (keyword.Length >= Compound && (opens || closes))) return true;
        }
        return false;
    }

    /// a shop number may be glued to a name, not to a name ending in a digit
    private static bool IsEdge(char beside, char edge) =>
        !char.IsLetter(beside) && !(char.IsAsciiDigit(beside) && char.IsAsciiDigit(edge));
}
