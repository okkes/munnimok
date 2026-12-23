namespace Munni.Api.Sync;

/// <summary>
/// What each person's pushes stored today (UTC), held in this process: the API runs as one instance per environment, and
/// a count kept in memory costs a push nothing. A restart starts the day's counts again, which only ever lets more in.
/// </summary>
public sealed class SyncUsage(SyncLimits limits, TimeProvider time, ILogger<SyncUsage> logger)
{
    private const double WarnShare = 0.8;

    private sealed class Day
    {
        public long Bytes;
        public long Rows;
        public long Spaces;
        public readonly HashSet<string> Said = new(StringComparer.Ordinal);
    }

    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, Day> _days = [];
    private DateOnly _date;

    public SyncLimits Limits => limits;

    /// <summary>null while the person's day is under its push limits: a push that starts under them is taken whole.</summary>
    public IResult? PushRefusal(Guid userId)
    {
        lock (_gate)
        {
            var day = Today(userId);
            if (day.Bytes >= limits.PushBytesPerDay) return Later(day, SyncLimits.CodePushBytesPerDay, limits.PushBytesPerDay, day.Bytes);
            if (day.Rows >= limits.PushRowsPerDay) return Later(day, SyncLimits.CodePushRowsPerDay, limits.PushRowsPerDay, day.Rows);
            return null;
        }
    }

    /// <summary>null while the person may still create a space today.</summary>
    public IResult? SpaceRefusal(Guid userId)
    {
        lock (_gate)
        {
            var day = Today(userId);
            return day.Spaces >= limits.SpacesPerDay ? Later(day, SyncLimits.CodeSpacesPerDay, limits.SpacesPerDay, day.Spaces) : null;
        }
    }

    /// <summary>The answer for a count that will not shrink by waiting; said in the log once a day per person.</summary>
    public IResult Never(Guid userId, string code, long max, long used)
    {
        lock (_gate)
        {
            SayHit(Today(userId), code, max, used);
        }
        return SyncLimits.Refusal(code, max, used);
    }

    public void NoteSpace(Guid userId)
    {
        lock (_gate)
        {
            var day = Today(userId);
            day.Spaces++;
            Near(day, SyncLimits.CodeSpacesPerDay, day.Spaces, limits.SpacesPerDay);
        }
    }

    public void NotePush(Guid userId, long bytes, long rows)
    {
        if (bytes == 0 && rows == 0) return;
        lock (_gate)
        {
            var day = Today(userId);
            day.Bytes += bytes;
            day.Rows += rows;
            Near(day, SyncLimits.CodePushBytesPerDay, day.Bytes, limits.PushBytesPerDay);
            Near(day, SyncLimits.CodePushRowsPerDay, day.Rows, limits.PushRowsPerDay);
        }
    }

    /// <summary>How long until the person's day is over and every daily limit starts again.</summary>
    public TimeSpan UntilTomorrow()
    {
        var now = time.GetUtcNow();
        return now.UtcDateTime.Date.AddDays(1) - now.UtcDateTime;
    }

    private IResult Later(Day day, string code, long max, long used)
    {
        SayHit(day, code, max, used);
        return SyncLimits.Refusal(code, max, used, UntilTomorrow());
    }

    private void SayHit(Day day, string code, long max, long used)
    {
        if (day.Said.Add("hit:" + code) && logger.IsEnabled(LogLevel.Warning))
        {
            logger.LogWarning("sync limit {Limit} reached: {Used} of {Max}", code, used, max);
        }
    }

    private void Near(Day day, string code, long used, long max)
    {
        if (used < max * WarnShare || !day.Said.Add("near:" + code)) return;
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("sync limit {Limit} passed 80 %: {Used} of {Max}", code, used, max);
        }
    }

    // a new day drops every count of the day before, so the table holds only the people who pushed today
    private Day Today(Guid userId)
    {
        var today = DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime);
        if (today != _date)
        {
            _days.Clear();
            _date = today;
        }
        if (!_days.TryGetValue(userId, out var day)) _days[userId] = day = new Day();
        return day;
    }
}
