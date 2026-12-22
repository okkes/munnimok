namespace ShopConnector.Adapters.Support;

/// a short payment word is matched against whole words of the shop's text: found inside a longer word ("bar" in a card
/// brand, "pin" in "shopping") it names the wrong method, and the method decides how a receipt meets its bank line
internal static class PaymentWords
{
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
