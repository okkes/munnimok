using Connector.Kit.Agent.Browsing;
using Connector.Kit.Manifests;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Playwright;

namespace Connector.Kit.Agent.Tests.Browsing;

// a pooled agent has no authenticator and a passkey prompt does not fail, it WAITS (Amazon: mediation required, 15 min):
// the job burns its budget on hardware that does not exist, so the safe default is claiming none
public sealed class AuthenticatorClaimTests
{
    // localhost: WebAuthn needs a secure page, and a made-up https one has no certificate, which Chromium refuses by itself
    private const string SignIn = "http://localhost:5999/signin";

    // asks for a passkey before it sends the form, as a sign-in page may where the browser says it knows passkeys
    private const string PasskeyFirst = """
        <html><body>
          <form id="form" method="post" action="/signin"><input id="password" name="password" type="password"><button id="go">Sign in</button></form>
          <script>
            document.getElementById('form').addEventListener('submit', async e => {
              e.preventDefault();
              if (window.PublicKeyCredential) {
                try {
                  await navigator.credentials.get({ mediation: 'required', publicKey: {
                    challenge: new Uint8Array(32), timeout: 900000, rpId: 'localhost',
                    allowCredentials: [{ type: 'public-key', id: new Uint8Array(16) }] } });
                } catch { }
              }
              e.target.submit();
            });
          </script>
        </body></html>
        """;

    private const string Asked = """
        async (call) => {
          const publicKey = call === 'get'
            ? { challenge: new Uint8Array(32), timeout: 900000, rpId: 'localhost', allowCredentials: [{ type: 'public-key', id: new Uint8Array(16) }] }
            : { challenge: new Uint8Array(32), timeout: 900000, rp: { name: 'shop' }, user: { id: new Uint8Array(8), name: 'a', displayName: 'a' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }] };
          return await Promise.race([
            navigator.credentials[call]({ publicKey }).then(() => 'given', e => e.name),
            new Promise(done => setTimeout(() => done('still waiting'), 3000)),
          ]);
        }
        """;

    [Fact]
    public void A_browser_claims_no_authenticator_until_told_otherwise()
    {
        Assert.False(
            new BrowserLeaseOptions().HasAuthenticator,
            "a pooled browser must never be assumed to reach an authenticator");
    }

    // only BYO runs on somebody's own machine with a real authenticator; every other class is a datacenter machine
    [Theory]
    [InlineData(AgentClass.Byo, true)]
    [InlineData(AgentClass.Pooled, false)]
    [InlineData(AgentClass.Inline, false)]
    public void Only_a_browser_on_someones_own_machine_can_answer_a_passkey(AgentClass agent, bool expected)
    {
        Assert.Equal(expected, BrowserLeaseOptions.CanReachAuthenticator(agent));
    }

    // #734: the press did nothing for ten minutes and nothing was sent, as the page was waiting for a passkey
    [Fact]
    public async Task A_sign_in_that_would_ask_for_a_passkey_is_sent_without_one()
    {
        await using var lease = Lease(hasAuthenticator: false);
        var page = await OpenAsync(lease);

        await page.FillAsync("#password", "made-up");
        await page.ClickAsync("#go");

        Assert.NotNull(await page.WaitForSelectorAsync("#signed-in", new() { Timeout = 10_000 }));
    }

    [Theory]
    [InlineData("get")]
    [InlineData("create")]
    public async Task A_page_that_asks_anyway_is_refused_at_once(string call)
    {
        await using var lease = Lease(hasAuthenticator: false);
        var page = await OpenAsync(lease);

        Assert.Equal("undefined", await page.EvaluateAsync<string>("() => typeof window.PublicKeyCredential"));
        Assert.Equal("NotAllowedError", await page.EvaluateAsync<string>(Asked, call));
    }

    // the same object keeps passwords, and a page that stores one must not trip over a call that is gone
    [Fact]
    public async Task The_rest_of_the_credentials_api_stays()
    {
        await using var lease = Lease(hasAuthenticator: false);
        var page = await OpenAsync(lease);

        Assert.Equal("function", await page.EvaluateAsync<string>("() => typeof navigator.credentials.store"));
    }

    [Fact]
    public async Task A_browser_with_an_authenticator_keeps_its_passkeys()
    {
        await using var lease = Lease(hasAuthenticator: true);
        var page = await OpenAsync(lease);

        Assert.Equal("function", await page.EvaluateAsync<string>("() => typeof window.PublicKeyCredential"));
    }

    private static BrowserLease Lease(bool hasAuthenticator) =>
        new(
            // on a screen where there is one, as in production: only there does a passkey request wait whatever it names
            new BrowserLeaseOptions
            {
                Headless = Environment.GetEnvironmentVariable("DISPLAY") is null,
                HasAuthenticator = hasAuthenticator,
            },
            new ScreenshotRedactor(TestRig.Manifest, NullLogger.Instance),
            NullLogger.Instance);

    private static async Task<IPage> OpenAsync(BrowserLease lease)
    {
        var page = await lease.PageAsync(CancellationToken.None);
        await page.RouteAsync("**/*", route => route.FulfillAsync(new()
        {
            Status = 200,
            ContentType = "text/html",
            Body = route.Request.Method == "POST" ? "<html><body><h1 id='signed-in'>Orders</h1></body></html>" : PasskeyFirst,
        }));
        await page.GotoAsync(SignIn);
        return page;
    }
}
