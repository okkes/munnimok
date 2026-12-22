using Connector.Kit.Normalization;
using Xunit;

namespace Connector.Kit.Tests.Normalization;

// a Dutch bank or registry dates by the Dutch day: in the first hours after midnight the UTC date is still yesterday
public sealed class DutchClockTests
{
    [Theory]
    [InlineData("2026-01-14T23:30:00Z", "2026-01-15")]
    [InlineData("2026-07-14T22:30:00Z", "2026-07-15")]
    [InlineData("2026-12-31T23:10:00Z", "2027-01-01")]
    [InlineData("2026-07-15T21:59:00Z", "2026-07-15")]
    public void Today_is_the_day_on_a_Dutch_wall_clock(string utc, string day)
    {
        var time = new TestTime(DateTimeOffset.Parse(utc, System.Globalization.CultureInfo.InvariantCulture));

        Assert.Equal(DateOnly.Parse(day, System.Globalization.CultureInfo.InvariantCulture), DutchClock.Today(time));
    }
}
