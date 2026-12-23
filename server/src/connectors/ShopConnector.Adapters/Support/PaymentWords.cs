namespace ShopConnector.Adapters.Support;

/// a short payment word is matched against whole words of the shop's text: found inside a longer word ("bar" in a card
/// brand, "pin" in "shopping") it names the wrong method, and the method decides how a receipt meets its bank line
internal static class PaymentWords
{
    private const StringComparison AnyCase = StringComparison.OrdinalIgnoreCase;

    private static readonly string[] CashWords = ["cash", "contant"];

    private static readonly string[] GiftWords = ["cadeau", "gift"];

    private static readonly string[] CardWords = ["card", "kaart", "bankpas", "maestro", "visa", "american express", "amex"];

    /// the method a shop's payment text names, in the record's four words; null when it names none. One table for
    /// every shop, so a word learned from one shop's receipt is known on every other's
    public static string? Method(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;

        if (raw.Contains("ideal", AnyCase)) return "ideal";
        if (Any(raw, CashWords) || Has(raw, "bar") || Has(raw, "bargeld")) return "cash";

        // before the cards: a gift card is one in name only, and no bank line answers it
        if (Any(raw, GiftWords)) return "other";

        return Any(raw, CardWords) || Starts(raw, "pin") ? "card" : null;
    }

    /// for a shop whose text always names how it was paid: a word nobody knows is "other", no text stays null
    public static string? MethodOrOther(string? raw) =>
        string.IsNullOrWhiteSpace(raw) ? null : Method(raw) ?? "other";

    private static bool Any(string text, string[] words) => Array.Exists(words, word => text.Contains(word, AnyCase));

    public static bool Has(string text, string word) =>
        Words(text).Any(w => w.Equals(word, StringComparison.OrdinalIgnoreCase));

    /// Dutch joins a method to its noun ("pinbetaling", "pinpas"): the word may go on, it may not start earlier
    public static bool Starts(string text, string prefix) =>
        Words(text).Any(w => w.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));

    private static IEnumerable<string> Words(string text)
    {
        var start = -1;
        for (var i = 0; i <= text.Length; i++)
        {
            var inWord = i < text.Length && char.IsLetterOrDigit(text[i]);
            if (inWord && start < 0) start = i;
            if (!inWord && start >= 0)
            {
                yield return text[start..i];
                start = -1;
            }
        }
    }
}
