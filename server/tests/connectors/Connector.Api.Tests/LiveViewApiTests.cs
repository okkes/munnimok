using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Connector.Kit;
using Connector.Kit.Challenges;
using Connector.Kit.Hosting.Auth;
using Connector.Kit.Hosting.Challenges;
using Connector.Kit.Hosting.Data;
using Connector.Kit.Hosting.Jobs;
using Connector.Kit.Hosting.Live;
using Connector.Kit.Jobs;
using Connector.Kit.Sessions;
using Microsoft.AspNetCore.HttpLogging;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Connector.Api.Tests.Infrastructure;

namespace Connector.Api.Tests;

// a live view must reach no table: a frame at rest is the provider's authenticated pixels, a keystroke the password
// agent-tier provider on purpose: InlineJobRunner serves only in-process manifests, so a staged job stays put
[Collection(ShopApiCollection.Name)]
public sealed class LiveViewApiTests(ShopApiFactory factory)
{
    private const string Provider = "ah";

    private static readonly byte[] Jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46];

    /// <summary>390x844 at deviceScaleFactor 1 - a phone, which is what the agent renders at.</summary>
    private const string PhoneSize = "390x844";

    [Fact]
    public async Task A_frame_the_agent_posts_is_served_to_the_consumer_with_its_sequence_and_its_shape()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using (var posted = await PostFrameAsync(agent, run.JobId, sequence: 1, Frame(0x11)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        using var frame = await http.GetAsync(FrameUrl(run, after: 0));

        Assert.Equal(HttpStatusCode.OK, frame.StatusCode);
        Assert.Equal("image/jpeg", frame.ContentType()?.MediaType);
        Assert.Equal(Frame(0x11), await frame.Content.ReadAsByteArrayAsync());

        // the shape travels with the bytes so the consumer can turn a tap into a fraction of the picture
        Assert.Equal("1", Assert.Single(frame.RawHeader(LiveHeaders.Sequence)));
        Assert.Equal(PhoneSize, Assert.Single(frame.RawHeader(LiveHeaders.Size)));

        // no-store: a photograph of a login page must not be kept by a proxy, browser or disk cache
        Assert.Equal("no-store", frame.Headers.CacheControl?.ToString());
    }

    // one slot, not a queue; 204 for a frame the consumer already shows: the login is about to be typed into
    [Fact]
    public async Task The_slot_holds_only_the_newest_picture_and_a_caller_that_has_seen_it_is_told_so()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        foreach (var sequence in new long[] { 1, 2, 3 })
        {
            using var posted = await PostFrameAsync(agent, run.JobId, sequence, Frame((byte)sequence));
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        using (var caught = await http.GetAsync(FrameUrl(run, after: 0)))
        {
            Assert.Equal(HttpStatusCode.OK, caught.StatusCode);
            Assert.Equal("3", Assert.Single(caught.RawHeader(LiveHeaders.Sequence)));
            Assert.Equal(Frame(3), await caught.Content.ReadAsByteArrayAsync());
        }

        // really hangs for the poll window: the wait is what makes the stream arrive as it happens
        using var nothing = await http.GetAsync(FrameUrl(run, after: 3));
        Assert.Equal(HttpStatusCode.NoContent, nothing.StatusCode);
    }

    // two POSTs can overtake each other on a mobile uplink; an older picture must never replace the present
    [Fact]
    public async Task A_frame_that_arrived_out_of_order_never_replaces_a_newer_one()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using (var newest = await PostFrameAsync(agent, run.JobId, sequence: 5, Frame(0x55)))
        {
            Assert.Equal(HttpStatusCode.OK, newest.StatusCode);
        }

        // accepted and discarded: a late frame is the network's doing, and an error would make the agent retry it
        using (var late = await PostFrameAsync(agent, run.JobId, sequence: 4, Frame(0x44)))
        {
            Assert.Equal(HttpStatusCode.OK, late.StatusCode);
        }

        using var frame = await http.GetAsync(FrameUrl(run, after: 0));

        Assert.Equal("5", Assert.Single(frame.RawHeader(LiveHeaders.Sequence)));
        Assert.Equal(Frame(0x55), await frame.Content.ReadAsByteArrayAsync());
    }

    // a poll in flight when the first frame arrives gets it; else the first picture waits a request (a slideshow)
    [Fact]
    public async Task A_poll_waiting_on_an_empty_slot_is_answered_by_the_frame_that_arrives_during_it()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        var waiting = http.GetAsync(FrameUrl(run, after: 0));
        await Task.Delay(150);

        using (var posted = await PostFrameAsync(agent, run.JobId, sequence: 9, Frame(0x99)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        using var frame = await waiting;

        Assert.Equal(HttpStatusCode.OK, frame.StatusCode);
        Assert.Equal("9", Assert.Single(frame.RawHeader(LiveHeaders.Sequence)));
    }

    [Fact]
    public async Task A_frame_without_a_sequence_or_a_shape_is_refused_rather_than_guessed_at()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);

        using (var noSequence = await PostRawFrameAsync(agent, run.JobId, sequence: null, PhoneSize, Jpeg))
        {
            await ErrorEnvelope.AssertAsync(noSequence, HttpStatusCode.BadRequest, "invalid_request");
        }

        using (var noSize = await PostRawFrameAsync(agent, run.JobId, "7", size: null, Jpeg))
        {
            await ErrorEnvelope.AssertAsync(noSize, HttpStatusCode.BadRequest, "invalid_request");
        }

        using (var nonsense = await PostRawFrameAsync(agent, run.JobId, "7", "three-nineties", Jpeg))
        {
            await ErrorEnvelope.AssertAsync(nonsense, HttpStatusCode.BadRequest, "invalid_request");
        }

        using (var empty = await PostRawFrameAsync(agent, run.JobId, "7", PhoneSize, []))
        {
            await ErrorEnvelope.AssertAsync(empty, HttpStatusCode.BadRequest, "invalid_request");
        }

        Assert.Null(Channel.Frame(run.JobId));
    }

    // #429: one response for the whole login, an event per picture numbered by sequence, unbufferable and uncacheable
    [Fact]
    public async Task The_stream_pushes_each_picture_as_the_agent_posts_it()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using var response = await OpenStreamAsync(http, run);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/event-stream", response.ContentType()?.MediaType);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        Assert.Equal("no", Assert.Single(response.RawHeader("X-Accel-Buffering")));

        var events = new EventReader(response);

        using (var posted = await PostFrameAsync(agent, run.JobId, sequence: 1, Frame(0x11)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        AssertFrame(await events.UntilAsync(e => e.Name == LiveStream.FrameEvent, "the first picture"), 1, Frame(0x11));

        using (var posted = await PostFrameAsync(agent, run.JobId, sequence: 2, Frame(0x22)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        AssertFrame(await events.UntilAsync(e => e.Name == LiveStream.FrameEvent, "the second picture"), 2, Frame(0x22));
    }

    // a reconnect names the picture it drew and gets only a newer one: no backlog to replay
    [Fact]
    public async Task A_reconnect_names_the_picture_it_drew_and_is_handed_only_a_newer_one()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        foreach (var sequence in new long[] { 1, 2, 3 })
        {
            using var posted = await PostFrameAsync(agent, run.JobId, sequence, Frame((byte)sequence));
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        using (var behind = await OpenStreamAsync(http, run, after: 1))
        {
            AssertFrame(await new EventReader(behind).UntilAsync(e => e.Name == LiveStream.FrameEvent, "the newest picture"), 3, Frame(3));
        }

        // level with the slot, by the Last-Event-ID an EventSource sends: the next picture is the agent's next
        using var level = await OpenStreamAsync(http, run, lastEventId: "3");
        var events = new EventReader(level);

        using (var posted = await PostFrameAsync(agent, run.JobId, sequence: 4, Frame(4)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        AssertFrame(await events.UntilAsync(e => e.Name == LiveStream.FrameEvent, "the picture after the one drawn"), 4, Frame(4));
    }

    // a reverse proxy reaps a response silent for a minute, so a quiet stream sends keep-alives
    [Fact]
    public async Task A_quiet_stream_keeps_itself_open()
    {
        var run = await ArrangeAsync();
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using var response = await OpenStreamAsync(http, run);
        var keepAlive = await new EventReader(response).UntilAsync(e => e.Comment, "a keep-alive in the quiet");

        Assert.Null(keepAlive.Name);
    }

    // the stream ends with the word the poll answers (challenge_expired) so the consumer does not reconnect into it
    [Fact]
    public async Task A_settled_live_view_ends_the_stream_with_the_word_the_poll_answers()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using var response = await OpenStreamAsync(http, run);
        var events = new EventReader(response);

        using (var posted = await PostFrameAsync(agent, run.JobId, sequence: 1, Frame(0x31)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        await events.UntilAsync(e => e.Name == LiveStream.FrameEvent, "the picture before the end");
        await SettleAsync(run);

        var end = await events.UntilAsync(e => e.Name == LiveStream.EndEvent, "the end of the live view");
        using (var data = JsonDocument.Parse(end.Data!))
        {
            Assert.Equal("challenge_expired", data.RootElement.Text("code"));
        }

        Assert.Null(await events.NextAsync());
    }

    [Fact]
    public async Task What_the_human_did_reaches_the_agent_and_a_later_poll_gets_only_what_came_after()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using (var accepted = await PostInputAsync(http, run, MoveEvent(1, 0.25, 0.5), DownEvent(2, 0.25, 0.5)))
        {
            Assert.Equal(HttpStatusCode.Accepted, accepted.StatusCode);
        }

        using (var collected = await agent.GetAsync(InputUrl(run.JobId, after: 0)))
        {
            Assert.Equal(HttpStatusCode.OK, collected.StatusCode);

            var events = (await collected.JsonAsync()).GetProperty("events").EnumerateArray().ToList();
            Assert.Equal(2, events.Count);

            // order is information nothing downstream recovers: a click replayed before its move lands wherever the pointer was
            Assert.Equal("move", events[0].Text("kind"));
            Assert.Equal("down", events[1].Text("kind"));
            Assert.Equal(0.25, events[0].GetProperty("x").GetDouble());
            Assert.Equal(2, events[1].GetProperty("sequence").GetInt64());
        }

        var next = agent.GetAsync(InputUrl(run.JobId, after: 2));
        await Task.Delay(150);

        using (var typed = await PostInputAsync(http, run, TextEvent(3, "hunter2"), KeyEvent(4, "enter")))
        {
            Assert.Equal(HttpStatusCode.Accepted, typed.StatusCode);
        }

        using var following = await next;
        var later = (await following.JsonAsync()).GetProperty("events").EnumerateArray().ToList();

        Assert.Equal(2, later.Count);
        Assert.Equal("text", later[0].Text("kind"));
        Assert.Equal("hunter2", later[0].Text("text"));
        Assert.Equal("enter", later[1].Text("key"));
    }

    // a batch is judged once at the edge and a failing one queues nothing: deeper checks would be a second definition
    // of a legal gesture
    [Fact]
    public async Task A_batch_that_is_not_answerable_is_refused_whole_and_queues_nothing()
    {
        var run = await ArrangeAsync();
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        // refused rather than clamped: a clamped tap clicks where the human did not choose
        using (var offPicture = await PostInputAsync(http, run, new { kind = "move", x = 1.5, y = 0.5, sequence = 1 }))
        {
            await ErrorEnvelope.AssertAsync(offPicture, HttpStatusCode.BadRequest, "invalid_request");
        }

        // a control character turns typed text into something else, e.g. a newline submitting a half-filled form
        using (var control = await PostInputAsync(http, run, new { kind = "text", text = "hunter2\n", sequence = 2 }))
        {
            await ErrorEnvelope.AssertAsync(control, HttpStatusCode.BadRequest, "invalid_request");
        }

        using (var nothing = await PostInputAsync(http, run))
        {
            await ErrorEnvelope.AssertAsync(nothing, HttpStatusCode.BadRequest, "invalid_request");
        }

        // a gesture is dispatched whole or refused whole
        using (var mixed = await PostInputAsync(http, run,
                   DownEvent(3, 0.5, 0.5), new { kind = "move", x = -0.1, y = 0.5, sequence = 4 }))
        {
            await ErrorEnvelope.AssertAsync(mixed, HttpStatusCode.BadRequest, "invalid_request");
        }

        Assert.Empty(Channel.Collect(run.JobId, long.MinValue).Events);
    }

    // stale pointer moves give way before a click: refusing the newest would drop the tap for thirty hover positions
    [Fact]
    public async Task A_full_queue_gives_up_stale_pointer_moves_before_it_gives_up_a_click()
    {
        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        // the click is the OLDEST event, so "drop the oldest" would take it
        using (var clicked = await PostInputAsync(http, run, DownEvent(1, 0.5, 0.5)))
        {
            Assert.Equal(HttpStatusCode.Accepted, clicked.StatusCode);
        }

        var sequence = 2L;
        var moves = LiveChannel.MaxQueuedEvents + LiveInputBatch.MaxEvents;

        while (sequence <= moves)
        {
            var batch = Enumerable.Range(0, LiveInputBatch.MaxEvents)
                .Select(_ => MoveEvent(sequence++, 0.5, 0.5))
                .ToArray();

            using var flood = await PostInputAsync(http, run, batch);
            Assert.Equal(HttpStatusCode.Accepted, flood.StatusCode);
        }

        var drained = await DrainAsync(agent, run.JobId, LiveChannel.MaxQueuedEvents);

        Assert.Equal(LiveChannel.MaxQueuedEvents, drained.Count);
        Assert.Equal(1, drained.Count(e => string.Equals(e.Text("kind"), "down", StringComparison.Ordinal)));
        Assert.Equal(1, drained.Single(e => string.Equals(e.Text("kind"), "down", StringComparison.Ordinal))
            .GetProperty("sequence").GetInt64());
    }

    // a challenge's picture is kept on its row and fetched by the person's every poll: it is held to the screenshot's size
    [Fact]
    public async Task A_challenge_picture_past_the_screenshot_cap_is_refused()
    {
        var run = await ArrangeAsync(ChallengeType.Image);
        using var agent = AgentClient(run);

        HttpRequestMessage Raise(int bytes) => Wire.Post($"/agent/v1/jobs/{run.JobId}/challenge", new
        {
            type = "image",
            expires_at = DateTimeOffset.UtcNow.AddMinutes(5),
            image_base64 = Convert.ToBase64String(new byte[bytes]),
        });

        using (var small = await agent.SendAsync(Raise(1_024)))
        {
            Assert.Equal(HttpStatusCode.OK, small.StatusCode);
        }

        using var large = await agent.SendAsync(Raise(new Connector.Kit.Hosting.ConnectorOptions().MaxArtifactBytes + 1));
        await ErrorEnvelope.AssertAsync(large, HttpStatusCode.BadRequest, "invalid_request");
    }

    [Fact]
    public async Task A_challenge_that_is_not_a_live_view_is_refused_on_both_legs()
    {
        var run = await ArrangeAsync(ChallengeType.Image);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using (var frame = await http.GetAsync(FrameUrl(run, after: 0)))
        {
            await ErrorEnvelope.AssertAsync(frame, HttpStatusCode.BadRequest, "unsupported_resource");
        }

        using (var stream = await OpenStreamAsync(http, run))
        {
            await ErrorEnvelope.AssertAsync(stream, HttpStatusCode.BadRequest, "unsupported_resource");
        }

        using var input = await PostInputAsync(http, run, DownEvent(1, 0.5, 0.5));
        await ErrorEnvelope.AssertAsync(input, HttpStatusCode.BadRequest, "unsupported_resource");
    }

    // the answer route persists into ChallengeRow.AnswerValue, so accepting a typed password there would break
    // custody: a live view accepts no answer at all
    [Fact]
    public async Task The_answer_route_refuses_a_live_view_so_no_typed_value_can_be_stored()
    {
        var run = await ArrangeAsync();
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using var request = Wire.Post(
            $"/v1/{Provider}/login/{run.SessionId}/answer",
            new { challenge_id = run.ChallengeId, value = "hunter2" });

        using var response = await http.SendAsync(request);
        await ErrorEnvelope.AssertAsync(response, HttpStatusCode.BadRequest, "unsupported_resource");

        var stored = Db.Read(factory, db => db.Challenges
            .Where(c => c.Id == run.ChallengeId)
            .Select(c => new { c.AnswerValue, c.AnsweredAt })
            .Single());

        Assert.Null(stored.AnswerValue);
        Assert.Null(stored.AnsweredAt);
    }

    // an over live view (by the clock or the adapter's success signal) serves and takes nothing, whatever the shutter does
    [Fact]
    public async Task A_live_view_that_is_over_serves_nothing_and_accepts_nothing()
    {
        var expired = await ArrangeAsync();
        await ExpireAsync(expired.ChallengeId);

        using var http = factory.CreateAuthorizedClient().ActAs(expired.Subject);

        using (var frame = await http.GetAsync(FrameUrl(expired, after: 0)))
        {
            await ErrorEnvelope.AssertAsync(frame, HttpStatusCode.Gone, "challenge_expired");
        }

        using (var stream = await OpenStreamAsync(http, expired))
        {
            await ErrorEnvelope.AssertAsync(stream, HttpStatusCode.Gone, "challenge_expired");
        }

        using (var input = await PostInputAsync(http, expired, DownEvent(1, 0.5, 0.5)))
        {
            await ErrorEnvelope.AssertAsync(input, HttpStatusCode.Gone, "challenge_expired");
        }

        var settled = await ArrangeAsync();
        using (var agent = AgentClient(settled))
        using (var posted = await PostFrameAsync(agent, settled.JobId, sequence: 1, Frame(0x22)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        await SettleAsync(settled);
        http.ActAs(settled.Subject);

        using (var frame = await http.GetAsync(FrameUrl(settled, after: 0)))
        {
            await ErrorEnvelope.AssertAsync(frame, HttpStatusCode.Gone, "challenge_expired");
        }

        using (var stream = await OpenStreamAsync(http, settled))
        {
            await ErrorEnvelope.AssertAsync(stream, HttpStatusCode.Gone, "challenge_expired");
        }

        using var late = await PostInputAsync(http, settled, DownEvent(1, 0.5, 0.5));
        await ErrorEnvelope.AssertAsync(late, HttpStatusCode.Gone, "challenge_expired");
    }

    // another session's live view id must give a refusal, not a screen-share of someone's password entry
    [Fact]
    public async Task A_live_view_belonging_to_another_session_is_simply_not_found()
    {
        var mine = await ArrangeAsync();
        var theirs = await ArrangeAsync();

        using var agent = AgentClient(theirs);
        using var http = factory.CreateAuthorizedClient().ActAs(mine.Subject);

        using (var posted = await PostFrameAsync(agent, theirs.JobId, sequence: 1, Frame(0x77)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        var crossed = mine with { ChallengeId = theirs.ChallengeId };

        using (var frame = await http.GetAsync(FrameUrl(crossed, after: 0)))
        {
            await ErrorEnvelope.AssertAsync(frame, HttpStatusCode.BadRequest, "unsupported_resource");
        }

        using (var stream = await OpenStreamAsync(http, crossed))
        {
            await ErrorEnvelope.AssertAsync(stream, HttpStatusCode.BadRequest, "unsupported_resource");
        }

        using var input = await PostInputAsync(http, crossed, DownEvent(1, 0.5, 0.5));
        await ErrorEnvelope.AssertAsync(input, HttpStatusCode.BadRequest, "unsupported_resource");
    }

    // the agent legs sit behind the lease check: a token that could photograph any job could photograph any login
    [Fact]
    public async Task An_agent_that_does_not_hold_the_lease_can_neither_post_a_frame_nor_read_the_input()
    {
        var run = await ArrangeAsync();
        var stranger = await ArrangeAsync();

        using var wrongAgent = AgentClient(stranger);

        using (var frame = await PostFrameAsync(wrongAgent, run.JobId, sequence: 1, Frame(0x33)))
        {
            await ErrorEnvelope.AssertAsync(frame, HttpStatusCode.BadRequest, "unsupported_resource");
        }

        using (var input = await wrongAgent.GetAsync(InputUrl(run.JobId, after: 0)))
        {
            await ErrorEnvelope.AssertAsync(input, HttpStatusCode.BadRequest, "unsupported_resource");
        }

        using var anonymous = factory.CreateClient();

        using (var frame = await PostFrameAsync(anonymous, run.JobId, sequence: 1, Frame(0x33)))
        {
            Assert.Equal(HttpStatusCode.Unauthorized, frame.StatusCode);
        }

        using var poll = await anonymous.GetAsync(InputUrl(run.JobId, after: 0));
        Assert.Equal(HttpStatusCode.Unauthorized, poll.StatusCode);

        Assert.Null(Channel.Frame(run.JobId));
    }

    // the custody claim: no photograph or keystroke at rest in the control plane; the still relay's captcha IS stored
    // in ChallengeRow.ImageBytes, the natural column to reuse
    [Fact]
    public async Task No_frame_and_no_keystroke_reaches_any_table()
    {
        const string typed = "correct-horse-battery-staple";

        var run = await ArrangeAsync();
        using var agent = AgentClient(run);
        using var http = factory.CreateAuthorizedClient().ActAs(run.Subject);

        using (var posted = await PostFrameAsync(agent, run.JobId, sequence: 1, Frame(0xAB)))
        {
            Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        }

        using (var accepted = await PostInputAsync(http, run, TextEvent(1, typed)))
        {
            Assert.Equal(HttpStatusCode.Accepted, accepted.StatusCode);
        }

        // both legs worked, so this tests custody and not a feature that quietly did nothing
        using (var frame = await http.GetAsync(FrameUrl(run, after: 0)))
        {
            Assert.Equal(HttpStatusCode.OK, frame.StatusCode);
        }

        // the sealed columns are read as a run would be handed them: a keystroke stored sealed is still a keystroke at rest
        var secrets = factory.Services.GetRequiredService<RowSecrets>();
        var opened = Db.Read(factory, db => new
        {
            Answers = db.Challenges.Where(c => c.AnswerValue != null).AsEnumerable().Count(c => secrets.OpenAnswer(c).Contains(typed, StringComparison.Ordinal)),
            Jobs = db.Jobs.Where(j => j.InputsJson != null || j.MaterialJson != null).AsEnumerable().Count(j =>
                secrets.OpenInputs(j).Values.Any(v => v.Contains(typed, StringComparison.Ordinal))
                || (secrets.OpenMaterial(j)?.StorageState?.Contains(typed, StringComparison.Ordinal) ?? false)),
        });

        Assert.Equal(0, opened.Answers);
        Assert.Equal(0, opened.Jobs);

        var stored = Db.Read(factory, db => new
        {
            // this run's own rows: the still relay's tests leave their captcha pictures in the database the classes share
            Images = db.Challenges.Count(c => c.JobId == run.JobId && c.ImageBytes != null),
            Text = db.Challenges.Count(c => c.PayloadJson.Contains(typed)),
            Jobs = db.Jobs.Count(j =>
                j.ParamsJson.Contains(typed)
                || j.ConfigJson.Contains(typed)
                || (j.ErrorDetail != null && j.ErrorDetail.Contains(typed))),
            Sessions = db.Sessions.Count(s =>
                s.ConfigJson.Contains(typed)
                || (s.Label != null && s.Label.Contains(typed))
                || (s.ProviderAccountJson != null && s.ProviderAccountJson.Contains(typed))
                || (s.PendingBundle != null && s.PendingBundle.Contains(typed))),
            Results = db.Results.Count(r => r.PayloadJson.Contains(typed)),
        });

        Assert.Equal(0, stored.Images);
        Assert.Equal(0, stored.Text);
        Assert.Equal(0, stored.Jobs);
        Assert.Equal(0, stored.Sessions);
        Assert.Equal(0, stored.Results);
    }

    // no body logger exists today; both legs are route groups with HttpLoggingFields.None, so a new live route inherits it
    // no scrubber can find a password in a JPEG
    [Fact]
    public void Every_live_route_is_declared_outside_body_logging()
    {
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText?.Contains("/live/", StringComparison.Ordinal) == true)
            .ToList();

        // the five routes of the fixed wire (the pushed stream #429 is the fifth); a changed count needs a look at the new one
        Assert.Equal(5, endpoints.Count);

        foreach (var endpoint in endpoints)
        {
            var logging = endpoint.Metadata.GetMetadata<HttpLoggingAttribute>();

            Assert.True(
                logging is not null && logging.LoggingFields == HttpLoggingFields.None,
                $"'{endpoint.RoutePattern.RawText}' carries live pixels or live keystrokes and is not "
                + "excluded from body logging. Map it inside one of the live route groups in "
                + "LiveEndpoints rather than adding the metadata by hand.");
        }
    }

    private LiveChannel Channel => factory.Services.GetRequiredService<LiveChannel>();

    private static string FrameUrl(LiveRun run, long after) =>
        $"/v1/{Provider}/login/{run.SessionId}/challenges/{run.ChallengeId}/live/frame?after={after}";

    private static string InputUrl(string jobId, long after) =>
        $"/agent/v1/jobs/{jobId}/live/input?after={after}";

    private static async Task<HttpResponseMessage> OpenStreamAsync(
        HttpClient http, LiveRun run, long? after = null, string? lastEventId = null)
    {
        var url = $"/v1/{Provider}/login/{run.SessionId}/challenges/{run.ChallengeId}/live/stream"
                  + (after is { } a ? $"?after={a}" : string.Empty);
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        if (lastEventId is not null) request.AddHeader(LiveStream.LastEventId, lastEventId);

        return await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
    }

    private static void AssertFrame(StreamEvent frame, long sequence, byte[] bytes)
    {
        Assert.Equal(sequence.ToString(CultureInfo.InvariantCulture), frame.Id);

        using var data = JsonDocument.Parse(frame.Data!);
        var body = data.RootElement;
        Assert.Equal(sequence, body.GetProperty("sequence").GetInt64());
        Assert.Equal(PhoneSize, $"{body.GetProperty("width").GetInt32()}x{body.GetProperty("height").GetInt32()}");
        Assert.Equal(bytes, body.GetProperty("jpeg").GetBytesFromBase64());
    }

    /// <summary>One server-sent event as the consumer sees it; a comment block is how a keep-alive arrives.</summary>
    private sealed record StreamEvent(string? Name, string? Id, string? Data, bool Comment);

    /// every wait has a generous deadline and ends when the event arrives: a loaded machine gives a slow test, not a red one
    private sealed class EventReader(HttpResponseMessage response)
    {
        private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(20);

        private readonly StreamReader _reader = new(response.Content.ReadAsStream());

        public async Task<StreamEvent> UntilAsync(Func<StreamEvent, bool> wanted, string what)
        {
            using var deadline = new CancellationTokenSource(Deadline);
            try
            {
                while (await NextAsync(deadline.Token) is { } next)
                {
                    if (wanted(next)) return next;
                }
            }
            catch (OperationCanceledException) when (deadline.IsCancellationRequested)
            {
                throw new Xunit.Sdk.XunitException($"timed out waiting for {what}");
            }

            throw new Xunit.Sdk.XunitException($"the stream ended before {what}");
        }

        public async Task<StreamEvent?> NextAsync(CancellationToken ct = default)
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(Deadline);

            string? name = null;
            string? id = null;
            string? data = null;
            var comment = false;

            while (await _reader.ReadLineAsync(deadline.Token) is { } line)
            {
                if (line.Length == 0)
                {
                    if (name is null && id is null && data is null && !comment) continue;
                    return new StreamEvent(name, id, data, comment && name is null && data is null);
                }

                if (line.StartsWith(':')) comment = true;
                else if (line.StartsWith("event: ", StringComparison.Ordinal)) name = line[7..];
                else if (line.StartsWith("id: ", StringComparison.Ordinal)) id = line[4..];
                else if (line.StartsWith("data: ", StringComparison.Ordinal)) data = line[6..];
            }

            return null;
        }
    }

    /// <summary>Distinguishable bytes, so "the newest frame" is a claim a test can check.</summary>
    private static byte[] Frame(byte tag) => [.. Jpeg, tag];

    private HttpClient AgentClient(LiveRun run)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", run.AgentToken);
        return client;
    }

    private static Task<HttpResponseMessage> PostFrameAsync(
        HttpClient agent, string jobId, long sequence, byte[] bytes) =>
        PostRawFrameAsync(agent, jobId, sequence.ToString(CultureInfo.InvariantCulture), PhoneSize, bytes);

    private static async Task<HttpResponseMessage> PostRawFrameAsync(
        HttpClient agent, string jobId, string? sequence, string? size, byte[] bytes)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/agent/v1/jobs/{jobId}/live/frame")
        {
            Content = new ByteArrayContent(bytes),
        };

        request.Content.Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
        if (sequence is not null) request.AddHeader(LiveHeaders.Sequence, sequence);
        if (size is not null) request.AddHeader(LiveHeaders.Size, size);

        return await agent.SendAsync(request);
    }

    private static async Task<HttpResponseMessage> PostInputAsync(HttpClient http, LiveRun run, params object[] events)
    {
        using var request = Wire.Post(
            $"/v1/{Provider}/login/{run.SessionId}/challenges/{run.ChallengeId}/live/input",
            new { events });

        return await http.SendAsync(request);
    }

    /// bounded by the expected count: an empty queue is a thirty-second long poll
    private static async Task<List<JsonElement>> DrainAsync(HttpClient agent, string jobId, int expected)
    {
        var drained = new List<JsonElement>();
        var after = long.MinValue;

        while (drained.Count < expected)
        {
            using var response = await agent.GetAsync(InputUrl(jobId, after));
            if (response.StatusCode != HttpStatusCode.OK) return drained;

            var events = (await response.JsonAsync()).GetProperty("events").EnumerateArray().ToList();
            if (events.Count == 0) return drained;

            drained.AddRange(events);
            after = events[^1].GetProperty("sequence").GetInt64();
        }

        return drained;
    }

    private static object MoveEvent(long sequence, double x, double y) => new { kind = "move", x, y, sequence };

    private static object DownEvent(long sequence, double x, double y) => new { kind = "down", x, y, sequence };

    private static object TextEvent(long sequence, string text) => new { kind = "text", text, sequence };

    private static object KeyEvent(long sequence, string key) => new { kind = "key", key, sequence };

    // staged into the tables: no shipped provider raises a live view yet, and the routes care only about a session,
    // a leased job and a challenge
    private async Task<LiveRun> ArrangeAsync(ChallengeType type = ChallengeType.LiveView)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();
        var queue = scope.ServiceProvider.GetRequiredService<ILeasedJobQueue>();
        var challenges = scope.ServiceProvider.GetRequiredService<ChallengeService>();

        var now = DateTimeOffset.UtcNow;
        var subject = $"u_live_{Guid.NewGuid():N}";
        var token = AgentAuth.NewToken();

        db.Agents.Add(new AgentRow
        {
            Id = Ids.New(Ids.Agent),
            Name = "live-view-test",
            OwnerSubject = subject,
            TokenHash = AgentAuth.Hash(token),
            LastHeartbeatAt = now,
            CreatedAt = now,
        });

        var session = new SessionRow
        {
            Id = Ids.New(Ids.Session),
            ProviderId = Provider,
            Subject = subject,
            State = SessionState.Queued,
            ExpiresAt = now.AddHours(1),
            CreatedAt = now,
            UpdatedAt = now,
        };

        db.Sessions.Add(session);
        await db.SaveChangesAsync(CancellationToken.None);

        var agentId = await db.Agents.Where(a => a.OwnerSubject == subject).Select(a => a.Id).FirstAsync();

        var job = await queue.EnqueueAsync(new NewJob
        {
            SessionId = session.Id,
            ProviderId = Provider,
            Kind = JobKind.Login,
        }, CancellationToken.None);

        // both agent routes check the lease, so the job must be leased, not merely queued
        var row = await db.Jobs.FirstAsync(j => j.Id == job.Id);
        row.State = JobState.Leased;
        row.LeaseOwner = agentId;
        row.LeaseExpiresAt = now.AddMinutes(10);
        await db.SaveChangesAsync(CancellationToken.None);

        var challenge = await challenges.RaiseAsync(job.Id, new PendingChallenge
        {
            Type = type,
            ExpiresAt = now.AddMinutes(5),
            Payload = new ChallengePayload { PromptKey = "connect.challenge.live_login" },
        }, CancellationToken.None);

        return new LiveRun(subject, session.Id, job.Id, challenge.Id, token);
    }

    /// <summary>Winds a live view past its deadline. RaiseAsync refuses to create one already expired, and should.</summary>
    private async Task ExpireAsync(string challengeId)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ConnectorDbContext>();

        await db.Challenges
            .Where(c => c.Id == challengeId)
            .ExecuteUpdateAsync(u => u.SetProperty(c => c.ExpiresAt, DateTimeOffset.UtcNow.AddMinutes(-1)));
    }

    /// <summary>The terminal marker a settled live view carries, as the adapter's success signal writes it.</summary>
    private async Task SettleAsync(LiveRun run)
    {
        using var scope = factory.Services.CreateScope();
        var challenges = scope.ServiceProvider.GetRequiredService<ChallengeService>();

        await challenges.AnswerAsync(run.ChallengeId, run.JobId, string.Empty, CancellationToken.None);
    }

    private sealed record LiveRun(string Subject, string SessionId, string JobId, string ChallengeId, string AgentToken);
}
