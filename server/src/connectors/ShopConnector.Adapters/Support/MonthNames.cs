namespace ShopConnector.Adapters.Support;

/// Dutch and English month names with their short forms, written out and not taken from a culture: an agent image
/// with trimmed globalization must still date every receipt, and a culture's short forms differ between its versions
internal static class MonthNames
{
    private static readonly Dictionary<string, int> Months = new(StringComparer.OrdinalIgnoreCase)
    {
        ["januari"] = 1, ["jan"] = 1, ["january"] = 1,
        ["februari"] = 2, ["feb"] = 2, ["february"] = 2, ["febr"] = 2,
        ["maart"] = 3, ["mrt"] = 3, ["march"] = 3, ["mar"] = 3,
        ["april"] = 4, ["apr"] = 4,
        ["mei"] = 5, ["may"] = 5,
        ["juni"] = 6, ["jun"] = 6, ["june"] = 6,
        ["juli"] = 7, ["jul"] = 7, ["july"] = 7,
        ["augustus"] = 8, ["aug"] = 8, ["august"] = 8,
        ["september"] = 9, ["sep"] = 9, ["sept"] = 9, ["septembre"] = 9,
        ["oktober"] = 10, ["okt"] = 10, ["october"] = 10, ["oct"] = 10,
        ["november"] = 11, ["nov"] = 11,
        ["december"] = 12, ["dec"] = 12,
    };

    public static int? Of(string? token)
    {
        if (string.IsNullOrWhiteSpace(token)) return null;

        return Months.TryGetValue(token.Trim().TrimEnd('.'), out var month) ? month : null;
    }
}
