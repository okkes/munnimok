using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Auth;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Shopping;

/// <summary>The reader answers from munni's own list: a category list an app still sends is not read. <c>ReadId</c>: the
/// device's id of this one read; asked again under it with the same pictures, the first answer comes back.</summary>
public sealed record ReceiptReadRequest(IReadOnlyList<string>? Images, string? ReadId = null);

/// ok: the receipt. limited: this person's reads for today are used up. capped: the environment's reads for the month
/// are used up (both back at Until). unreadable: no receipt made of the photos. unavailable: the reader did not answer.
public sealed record ReceiptReadReply(string State, ReceiptReadResult? Receipt, DateTimeOffset? Until);

/// <summary><c>Lines</c>: the places in the receipt's items to answer, else every line without a current answer;
/// <c>Ai</c>: the reader may be asked (and a read spent) for what is not known without it. <c>ReadId</c>: the device's id
/// of this one read; asked again under it, the first answer comes back and nothing is spent.</summary>
public sealed record ReceiptLinesRequest(string? SpaceId, string? ReceiptId, IReadOnlyList<int>? Lines, bool Ai, string? ReadId = null);

/// ok: an outcome per line answered — once the reader was asked, one per asked line, failed where no valid answer came.
/// limited / capped: nothing read, reading is back at Until. unavailable: the reader gave no usable answer, every line
/// it was asked failed. Whatever the state, the lines the product memory knew come back answered (cached). More: lines
/// were left for a next call. Spent: this answer cost one of the person's reads.
public sealed record ReceiptLinesReply(string State, string Catalog, IReadOnlyList<LineResult> Lines, bool More, DateTimeOffset? Until, bool Spent = false);

/// what a call to the reader needs from the host
public sealed record ReaderServices(IReceiptReader Reader, ReceiptReadCounts Counts, ReaderCatalogSource Catalogs, ReaderUsage Usage, AppDbContext Db, ILoggerFactory Logs);

/// <summary><c>PriceIn</c> / <c>PriceOut</c>: per million tokens of the model in use, both or neither; neither = the known price.</summary>
public sealed record ReceiptReadSettings(int? DailyPerUser, int? MonthlyCap, string? Model, decimal? PriceIn = null, decimal? PriceOut = null);

/// <summary>What the caller may still have read: of their own day and of everybody's month (null: the operator set no
/// limit), when each is back, and what one read of a receipt's lines costs at most, where that can be told.</summary>
public sealed record ReceiptAllowance(int? DayLeft, DateTimeOffset DayBack, int? MonthLeft, DateTimeOffset MonthBack, ReadCost? Cost);

/// #567: the provider's key never leaves the server, every read is counted, no photo is kept here; what a photo's reading
/// came to is kept for a day at most (PhotoReads)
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
    private static readonly string[] PhotoTypes = ["image/jpeg", "image/png", "image/webp"];

    private const string Ok = "ok";
    private const string Limited = "limited";
    private const string Capped = "capped";
    private const string Unavailable = "unavailable";
    private const string LogCategory = "ReceiptReading";
    private const string LinesRoute = "lines";

    public static void MapReceiptReading(this IEndpointRouteBuilder app, bool enabled)
    {
        // mapped without a key too, so the portal can say the reader is off
        var admin = app.MapGroup("/admin").RequireAuthorization(AdminScope.Policy);
        admin.MapGet("/receipt-reading", async (AppDbContext db, ReceiptReadCounts counts, ReaderUsage usage, IServiceProvider services, CancellationToken ct) =>
        {
            var reader = services.GetService<IReceiptReader>();
            var model = await ModelAsync(db, ct);
            return Results.Ok(new
            {
                enabled,
                provider = reader?.Provider,
                defaultModel = reader?.DefaultModel,
                model,
                dailyPerUser = await LimitAsync(db, DailyLimitKey, DefaultDailyPerUser, ct),
                monthlyCap = await LimitAsync(db, MonthlyCapKey, DefaultMonthlyCap, ct),
                readThisMonth = await MonthCountAsync(db, counts.MonthKey, ct),
                usage = usage.Rows(),
                priceCurrency = ReaderPrices.Currency,
                prices = await ReaderPrices.AllAsync(db, [model, reader?.DefaultModel], ct),
                perRead = (model ?? reader?.DefaultModel) is { } inUse ? (await ReaderAverages.CostAsync(db, usage, LinesRoute, inUse, ct))?.PerRead : null,
            });
        });
        admin.MapPut("/receipt-reading", SaveSettingsAsync);

        if (!enabled) return;
        app.MapPost("/receipts/read", ReadAsync).RequireAuthorization();
        app.MapDelete("/receipts/read/{readId}", TakenAsync).RequireAuthorization();
        app.MapPost("/receipts/lines", LinesAsync).RequireAuthorization();
        app.MapGet("/receipts/allowance", AllowanceAsync).RequireAuthorization();
    }

    private static async Task<IResult> AllowanceAsync(HttpContext http, [AsParameters] ReaderServices services, CancellationToken ct)
    {
        var (db, counts) = (services.Db, services.Counts);
        var day = await LimitAsync(db, DailyLimitKey, DefaultDailyPerUser, ct);
        var month = await LimitAsync(db, MonthlyCapKey, DefaultMonthlyCap, ct);
        var model = await ModelAsync(db, ct) ?? services.Reader.DefaultModel;
        return Results.Ok(new ReceiptAllowance(
            day is { } most ? Math.Max(0, most - counts.UsedToday(http.GetUserId())) : null,
            counts.Tomorrow,
            month is { } cap ? Math.Max(0, cap - await MonthCountAsync(db, counts.MonthKey, ct)) : null,
            counts.NextMonth,
            await ReaderAverages.CostAsync(db, services.Usage, LinesRoute, model, ct)));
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

    private static async Task<IResult> SaveSettingsAsync(ReceiptReadSettings body, AppDbContext db, IServiceProvider services, CancellationToken ct)
    {
        var model = body.Model?.Trim() ?? string.Empty;
        if (body.DailyPerUser is < 1 or > 10_000 || body.MonthlyCap is < 1 or > 1_000_000 || (model.Length > 0 && !IsModelId(model))) return Results.BadRequest();
        if (!ReaderPrices.IsPrice(body.PriceIn, body.PriceOut)) return Results.BadRequest();
        await StoreAsync(db, DailyLimitKey, body.DailyPerUser, ct);
        await StoreAsync(db, MonthlyCapKey, body.MonthlyCap, ct);
        var setting = await db.AppSettings.FindAsync([ModelKey], ct);
        if (setting is null) db.AppSettings.Add(new AppSetting { Key = ModelKey, Value = model });
        else setting.Value = model;
        var inUse = model.Length > 0 ? model : services.GetService<IReceiptReader>()?.DefaultModel;
        if (inUse is not null) await ReaderPrices.StoreAsync(db, inUse, body.PriceIn, body.PriceOut, ct);
        await db.SaveChangesAsync(ct);
        return Results.Ok(new ReceiptReadSettings(body.DailyPerUser, body.MonthlyCap, model.Length > 0 ? model : null, body.PriceIn, body.PriceOut));
    }

    /// <summary>null is "no limit" — stored as 0, so it is told apart from "never set" (the default).</summary>
    private static async Task StoreAsync(AppDbContext db, string key, int? limit, CancellationToken ct)
    {
        var value = (limit ?? 0).ToString(CultureInfo.InvariantCulture);
        var setting = await db.AppSettings.FindAsync([key], ct);
        if (setting is null) db.AppSettings.Add(new AppSetting { Key = key, Value = value });
        else setting.Value = value;
    }

    /// <summary>Spends one read of the person's day, unless the month's or their day's reads are used up: then the
    /// refusal and when reading is back.</summary>
    private static async Task<(string? Refused, DateTimeOffset? Until)> SpendAsync(AppDbContext db, ReceiptReadCounts counts, string month, Guid user, CancellationToken ct)
    {
        var cap = await LimitAsync(db, MonthlyCapKey, DefaultMonthlyCap, ct);
        if (cap is { } most && await MonthCountAsync(db, month, ct) >= most) return (Capped, counts.NextMonth);
        if (!counts.TrySpend(user, await LimitAsync(db, DailyLimitKey, DefaultDailyPerUser, ct))) return (Limited, counts.Tomorrow);
        return (null, null);
    }

    private static void LogFailure(ReaderServices services, string what, Exception e)
    {
        // the provider's own error text may quote the request: only its type is logged
#pragma warning disable S6667 // deliberate: the exception itself stays out of the log, see above
        services.Logs.CreateLogger(LogCategory).LogWarning("receipt {What} failed at {Provider}: {Kind}", what, services.Reader.Provider, e.GetType().Name);
#pragma warning restore S6667
    }

    private static async Task<IResult> ReadAsync(ReceiptReadRequest request, HttpContext http, [AsParameters] ReaderServices services, CancellationToken ct)
    {
        var photos = Photos(request.Images);
        if (photos is null) return Results.BadRequest();
        var user = http.GetUserId();
        if (request.ReadId is not { } readId) return Results.Ok(await ReadPhotosAsync(photos, user, null, services, ct));
        if (!ReceiptReadOutcomes.IsReadId(readId)) return Results.BadRequest();

        // a second arrival while the first is still being read waits for that answer
        using var turn = await KeyedLock.AcquireAsync($"photo-read:{readId}", ct);
        var pictures = PhotoReads.MarkOf(photos);
        if (await PhotoReads.KnownAsync(services.Db, user, readId, pictures, services.Counts.Now, ct) is { } known) return known;
        // the device may be gone before the answer is: the read is paid for by then, so it is finished and kept
        return Results.Ok(await ReadPhotosAsync(photos, user, new IdentifiedRead(readId, pictures), services, CancellationToken.None));
    }

    private static async Task<IResult> TakenAsync(string readId, HttpContext http, AppDbContext db, CancellationToken ct)
    {
        await PhotoReads.TakenAsync(db, http.GetUserId(), readId, ct);
        return Results.NoContent();
    }

    private static async Task<ReceiptReadReply> ReadPhotosAsync(IReadOnlyList<ReceiptPhoto> photos, Guid user, IdentifiedRead? identified, ReaderServices services, CancellationToken ct)
    {
        var db = services.Db;
        var month = services.Counts.MonthKey;
        var (refused, until) = await SpendAsync(db, services.Counts, month, user, ct);
        if (refused is not null) return new ReceiptReadReply(refused, null, until);

        var catalog = await services.Catalogs.CurrentAsync(db, ct);
        ReadReceipt? read;
        try
        {
            read = await services.Reader.ReadAsync(photos, catalog, await ModelAsync(db, ct), ct);
        }
        // a provider that takes too long is a cancelled call too: only the app going away is not the provider's failure
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            LogFailure(services, "read", e);
            services.Counts.Refund(user);
            return new ReceiptReadReply(Unavailable, null, null);
        }

        // the provider was asked and answered: that read is paid for, whatever it says
        var receipt = ReceiptReadCheck.Normalize(read, catalog);
        var reply = receipt is null ? new ReceiptReadReply("unreadable", null, null) : new ReceiptReadReply(Ok, receipt, null);
        if (identified is not null) PhotoReads.Keep(db, user, identified.ReadId, identified.Asked, reply, services.Counts.Now);
        await CountMonthAsync(db, month, ct);
        await ReaderAverages.SaveDueAsync(db, services.Usage, ct);
        return reply;
    }

    /// <summary>The lines of a receipt munni holds, categorised with the whole receipt as context. Only who may write
    /// the receipt's feed or space asks; the row is read, never written — the device stores the answers.</summary>
    private static async Task<IResult> LinesAsync(ReceiptLinesRequest request, HttpContext http, [AsParameters] ReaderServices services, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.SpaceId) || string.IsNullOrWhiteSpace(request.ReceiptId)) return Results.BadRequest();
        if (request.ReadId is { } id && !ReceiptReadOutcomes.IsReadId(id)) return Results.BadRequest();
        var db = services.Db;
        var row = await db.EntityRows.AsNoTracking()
            .FirstOrDefaultAsync(r => r.SpaceId == request.SpaceId && r.Entity == ReceiptFeeds.ReceiptEntity && r.EntityId == request.ReceiptId, ct);
        if (row is null || row.Deleted) return Results.NotFound();
        var user = http.GetUserId();
        if (!await MayWriteAsync(db, user, request.SpaceId)) return Results.Forbid();
        if (!request.Ai || request.ReadId is not { } readId) return Results.Ok(await AnswerAsync(request, row, user, null, services, ct));

        // a second arrival while the first is still being read waits for that answer
        using var turn = await KeyedLock.AcquireAsync($"receipt-read:{user:N}:{readId}", ct);
        var asked = ReceiptReadOutcomes.AskedMark(request.SpaceId, request.ReceiptId, request.Lines);
        if (await db.ReceiptReadOutcomes.AsNoTracking().FirstOrDefaultAsync(o => o.UserId == user && o.ReadId == readId, ct) is { } kept)
        {
            return kept.Asked == asked ? Results.Ok(ReceiptReadOutcomes.ReplyOf(kept)) : Results.BadRequest();
        }
        // the device may be gone before the answer is: the read is paid for by then, so it is finished and kept
        return Results.Ok(await AnswerAsync(request, row, user, new IdentifiedRead(readId, asked), services, CancellationToken.None));
    }

    private sealed record IdentifiedRead(string ReadId, string Asked);

    private static async Task<ReceiptLinesReply> AnswerAsync(ReceiptLinesRequest request, EntityRow row, Guid user, IdentifiedRead? read, ReaderServices services, CancellationToken ct)
    {
        var db = services.Db;
        var catalog = await services.Catalogs.CurrentAsync(db, ct);
        var stored = ReceiptLineCats.Load(row.DataJson, catalog);
        var (asked, more) = stored.Ask(request.Lines);
        var memory = new ProductCategoryCache(db, services.Logs.CreateLogger(LogCategory));
        // a product munni already knows costs nobody a read and needs nobody's yes
        var remembered = await memory.RecallAsync(stored.Source, asked.Select(line => stored.Context.Lines[line]), catalog, ct);
        var open = asked.Except(remembered.Select(r => r.Line)).ToList();
        var call = new LinesCall(row, stored, open, remembered, catalog, user);
        var month = services.Counts.MonthKey;
        var outcome = open.Count == 0 || !request.Ai ? new LinesOutcome(Ok, [], null) : await AskReaderAsync(call, memory, month, services, ct);
        var lines = remembered.Concat(outcome.Lines).OrderBy(line => line.Line).ToList();
        var reply = new ReceiptLinesReply(outcome.State, catalog.Version, lines, more, outcome.Until, outcome.Spent);
        if (outcome.Spent)
        {
            if (read is not null) ReceiptReadOutcomes.Keep(db, user, read.ReadId, read.Asked, reply, services.Counts.Now);
            await CountMonthAsync(db, month, ct);
        }
        await memory.SaveAsync(DateOnly.FromDateTime(services.Counts.Now.UtcDateTime), ct);
        if (outcome.Spent) await ReaderAverages.SaveDueAsync(db, services.Usage, ct);
        if (outcome.Spent && read is not null) await ReceiptReadOutcomes.ForgetOldAsync(db, services.Counts.Now, ct);
        return reply;
    }

    /// <summary><c>Open</c>: the asked lines the memory did not know, the only ones the reader answers.</summary>
    private sealed record LinesCall(EntityRow Row, StoredReceipt Stored, IReadOnlyList<int> Open, IReadOnlyList<LineResult> Remembered, ReaderCatalog Catalog, Guid User)
    {
        /// <summary>The receipt as the reader sees it: what was answered before and what the memory answered now are
        /// context, the open lines are not.</summary>
        public ReceiptContext Context()
        {
            var asked = Open.Concat(Remembered.Select(r => r.Line)).ToHashSet();
            var remembered = Remembered.Select(r => new AnsweredLine(r.Line, r.Key ?? ReceiptReadCheck.SaidNone));
            var answered = Stored.Context.Answered.Where(a => !asked.Contains(a.Line)).Concat(remembered);
            return Stored.Context with { Answered = answered.OrderBy(a => a.Line).ToList() };
        }
    }

    /// <summary><c>Spent</c>: the provider was asked and answered, so the read is paid for, whatever it says.</summary>
    private sealed record LinesOutcome(string State, IReadOnlyList<LineResult> Lines, DateTimeOffset? Until, bool Spent = false);

    private static async Task<LinesOutcome> AskReaderAsync(LinesCall call, ProductCategoryCache memory, string month, ReaderServices services, CancellationToken ct)
    {
        var db = services.Db;
        var (refused, until) = await SpendAsync(db, services.Counts, month, call.User, ct);
        if (refused is not null) return new LinesOutcome(refused, [], until);

        var receipt = call.Context();
        ReaderLines? answer;
        try
        {
            answer = await services.Reader.AnswerLinesAsync(receipt, call.Open, call.Catalog, await ModelAsync(db, ct), ct);
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            LogFailure(services, "lines", e);
            services.Counts.Refund(call.User);
            return new LinesOutcome(Unavailable, AllFailed(call.Open), null);
        }

        if (answer is null) return new LinesOutcome(Unavailable, AllFailed(call.Open), null, Spent: true);
        var judged = ReceiptReadCheck.Answers(answer.Lines, call.Open, receipt, call.Catalog);
        if (await memory.MayLearnFromAsync(call.Row, ct))
        {
            // a bag's answer belongs to the basket it carried: the same bag carries another basket next time
            foreach (var said in judged.Lines.Where(l => !judged.Bags.Contains(l.Line)))
            {
                memory.Learn(call.Stored.Source, receipt.Lines[said.Line], said, call.Catalog, answer.Model);
            }
        }
        var tally = judged.Counts;
        var log = services.Logs.CreateLogger(LogCategory);
        if (log.IsEnabled(LogLevel.Information))
        {
            log.LogInformation(
                "receipt lines: asked {Asked}, answered {Answered}, missing {Missing}, duplicate {Duplicate}, invalid {Invalid}, not asked {Extra}, from memory {Remembered}",
                tally.Asked, tally.Answered, tally.Missing, tally.Duplicate, tally.Invalid, tally.Extra, call.Remembered.Count);
        }
        return new LinesOutcome(Ok, judged.Lines, null, Spent: true);
    }

    private static List<LineResult> AllFailed(IReadOnlyList<int> asked) => asked.Select(ReceiptReadCheck.FailedLine).ToList();

    /// <summary>As a device's push: a member who may change the space, and in a feed only an uncapped holder.</summary>
    private static async Task<bool> MayWriteAsync(AppDbContext db, Guid user, string spaceId)
    {
        var member = await db.SpaceMembers.AsNoTracking().FirstOrDefaultAsync(m => m.SpaceId == spaceId && m.UserId == user);
        return member is not null && SpaceRoles.CanWrite(member.Role) && await FeedAccess.MayWriteAsync(db, user, spaceId);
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
