using Munni.Api.Data;

namespace Munni.Api.Rates;

/// <summary>What one attempt did: whether the ECB could be read, how many figures it wrote, the newest day now held.</summary>
public sealed record RateCycle(bool Failed, int Written, DateOnly? Newest);

/// <summary>Keeps the rates table filled: the full history into an empty table, the last 90 days once after a start or
/// after a skipped day, then each day's fixing once the ECB publishes it. The requests never wait for it.</summary>
public sealed class RatesFetchService(
    IServiceScopeFactory scopes, IHttpClientFactory http, TimeProvider time, DatabaseOutage outage, ILogger<RatesFetchService> logger) : BackgroundService
{
    internal static readonly TimeSpan Retry = TimeSpan.FromMinutes(30);

    // the ECB publishes around 16:00 Frankfurt time on its working days
    private static readonly TimeOnly Published = new(16, 30);
    private static readonly TimeZoneInfo Frankfurt = FrankfurtZone();

    private bool _gapsClosed;

    /// <summary>Runs by itself unless the host is a test host (<c>Auth:TestMode</c>); <c>Rates:Fetch</c> decides either way.</summary>
    public static bool Enabled(IConfiguration config)
    {
        ArgumentNullException.ThrowIfNull(config);
        return config.GetValue<bool?>("Rates:Fetch") ?? !config.GetValue<bool>("Auth:TestMode");
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // the host's start must not wait for the first download
        await Task.Yield();
        while (!stoppingToken.IsCancellationRequested)
        {
            var cycle = await RunOnceAsync(stoppingToken);
            var now = time.GetUtcNow();
            var wait = NextRun(now, cycle.Newest, cycle.Failed) - now;
            await Task.Delay(wait > TimeSpan.Zero ? wait : TimeSpan.Zero, time, stoppingToken);
        }
    }

    public async Task<RateCycle> RunOnceAsync(CancellationToken ct)
    {
        DateOnly? newest = null;
        try
        {
            using var scope = scopes.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            newest = await RateBook.NewestDayAsync(db, ct);
            outage.Answered();
            var file = FileFor(newest);
            if (await ReadAndWriteAsync(db, file, ct) is not { } written) return new RateCycle(true, 0, newest);
            var after = await RateBook.NewestDayAsync(db, ct);
            if (file == EcbFile.Daily && LeavesAGap(newest, after))
            {
                if (await ReadAndWriteAsync(db, EcbFile.Recent, ct) is not { } recent) return new RateCycle(true, written, after);
                written += recent;
            }
            _gapsClosed = true;
            return new RateCycle(false, written, await RateBook.NewestDayAsync(db, ct));
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            if (!outage.Note(ex, "rates")) logger.LogWarning(ex, "rates: the fixings could not be stored, tried again later");
            return new RateCycle(true, 0, newest);
        }
    }

    /// <summary>When to try next: today's publication if it is still to come, half an hour while it is late or after a
    /// failure, else the next working day's.</summary>
    internal static DateTimeOffset NextRun(DateTimeOffset now, DateOnly? newest, bool failed)
    {
        if (failed) return now + Retry;
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(now, Frankfurt).DateTime);
        var behind = newest is null || newest.Value < today;
        if (IsFixingDay(today) && behind)
        {
            var publication = PublicationOn(today);
            return now < publication ? publication : now + Retry;
        }
        return PublicationOn(NextFixingDay(today));
    }

    private EcbFile FileFor(DateOnly? newest)
    {
        if (newest is null) return EcbFile.Full;
        return _gapsClosed ? EcbFile.Daily : EcbFile.Recent;
    }

    private async Task<int?> ReadAndWriteAsync(AppDbContext db, EcbFile file, CancellationToken ct)
    {
        List<EcbDay>? days;
        try
        {
            days = await EcbFeed.FetchAsync(http, file, ct);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            // an outage of the ECB is expected and tried again every half hour: one line with its kind, no trace each time
            logger.LogWarning("rates: the ECB's {File} file could not be fetched ({Error}), tried again later", file, ex.GetType().Name); // NOSONAR(S6667) an expected outage
            return null;
        }
        if (days is null)
        {
            logger.LogWarning("rates: the ECB's {File} file held no readable fixing, tried again later", file);
            return null;
        }
        return await RateWriter.UpsertAsync(db, days, time.GetUtcNow(), ct);
    }

    // the daily file names one day: a working day between it and the newest one held was missed
    private static bool LeavesAGap(DateOnly? before, DateOnly? after) =>
        before is { } held && after is { } fetched && NextFixingDay(held) < fetched;

    private static bool IsFixingDay(DateOnly day) => day.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday);

    private static DateOnly NextFixingDay(DateOnly day)
    {
        var next = day.AddDays(1);
        while (!IsFixingDay(next)) next = next.AddDays(1);
        return next;
    }

    private static DateTimeOffset PublicationOn(DateOnly day)
    {
        var local = day.ToDateTime(Published);
        return new DateTimeOffset(local, Frankfurt.GetUtcOffset(local));
    }

    private static TimeZoneInfo FrankfurtZone() =>
        TimeZoneInfo.TryFindSystemTimeZoneById("Europe/Berlin", out var zone) ? zone : TimeZoneInfo.Utc;
}
