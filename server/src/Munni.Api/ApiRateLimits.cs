using System.Globalization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Munni.Api.Auth;
using Munni.Network;

namespace Munni.Api;

/// <summary>How many requests at once, and how many come back every ten seconds.</summary>
public readonly record struct Budget(int Tokens, int RefillPer10S);

// several times what the app sends: a large household's first sync on a new device is ~150 requests in a row, a round
// every ten seconds per open app, and a household's devices share one address before they sign in
public sealed record RateLimitBudgets(
    Budget Anonymous, Budget Person, Budget Sync, Budget Costly, Budget Operator, Budget Machine,
    Budget Live, Budget LiveStream, int SocialPerMinute)
{
    public static RateLimitBudgets From(IConfiguration config)
    {
        ArgumentNullException.ThrowIfNull(config);

        // test hosts run unthrottled unless a test sets a budget
        int? unlimited = config.GetValue<bool>("Auth:TestMode") ? int.MaxValue : null;
        Budget Read(string name, int tokens, int refill) => new(
            config.GetValue<int?>($"RateLimits:{name}:Tokens") ?? unlimited ?? tokens,
            config.GetValue<int?>($"RateLimits:{name}:RefillPer10s") ?? unlimited ?? refill);

        return new RateLimitBudgets(
            Anonymous: Read("Anonymous", 120, 30),
            Person: Read("Person", 600, 60),
            Sync: Read("Sync", 600, 100),
            Costly: Read("Costly", 30, 5),
            Operator: Read("Operator", 2000, 200),
            Machine: Read("Machine", 2000, 200),
            Live: Read("Live", 1500, 400),
            LiveStream: Read("LiveStream", 20, 5),
            SocialPerMinute: config.GetValue<int?>("RateLimits:SocialPerMinute") ?? unlimited ?? 30);
    }
}

internal enum CallerKind
{
    Anonymous,
    Person,
    Operator,
    Machine,
}

internal enum RouteKind
{
    Ordinary,
    Sync,
    Costly,
    Live,
    LiveStream,
}

internal readonly record struct Caller(CallerKind Kind, string Key);

// a budget per caller, never per connection: the signed-in person wherever they connect from, an operator or a machine
// on budgets of their own, and only a caller nobody signed in by the address the environment's proxy saw
public static class ApiRateLimits
{
    // each answer costs a vendor's call, an OCR pass or a bank's sign-in in a browser
    private static readonly string[] CostlyPaths =
        ["/images/search", "/images/picked", "/logos/search", "/quotes/search", "/ocr/receipt", "/geo"];

    public static IServiceCollection AddApiRateLimits(this IServiceCollection services, IConfiguration config)
    {
        var budgets = RateLimitBudgets.From(config);
        return services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.OnRejected = (ctx, _) =>
            {
                ctx.HttpContext.Response.Headers.RetryAfter = RetryAfterSeconds(ctx.Lease);
                return ValueTask.CompletedTask;
            };
            options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(http => PartitionFor(http, budgets));
            options.AddPolicy(Social.SocialEndpoints.MutationsPolicy, http =>
                RateLimitPartition.GetFixedWindowLimiter(CallerOf(http).Key, _ => new FixedWindowRateLimiterOptions
                {
                    PermitLimit = budgets.SocialPerMinute,
                    Window = TimeSpan.FromMinutes(1),
                    QueueLimit = 0,
                }));
        });
    }

    public static RateLimitPartition<string> PartitionFor(HttpContext http, RateLimitBudgets budgets)
    {
        ArgumentNullException.ThrowIfNull(http);
        ArgumentNullException.ThrowIfNull(budgets);

        var caller = CallerOf(http);
        var (name, budget) = BucketFor(caller.Kind, RouteOf(http.Request), budgets);
        return RateLimitPartition.GetTokenBucketLimiter($"{name}|{caller.Key}", _ => Bucket(budget));
    }

    internal static Caller CallerOf(HttpContext http)
    {
        var user = http.User;
        if (user.FindFirst("sub")?.Value is not { Length: > 0 } sub)
        {
            return new Caller(CallerKind.Anonymous, "address:" + TrustedProxies.BudgetKeyOf(TrustedProxies.CallerOf(http)));
        }

        if (MachineCaller.Is(user)) return new Caller(CallerKind.Machine, "client:" + sub);
        return new Caller(AdminScope.HasAdminScope(user) ? CallerKind.Operator : CallerKind.Person, "sub:" + sub);
    }

    // anonymous first: a route's own budget is for the people it serves, never a larger door for somebody unknown
    private static (string Name, Budget Budget) BucketFor(CallerKind caller, RouteKind route, RateLimitBudgets b) => (caller, route) switch
    {
        (CallerKind.Anonymous, _) => ("anonymous", b.Anonymous),
        (_, RouteKind.LiveStream) => ("livestream", b.LiveStream),
        (_, RouteKind.Live) => ("live", b.Live),
        (CallerKind.Machine, _) => ("machine", b.Machine),
        (CallerKind.Operator, _) => ("operator", b.Operator),
        (_, RouteKind.Sync) => ("sync", b.Sync),
        (_, RouteKind.Costly) => ("costly", b.Costly),
        _ => ("person", b.Person),
    };

    internal static RouteKind RouteOf(HttpRequest request)
    {
        var path = request.Path;
        if (IsLiveStreamRoute(path)) return RouteKind.LiveStream;
        if (IsLiveViewRoute(path)) return RouteKind.Live;
        if (path.StartsWithSegments("/sync")) return RouteKind.Sync;
        return IsCostly(request) ? RouteKind.Costly : RouteKind.Ordinary;
    }

    private static bool IsCostly(HttpRequest request)
    {
        var path = request.Path.Value ?? string.Empty;
        if (CostlyPaths.Any(costly => string.Equals(path, costly, StringComparison.OrdinalIgnoreCase))) return true;

        // starting a bank's or a shop's sign-in or fetch puts a browser on the party's site
        return HttpMethods.IsPost(request.Method)
               && request.Path.StartsWithSegments(Connectors.ConnectorRelayEndpoints.Prefix)
               && (path.EndsWith("/login", StringComparison.Ordinal) || path.EndsWith("/sync", StringComparison.Ordinal));
    }

    // the streamed login is a long-poll per frame plus a POST per batch of taps: in the person's bucket it would 429 and
    // drop keystrokes, so live routes get their own, sized for the agent's shutter (12.5 frames/s burst) plus input
    public static bool IsLiveViewRoute(PathString path) =>
        (path.StartsWithSegments("/connectors") || path.StartsWithSegments("/lab/bench"))
        && (path.Value ?? string.Empty).Contains("/live/", StringComparison.Ordinal);

    // #429: the pushed live view is one request per login, so a per-frame bucket means nothing.
    // what is bounded is how often one opens, as each holds a stream to the control plane
    public static bool IsLiveStreamRoute(PathString path) =>
        IsLiveViewRoute(path) && (path.Value ?? string.Empty).EndsWith("/live/stream", StringComparison.Ordinal);

    // the limiter knows when a token comes back; the app waits exactly that long (sync/engine.ts)
    internal static string RetryAfterSeconds(RateLimitLease lease) =>
        lease.TryGetMetadata(MetadataName.RetryAfter, out var after)
            ? Math.Max(1, (int)Math.Ceiling(after.TotalSeconds)).ToString(CultureInfo.InvariantCulture)
            : "10";

    private static TokenBucketRateLimiterOptions Bucket(Budget budget) => new()
    {
        TokenLimit = budget.Tokens,
        TokensPerPeriod = budget.RefillPer10S,
        ReplenishmentPeriod = TimeSpan.FromSeconds(10),
        QueueLimit = 0,
        AutoReplenishment = true,
    };
}
