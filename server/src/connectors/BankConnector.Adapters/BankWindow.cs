using Connector.Kit.Errors;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;

namespace BankConnector.Adapters;

/// <summary>Inclusive at both ends, exactly like the query parameters.</summary>
public readonly record struct FetchWindow(DateOnly From, DateOnly To)
{
    public bool Contains(DateOnly day) => day >= From && day <= To;
}

// the since arrives widened by the settlement lag already (the kit's ParamBinder, for every party): a second widening
// here doubles the overlap every sync asks a bank for
public static class BankWindow
{
    /// when since is not named: short enough for a first connect, long enough for a monthly credit-card statement
    public const int DefaultSinceDays = 90;

    public static FetchWindow Resolve(
        ResourceRequest request,
        ProviderManifest manifest,
        DateOnly today)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(manifest);

        var maxHistoryDays = manifest.Resource(request.ResourceId)?.MaxHistoryDays
                             ?? manifest.Limits.MaxHistoryDays;

        var to = request.Until ?? today;
        var from = request.Since ?? today.AddDays(-DefaultSinceDays);

        var floor = today.AddDays(-maxHistoryDays);
        if (from < floor) from = floor;

        // the floor only moves `from` later, so an inverted window is the caller's own doing
        if (to < from)
        {
            throw ConnectorException.InvalidRequest(
                $"until '{to:yyyy-MM-dd}' precedes since '{request.Since:yyyy-MM-dd}' after the provider's history limit was applied");
        }

        return new FetchWindow(from, to);
    }
}
