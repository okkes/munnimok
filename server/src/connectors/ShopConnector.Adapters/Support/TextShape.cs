namespace ShopConnector.Adapters.Support;

/// what a page said, for an error's detail. A detail is logged, kept on the job and sent back to the caller, so it
/// carries no amount, date or name out of somebody's account: letters and digits are masked, and what is left (the
/// separators, the currency sign, the lengths) is what tells a changed page from a misread one
internal static class TextShape
{
    private const int MaxLength = 60;

    public static string Of(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "(nothing)";

        var kept = text.Length > MaxLength ? text[..MaxLength] : text;
        var shape = string.Create(kept.Length, kept, static (span, source) =>
        {
            for (var i = 0; i < source.Length; i++) span[i] = Masked(source[i]);
        });

        return text.Length > MaxLength ? $"{shape}… ({text.Length} characters)" : shape;
    }

    private static char Masked(char c)
    {
        if (char.IsDigit(c)) return '9';
        if (char.IsLetter(c)) return 'a';
        return char.IsControl(c) ? ' ' : c;
    }
}
