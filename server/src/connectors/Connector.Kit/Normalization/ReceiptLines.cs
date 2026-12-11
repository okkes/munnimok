namespace Connector.Kit.Normalization;

// closed vocabulary, as ReceiptDocumentKinds: a consumer reads a weight without learning which shop wrote it
public static class QuantityUnits
{
    public const string Kilogram = "kg";

    public const string Gram = "g";

    public const string Litre = "l";

    public const string Millilitre = "ml";

    public static IReadOnlyList<string> All { get; } = [Kilogram, Gram, Litre, Millilitre];
}

public static class ProductIds
{
    public const int MaxLength = 64;

    // checked, never repaired: a cut or cleaned id could name another product. The consumer drops the same set, so an
    // adapter sending anything else only loses the id
    public static string? Shape(string? raw)
    {
        var id = raw?.Trim();
        if (string.IsNullOrEmpty(id) || id.Length > MaxLength) return null;

        foreach (var c in id)
        {
            if (!Allowed(c)) return null;
        }

        return id;
    }

    private static bool Allowed(char c) => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or ':' or '/' or '-';
}
