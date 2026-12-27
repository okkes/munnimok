using Connector.Kit.Agent.Browsing;
using Connector.Kit.Challenges;
using Microsoft.Extensions.Logging.Abstractions;

namespace Connector.Kit.Agent.Tests;

/// the arithmetic is one line; every other test is about a refusal: only a well-formed event may reach a live browser
public class LiveInputReplayTests
{
    private static readonly (int Width, int Height) Frame = (390, 844);

    [Fact]
    public async Task A_fraction_multiplies_by_the_frame_it_was_measured_against()
    {
        var surface = new RecordingLiveSurface();

        var dispatched = await ReplayAsync(surface, [Move(0.5, 0.25)]);

        Assert.Equal(1, dispatched);
        Assert.Equal((195d, 211d), Assert.Single(surface.Moves));
    }

    [Fact]
    public async Task The_corners_of_the_picture_are_the_corners_of_the_page()
    {
        var surface = new RecordingLiveSurface();

        await ReplayAsync(surface, [Move(0, 0), Move(1, 0), Move(0, 1), Move(1, 1)]);

        Assert.Equal([(0d, 0d), (390d, 0d), (0d, 844d), (390d, 844d)], surface.Moves);
    }

    /// Playwright's mouse press and release take no coordinates:
    /// a press without a move lands wherever the last event left the pointer
    [Fact]
    public async Task A_press_moves_to_the_point_before_it_presses()
    {
        var surface = new RecordingLiveSurface();

        await ReplayAsync(surface, [Down(0.2, 0.8), Up(0.2, 0.8)]);

        Assert.Equal(["move 78,675.2", "down", "move 78,675.2", "up"], surface.Trace);
    }

    /// WheelAsync takes no position either: unmoved, it scrolls whatever the last click was over, e.g. the field being typed in
    [Fact]
    public async Task A_scroll_moves_first_and_travels_in_fractions_of_the_frame()
    {
        var surface = new RecordingLiveSurface();

        await ReplayAsync(surface, [Scroll(0.5, 0.5, deltaY: 0.25)]);

        Assert.Equal(["move 195,422", "scroll 211"], surface.Trace);
    }

    /// a scroll is a distance, so it is clamped rather than refused: before it becomes float.Infinity halfway through a batch
    [Fact]
    public async Task An_absurd_scroll_distance_is_clamped_rather_than_dispatched_as_infinity()
    {
        var surface = new RecordingLiveSurface();

        await ReplayAsync(surface, [Scroll(0.5, 0.5, deltaY: 1e18)]);

        var scrolled = Assert.Single(surface.Scrolls);
        Assert.Equal(20 * Frame.Height, scrolled);
        Assert.True(float.IsFinite((float)scrolled));
    }

    [Fact]
    public async Task Text_goes_in_as_literal_characters_and_never_as_a_key()
    {
        var surface = new RecordingLiveSurface();

        // the string PressAsync's documentation reads as a chord: it must arrive as nine characters of text and press nothing
        await ReplayAsync(surface, [Text("Control+o")]);

        Assert.Equal("Control+o", Assert.Single(surface.Texts));
        Assert.Empty(surface.Keys);
    }

    [Fact]
    public async Task Every_key_in_the_grammar_maps_to_a_literal_that_names_exactly_one_key()
    {
        foreach (var key in Enum.GetValues<LiveKey>())
        {
            var literal = LiveKeys.LiteralFor(key);

            Assert.NotNull(literal);

            // PressAsync reads "Control+o"-style chords:
            // a literal that could carry a separator would reach a file dialog from the key channel
            Assert.DoesNotContain("+", literal, StringComparison.Ordinal);
            Assert.DoesNotContain(" ", literal, StringComparison.Ordinal);
        }
    }

    /// a value nobody wrote an arm for (a newer contract's key, an integer cast into the enum) is a refusal, never a fallback
    [Fact]
    public void A_key_this_build_does_not_know_maps_to_nothing()
    {
        Assert.Null(LiveKeys.LiteralFor((LiveKey)999));
    }

    [Fact]
    public async Task A_key_this_build_does_not_know_dispatches_nothing_at_all()
    {
        var surface = new RecordingLiveSurface();

        var dispatched = await ReplayAsync(surface,
            [Move(0.5, 0.5), new LiveInput { Kind = LiveInputKind.Key, Key = (LiveKey)999 }, Move(0.6, 0.6)]);

        Assert.Equal(0, dispatched);
        Assert.Empty(surface.Trace);
    }

    /// IsWellFormed asks Enum.IsDefined first, so the dispatcher's own refusal is belt and braces;
    /// the enum converter accepts integers
    [Fact]
    public async Task An_event_kind_this_build_does_not_know_never_reaches_the_page()
    {
        var surface = new RecordingLiveSurface();

        var dispatched = await ReplayAsync(surface,
            [Down(0.5, 0.5), new LiveInput { Kind = (LiveInputKind)99, X = 0.5, Y = 0.5 }, Up(0.5, 0.5)]);

        Assert.Equal(0, dispatched);
        Assert.Empty(surface.Trace);
    }

    /// the arm once commented "unreachable" threw ArgumentOutOfRangeException, escaped the replay loop and faulted
    /// the input task for the rest of the login; called directly, because "unreachable" is the claim that failed
    [Fact]
    public async Task A_kind_that_reaches_the_dispatcher_anyway_is_refused_rather_than_thrown()
    {
        var surface = new RecordingLiveSurface();

        var dispatched = await LiveInputReplay.DispatchAsync(
            new LiveInput { Kind = (LiveInputKind)99, X = 0.5, Y = 0.5 },
            (195, 422),
            scroll: 0,
            surface,
            CancellationToken.None);

        Assert.False(dispatched);
        Assert.Empty(surface.Trace);
    }

    /// a key with no literal and a text event with no text are refusals at the dispatcher, not exceptions
    /// (PressAsync throws on an unknown key)
    [Theory]
    [InlineData(LiveInputKind.Key)]
    [InlineData(LiveInputKind.Text)]
    public async Task An_arm_whose_payload_is_missing_refuses_rather_than_throws(LiveInputKind kind)
    {
        var surface = new RecordingLiveSurface();

        var dispatched = await LiveInputReplay.DispatchAsync(
            new LiveInput { Kind = kind, Key = kind is LiveInputKind.Key ? (LiveKey)999 : null },
            (195, 422),
            scroll: 0,
            surface,
            CancellationToken.None);

        Assert.False(dispatched);
        Assert.Empty(surface.Trace);
    }

    /// the batch is the unit: refusing only a middle event of Down/Move/Up leaves the button held down
    /// with nothing left to release it
    [Fact]
    public async Task One_malformed_event_refuses_the_whole_batch()
    {
        var surface = new RecordingLiveSurface();

        var dispatched = await ReplayAsync(surface,
            [Down(0.5, 0.5), Move(0.5, 0.5), Move(1.4, 0.5), Up(0.5, 0.5)]);

        Assert.Equal(0, dispatched);
        Assert.Empty(surface.Trace);
    }

    [Theory]
    [InlineData(double.NaN, 0.5)]
    [InlineData(0.5, double.PositiveInfinity)]
    [InlineData(-0.0001, 0.5)]
    [InlineData(0.5, 1.0001)]
    public async Task A_coordinate_off_the_picture_is_refused_and_never_clamped(double x, double y)
    {
        var surface = new RecordingLiveSurface();

        Assert.Equal(0, await ReplayAsync(surface, [Move(x, y)]));
        Assert.Empty(surface.Moves);
    }

    [Fact]
    public async Task Empty_text_and_over_long_text_are_both_refused()
    {
        var surface = new RecordingLiveSurface();

        Assert.Equal(0, await ReplayAsync(surface, [Text(string.Empty)]));
        Assert.Equal(0, await ReplayAsync(surface, [Text(new string('a', LiveInput.MaxTextLength + 1))]));
        Assert.Empty(surface.Texts);
    }

    /// Enter exists as a key; a newline inside "typed" text would submit a form the human is still filling in
    [Fact]
    public async Task Text_carrying_a_control_character_is_refused()
    {
        var surface = new RecordingLiveSurface();

        Assert.Equal(0, await ReplayAsync(surface, [Text("hunter2\n")]));
        Assert.Empty(surface.Texts);
    }

    /// the redactor's refusal as in the tap relay: no frame left this machine, so these events cannot be answers to it
    [Fact]
    public async Task Input_that_answers_no_picture_is_refused()
    {
        var surface = new RecordingLiveSurface();

        var dispatched = await LiveInputReplay.ReplayAsync(
            [Move(0.5, 0.5)], (0, 0), surface, NullLogger.Instance, CancellationToken.None);

        Assert.Equal(0, dispatched);
        Assert.Empty(surface.Trace);
    }

    [Fact]
    public async Task A_dispatch_that_fails_stops_the_rest_of_the_batch()
    {
        var surface = new RecordingLiveSurface { FailOn = "down" };

        var dispatched = await ReplayAsync(surface, [Down(0.5, 0.5), Move(0.6, 0.6), Key(LiveKey.Enter)]);

        Assert.Equal(0, dispatched);
        Assert.Equal(["move 195,422", "down"], surface.Trace);
        Assert.Empty(surface.Keys);
    }

    [Fact]
    public async Task Events_are_dispatched_in_the_order_the_human_made_them()
    {
        var surface = new RecordingLiveSurface();

        var dispatched = await ReplayAsync(surface,
            [Down(0, 0), Up(0, 0), Text("ah"), Key(LiveKey.Tab), Text("b"), Key(LiveKey.Enter)]);

        Assert.Equal(6, dispatched);
        Assert.Equal(["move 0,0", "down", "move 0,0", "up", "text[2]", "key Tab", "text[1]", "key Enter"],
            surface.Trace);
    }

    /// #734: a page takes one pointer position a frame, and a click waited behind every position the pointer had already left
    [Fact]
    public async Task A_resting_pointer_s_long_run_keeps_its_ends_and_two_between_and_the_click_behind_it_lands()
    {
        var surface = new RecordingLiveSurface();
        var ledger = new LiveInputLedger();

        var dispatched = await ReplayAsync(surface, [.. Run(61), Down(0.9, 0.5), Up(0.9, 0.5)], ledger);

        Assert.Equal(LiveInputReplay.HoverKept + 2, dispatched);
        Assert.Equal([0d, 78d, 156d, 234d], surface.Moves.Take(LiveInputReplay.HoverKept).Select(m => Math.Round(m.X)));
        Assert.Equal(["move 351,422", "down", "move 351,422", "up"], surface.Trace.Skip(LiveInputReplay.HoverKept));
        Assert.Equal(57, ledger.PassedOver);
        Assert.Equal(4, ledger.Positions);
        Assert.False(ledger.Held);
    }

    /// a drag's path IS the gesture (a slider puzzle), and its press may have come a poll earlier
    [Fact]
    public async Task A_drag_keeps_every_position_also_when_its_press_came_in_an_earlier_batch()
    {
        var surface = new RecordingLiveSurface();
        var ledger = new LiveInputLedger();

        await ReplayAsync(surface, [Down(0, 0.5)], ledger);
        Assert.True(ledger.Held);
        var dispatched = await ReplayAsync(surface, [.. Run(30), Up(0.3, 0.5)], ledger);

        Assert.Equal(31, dispatched);
        Assert.Equal(0, ledger.PassedOver);
        Assert.False(ledger.Held);

        // released, the same path is a resting pointer again
        await ReplayAsync(surface, Run(30), ledger);
        Assert.Equal(30 - LiveInputReplay.HoverKept, ledger.PassedOver);
    }

    [Fact]
    public void Each_resting_run_is_thinned_by_itself_and_a_short_one_is_left_alone()
    {
        LiveInput[] events =
        [
            .. Run(6), Key(LiveKey.Tab), .. Run(3), Down(0.5, 0.5), .. Run(6), Up(0.5, 0.5), .. Run(5),
        ];

        var passedOver = LiveInputReplay.PassedOver(events, held: false);

        // six keep four, three stay, the drag's six stay, five keep four
        Assert.Equal([1, 4, 20], Enumerable.Range(0, events.Length).Where(i => passedOver[i]));
    }

    [Fact]
    public async Task The_ledger_counts_what_reached_the_page_and_what_did_not_and_only_says_whether_anything_was_typed()
    {
        var surface = new RecordingLiveSurface { FailOn = "scroll" };
        var ledger = new LiveInputLedger();

        await ReplayAsync(surface, [Down(0.5, 0.5), Up(0.5, 0.5), Text("made-up"), Key(LiveKey.Enter)], ledger);
        await ReplayAsync(surface, [Scroll(0.5, 0.5, deltaY: 0.1), Move(0.1, 0.1)], ledger);

        Assert.Equal(
            "1 press(es), typing yes, 1 named key(s), 0 scroll(s), 0 pointer position(s) and 0 passed over; " +
            "2 event(s) the page did not take, 0 batch(es) refused",
            ledger.Describe());
    }

    /// #833: a machine short of processor takes a second over a key; the note says so in figures that tell nothing of the text
    [Fact]
    public void The_ledger_says_how_long_the_page_took_a_step_and_a_typed_character()
    {
        var ledger = new LiveInputLedger();

        Assert.Equal("the page was sent no input", ledger.Pace());

        ledger.Took(LiveInputKind.Down, TimeSpan.FromMilliseconds(40));
        ledger.Took(LiveInputKind.Up, TimeSpan.FromMilliseconds(60));

        Assert.Equal(
            "the page took a press, key or pointer step in 40/60 ms and no typed text (median/slowest 5%)",
            ledger.Pace());

        // twelve characters in six seconds read as half a second each: the text's length is in no figure
        ledger.Took(LiveInputKind.Text, TimeSpan.FromSeconds(6), characters: 12);

        Assert.Equal(
            "the page took a press, key or pointer step in 40/60 ms and a typed character in 500/500 ms (median/slowest 5%)",
            ledger.Pace());
    }

    [Fact]
    public async Task A_replay_times_every_event_it_dispatched()
    {
        var ledger = new LiveInputLedger();

        await ReplayAsync(new RecordingLiveSurface(), [Down(0.2, 0.8), Up(0.2, 0.8), Text("made-up")], ledger);

        Assert.Matches(
            @"^the page took a press, key or pointer step in \d+/\d+ ms and a typed character in \d+/\d+ ms \(median/slowest 5%\)$",
            ledger.Pace());
    }

    private static Task<int> ReplayAsync(ILiveSurface surface, IReadOnlyList<LiveInput> events, LiveInputLedger? ledger = null) =>
        LiveInputReplay.ReplayAsync(events, Frame, surface, NullLogger.Instance, CancellationToken.None, ledger: ledger);

    private static List<LiveInput> Run(int positions) =>
        [.. Enumerable.Range(0, positions).Select(n => Move(n / 100d, 0.5))];

    private static LiveInput Move(double x, double y) => new() { Kind = LiveInputKind.Move, X = x, Y = y };

    private static LiveInput Down(double x, double y) => new() { Kind = LiveInputKind.Down, X = x, Y = y };

    private static LiveInput Up(double x, double y) => new() { Kind = LiveInputKind.Up, X = x, Y = y };

    private static LiveInput Scroll(double x, double y, double deltaY) =>
        new() { Kind = LiveInputKind.Scroll, X = x, Y = y, DeltaY = deltaY };

    private static LiveInput Text(string text) => new() { Kind = LiveInputKind.Text, Text = text };

    private static LiveInput Key(LiveKey key) => new() { Kind = LiveInputKind.Key, Key = key };
}
