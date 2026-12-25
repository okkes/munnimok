namespace ShopConnector.Adapters.Support;

/// one amount that cannot be read is an odd row: it is kept with the figure missing. Several rows with no readable
/// amount among them is the document's shape moving, which must end the run instead of importing a history of unknowns
internal static class ChangedDocument
{
    public static bool NoneReadable<T>(IReadOnlyCollection<T> rows, Func<T, bool> readable)
    {
        ArgumentNullException.ThrowIfNull(rows);
        ArgumentNullException.ThrowIfNull(readable);
        return rows.Count > 1 && !rows.Any(readable);
    }
}
