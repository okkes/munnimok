using System.Diagnostics;
using Connector.Kit.Browsing;
using Microsoft.Playwright;

namespace Connector.Kit.Agent.Tests;

// a real browser: which requests a press starts, and when the driver reports them answered or failed, is nothing a
// stand-in page can know
public sealed class LoginPageTrafficTests : IAsyncLifetime
{
    private const string Form = "http://shop.test/signin?arb=made-up";

    private const string FormHtml =
        "<form method='post' action='/signin/check?arb=made-up'><input type='password' id='secret' name='secret'>"
        + "<input type='submit' id='go' value='Sign in'></form>";

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);

    private IPlaywright? _playwright;
    private IBrowser? _browser;

    public async ValueTask InitializeAsync()
    {
        _playwright = await Microsoft.Playwright.Playwright.CreateAsync();
        _browser = await _playwright.Chromium.LaunchAsync(new BrowserTypeLaunchOptions { Headless = true });
    }

    public async ValueTask DisposeAsync()
    {
        if (_browser is not null) await _browser.CloseAsync();
        _playwright?.Dispose();
    }

    [Fact]
    public async Task A_form_that_left_is_a_request_without_an_answer_until_the_shop_answers()
    {
        var answer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var (_, login) = await OpenAsync(async route =>
        {
            if (route.Request.Method != "POST")
            {
                await route.FulfillAsync(Html(FormHtml));
                return;
            }

            await answer.Task;
            await route.FulfillAsync(Html("<h1 id='landed'>orders</h1>"));
        });

        login.WatchTraffic();
        Assert.True(await login.ClickControlAsync(new ControlSearch(["#go"]), 2_000, CancellationToken.None));

        var sent = await UntilAsync(login, traffic => traffic.Asked);
        var call = Assert.Single(sent.Documents);
        Assert.Equal(("POST", "/signin/check", DocumentAnswer.Unanswered), (call.Method, call.Path, call.Answer));
        Assert.True(sent.Unanswered);

        answer.SetResult();
        var landed = await UntilAsync(login, traffic => !traffic.Unanswered);

        Assert.Equal((DocumentAnswer.Answered, 200), (landed.Documents[0].Answer, landed.Documents[0].Status));
        Assert.StartsWith("documents: POST /signin/check answered 200 after ", landed.Describe(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task What_the_page_loaded_before_the_watch_began_is_not_counted_and_a_press_that_moves_nothing_asks_for_no_document()
    {
        var (page, login) = await OpenAsync(route => route.FulfillAsync(Html(
            "<form onsubmit='window.pressed = true; return false'><input type='password' id='secret'>"
            + "<input type='submit' id='go' value='Sign in'></form>")));

        login.WatchTraffic();
        Assert.True(await login.ClickControlAsync(new ControlSearch(["#go"]), 2_000, CancellationToken.None));
        await page.WaitForFunctionAsync("() => window.pressed === true");

        var traffic = login.Traffic!;
        Assert.False(traffic.Asked);
        Assert.Equal(
            "no document was asked for; 0 other request(s), 0 unanswered, 0 failed; frames: none; script errors: 0",
            traffic.Describe());
    }

    /// #734: a sign-in a script sends itself asks for no document, so the record names the call and its answer instead
    [Fact]
    public async Task A_press_a_script_sends_itself_is_named_by_its_call_and_the_shops_answer()
    {
        var (page, login) = await OpenAsync(route =>
        {
            var url = route.Request.Url;
            if (url.Contains("/pixel", StringComparison.Ordinal)) return route.FulfillAsync(new() { Status = 204 });
            if (url.Contains("/signin/check", StringComparison.Ordinal))
            {
                return route.FulfillAsync(new() { Status = 403, ContentType = "application/json", Body = "{}" });
            }

            return route.FulfillAsync(Html(
                "<form onsubmit=\"new Image().src = '/pixel/123456?who=made-up'; "
                + "fetch('/signin/check?arb=made-up', { method: 'POST' }).then(() => { window.answered = true; }); return false\">"
                + "<input type='password' id='secret'><input type='submit' id='go' value='Sign in'></form>"));
        });

        login.WatchTraffic();
        Assert.True(await login.ClickControlAsync(new ControlSearch(["#go"]), 2_000, CancellationToken.None));
        await page.WaitForFunctionAsync("() => window.answered === true");

        var traffic = await UntilAsync(login, seen => seen.Others == 2 && seen.Calls.Any(call => call.EndsWith("answered 403", StringComparison.Ordinal)));

        Assert.False(traffic.Asked);
        Assert.Equal(["1 fetch", "1 image"], traffic.Kinds);
        Assert.Equal("fetch POST shop.test/signin/check answered 403", Assert.Single(traffic.Calls));
        Assert.DoesNotContain("made-up", traffic.Describe(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_request_the_browser_could_not_finish_is_a_failure_with_the_browsers_reason()
    {
        var (_, login) = await OpenAsync(route => route.Request.Method == "POST"
            ? route.AbortAsync(RequestAbortErrorCode.ConnectionReset)
            : route.FulfillAsync(Html(FormHtml)));

        login.WatchTraffic();
        Assert.True(await login.ClickControlAsync(new ControlSearch(["#go"]), 2_000, CancellationToken.None));

        var failed = await UntilAsync(login, traffic => traffic.Asked && !traffic.Unanswered);

        var call = Assert.Single(failed.Documents);
        Assert.Equal(DocumentAnswer.Failed, call.Answer);
        Assert.Contains("ERR_CONNECTION_RESET", call.Failure, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_frame_a_failed_fetch_and_a_script_error_after_the_press_are_named_without_a_query()
    {
        var (page, login) = await OpenAsync(route =>
        {
            var url = route.Request.Url;
            if (url.Contains("/widget", StringComparison.Ordinal)) return route.FulfillAsync(Html("<p>puzzle</p>"));
            if (url.Contains("/token", StringComparison.Ordinal)) return route.AbortAsync(RequestAbortErrorCode.Failed);

            return route.FulfillAsync(Html(
                "<button id='go' onclick=\"const f = document.createElement('iframe'); "
                + "f.src = 'http://challenge.vendor.test/widget/123456?key=made-up'; document.body.append(f); "
                + "fetch('http://api.vendor.test/token?key=made-up').catch(() => { window.failed = true; }); "
                + "throw new Error('no token for shopper@example.test at http://shop.test/a?b=1')\">Sign in</button>"));
        });

        login.WatchTraffic();
        Assert.True(await login.ClickControlAsync(new ControlSearch(["#go"]), 2_000, CancellationToken.None));
        await page.WaitForFunctionAsync("() => window.failed === true");

        // a frame stands on the page a moment before it has its address: the wait is for the address
        var traffic = await UntilAsync(login, seen => seen.Frames.Contains("vendor.test/widget/{n}") && seen.OthersFailed == 1 && seen.FirstErrors.Any(error => error.Contains("no token", StringComparison.Ordinal)));

        Assert.Equal("vendor.test/widget/{n}", Assert.Single(traffic.Frames));
        Assert.Equal("fetch vendor.test/token net::ERR_FAILED", Assert.Single(traffic.Failures));

        var described = traffic.Describe();
        Assert.Contains("shop.test/a", described, StringComparison.Ordinal);
        foreach (var never in new[] { "made-up", "b=1", "shopper@example.test", "123456" })
        {
            Assert.DoesNotContain(never, described, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task A_page_that_never_finishes_loading_is_waited_for_no_longer_than_the_budget()
    {
        var never = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var page = await _browser!.NewPageAsync();
        await page.RouteAsync("**/*", async route =>
        {
            if (route.Request.ResourceType == "image") await never.Task;
            await route.FulfillAsync(Html("<img src='/slow.png'><p id='drawn'>step</p>"));
        });
        await page.GotoAsync(Form, new() { WaitUntil = WaitUntilState.Commit });
        await page.WaitForSelectorAsync("#drawn");
        var login = new PlaywrightLoginPage(page, TestRig.Manifest);

        var clock = Stopwatch.StartNew();
        await login.LoadedAsync(300, CancellationToken.None);

        Assert.InRange(clock.Elapsed, TimeSpan.FromMilliseconds(250), Patience);
        never.SetResult();
        await login.LoadedAsync(10_000, CancellationToken.None);
    }

    private async Task<(IPage Page, PlaywrightLoginPage Login)> OpenAsync(Func<IRoute, Task> answer)
    {
        var page = await _browser!.NewPageAsync();
        await page.RouteAsync("**/*", answer);
        await page.GotoAsync(Form);

        return (page, new PlaywrightLoginPage(page, TestRig.Manifest));
    }

    private static RouteFulfillOptions Html(string body) => new() { ContentType = "text/html", Body = body };

    // the driver reports a request a moment after the press returns: the condition is waited for, never a fixed time
    private static async Task<PageTraffic> UntilAsync(PlaywrightLoginPage login, Func<PageTraffic, bool> seen)
    {
        var clock = Stopwatch.StartNew();

        while (true)
        {
            var traffic = login.Traffic!;
            if (seen(traffic)) return traffic;

            Assert.True(clock.Elapsed < Patience, $"not seen within {Patience.TotalSeconds}s: {traffic.Describe()}");
            await Task.Delay(25);
        }
    }
}
