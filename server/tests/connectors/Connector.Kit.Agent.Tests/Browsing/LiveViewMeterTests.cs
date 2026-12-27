using System.Globalization;
using Connector.Kit.Agent.Browsing;

namespace Connector.Kit.Agent.Tests;

/// a number nobody can trust is worse than none: it would be quoted in a decision
public class LiveViewMeterTests
{
    [Fact]
    public void A_window_holds_the_median_and_the_p95_of_what_it_was_given()
    {
        var meter = new LiveViewMeter(TimeProvider.System, TimeSpan.Zero);

        // nearest-rank p95 of twenty samples is the 19th
        for (var i = 1; i <= 20; i++)
        {
            meter.Posted(TimeSpan.FromMilliseconds(i), TimeSpan.FromMilliseconds(i * 2), bytes: 1000);
        }

        var window = meter.Close();

        Assert.Equal(20, window.Posted);
        Assert.Equal(10, window.AgeMedian);
        Assert.Equal(19, window.AgeP95);
        Assert.Equal(20, window.PostMedian);
        Assert.Equal(38, window.PostP95);
        Assert.Equal(1000, window.MeanBytes);
    }

    [Fact]
    public void Frames_that_never_left_are_counted_beside_those_that_did()
    {
        var meter = new LiveViewMeter(TimeProvider.System, TimeSpan.Zero);

        meter.Superseded(7);
        meter.Missed(2);
        var window = meter.Close();

        Assert.True(window.HasSamples);
        Assert.Equal(0, window.Posted);
        Assert.Equal(7, window.Superseded);
        Assert.Equal(2, window.Missed);
        Assert.Contains("7 superseded", window.ToString(), StringComparison.Ordinal);
        Assert.Contains("2 withheld", window.ToString(), StringComparison.Ordinal);
    }

    /// a meter that accumulated forever would hide a cadence that fell apart halfway through the login
    [Fact]
    public void Closing_a_window_starts_a_new_one()
    {
        var meter = new LiveViewMeter(TimeProvider.System, TimeSpan.Zero);

        meter.Posted(TimeSpan.FromMilliseconds(50), TimeSpan.FromMilliseconds(5), bytes: 1000);
        Assert.True(meter.Close().HasSamples);

        Assert.False(meter.Close().HasSamples);
    }

    /// #734: the run's note is of the whole view, so a closed window must not take its pictures out of the count
    [Fact]
    public void The_whole_views_pictures_are_counted_across_its_windows()
    {
        var meter = new LiveViewMeter(TimeProvider.System, TimeSpan.Zero);

        meter.Posted(TimeSpan.FromMilliseconds(50), TimeSpan.FromMilliseconds(5), bytes: 1000);
        meter.Suppressed(TimeSpan.FromMilliseconds(50));
        meter.Close();
        meter.Posted(TimeSpan.FromMilliseconds(50), TimeSpan.FromMilliseconds(5), bytes: 1000);
        meter.Missed(4);
        meter.Superseded(3);
        meter.Failed(TimeSpan.FromMilliseconds(50));
        meter.Close();

        Assert.Equal(
            "2 picture(s) sent, 1 unchanged and not sent, 4 withheld while a page loaded, "
            + "3 replaced by a newer one before leaving, 1 the control plane did not take",
            meter.Pictures());
    }

    /// a view that felt slow is explained from the run's notes: the figures are the whole view's, whatever its windows
    [Fact]
    public void The_whole_views_pace_says_how_old_its_pictures_were_and_how_long_handing_them_over_took()
    {
        var meter = new LiveViewMeter(TimeProvider.System, TimeSpan.Zero);

        Assert.Equal("no picture left", meter.Pace());

        for (var i = 1; i <= 10; i++) meter.Posted(TimeSpan.FromMilliseconds(i * 10), TimeSpan.FromMilliseconds(i * 100), bytes: 4096);
        meter.Close();
        for (var i = 11; i <= 20; i++) meter.Posted(TimeSpan.FromMilliseconds(i * 10), TimeSpan.FromMilliseconds(i * 100), bytes: 4096);

        // a picture that did not leave says nothing about the pace of those that did
        meter.Suppressed(TimeSpan.FromSeconds(9));
        meter.Failed(TimeSpan.FromSeconds(9));

        Assert.Matches(
            @"^the first picture left after \d+\.\d s; a picture was 100/190 ms old when it left and took " +
            @"1000/1900 ms to hand over \(median/slowest 5%\), 4 KB each$",
            meter.Pace());
    }

    /// #833: a tap that showed seconds late is the agent's browser or the picture's way out; the note carries the wait itself
    [Fact]
    public void The_pace_says_how_long_after_an_input_its_picture_left()
    {
        var meter = new LiveViewMeter(TimeProvider.System, TimeSpan.Zero);
        meter.Posted(TimeSpan.FromMilliseconds(10), TimeSpan.FromMilliseconds(20), bytes: 4096);

        Assert.DoesNotContain("after an input", meter.Pace(), StringComparison.Ordinal);

        for (var i = 1; i <= 20; i++) meter.Answered(TimeSpan.FromMilliseconds(i * 100));

        Assert.EndsWith(
            "4 KB each; after an input the next changed picture left 1000/1900 ms later",
            meter.Pace(),
            StringComparison.Ordinal);
    }

    [Fact]
    public void An_empty_window_reports_that_it_is_empty()
    {
        Assert.False(new LiveViewMeter(TimeProvider.System, TimeSpan.Zero).Close().HasSamples);
    }

    /// invariant formatting: the agent's locale is configurable, and "4,9 fps" cannot be grepped or parsed
    [Fact]
    public void The_numbers_read_the_same_in_every_locale()
    {
        var original = CultureInfo.CurrentCulture;
        try
        {
            CultureInfo.CurrentCulture = new CultureInfo("nl-NL");

            var meter = new LiveViewMeter(TimeProvider.System, TimeSpan.Zero);
            meter.Posted(TimeSpan.FromMilliseconds(12.5), TimeSpan.FromMilliseconds(3.4), bytes: 8000);

            var line = meter.Close().ToString();

            Assert.Contains("age 12.5/12.5 ms", line, StringComparison.Ordinal);
            Assert.Contains("post 3.4/3.4 ms", line, StringComparison.Ordinal);
        }
        finally
        {
            CultureInfo.CurrentCulture = original;
        }
    }
}
