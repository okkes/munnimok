using Connector.Kit.Browsing;
using Microsoft.Playwright;

namespace Connector.Kit.Agent.Tests;

// a real browser: what a press does once the form has left is the browser's and the driver's doing, which no stand-in page has
public sealed class LoginPageClickTests : IAsyncLifetime
{
    private const string Form = "http://shop.test/signin";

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
    public async Task A_control_only_its_label_names_is_found_among_many_by_what_it_says()
    {
        var page = await _browser!.NewPageAsync();
        await page.RouteAsync("**/*", route => route.FulfillAsync(new RouteFulfillOptions
        {
            ContentType = "text/html",
            Body = route.Request.Url.EndsWith("/password", StringComparison.Ordinal)
                ? "<h1 id='landed'>password</h1>"
                : "<nav>" + string.Concat(Enumerable.Repeat("<a href='/help'>Help</a> ", 30)) + "</nav>"
                  + "<h1>Use your password</h1><input type='text' value='password'>"
                  + "<input type='submit' aria-labelledby='key'><span id='key'>Sign in with a passkey, not a password</span>"
                  + "<a href='/reset'>Forgot your password?</a><a href='/password' style='display:none'>Password</a>"
                  + "<a href='/password'><span>Enter your</span> <b>PASSWORD</b></a>",
        }));
        await page.GotoAsync(Form);

        var pressed = await new PlaywrightLoginPage(page, TestRig.Manifest).ClickControlAsync(
            new ControlSearch(["input", "a"]) { Says = ["password"], NeverSays = ["passkey", "forgot"] }, 5_000, CancellationToken.None);

        Assert.True(pressed);
        Assert.NotNull(await page.WaitForSelectorAsync("#landed"));
    }

    [Fact]
    public async Task A_press_that_landed_counts_while_the_shop_still_takes_its_time_to_answer()
    {
        var answer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var page = await _browser!.NewPageAsync();
        await page.RouteAsync("**/*", async route =>
        {
            var posted = route.Request.Method == "POST";
            if (posted) await answer.Task;

            await route.FulfillAsync(new RouteFulfillOptions
            {
                ContentType = "text/html",
                Body = posted
                    ? "<h1 id='landed'>orders</h1>"
                    : "<form method='post' action='/signin'><input type='password' id='secret' name='secret'>"
                      + "<input type='submit' id='go' value='Sign in'></form>",
            });
        });
        await page.GotoAsync(Form);
        await page.FillAsync("#secret", "made-up");
        var login = new PlaywrightLoginPage(page, TestRig.Manifest);

        // the shop has not answered when the search window closes: the press itself is all that is asked here
        var pressed = await login.ClickControlAsync(
            new ControlSearch(["#go"]) { InFormOf = ["#secret"] }, 5_000, CancellationToken.None);

        Assert.True(pressed);
        answer.SetResult();
        Assert.NotNull(await page.WaitForSelectorAsync("#landed"));
    }
}
