using Connector.Kit.Jobs;

namespace Connector.Kit.Hosting.Jobs;

/// a connection's older history read in steps, newest to oldest: the window of each step and what a step leaves
/// the windows double because a shop's list is read from its newest page every time: equal ones would page the same rows
/// again for every step of a long history
public static class HistoryWalk
{
    public const int FirstStepDays = 90;

    /// one run's ceiling: what it leaves is the consumer's to ask for in a run of its own
    public const int MaxSteps = 10;

    public static ResourceRequest FirstStep(ResourceRequest asked)
    {
        ArgumentNullException.ThrowIfNull(asked);
        return Window(asked, Floor(asked), Ceiling(asked), step: 0);
    }

    /// <param name="request">The step that just ended.</param>
    /// <param name="floor">The oldest day the run was asked for.</param>
    /// <param name="step">That step's number, from zero.</param>
    /// <param name="days">The days of the records it brought.</param>
    /// <param name="complete">Whether it read its whole window.</param>
    public static HistoryStep After(ResourceRequest request, DateOnly floor, int step, IReadOnlyCollection<DateOnly> days, bool complete)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(days);

        var since = Floor(request);
        var reached = Reached(since, Ceiling(request), days, complete);
        if (reached <= floor) return new HistoryStep(floor, null);
        if (step + 1 >= MaxSteps) return new HistoryStep(reached, null);

        // a window that holds nothing says the person bought little: one last step takes all that is left
        var next = days.Count == 0
            ? request with { Since = floor, Until = reached }
            : Window(request, floor, reached, step + 1);
        return new HistoryStep(reached, next);
    }

    // a step its record cap cut short is whole down to its oldest day, and that day is asked again: the cap can cut a day
    // in half. A step that says it is partial and got no further would repeat itself for ever, so it counts as read
    private static DateOnly Reached(DateOnly since, DateOnly until, IReadOnlyCollection<DateOnly> days, bool complete)
    {
        if (complete || days.Count == 0) return since;
        var oldest = days.Min();
        return oldest > since && oldest < until ? oldest : since;
    }

    private static ResourceRequest Window(ResourceRequest request, DateOnly floor, DateOnly until, int step)
    {
        var length = FirstStepDays << step;
        var since = until.DayNumber - length > floor.DayNumber ? until.AddDays(-length) : floor;
        return request with { Since = since, Until = until };
    }

    private static DateOnly Floor(ResourceRequest request) =>
        request.Since ?? throw new ArgumentException("a history step without a first day", nameof(request));

    private static DateOnly Ceiling(ResourceRequest request) =>
        request.Until ?? throw new ArgumentException("a history step without a last day", nameof(request));
}

/// <param name="Reached">Everything from this day on is read.</param>
/// <param name="Next">The step after it; null once the run ends.</param>
public sealed record HistoryStep(DateOnly Reached, ResourceRequest? Next);
