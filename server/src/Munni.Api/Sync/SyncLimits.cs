using System.Globalization;
using Munni.Api.Validation;

namespace Munni.Api.Sync;

/// <summary>
/// What one person may put on the sync server. Every value is read from <c>SyncLimits:&lt;Name&gt;</c> and falls back to
/// the default below; test hosts (<c>Auth:TestMode</c>) run without limits unless a test sets a key.
/// <list type="bullet">
/// <item><c>SpacesTotal</c> (50): spaces a person owns at once; a person keeps 1 to 5.</item>
/// <item><c>SpacesPerDay</c> (20): spaces a person creates in one day; moving an offline profile online creates its few at once.</item>
/// <item><c>DevicesKept</c> (25): devices a person keeps; at the cap the one not seen for the longest time gives way.</item>
/// <item><c>PushBytesPerDay</c> (1 GiB): what a person's pushes may store in one day; an honest heavy day of receipts is tens of MB.</item>
/// <item><c>PushRowsPerDay</c> (200,000): changes a person's pushes may store in one day; years of a household moved online at once.</item>
/// </list>
/// One change is held to <see cref="SyncOpDtoValidator.MaxFields"/> fields, names of <see cref="SyncOpDtoValidator.MaxFieldNameLength"/>
/// characters and <see cref="SyncOpDtoValidator.MaxFieldBytes"/> bytes of values; one push to 1000 changes.
/// <para>
/// The answer to a limit, the same for every one: <c>{ "error": "limit", "limit": "&lt;code&gt;", "max": n, "used": n }</c>.
/// 429 with <c>Retry-After</c> (seconds) means later: a daily limit, until the person's day (UTC) is over; the app keeps
/// its queue and sends it then. 413 means never as it is: the change, or a new space past the count, will not be taken
/// and the app keeps it aside. The codes are the <c>Code…</c> constants below.
/// </para>
/// </summary>
public sealed record SyncLimits(int SpacesTotal, int SpacesPerDay, int DevicesKept, long PushBytesPerDay, int PushRowsPerDay)
{
    public const string Section = "SyncLimits";

    public const string CodeSpacesTotal = "spaces-total";
    public const string CodeSpacesPerDay = "spaces-per-day";
    public const string CodePushBytesPerDay = "push-bytes-per-day";
    public const string CodePushRowsPerDay = "push-rows-per-day";
    public const string CodeChangeFields = "change-fields";
    public const string CodeChangeFieldName = "change-field-name";
    public const string CodeChangeBytes = "change-bytes";

    public static SyncLimits From(IConfiguration config)
    {
        ArgumentNullException.ThrowIfNull(config);
        var testMode = config.GetValue<bool>("Auth:TestMode");
        int Count(string name, int fallback) => config.GetValue<int?>($"{Section}:{name}") ?? (testMode ? int.MaxValue : fallback);
        long Bytes(string name, long fallback) => config.GetValue<long?>($"{Section}:{name}") ?? (testMode ? long.MaxValue : fallback);

        return new SyncLimits(
            SpacesTotal: Count(nameof(SpacesTotal), 50),
            SpacesPerDay: Count(nameof(SpacesPerDay), 20),
            DevicesKept: Math.Max(1, Count(nameof(DevicesKept), 25)),
            PushBytesPerDay: Bytes(nameof(PushBytesPerDay), 1024L * 1024 * 1024),
            PushRowsPerDay: Count(nameof(PushRowsPerDay), 200_000));
    }

    /// <summary>The one shape of every limit's answer: 429 with <c>Retry-After</c> for later, 413 for never.</summary>
    public static IResult Refusal(string code, long max, long used, TimeSpan? retryAfter = null)
    {
        var body = new LimitAnswer("limit", code, max, used);
        if (retryAfter is not { } wait) return Results.Json(body, statusCode: StatusCodes.Status413PayloadTooLarge);
        var seconds = Math.Max(1, (long)Math.Ceiling(wait.TotalSeconds));
        return new RetryLater(Results.Json(body, statusCode: StatusCodes.Status429TooManyRequests), seconds);
    }

    private sealed class RetryLater(IResult inner, long seconds) : IResult
    {
        public Task ExecuteAsync(HttpContext httpContext)
        {
            httpContext.Response.Headers.RetryAfter = seconds.ToString(CultureInfo.InvariantCulture);
            return inner.ExecuteAsync(httpContext);
        }
    }
}

public sealed record LimitAnswer(string Error, string Limit, long Max, long Used);
