using Connector.Kit.Adapters;
using Connector.Kit.Normalization;
using Xunit;

namespace ShopConnector.Adapters.Tests.Support;

// a shop's history is read window by window (HistoryWalk): what a window brings has to be what one whole read holds of
// those days, record for record, or a receipt would land twice or not at all
internal static class WindowedReads
{
    /// <param name="read">One read of the recorded pages, from a first and up to a last day where given.</param>
    public static async Task HoldWhatTheWholeReadHoldsAsync(Func<DateOnly?, DateOnly?, Task<FetchResult>> read)
    {
        var whole = await read(null, null);
        Assert.True(whole.Complete);
        Assert.Equal(whole.Receipts.OrderByDescending(r => r.PurchasedAt).Select(DayOf), whole.Receipts.Select(DayOf));

        var days = whole.Receipts.Select(DayOf).Distinct().ToList();
        Assert.True(days.Count > 1, "the recorded pages span a single day: no window can tell anything");

        foreach (var cut in days)
        {
            // the day a window ends on is the day the next one starts on, so it is in both
            Brings(whole, await read(cut, null), day => day >= cut);
            Brings(whole, await read(null, cut), day => day <= cut);
            Brings(whole, await read(cut, cut), day => day == cut);
        }
    }

    private static void Brings(FetchResult whole, FetchResult window, Func<DateOnly, bool> within)
    {
        Assert.True(window.Complete);
        Assert.Equal(whole.Receipts.Where(r => within(DayOf(r))).Select(Identity), window.Receipts.Select(Identity));
    }

    private static DateOnly DayOf(Receipt receipt) => DateOnly.FromDateTime(receipt.PurchasedAt.Date);

    private static (string Id, string Hash) Identity(Receipt receipt) => (receipt.ExternalId, receipt.ContentHash);
}
