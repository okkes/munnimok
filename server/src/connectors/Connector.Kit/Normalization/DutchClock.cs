namespace Connector.Kit.Normalization;

/// a Dutch bank or registry books by the Dutch day: the UTC date is a day behind in the first hours after midnight,
/// which would end a window before today's rows and pick last period's rate on the first of the month
public static class DutchClock
{
    public static TimeZoneInfo Zone { get; } = TimeZoneInfo.FindSystemTimeZoneById("Europe/Amsterdam");

    public static DateOnly Today(TimeProvider time)
    {
        ArgumentNullException.ThrowIfNull(time);
        return DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(time.GetUtcNow(), Zone).DateTime);
    }
}
