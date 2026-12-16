using Connector.Kit.Challenges;
using Connector.Kit.Errors;
using ShopConnector.Adapters.Amazon;
using ShopConnector.Adapters.Tests.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

/// each branch decides how a human is treated and is unreachable without live Chromium; a real login can be spent about once
public sealed class AmazonLoginTests
{
    private static readonly DateTimeOffset Now = new(2026, 7, 28, 2, 0, 0, TimeSpan.Zero);

    private static readonly AmazonOptions Options = new();

    private const string Email = "input#ap_email";
    private const string Password = "input#ap_password";
    private const string Continue = "input#continue";
    private const string Submit = "input#signInSubmit";
    private const string Otp = "input#auth-mfa-otpcode";
    private const string OtpSubmit = "input#auth-signin-button";

    private static AmazonAdapter Adapter(AmazonOptions? options = null) =>
        new(options ?? Options, new FixedTimeProvider(Now));

    /// a fixed clock makes every deadline-bounded wait unbounded: a mutation hangs the suite instead of failing
    /// use this where something must be FOUND
    private static AmazonAdapter Ticking(AmazonOptions? options = null) =>
        new(options ?? Options, new TickingClock(Now, TimeSpan.FromSeconds(5)));

    /// restored: the browser was opened with the bundle's cookie jar (a refresh); only then does SessionProbe ask
    private static FakeJobContext Context(
        AmazonStubPage page, bool attended = false, bool restored = false) => new()
    {
        Inputs = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["username"] = "j.devries@example.nl",
            ["password"] = "correct horse battery staple",
        },
        Browser = new AmazonStubBrowser(page),
        Attended = attended,
        KeepsSession = restored,
    };

    /// production's waiter never signals (amazon.nl has no callback): success is the form gone and the URL on the order list
    private static StubRedirectWaiter Never() => new(null, int.MaxValue);

    [Fact]
    public async Task The_sign_in_starts_at_the_order_list_and_never_at_a_hand_built_openid_url()
    {
        // the reference's hardcoded openid.assoc_handle=usflex is a US value; the order list lets amazon.nl build its own chain
        var page = AmazonStubPage.Showing(Email, Password, Submit).SignedInAfter(Submit);
        using var ctx = Context(page);

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        var first = Assert.Single(page.Visited);
        Assert.StartsWith("https://www.amazon.nl/your-orders/orders", first, StringComparison.Ordinal);
        Assert.DoesNotContain("assoc_handle", first, StringComparison.Ordinal);
        Assert.DoesNotContain("openid", first, StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_password_screen_is_reached_by_advancing_the_wizard()
    {
        // address and password are on two screens: probed, so a single-screen form works too
        var page = AmazonStubPage
            .Showing(Email, Continue)
            .RevealingAfter(Continue, Password, Submit)
            .SignedInAfter(Submit);

        using var ctx = Context(page);

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        Assert.Equal("j.devries@example.nl", page.Filled[Email]);
        Assert.Equal("correct horse battery staple", page.Filled[Password]);

        string[] wizard = [Continue, Submit];
        Assert.Equal(wizard, page.Clicked);
        Assert.True(ctx.CredentialWasSubmitted);
    }

    [Fact]
    public async Task A_single_screen_form_is_filled_without_advancing_anything()
    {
        var page = AmazonStubPage.Showing(Email, Password, Submit).SignedInAfter(Submit);
        using var ctx = Context(page);

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        // on a one-screen form clicking continue would submit the wrong thing
        string[] once = [Submit];
        Assert.Equal(once, page.Clicked);
        Assert.True(ctx.CredentialWasSubmitted);
    }

    [Fact]
    public async Task Advancing_the_wizard_latches_the_credential_before_the_click_not_after()
    {
        // the latch precedes the click: a lease lost here must fail the job, not requeue a login that may have reached Amazon
        var page = AmazonStubPage.Showing(Email);
        using var ctx = Context(page);

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("continue button", error.Detail, StringComparison.Ordinal);
        Assert.True(ctx.CredentialWasSubmitted, "the identifier had already gone upstream");
    }

    [Fact]
    public async Task A_missing_email_field_is_a_shape_change_and_costs_no_login_attempt()
    {
        var page = AmazonStubPage.Showing(Submit);
        using var ctx = Context(page);

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("e-mail field", error.Detail, StringComparison.Ordinal);
        Assert.Contains("ap_email", error.Detail, StringComparison.Ordinal);

        Assert.False(ctx.CredentialWasSubmitted);
        Assert.Empty(page.Filled);
    }

    [Fact]
    public async Task A_session_that_is_already_signed_in_costs_no_credential_at_all()
    {
        // a password typed at a page that never asked is a login attempt spent for nothing
        var page = AmazonStubPage.Showing();
        page.Url = "https://www.amazon.nl/your-orders/orders?timeFilter=year-2026&startIndex=0";

        using var ctx = Context(page, restored: true);

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        Assert.Empty(page.Filled);
        Assert.False(ctx.CredentialWasSubmitted, "this job is still safe to requeue");
    }

    /// a first connect has no profile dir and no cookie jar: SessionProbe answers "cannot tell" without its two ProbeMs probes
    [Fact]
    public async Task A_first_connect_is_never_asked_whether_it_is_already_signed_in()
    {
        var page = AmazonStubPage.Showing(Email, Password, Submit).SignedInAfter(Submit);
        page.Url = "https://www.amazon.nl/your-orders/orders?timeFilter=year-2026&startIndex=0";

        using var ctx = Context(page);

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        // no look at the page before the e-mail goes in: a probe would be ProbeMs of pure latency on a browser handed nothing
        Assert.Equal("fill", page.Calls[0]);

        // it signed in the ordinary way: the fallthrough "cannot tell" is defined to produce
        Assert.Equal("j.devries@example.nl", page.Filled[Email]);
        Assert.True(ctx.CredentialWasSubmitted);
    }

    [Fact]
    public async Task The_one_time_code_is_relayed_to_the_human_and_never_solved()
    {
        var page = AmazonStubPage
            .Showing(Email, Password, Submit, ":text('tekstbericht')")
            .RevealingAfter(Submit, Otp, OtpSubmit)
            .SignedInAfter(OtpSubmit);

        using var ctx = new FakeJobContext
        {
            Inputs = Credentials(),
            Browser = new AmazonStubBrowser(page),
            Answer = challenge => challenge.Type == ChallengeType.MfaCode
                ? "314159"
                : throw new InvalidOperationException($"unexpected challenge {challenge.Type}"),
        };

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        var asked = Assert.Single(ctx.Asked);
        Assert.Equal(ChallengeType.MfaCode, asked.Type);
        Assert.Equal(6, asked.Length);
        Assert.Equal("sms", asked.Delivery);
        Assert.StartsWith("connect.", asked.PromptKey, StringComparison.Ordinal);

        Assert.Equal("314159", page.Filled[Otp]);
        Assert.Contains(OtpSubmit, page.Clicked);
    }

    [Fact]
    public async Task A_code_whose_delivery_the_page_does_not_state_is_left_generic()
    {
        // "the code we texted you" sends an authenticator-app user to a phone that never buzzes, and the challenge expires
        var page = AmazonStubPage
            .Showing(Email, Password, Submit)
            .RevealingAfter(Submit, Otp, OtpSubmit)
            .SignedInAfter(OtpSubmit);

        using var ctx = new FakeJobContext
        {
            Inputs = Credentials(),
            Browser = new AmazonStubBrowser(page),
            Answer = _ => "271828",
        };

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        Assert.Null(Assert.Single(ctx.Asked).Delivery);
    }

    [Fact]
    public async Task Only_a_stated_credential_error_ever_reports_a_wrong_password()
    {
        var page = AmazonStubPage.Showing(Email, Password, Submit, "#auth-password-invalid-password-alert");
        using var ctx = Context(page);

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None));

        Assert.Equal(ErrorCode.InvalidCredentials, error.Code);
    }

    [Fact]
    public async Task A_locked_account_is_a_refusal_and_not_a_wrong_password()
    {
        // a locked account renders both alerts: reporting a credential error is permanent, since nothing retries it
        var page = AmazonStubPage.Showing(
            Email, Password, Submit, "#auth-account-locked-alert", "#auth-password-invalid-password-alert");

        using var ctx = Context(page);

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None));

        Assert.Equal(ErrorCode.BlockedByProvider, error.Code);
        Assert.NotEqual(ErrorCode.InvalidCredentials, error.Code);
    }

    [Fact]
    public async Task Silence_after_the_submit_is_a_shape_change_and_never_a_guess_at_the_password()
    {
        // the settle budget is zero because the suite's clock does not move: a frozen clock never reaches the deadline
        var page = AmazonStubPage.Showing(Email, Password, Submit);
        using var ctx = Context(page);

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter(Options with { LoginSettleSeconds = 0 })
                .LoginAsync(ctx, page, Never(), CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.NotEqual(ErrorCode.InvalidCredentials, error.Code);
        Assert.Contains("neither reached the order list", error.Detail, StringComparison.Ordinal);

        // the page must be photographable on exit: the redactor refuses while a secret field holds content
        Assert.False(page.HoldsSecret);
        Assert.Contains("clear-secrets", page.Calls);
    }

    /// a pooled agent streams the wall: the live view puts the page in front of the person who asked, and their clicks go back
    [Fact]
    public async Task An_unattended_agent_streams_the_widget_instead_of_refusing_it()
    {
        var page = AmazonStubPage.Showing(Email, Password, Submit, "#aa-challenge-page-captcha-container");

        using var ctx = new FakeJobContext
        {
            Inputs = Credentials(),
            Browser = new AmazonStubBrowser(page),
            Attended = false,
            Answer = _ =>
            {
                page.SignIn();
                return string.Empty;
            },
        };

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        var asked = Assert.Single(ctx.Asked);
        Assert.Equal(ChallengeType.LiveView, asked.Type);

        // nothing to type back: the widget hands its token to Amazon, so the page moving is the only observation
        Assert.True(asked.IsPassive);

        // the redactor refuses to photograph a page holding a secret: clearing it is what makes the view possible
        Assert.False(page.HoldsSecret);
        Assert.Contains("clear-secrets", page.Calls);
    }

    /// the passkey nudge (/ax/claim/webauthn/nudge) follows an accepted password; served to the pooled browser, not desktop
    [Fact]
    public async Task The_passkey_nudge_is_declined_and_the_sign_in_finishes()
    {
        var page = AmazonStubPage.Showing(
            Email, Password, Submit, "input[aria-labelledby*='nudge-not-now']");

        page.Url = "https://www.amazon.nl/ax/claim/webauthn/nudge?openid.mode=checkid_setup";

        page.SignedInAfter("input[aria-labelledby*='nudge-not-now']");

        using var ctx = Context(page, attended: false);

        // bounded: with a fixed clock a settle loop that never resolves never reaches its deadline
        await Ticking().LoginAsync(ctx, page, Never(), CancellationToken.None);

        Assert.Contains(page.Clicked, c => c.Contains("nudge-not-now", StringComparison.Ordinal));

        Assert.Empty(ctx.Asked);
    }

    /// declining must return true, which restarts the settle budget; a version returning false passed every other test
    [Fact]
    public async Task Declining_says_it_acted_so_the_budget_restarts()
    {
        var nudge = AmazonStubPage.Showing("input[aria-labelledby*='nudge-not-now']");
        nudge.Url = "https://www.amazon.nl/ax/claim/webauthn/nudge?openid.mode=checkid_setup";

        Assert.True(await Adapter().DeclinePasskeyAsync(nudge, CancellationToken.None));
        Assert.Contains(nudge.Clicked, c => c.Contains("nudge-not-now", StringComparison.Ordinal));

        // a refusal button only means "decline the passkey" on the page that offered one
        var elsewhere = AmazonStubPage.Showing("input[aria-labelledby*='nudge-not-now']");
        elsewhere.Url = "https://www.amazon.nl/ap/signin?openid.mode=checkid_setup";

        Assert.False(await Adapter().DeclinePasskeyAsync(elsewhere, CancellationToken.None));
        Assert.Empty(elsewhere.Clicked);
    }

    /// the nudge also offers setting up or using a passkey, which would register a credential on the account:
    /// only refusals are clickable
    [Fact]
    public void The_passkey_options_that_enrol_a_credential_are_not_clickable()
    {
        var options = new AmazonOptions();

        Assert.All(options.PasskeyDeclineSelectors, selector =>
        {
            Assert.DoesNotContain("setup", selector, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("existing", selector, StringComparison.OrdinalIgnoreCase);
        });

        Assert.All(options.PasskeyDeclineSelectors, selector =>
            Assert.True(
                selector.Contains("not-now", StringComparison.Ordinal)
                || selector.Contains("skip", StringComparison.Ordinal),
                $"'{selector}' is neither a 'not now' nor a 'skip'"));
    }

    /// a nudge nobody can dismiss falls through to the wall check, which streams the page for a human to answer
    [Fact]
    public async Task A_nudge_with_no_refusal_on_it_is_handed_to_the_human()
    {
        var page = AmazonStubPage.Showing(Email, Password, Submit);
        page.Url = "https://www.amazon.nl/ap/cvf/request?arb=1";

        using var ctx = new FakeJobContext
        {
            Inputs = Credentials(),
            Browser = new AmazonStubBrowser(page),
            Answer = _ =>
            {
                page.SignIn();
                return string.Empty;
            },
        };

        await Ticking().LoginAsync(ctx, page, Never(), CancellationToken.None);

        Assert.Equal(ChallengeType.LiveView, Assert.Single(ctx.Asked).Type);
    }

    /// markup is checked as well as the URL: without this the CVF selectors could be deleted and the URL would cover for them
    [Fact]
    public async Task The_verification_widget_is_a_wall_wherever_it_is_mounted()
    {
        var page = AmazonStubPage.Showing(Email, Password, Submit, "#cvf-aamation-challenge-iframe");

        // not a /ap/cvf URL, so the URL check cannot answer
        page.Url = "https://www.amazon.nl/ap/signin?openid.mode=checkid_setup";

        using var ctx = new FakeJobContext
        {
            Inputs = Credentials(),
            Browser = new AmazonStubBrowser(page),
            Answer = _ =>
            {
                page.SignIn();
                return string.Empty;
            },
        };

        await Ticking().LoginAsync(ctx, page, Never(), CancellationToken.None);

        Assert.Equal(ChallengeType.LiveView, Assert.Single(ctx.Asked).Type);
    }

    /// /ap/cvf/request draws its challenge in an iframe: a poll before it appears sees no selector, so the URL marks the wall
    [Fact]
    public async Task The_verification_flow_is_a_wall_even_before_its_iframe_draws()
    {
        var page = AmazonStubPage.Showing(Email, Password, Submit);
        page.Url = "https://www.amazon.nl/ap/cvf/request?arb=1234";

        using var ctx = new FakeJobContext
        {
            Inputs = Credentials(),
            Browser = new AmazonStubBrowser(page),
            Answer = _ =>
            {
                page.SignIn();
                return string.Empty;
            },
        };

        // bounded so the test fails instead of hanging; zero seconds still runs one pass, the deadline is checked at the loop's end
        await Ticking().LoginAsync(ctx, page, Never(), CancellationToken.None);

        Assert.Equal(ChallengeType.LiveView, Assert.Single(ctx.Asked).Type);
    }

    [Fact]
    public async Task An_attended_browser_is_asked_to_pass_the_widget_itself()
    {
        var page = AmazonStubPage.Showing(Email, Password, Submit, "#aa-challenge-page-captcha-container");

        using var ctx = new FakeJobContext
        {
            Inputs = Credentials(),
            Browser = new AmazonStubBrowser(page),
            Attended = true,
            // the page changing is the only observation: a widget hands its token to the provider
            Answer = _ =>
            {
                page.SignIn();
                return string.Empty;
            },
        };

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        var asked = Assert.Single(ctx.Asked);
        Assert.Equal(ChallengeType.LiveView, asked.Type);
        Assert.True(asked.IsPassive);
    }

    [Fact]
    public async Task An_image_captcha_is_relayed_only_after_the_password_has_left_the_page()
    {
        // the redactor refuses a page holding a secret, so a picture coming back proves the credentials were cleared first
        var page = AmazonStubPage
            .Showing(Email, Password, Submit, "#auth-captcha-image", "input#auth-captcha-guess")
            .SignedInAfterAnswer();

        var browser = new AmazonStubBrowser(page);
        using var ctx = new FakeJobContext
        {
            Inputs = Credentials(),
            Browser = browser,
            Answer = challenge => challenge.Type == ChallengeType.Image
                ? "MKPHTX"
                : throw new InvalidOperationException($"unexpected challenge {challenge.Type}"),
        };

        await Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None);

        var asked = Assert.Single(ctx.Asked);
        Assert.Equal(ChallengeType.Image, asked.Type);
        Assert.NotNull(asked.Image);
        Assert.NotEmpty(asked.Image);

        Assert.Equal(1, browser.Captures);
        Assert.False(page.HoldsSecret);

        // credentials are not resubmitted: a second submission of a password that may have counted is how an account gets locked
        Assert.Equal("MKPHTX", page.Answered);
    }

    [Theory]
    [InlineData("username")]
    [InlineData("password")]
    public async Task A_missing_credential_is_refused_before_a_browser_is_ever_leased(string missing)
    {
        var inputs = Credentials();
        inputs.Remove(missing);

        var page = AmazonStubPage.Showing(Email, Password, Submit);
        using var ctx = new FakeJobContext { Inputs = inputs, Browser = new AmazonStubBrowser(page) };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter().LoginAsync(ctx, page, Never(), CancellationToken.None));

        Assert.Equal(ErrorCode.InvalidRequest, error.Code);
        Assert.False(ctx.CredentialWasSubmitted);
        Assert.Empty(page.Visited);
    }

    private const string Address = "shopper@example.test";
    private const string Secret = "made-up passphrase";
    private const string ContinuePress = "input[aria-labelledby='continue-announce']";
    private const string SignInPress = "input[aria-labelledby='auth-signin-button-announce']";

    private static FakeJobContext Shopper(Func<Challenge, string>? answer = null) => new()
    {
        Inputs = new Dictionary<string, string>(StringComparer.Ordinal) { ["username"] = Address, ["password"] = Secret },
        Answer = answer ?? (challenge => throw new InvalidOperationException($"unexpected challenge {challenge.Type}")),
    };

    private static (AmazonAdapter Adapter, StepClock Clock, ClockedWaiter Waiter) Clocked(AmazonOptions? options = null)
    {
        var clock = new StepClock(Now);
        return (new AmazonAdapter(options ?? Options, clock), clock, new ClockedWaiter(clock));
    }

    private static AmazonHtmlPage AddressStep() => new(AmazonSignInPages.SignInUrl, AmazonSignInPages.AddressStep);

    private static AmazonHtmlPage ToPasswordStep(string html = AmazonSignInPages.PasswordStep) =>
        AddressStep().OnPress(ContinuePress, page => page.Open(AmazonSignInPages.ClaimUrl, html));

    [Fact]
    public void The_password_steps_first_submit_is_the_passkey_button_the_old_bare_fallback_pressed()
    {
        // what makes the tests below mean something: the document-wide first submit is not the sign-in
        var dom = HtmlParser.Parse(AmazonSignInPages.PasswordStep);

        Assert.Equal(
            "auth-passkey-signin-button-announce",
            HtmlQuery.First(dom, "input[type='submit']")?.Attribute("aria-labelledby"));

        Assert.DoesNotContain(Options.SubmitSelectors, s => s is "input[type='submit']" or "button[type='submit']");
    }

    [Fact]
    public async Task The_address_step_as_it_is_today_leads_to_the_sign_in_and_never_to_the_passkey_button_before_it()
    {
        var page = ToPasswordStep().OnPress(SignInPress, p => p.SignIn());
        using var ctx = Shopper();
        var (adapter, _, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        // the undrawn autofill twin of the password field is passed over on the address step
        string[] filled = ["input#ap_email_login", "input#ap_password"];
        Assert.Equal(filled, page.Filled);

        string[] pressed =
        [
            "click input[aria-labelledby=continue-announce]",
            "click input[aria-labelledby=auth-signin-button-announce]",
        ];
        Assert.Equal(pressed, page.Pressed);

        // the address step's webauthn inputs and undrawn alerts are no wall
        Assert.Empty(ctx.Asked);
        Assert.True(ctx.CredentialWasSubmitted);
    }

    [Fact]
    public async Task A_passkey_button_named_like_the_sign_in_is_passed_over_even_where_it_comes_first()
    {
        var page = ToPasswordStep().OnPress(SignInPress, p => p.SignIn());
        using var ctx = Shopper();
        var (adapter, _, waiter) = Clocked(Options with
        {
            SubmitSelectors = ["input[type='submit'][aria-labelledby*='signin' i]"],
        });

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.Equal("click input[aria-labelledby=auth-signin-button-announce]", page.Pressed[^1]);
    }

    [Fact]
    public async Task Where_nothing_names_the_sign_in_the_submit_inside_the_password_form_is_pressed()
    {
        // first in the document: another form's submit, then a passkey button whose wrapper alone says what it is
        var page = ToPasswordStep(AmazonSignInPages.UnnamedPasswordStep)
            .OnPress("form[name='signIn'] > input[type='submit']", p => p.SignIn());

        using var ctx = Shopper();
        var (adapter, _, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.Equal("click input.a-button-input", page.Pressed[^1]);
        Assert.DoesNotContain(page.Pressed, p => p.Contains("nav-search", StringComparison.Ordinal));
        Assert.DoesNotContain(page.Pressed, p => p.Contains("a-autoid-0", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_submit_that_did_not_take_gets_one_Enter_in_the_password_field_within_seconds()
    {
        // the sign-in's click moves nothing; the form still answers Enter in its own field
        var page = ToPasswordStep().OnPress("#ap_password", p => p.SignIn());
        using var ctx = Shopper();
        var (adapter, clock, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.Equal("enter input#ap_password", page.Pressed[^1]);
        Assert.Single(page.Pressed, p => p.StartsWith("enter", StringComparison.Ordinal));
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(30), $"took {clock.Elapsed}");
    }

    private const string DrawnOnThePasswordStep =
        "last path was '/ax/claim'; drawn controls: "
        + "input[type=submit][aria-labelledby=auth-passkey-signin-button-announce] in form auth-password-form, "
        + "input[type=password]#ap_password[name=password] in form auth-password-form (filled), "
        + "input[type=submit][aria-labelledby=auth-signin-button-announce] in form auth-password-form";

    private const string NothingLeftThePage =
        "on the wire since the press: no document was asked for; 0 other request(s), 0 unanswered, 0 failed; "
        + "frames: none; script errors: 0";

    private static PageTraffic Posted(DocumentAnswer answer, TimeSpan took, int? status = null, string? failure = null) =>
        new() { Documents = [new DocumentCall("POST", "/ax/claim", answer, status, failure, took)] };

    [Fact]
    public async Task A_press_that_does_not_take_goes_to_the_person_in_the_live_view_once_the_password_left_the_page()
    {
        var page = ToPasswordStep();
        string? fieldWhenStreamed = null;
        using var ctx = Shopper(_ =>
        {
            fieldWhenStreamed = page.ValueOf("#ap_password");
            page.SignIn();
            return string.Empty;
        });

        var (adapter, clock, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.Equal(ChallengeType.LiveView, Assert.Single(ctx.Asked).Type);
        Assert.Equal(string.Empty, fieldWhenStreamed);

        // one Enter, never a third press of anything, and the person is asked within half a minute
        Assert.Single(page.Pressed, p => p.StartsWith("enter", StringComparison.Ordinal));
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(40), $"took {clock.Elapsed}");
    }

    /// asserted whole: the next failure on the live step is read from this sentence, so every part of it is the contract
    [Fact]
    public async Task What_the_stalled_step_drew_and_sent_is_in_the_runs_record_even_when_the_person_then_signs_in()
    {
        var page = ToPasswordStep();
        using var ctx = Shopper(_ =>
        {
            page.SignIn();
            return string.Empty;
        });

        var (adapter, _, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        var note = Assert.Single(ctx.Notes);
        Assert.Equal(
            "amazon-nl: the sign-in press did not take: the password stayed in its field; "
            + DrawnOnThePasswordStep + "; " + NothingLeftThePage + "; the step went to the person in the live view",
            note);

        foreach (var never in new[] { Address, Secret, "Inloggen", "Wijzigen", "toegangssleutel", "arb", "www.", "?" })
        {
            Assert.DoesNotContain(never, note, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task A_stalled_step_nobody_finishes_is_munnis_to_repair_and_says_what_it_drew()
    {
        var page = ToPasswordStep();
        using var ctx = new FakeJobContext
        {
            Inputs = new Dictionary<string, string>(StringComparer.Ordinal) { ["username"] = Address, ["password"] = Secret },
            AnswersNothing = true,
        };

        var (adapter, _, waiter) = Clocked();

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => adapter.LoginAsync(ctx, page, waiter, CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Equal(
            "amazon-nl: the sign-in press did not take: the password stayed in its field, "
            + "and the person did not finish it in the live view; as the person left it: "
            + DrawnOnThePasswordStep.Replace("(filled)", "(empty)", StringComparison.Ordinal) + "; "
            + NothingLeftThePage.Replace("since the press", "since the hand-over", StringComparison.Ordinal),
            error.Detail);

        // the photograph of the failed page is only possible once the password left it
        Assert.Equal(string.Empty, page.ValueOf("#ap_password"));
        // the ask is ended, or the shutter and the browser would stay taken after the run failed
        Assert.True(Assert.Single(ctx.AskTokens).IsCancellationRequested);
    }

    /// #734: the person typed and pressed and the shop's page still moved nothing: the record has to tell that from a person
    /// who never touched the page, and from input that never reached it
    [Fact]
    public async Task What_the_person_left_on_the_stalled_step_and_what_their_press_asked_the_shop_is_in_the_failure()
    {
        var page = ToPasswordStep();
        using var ctx = new FakeJobContext
        {
            Inputs = new Dictionary<string, string>(StringComparer.Ordinal) { ["username"] = Address, ["password"] = Secret },
            AnswersNothing = true,
        };

        var watchesBeforeTheirTurn = 0;
        page.Later(() => ctx.Asked.Count > 0, shown =>
            {
                watchesBeforeTheirTurn = shown.Calls.Count(call => call == "watch");
                shown.TypedByThePerson("#ap_password", "typed-by-the-person");
            })
            .Wire(() => ctx.Asked.Count == 0
                ? new PageTraffic()
                : new PageTraffic
                {
                    Others = 3,
                    Kinds = ["2 image", "1 fetch"],
                    Calls = ["fetch POST shop.test/ax/claim/validate answered 200"],
                });

        var (adapter, _, waiter) = Clocked();

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => adapter.LoginAsync(ctx, page, waiter, CancellationToken.None));

        Assert.Equal(
            "amazon-nl: the sign-in press did not take: the password stayed in its field, "
            + "and the person did not finish it in the live view; as the person left it: " + DrawnOnThePasswordStep
            + "; on the wire since the hand-over: no document was asked for; 3 other request(s), 0 unanswered, 0 failed; "
            + "kinds: 2 image, 1 fetch; scripts asked: fetch POST shop.test/ax/claim/validate answered 200; "
            + "frames: none; script errors: 0",
            error.Detail);

        // munni's press and the person's turn are two readings of the wire: the second starts at the hand-over
        Assert.Equal(2, watchesBeforeTheirTurn);
        Assert.DoesNotContain("typed-by-the-person", error.Detail, StringComparison.Ordinal);
        Assert.Equal(string.Empty, page.ValueOf("#ap_password"));
    }

    [Fact]
    public async Task A_sign_in_whose_answer_is_still_on_its_way_is_waited_for_and_never_pressed_again()
    {
        var (adapter, clock, waiter) = Clocked();
        var lands = TimeSpan.FromSeconds(40);
        var page = ToPasswordStep()
            .Wire(() => clock.Elapsed < lands
                ? Posted(DocumentAnswer.Unanswered, clock.Elapsed)
                : Posted(DocumentAnswer.Answered, lands, 200))
            .Later(() => clock.Elapsed >= lands, p => p.SignIn());

        using var ctx = Shopper();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.Single(page.Pressed, p => p.Contains("auth-signin-button-announce", StringComparison.Ordinal));
        Assert.DoesNotContain(page.Pressed, p => p.StartsWith("enter", StringComparison.Ordinal));
        Assert.Empty(ctx.Asked);

        Assert.Equal(
            "amazon-nl: signed in; on the wire since the press: documents: POST /ax/claim answered 200 after 40.0s; "
            + "0 other request(s), 0 unanswered, 0 failed; frames: none; script errors: 0",
            Assert.Single(ctx.Notes));
    }

    [Fact]
    public async Task A_sign_in_the_shop_never_answers_ends_as_the_shop_not_answering_well_before_the_settle_budget()
    {
        var (adapter, clock, waiter) = Clocked();
        var page = ToPasswordStep().Wire(() => Posted(DocumentAnswer.Unanswered, clock.Elapsed));
        using var ctx = Shopper();

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => adapter.LoginAsync(ctx, page, waiter, CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderUnavailable, error.Code);
        Assert.StartsWith("amazon-nl: the sign-in was sent and the shop gave no answer within 90s; last path was", error.Detail, StringComparison.Ordinal);
        Assert.Contains("documents: POST /ax/claim unanswered for", error.Detail, StringComparison.Ordinal);

        Assert.DoesNotContain(page.Pressed, p => p.StartsWith("enter", StringComparison.Ordinal));
        Assert.Empty(ctx.Asked);
        Assert.InRange(clock.Elapsed, TimeSpan.FromSeconds(Options.AnswerWaitSeconds), TimeSpan.FromSeconds(Options.LoginSettleSeconds / 2));
        Assert.Equal(string.Empty, page.ValueOf("#ap_password"));
    }

    [Theory]
    [InlineData(DocumentAnswer.Answered, 204, null)]
    [InlineData(DocumentAnswer.Failed, null, "net::ERR_CONNECTION_RESET")]
    public async Task A_press_that_did_leave_the_page_is_never_followed_by_an_Enter(DocumentAnswer answer, int? status, string? failure)
    {
        // the step still stands with the password in it, but the request went out: a second one could lock the account
        var page = ToPasswordStep().Wire(() => Posted(answer, TimeSpan.FromSeconds(2), status, failure));
        using var ctx = Shopper(_ =>
        {
            page.SignIn();
            return string.Empty;
        });

        var (adapter, _, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.DoesNotContain(page.Pressed, p => p.StartsWith("enter", StringComparison.Ordinal));
        Assert.Equal(ChallengeType.LiveView, Assert.Single(ctx.Asked).Type);
    }

    [Fact]
    public async Task The_sign_in_is_pressed_on_a_page_that_finished_loading_and_the_wire_is_watched_from_before_the_press()
    {
        var page = ToPasswordStep().OnPress(SignInPress, p => p.SignIn());
        using var ctx = Shopper();
        var (adapter, _, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        // the continue's click, then for the sign-in: loaded, watched, pressed
        string[] order = ["click", "loaded", "watch", "click"];
        Assert.Equal(order, page.Calls.Where(call => call is "click" or "loaded" or "watch" or "enter"));
    }

    [Fact]
    public async Task A_password_field_that_came_back_empty_is_never_submitted_again()
    {
        // a round trip that brought the same step back without a word: a second try could lock the account
        var page = ToPasswordStep().OnPress(SignInPress, p => p.Open(AmazonSignInPages.ClaimUrl, AmazonSignInPages.PasswordStep));
        using var ctx = Shopper();
        var (adapter, clock, waiter) = Clocked(Options with { LoginSettleSeconds = 60 });

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => adapter.LoginAsync(ctx, page, waiter, CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("the password field came back empty", error.Detail, StringComparison.Ordinal);
        Assert.Contains("#ap_password[name=password] in form auth-password-form (empty)", error.Detail, StringComparison.Ordinal);

        Assert.Single(page.Pressed, p => p.Contains("auth-signin-button-announce", StringComparison.Ordinal));
        Assert.DoesNotContain(page.Pressed, p => p.StartsWith("enter", StringComparison.Ordinal));

        // no verdict is guessed early: the budget is waited out as before
        Assert.True(clock.Elapsed >= TimeSpan.FromSeconds(60), $"took {clock.Elapsed}");
    }

    [Fact]
    public async Task A_passkey_prompt_means_the_press_hit_the_wrong_control_and_fails_at_once()
    {
        var page = ToPasswordStep().OnPress(SignInPress, p => p.Reveal("#passkey-error-alert"));
        using var ctx = Shopper();
        var (adapter, clock, waiter) = Clocked();

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => adapter.LoginAsync(ctx, page, waiter, CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("passkey prompt was started", error.Detail, StringComparison.Ordinal);
        Assert.Contains("drawn controls: input[type=submit]", error.Detail, StringComparison.Ordinal);

        Assert.DoesNotContain(page.Pressed, p => p.StartsWith("enter", StringComparison.Ordinal));
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(Options.SubmitTakesSeconds), $"took {clock.Elapsed}");
    }

    [Fact]
    public async Task An_address_without_an_account_is_a_stated_credential_error_and_the_offer_to_create_one_is_never_pressed()
    {
        var page = AddressStep().OnPress(ContinuePress, p => p.Open(AmazonSignInPages.IntentUrl, AmazonSignInPages.IntentStep));
        using var ctx = Shopper();
        var (adapter, _, waiter) = Clocked();

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => adapter.LoginAsync(ctx, page, waiter, CancellationToken.None));

        Assert.Equal(ErrorCode.InvalidCredentials, error.Code);

        string[] onlyTheContinue = ["click input[aria-labelledby=continue-announce]"];
        Assert.Equal(onlyTheContinue, page.Pressed);
    }

    [Theory]
    [InlineData("#invalid-email-alert", ErrorCode.InvalidCredentials)]
    [InlineData("#invalid-phone-alert", ErrorCode.InvalidCredentials)]
    [InlineData("#empty-claim-alert", ErrorCode.InvalidCredentials)]
    [InlineData("#error-alert", ErrorCode.ProviderUnavailable)]
    [InlineData("#passkey-error-alert", ErrorCode.ProviderChanged)]
    public async Task What_the_address_step_draws_is_its_verdict(string alert, ErrorCode expected)
    {
        var page = AddressStep().OnPress(ContinuePress, p => p.Reveal(alert));
        using var ctx = Shopper();
        var (adapter, _, waiter) = Clocked();

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => adapter.LoginAsync(ctx, page, waiter, CancellationToken.None));

        Assert.Equal(expected, error.Code);
        Assert.Single(page.Pressed);
    }

    /// #734: the page between address and password stood unanswered until the step gave up, the password one press away
    [Fact]
    public async Task Asked_how_to_sign_in_munni_chooses_the_password_and_neither_the_passkey_nor_a_code_nor_a_reset()
    {
        var page = AddressStep()
            .OnPress(ContinuePress, p => p.Open(AmazonSignInPages.ChoiceUrl, AmazonSignInPages.ChoiceStep))
            .OnPress("#made-up-password", p => p.Open(AmazonSignInPages.ClaimUrl, AmazonSignInPages.PasswordStep))
            .OnPress(SignInPress, p => p.SignIn());
        using var ctx = Shopper();
        var (adapter, _, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        string[] pressed =
        [
            "click input[aria-labelledby=continue-announce]",
            "click a#made-up-password",
            "click input[aria-labelledby=auth-signin-button-announce]",
        ];
        Assert.Equal(pressed, page.Pressed);
        Assert.Empty(ctx.Asked);
    }

    [Fact]
    public async Task A_choice_that_leads_nowhere_is_pressed_once_and_then_handed_to_the_person()
    {
        var page = AddressStep()
            .OnPress(ContinuePress, p => p.Open(AmazonSignInPages.ChoiceUrl, AmazonSignInPages.ChoiceStep));
        using var ctx = Shopper(_ =>
        {
            page.SignIn();
            return string.Empty;
        });
        var (adapter, clock, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.Single(page.Pressed, p => p == "click a#made-up-password");
        Assert.Equal(ChallengeType.LiveView, Assert.Single(ctx.Asked).Type);
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(60), $"took {clock.Elapsed}");
    }

    [Fact]
    public async Task A_step_nobody_has_seen_goes_to_the_person_and_the_run_says_what_it_drew()
    {
        var page = AddressStep()
            .OnPress(ContinuePress, p => p.Open(AmazonSignInPages.ChoiceUrl, AmazonSignInPages.UnknownStep));
        using var ctx = Shopper(_ =>
        {
            page.SignIn();
            return string.Empty;
        });
        var (adapter, _, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.Equal(ChallengeType.LiveView, Assert.Single(ctx.Asked).Type);
        Assert.Equal(
            "amazon-nl: the address step led to no password field; last path was '/ax/claim/auth'; drawn controls: "
            + "input[type=submit][aria-labelledby=a-autoid-0-announce] in form unified-passkey-form, "
            + "a[to=/ax/claim/otp/{n}]; the step went to the person in the live view",
            Assert.Single(ctx.Notes));
        Assert.Single(page.Pressed);
    }

    [Fact]
    public async Task A_puzzle_after_the_address_step_goes_to_the_person_through_the_live_view()
    {
        var page = AddressStep().OnPress(ContinuePress, p => p.Open(AmazonSignInPages.WallUrl, AmazonSignInPages.Wall));
        using var ctx = Shopper(_ =>
        {
            page.SignIn();
            return string.Empty;
        });

        var (adapter, _, waiter) = Clocked();

        await adapter.LoginAsync(ctx, page, waiter, CancellationToken.None);

        Assert.Equal(ChallengeType.LiveView, Assert.Single(ctx.Asked).Type);

        // nobody typed the password into the puzzle's page: the person finished the sign-in in the live view
        string[] onlyTheAddress = ["input#ap_email_login"];
        Assert.Equal(onlyTheAddress, page.Filled);
    }

    private static Dictionary<string, string> Credentials() => new(StringComparer.Ordinal)
    {
        ["username"] = "j.devries@example.nl",
        ["password"] = "correct horse battery staple",
    };
}

/// moves on every read, so bounded loops end even when the page is not recognised (FixedTimeProvider would hang them)
internal sealed class TickingClock(DateTimeOffset start, TimeSpan step) : TimeProvider
{
    private DateTimeOffset _now = start;

    public override DateTimeOffset GetUtcNow()
    {
        _now += step;
        return _now;
    }
}
