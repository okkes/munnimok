using System.Globalization;
using Munni.Api.Auth;
using Munni.Api.Data;

namespace Munni.Api.Shopping;

public sealed record ReceiptReadRequest(IReadOnlyList<string>? Images, IReadOnlyList<ReadCategory>? Categories);

/// ok: the receipt. limited: this person's reads for today are used up. capped: the environment's reads for the month
/// are used up (both back at Until). unreadable: no receipt made of the photos. unavailable: the reader did not answer.
public sealed record ReceiptReadReply(string State, ReceiptReadResult? Receipt, DateTimeOffset? Until);

public sealed record ReceiptReadSettings(int? DailyPerUser, int? MonthlyCap, string? Model);

public sealed record ReceiptCategoriseRequest(string? Merchant, IReadOnlyList<string>? Names, IReadOnlyList<ReadCategory>? Categories);

/// ok: a category id per name asked about, in that order (null = none fits, or no answer for a line `Unanswered`
/// names: that one is asked again). limited / capped / unavailable as for a read
public sealed record ReceiptCategoriseReply(string State, IReadOnlyList<string?>? Categories, DateTimeOffset? Until, IReadOnlyList<int>? Unanswered = null);

/// #567: the provider's key never leaves the server, every read is counted, nothing of the photo is kept here
public static class ReceiptReadEndpoints
{
    public const string DailyLimitKey = "receiptAi.dailyPerUser";
    public const string MonthlyCapKey = "receiptAi.monthlyCap";
    public const string ModelKey = "receiptAi.model";
    public const string MonthCountPrefix = "receiptAi.read.";
    public const int DefaultDailyPerUser = 20;
    public const int DefaultMonthlyCap = 1000;
    /// #722: a long receipt photographed in parts; the app keeps no more on one receipt
    public const int MaxPhotos = 6;

    private const int MaxPhotoBytes = 5 * 1024 * 1024;

    /// the parts of one reading together: base64 adds a third, and the request stays under what the API and the provider take
    private const int MaxReadBytes = 20 * 1024 * 1024;
    private const int MaxCategories = 400;
    private static readonly string[] PhotoTypes = ["image/jpeg", "image/png", "image/webp"];

    public static void MapReceiptReading(this IEndpointRouteBuilder app, bool enabled)
    {
        // mapped without a key too, so the portal can say the reader is off
        var admin = app.MapGroup("/admin").RequireAuthorization(AdminScope.Policy);
        admin.MapGet("/receipt-reading", async (AppDbContext db, ReceiptReadCounts counts, IServiceProvider services, CancellationToken ct) =>
            Results.Ok(new
            {
                enabled,
                provider = services.GetService<IReceiptReader>()?.Provider,
                defaultModel = services.GetService<IReceiptReader>()?.DefaultModel,
                model = await ModelAsync(db, ct),
                dailyPerUser = await LimitAsync(db, DailyLimitKey, DefaultDailyPerUser, ct),
                monthlyCap = await LimitAsync(db, MonthlyCapKey, DefaultMonthlyCap, ct),
                readThisMonth = await MonthCountAsync(db, counts.MonthKey, ct),
            }));
        admin.MapPut("/receipt-reading", SaveSettingsAsync);

        if (!enabled) return;
        app.MapPost("/receipts/read", ReadAsync).RequireAuthorization();
        app.MapPost("/receipts/categorise", CategoriseAsync).RequireAuthorization();
    }

    /// <summary>A stored limit; "0" is "no limit" and nothing stored is the default.</summary>
    private static async Task<int?> LimitAsync(AppDbContext db, string key, int fallback, CancellationToken ct)
    {
        var setting = await db.AppSettings.FindAsync([key], ct);
        if (!int.TryParse(setting?.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value)) return fallback;
        return value <= 0 ? null : value;
    }

    private static async Task<int> MonthCountAsync(AppDbContext db, string month, CancellationToken ct)
    {
        var setting = await db.AppSettings.FindAsync([MonthCountPrefix + month], ct);
        return int.TryParse(setting?.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var count) ? count : 0;
    }

    /// <summary>The model the operator chose; null = the reader's own default.</summary>
    private static async Task<string?> ModelAsync(AppDbContext db, CancellationToken ct)
    {
        var value = (await db.AppSettings.FindAsync([ModelKey], ct))?.Value;
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    private static bool IsModelId(string value) => value.Length is >= 3 and <= 80 && value.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '.' or '_' or ':');

    private static async Task<IResult> SaveSettingsAsync(ReceiptReadSettings body, AppDbContext db, CancellationToken ct)
    {
        var model = body.Model?.Trim() ?? string.Empty;
        if (body.DailyPerUser is < 1 or > 10_000 || body.MonthlyCap is < 1 or > 1_000_000 || (model.Length > 0 && !IsModelId(model))) return Results.BadRequest();
        await StoreAsync(db, DailyLimitKey, body.DailyPerUser, ct);
        await StoreAsync(db, MonthlyCapKey, body.MonthlyCap, ct);
        var setting = await db.AppSettings.FindAsync([ModelKey], ct);
        if (setting is null) db.AppSettings.Add(new AppSetting { Key = ModelKey, Value = model });
        else setting.Value = model;
        await db.SaveChangesAsync(ct);
        return Results.Ok(new ReceiptReadSettings(body.DailyPerUser, body.MonthlyCap, model.Length > 0 ? model : null));
    }

    /// <summary>null is "no limit" — stored as 0, so it is told apart from "never set" (the default).</summary>
    private static async Task StoreAsync(AppDbContext db, string key, int? limit, CancellationToken ct)
    {
        var value = (limit ?? 0).ToString(CultureInfo.InvariantCulture);
        var setting = await db.AppSettings.FindAsync([key], ct);
        if (setting is null) db.AppSettings.Add(new AppSetting { Key = key, Value = value });
        else setting.Value = value;
    }

    private static async Task<IResult> ReadAsync(
        ReceiptReadRequest request, HttpContext http, IReceiptReader reader, ReceiptReadCounts counts, AppDbContext db, ILoggerFactory logs, CancellationToken ct)
    {
        var photos = Photos(request.Images);
        var categories = (request.Categories ?? []).Where(c => !string.IsNullOrWhiteSpace(c.Id) && !string.IsNullOrWhiteSpace(c.Name)).Take(MaxCategories).ToList();
        if (photos is null) return Results.BadRequest();

        var cap = await LimitAsync(db, MonthlyCapKey, DefaultMonthlyCap, ct);
        var month = counts.MonthKey;
        if (cap is { } most && await MonthCountAsync(db, month, ct) >= most)
            return Results.Ok(new ReceiptReadReply("capped", null, counts.NextMonth));
        var user = http.GetUserId();
        if (!counts.TrySpend(user, await LimitAsync(db, DailyLimitKey, DefaultDailyPerUser, ct)))
            return Results.Ok(new ReceiptReadReply("limited", null, counts.Tomorrow));

        ReadReceipt? read;
        try
        {
            read = await reader.ReadAsync(photos, categories, await ModelAsync(db, ct), ct);
        }
        // a provider that takes too long is a cancelled call too: only the app going away is not the provider's failure
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            // the provider's own error text may quote the request: only its type is logged
#pragma warning disable S6667 // deliberate: the exception itself stays out of the log, see above
            logs.CreateLogger("ReceiptReading").LogWarning("receipt read failed at {Provider}: {Kind}", reader.Provider, e.GetType().Name);
#pragma warning restore S6667
            counts.Refund(user);
            return Results.Ok(new ReceiptReadReply("unavailable", null, null));
        }

        // the provider was asked and answered: that read is paid for, whatever it says
        await CountMonthAsync(db, month, ct);
        var receipt = ReceiptReadCheck.Normalize(read, categories);
        return Results.Ok(receipt is null ? new ReceiptReadReply("unreadable", null, null) : new ReceiptReadReply("ok", receipt, null));
    }

    /// #648: names only — no photo, no amounts — and one call counts as one read against the same limits
    private static async Task<IResult> CategoriseAsync(
        ReceiptCategoriseRequest request, HttpContext http, IReceiptReader reader, ReceiptReadCounts counts, AppDbContext db, ILoggerFactory logs, CancellationToken ct)
    {
        var names = (request.Names ?? []).Select(name => name?.Trim() ?? string.Empty).ToList();
        if (names.Count is 0 or > ReceiptReadCheck.MaxLines || names.Any(name => name.Length is 0 or > ReceiptReadCheck.MaxNameLength)) return Results.BadRequest();
        var categories = (request.Categories ?? []).Where(c => !string.IsNullOrWhiteSpace(c.Id) && !string.IsNullOrWhiteSpace(c.Name)).Take(MaxCategories).ToList();
        if (categories.Count == 0) return Results.BadRequest();
        var merchant = request.Merchant?.Trim() is { Length: > 0 } said ? said[..Math.Min(said.Length, 80)] : null;

        var cap = await LimitAsync(db, MonthlyCapKey, DefaultMonthlyCap, ct);
        var month = counts.MonthKey;
        if (cap is { } most && await MonthCountAsync(db, month, ct) >= most)
            return Results.Ok(new ReceiptCategoriseReply("capped", null, counts.NextMonth));
        var user = http.GetUserId();
        if (!counts.TrySpend(user, await LimitAsync(db, DailyLimitKey, DefaultDailyPerUser, ct)))
            return Results.Ok(new ReceiptCategoriseReply("limited", null, counts.Tomorrow));

        IReadOnlyList<string?>? answer;
        try
        {
            answer = await reader.CategoriseAsync(merchant, names, categories, await ModelAsync(db, ct), ct);
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
#pragma warning disable S6667 // deliberate: the provider's error text may quote the request, only its type is logged
            logs.CreateLogger("ReceiptReading").LogWarning("receipt categorising failed at {Provider}: {Kind}", reader.Provider, e.GetType().Name);
#pragma warning restore S6667
            counts.Refund(user);
            return Results.Ok(new ReceiptCategoriseReply("unavailable", null, null));
        }

        await CountMonthAsync(db, month, ct);
        var checkedIds = ReceiptReadCheck.Categories(answer, names.Count, categories);
        return Results.Ok(checkedIds is null ? new ReceiptCategoriseReply("unavailable", null, null) : new ReceiptCategoriseReply("ok", checkedIds.Ids, null, checkedIds.Unanswered));
    }

    private static async Task CountMonthAsync(AppDbContext db, string month, CancellationToken ct)
    {
        var key = MonthCountPrefix + month;
        var setting = await db.AppSettings.FindAsync([key], ct);
        var next = (int.TryParse(setting?.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var count) ? count : 0) + 1;
        if (setting is null) db.AppSettings.Add(new AppSetting { Key = key, Value = next.ToString(CultureInfo.InvariantCulture) });
        else setting.Value = next.ToString(CultureInfo.InvariantCulture);
        await db.SaveChangesAsync(ct);
    }

    private static List<ReceiptPhoto>? Photos(IReadOnlyList<string>? images)
    {
        if (images is null || images.Count is 0 or > MaxPhotos) return null;
        var photos = new List<ReceiptPhoto>();
        foreach (var image in images)
        {
            var comma = image?.IndexOf(',') ?? -1;
            if (image is null || comma < 0 || !image.StartsWith("data:", StringComparison.Ordinal)) return null;
            var type = image[5..comma].Split(';')[0];
            if (!PhotoTypes.Contains(type)) return null;
            byte[] bytes;
            try
            {
                bytes = Convert.FromBase64String(image[(comma + 1)..]);
            }
            catch (FormatException)
            {
                return null;
            }
            if (bytes.Length is 0 or > MaxPhotoBytes) return null;
            photos.Add(new ReceiptPhoto(bytes, type));
        }
        return photos.Sum(photo => (long)photo.Bytes.Length) > MaxReadBytes ? null : photos;
    }
}
