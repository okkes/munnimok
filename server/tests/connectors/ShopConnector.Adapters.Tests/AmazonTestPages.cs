using System.Text.Json;
using Connector.Kit.Adapters;
using Connector.Kit.Challenges;
using Connector.Kit.Errors;
using ShopConnector.Adapters.Amazon;
using ShopConnector.Adapters.Fixtures;
using ShopConnector.Adapters.Support;

namespace ShopConnector.Adapters.Tests;

/// captures are { url, status, html }: the status is kept because a 200 and a 503 can each be a bot wall
internal static class AmazonFixture
{
    public static AmazonPage Page(string name)
    {
        using var document = JsonDocument.Parse(FixtureCatalog.Read($"amazon/{name}.json"));
        var root = document.RootElement;

        var html = string.Join(
            '\n', root.GetProperty("html").EnumerateArray().Select(line => line.GetString()));

        return new AmazonPage(
            root.GetProperty("url").GetString()!,
            root.GetProperty("status").GetInt32(),
            html);
    }
}

/// an unmapped URL is an assertion failure, not an empty page: an unexpected fetch is the bug being stood in for
internal sealed class StubAmazonPages : IAmazonPages
{
    private readonly Dictionary<string, string> _map = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Queue<string>> _once = new(StringComparer.Ordinal);
    private readonly List<string> _opened = [];

    public IReadOnlyList<string> Opened => _opened;

    public List<string>? Trace { get; init; }

    public string this[string url]
    {
        set => _map[url] = value;
    }

    public void Replace(string url, string fixture) => _map[url] = fixture;

    private readonly Dictionary<string, Func<string, string>> _edits = new(StringComparer.Ordinal);

    /// serves the mapped fixture with its html changed: a made-up variant of a recorded layout
    public void Edit(string url, Func<string, string> edit) => _edits[url] = edit;

    /// serves the fixture for the next request only, then the mapped page: a wall stands once
    public void Once(string url, string fixture)
    {
        if (!_once.TryGetValue(url, out var queue))
        {
            queue = new Queue<string>();
            _once[url] = queue;
        }

        queue.Enqueue(fixture);
    }

    public Task<AmazonPage> OpenAsync(string url, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        _opened.Add(url);
        Trace?.Add("open");

        if (_once.TryGetValue(url, out var queue) && queue.Count > 0)
        {
            return Task.FromResult(AmazonFixture.Page(queue.Dequeue()));
        }

        if (!_map.TryGetValue(url, out var fixture))
        {
            throw new InvalidOperationException(
                $"the adapter opened '{url}', which this test did not record; " +
                $"mapped urls are [{string.Join(", ", _map.Keys)}]");
        }

        // the capture keeps the URL it was recorded at: a dead session shows as a fetch landing on /ap/signin
        var page = AmazonFixture.Page(fixture);
        return Task.FromResult(_edits.TryGetValue(url, out var edit) ? page with { Html = edit(page.Html) } : page);
    }

    private readonly Dictionary<string, string> _fragments = new(StringComparer.Ordinal);
    private readonly Dictionary<string, AmazonDownload> _downloads = new(StringComparer.Ordinal);

    public List<string> Fetched { get; } = [];

    public StubAmazonPages Fragment(string url, string fixture)
    {
        _fragments[url] = FixtureCatalog.Read($"amazon/{fixture}.html");
        return this;
    }

    public StubAmazonPages Document(string url, int status, string mediaType, byte[] bytes)
    {
        _downloads[url] = new AmazonDownload(status, mediaType, bytes);
        return this;
    }

    public Task<string> FragmentAsync(string url, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        Fetched.Add(url);
        Trace?.Add("fragment");

        return _fragments.TryGetValue(url, out var body)
            ? Task.FromResult(body)
            : throw new ConnectorException(
                ErrorCode.ProviderUnavailable, $"no fragment recorded for '{url}'");
    }

    public Task<AmazonDownload> DownloadAsync(string url, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        Fetched.Add(url);
        Trace?.Add("download");

        return _downloads.TryGetValue(url, out var download)
            ? Task.FromResult(download)
            : throw new ConnectorException(
                ErrorCode.ProviderUnavailable, $"no document recorded for '{url}'");
    }
}

internal sealed class AmazonStubPage : ILoginPage
{
    public const string OrderList = "https://www.amazon.nl/your-orders/orders?timeFilter=year-2026&startIndex=0";

    public static readonly CropRegion Box = new(20, 40, 320, 90);

    private readonly HashSet<string> _present;
    private readonly Dictionary<string, string[]> _reveals = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _signInOnClick = new(StringComparer.Ordinal);
    private string? _signInOnAnswer;
    private readonly List<string> _clicked = [];
    private readonly List<string> _calls = [];
    private readonly Dictionary<string, string> _filled = new(StringComparer.Ordinal);
    private readonly List<string> _visited = [];

    private AmazonStubPage(HashSet<string> present) => _present = present;

    public string Url { get; set; } = "https://www.amazon.nl/ap/signin";

    /// <summary>True until the fields are cleared: the password is still in the DOM.</summary>
    public bool HoldsSecret { get; private set; } = true;

    public IReadOnlyList<string> Visited => _visited;

    public IReadOnlyList<string> Clicked => _clicked;

    public IReadOnlyList<string> Calls => _calls;

    public IReadOnlyDictionary<string, string> Filled => _filled;

    public string? Answered { get; private set; }

    public static AmazonStubPage Showing(params string[] selectors) =>
        new(new HashSet<string>(selectors, StringComparer.Ordinal));

    public AmazonStubPage RevealingAfter(string trigger, params string[] selectors)
    {
        _reveals[trigger] = selectors;
        return this;
    }

    /// URL changed and form gone together are the only thing the adapter treats as signed in
    public AmazonStubPage SignedInAfter(string trigger, string url = OrderList)
    {
        _signInOnClick[trigger] = url;
        return this;
    }

    public AmazonStubPage SignedInAfterAnswer(string url = OrderList)
    {
        _signInOnAnswer = url;
        return this;
    }

    public void SignIn(string url = OrderList)
    {
        _present.Clear();
        Url = url;
    }

    public Task GotoAsync(string url, CancellationToken ct)
    {
        _visited.Add(url);
        return Task.CompletedTask;
    }

    public Task ClearSecretsAsync(CancellationToken ct)
    {
        _calls.Add("clear-secrets");
        HoldsSecret = false;
        return Task.CompletedTask;
    }

    /// a look is recorded: the already-signed-in gate decides whether its two ProbeMs looks happen, so silence would hide it
    public Task<PageMatch?> FindAsync(IReadOnlyList<string> selectors, int timeoutMs, CancellationToken ct)
    {
        _calls.Add("find");

        return Task.FromResult<PageMatch?>(Match(selectors) is null ? null : new PageMatch(Box));
    }

    public Task<bool> FillAsync(IReadOnlyList<string> selectors, string value, int timeoutMs, CancellationToken ct)
    {
        if (Match(selectors) is not { } hit) return Task.FromResult(false);

        _calls.Add("fill");
        _filled[hit] = value;
        return Task.FromResult(true);
    }

    public Task<bool> ClickAsync(IReadOnlyList<string> selectors, int timeoutMs, CancellationToken ct)
    {
        if (Match(selectors) is not { } hit) return Task.FromResult(false);

        _calls.Add("click");
        _clicked.Add(hit);

        if (_reveals.TryGetValue(hit, out var revealed))
        {
            foreach (var selector in revealed) _present.Add(selector);
        }

        if (_signInOnClick.TryGetValue(hit, out var url)) SignIn(url);

        return Task.FromResult(true);
    }

    public Task<bool> AnswerAsync(IReadOnlyList<string> selectors, string value, int timeoutMs, CancellationToken ct)
    {
        if (Match(selectors) is null) return Task.FromResult(false);

        _calls.Add("answer");
        Answered = value;

        if (_signInOnAnswer is { } url) SignIn(url);

        return Task.FromResult(true);
    }

    /// a set of names knows no forms or wrappers: the search's own selectors are matched as listed (AmazonHtmlPage weighs them)
    public Task<bool> ClickControlAsync(ControlSearch search, int timeoutMs, CancellationToken ct) =>
        ClickAsync(search.Selectors, timeoutMs, ct);

    public Task<FieldFill> FieldAsync(IReadOnlyList<string> selectors, CancellationToken ct) =>
        Task.FromResult(FieldFill.Absent);

    private string? Match(IReadOnlyList<string> selectors) => selectors.FirstOrDefault(_present.Contains);
}

/// the address and password steps as markup, modelled on the structure of the live address step; the password step's
/// markup has never been seen, so its pages follow the photograph: a password field, the sign-in, "or", a passkey button
internal static class AmazonSignInPages
{
    public const string SignInUrl = "https://www.amazon.nl/ap/signin?openid.mode=checkid_setup&arb=made-up-arb";

    public const string ClaimUrl = "https://www.amazon.nl/ax/claim?arb=made-up-arb";

    public const string IntentUrl = "https://www.amazon.nl/ax/claim/intent?arb=made-up-arb";

    public const string WallUrl = "https://www.amazon.nl/ax/aaut/verify/made-up?arb=made-up-arb";

    /// as it is today: the continue has no id (its aria-labelledby names it), an autofill password twin and five alerts
    /// sit in the markup undrawn
    public const string AddressStep = """
        <!doctype html>
        <html><body><div id="authportal-center-section">
        <form id="ap_login_form" name="signIn" method="post" action="/ax/claim">
          <input type="hidden" name="appAction" value="SIGNIN_PWD_COLLECT">
          <input type="hidden" name="webAuthnGetParametersForAutofill" value="made-up">
          <h1>Inloggen of account aanmaken</h1>
          <input type="text" id="ap_email_login" name="email">
          <button type="button" id="claim-input-clear-button" class="aok-hidden"></button>
          <input type="password" id="auth-credential-autofill-hint" name="password" class="aok-hidden">
          <span class="a-button a-button-span12 a-button-primary"><span class="a-button-inner">
            <input class="a-button-input" type="submit" aria-labelledby="continue-announce">
            <span id="continue-announce" class="a-button-text">Doorgaan</span>
          </span></span>
        </form>
        <form name="ue_backdetect" method="get" action="/ap/get" class="aok-hidden"><input type="hidden" name="ue_back" value="1"></form>
        <div id="empty-claim-alert" class="a-box aok-hidden"><div class="a-alert-content">Vul een adres in</div></div>
        <div id="invalid-phone-alert" class="a-box aok-hidden"><div class="a-alert-content">Ongeldig nummer</div></div>
        <div id="invalid-email-alert" class="a-box aok-hidden"><div class="a-alert-content">Ongeldig adres</div></div>
        <div id="error-alert" class="a-box aok-hidden"><div class="a-alert-content">Er ging iets mis</div></div>
        <div id="passkey-error-alert" class="a-box aok-hidden"><div class="a-alert-content">Probleem met de sleutel</div></div>
        <a href="/help">Hulp nodig?</a>
        </div></body></html>
        """;

    /// the offer to create an account an unknown address lands on: its one submit starts a registration
    public const string IntentStep = """
        <!doctype html>
        <html><body>
        <h1>Nieuw hier?</h1>
        <form id="intent-confirmation-form" method="post" action="/ap/register">
          <input type="hidden" name="email" value="nobody@example.test">
          <span class="a-button a-button-primary"><span class="a-button-inner">
            <input class="a-button-input" type="submit" aria-labelledby="intention-submit-button-announce">
            <span id="intention-submit-button-announce" class="a-button-text">Account aanmaken</span>
          </span></span>
        </form>
        </body></html>
        """;

    public const string ChoiceUrl = "https://www.amazon.nl/ax/claim/auth?arb=made-up-arb";

    /// what an account with a passkey gets between its address and its password (seen 2026-12-15: one submit, the passkey's,
    /// in this form; the other ways are links drawn as buttons). What the links are called in the markup was not seen
    public const string ChoiceStep = """
        <!doctype html>
        <html><body><div id="unified-passkey-container">
        <h1>Gebruik je wachtwoord</h1>
        <div>shopper@example.test <a href="/ax/claim/change">Wijzigen</a></div>
        <form id="unified-passkey-form" method="post" action="/ax/claim/webauthn">
          <span class="a-button a-button-primary"><span class="a-button-inner">
            <input class="a-button-input" type="submit" aria-labelledby="a-autoid-0-announce">
            <span id="a-autoid-0-announce" class="a-button-text">Meld je aan met een toegangssleutel</span>
          </span></span>
        </form>
        <span class="a-button"><span class="a-button-inner">
          <a id="made-up-forgot" class="a-button-text" href="/ap/forgotpassword">Wachtwoord vergeten?</a>
        </span></span>
        <span class="a-button"><span class="a-button-inner">
          <a id="made-up-password" class="a-button-text" href="/ax/claim/password?arb=made-up-arb">Voer je wachtwoord in</a>
        </span></span>
        <span class="a-button"><span class="a-button-inner">
          <a id="made-up-code" class="a-button-text" href="/ax/claim/otp?arb=made-up-arb">Code verzenden</a>
        </span></span>
        </div></body></html>
        """;

    /// a step that offers no way munni knows: only the passkey and a code by text
    public const string UnknownStep = """
        <!doctype html>
        <html><body>
        <form id="unified-passkey-form" method="post" action="/ax/claim/webauthn">
          <input class="a-button-input" type="submit" aria-labelledby="a-autoid-0-announce">
        </form>
        <a class="a-button-text" href="/ax/claim/otp/12345678?arb=made-up-arb">Code verzenden</a>
        </body></html>
        """;

    /// no #signInSubmit, and the first submit in the document is the passkey button: both are named, the passkey for what it is
    public const string PasswordStep = """
        <!doctype html>
        <html><body>
        <form id="auth-password-form" name="signIn" method="post" action="/ax/claim">
          <h1>Inloggen</h1>
          <div class="claim">shopper@example.test <a href="/ax/claim/change">Wijzigen</a></div>
          <div class="passkey-row">
            <span id="auth-passkey-signin-button" class="a-button a-button-base"><span class="a-button-inner">
              <input class="a-button-input" type="submit" aria-labelledby="auth-passkey-signin-button-announce">
              <span id="auth-passkey-signin-button-announce" class="a-button-text">Inloggen met een toegangssleutel</span>
            </span></span>
          </div>
          <input type="password" id="ap_password" name="password">
          <span class="a-button a-button-primary"><span class="a-button-inner">
            <input class="a-button-input" type="submit" aria-labelledby="auth-signin-button-announce">
            <span id="auth-signin-button-announce" class="a-button-text">Inloggen</span>
          </span></span>
          <span>of</span>
        </form>
        <div id="passkey-error-alert" class="aok-hidden">Er is een probleem opgetreden</div>
        </body></html>
        """;

    /// nothing names the sign-in: a search form's submit comes first in the document, and inside the sign-in form a passkey
    /// button whose own attributes say nothing (only its wrapper does) comes before the plain submit
    public const string UnnamedPasswordStep = """
        <!doctype html>
        <html><body>
        <form id="nav-search-bar-form" method="get" action="/s">
          <input type="text" name="k"><input type="submit" id="nav-search-submit-button">
        </form>
        <form name="signIn" method="post" action="/ax/claim">
          <h1>Inloggen</h1>
          <span id="passkey-sign-in-wrapper" class="a-button"><span class="a-button-inner">
            <input class="a-button-input" type="submit" aria-labelledby="a-autoid-0-announce">
            <span id="a-autoid-0-announce">Toegangssleutel</span>
          </span></span>
          <input type="password" id="ap_password" name="password">
          <input type="submit" class="a-button-input">
        </form>
        </body></html>
        """;

    public const string Wall = """
        <!doctype html>
        <html><body><div id="aa-challenge-page-captcha-container"></div></body></html>
        """;
}

/// a sign-in step as markup, matched as the browser matches it: Find, Fill, Click and Answer follow PageOps (a selector's
/// first match must be drawn), ClickControlAsync the kit's ControlPick. Drawn unless it or a wrapper is hidden. What a
/// press does is the test's script; a press nothing was scripted for moves nothing, as on the page that stalled
internal sealed class AmazonHtmlPage : ILoginPage
{
    private readonly List<(string Selector, Action<AmazonHtmlPage> Then)> _onPress = [];
    private readonly List<(Func<bool> Due, Action<AmazonHtmlPage> Then)> _later = [];
    private Func<PageTraffic>? _wire;
    private bool _watched;
    private readonly Dictionary<HtmlNode, string> _values = new();
    private readonly List<string> _pressed = [];
    private readonly List<string> _filled = [];
    private readonly List<string> _calls = [];
    private HtmlNode _document;

    public AmazonHtmlPage(string url, string html)
    {
        _document = HtmlParser.Parse(html);
        Url = url;
    }

    public string Url { get; private set; }

    /// "click …" or "enter …", each naming the control by its id, aria-labelledby or name
    public IReadOnlyList<string> Pressed => _pressed;

    /// the fields typed into, by the same names; what was typed is never listed
    public IReadOnlyList<string> Filled => _filled;

    public IReadOnlyList<string> Calls => _calls;

    public AmazonHtmlPage OnPress(string selector, Action<AmazonHtmlPage> then)
    {
        _onPress.Add((selector, then));
        return this;
    }

    /// what the wire shows since the press; unscripted, a watched page shows that nothing left it
    public AmazonHtmlPage Wire(Func<PageTraffic> wire)
    {
        _wire = wire;
        return this;
    }

    /// the page's own time: what happens to it without a press, such as an answer that lands late
    public AmazonHtmlPage Later(Func<bool> due, Action<AmazonHtmlPage> then)
    {
        _later.Add((due, then));
        return this;
    }

    public PageTraffic? Traffic
    {
        get
        {
            Tick();
            return _watched ? _wire?.Invoke() ?? new PageTraffic() : null;
        }
    }

    public void WatchTraffic()
    {
        _calls.Add("watch");
        _watched = true;
    }

    public Task LoadedAsync(int timeoutMs, CancellationToken ct)
    {
        _calls.Add("loaded");
        return Task.CompletedTask;
    }

    /// a new document: what was typed is gone, as after a round trip
    public void Open(string url, string html)
    {
        _document = HtmlParser.Parse(html);
        Url = url;
        _values.Clear();
    }

    public void Reveal(string selector)
    {
        foreach (var node in HtmlQuery.All(_document, selector))
        {
            node.Attributes.Remove("hidden");
            if (node.Attribute("class") is { } classes)
            {
                node.Attributes["class"] = classes.Replace("aok-hidden", string.Empty, StringComparison.Ordinal);
            }
        }
    }

    public void SignIn() =>
        Open(AmazonStubPage.OrderList, "<html><body><div class=\"your-orders-content-container\"></div></body></html>");

    /// the person's own hand in the live view: it types where munni's fill would, and is not listed as a fill of munni's
    public void TypedByThePerson(string selector, string value)
    {
        if (HtmlQuery.First(_document, selector) is { } field) _values[field] = value;
    }

    public string? ValueOf(string selector) =>
        HtmlQuery.First(_document, selector) is { } node && _values.TryGetValue(node, out var value) ? value : null;

    public Task GotoAsync(string url, CancellationToken ct)
    {
        _calls.Add("goto");
        return Task.CompletedTask;
    }

    public Task ClearSecretsAsync(CancellationToken ct)
    {
        _calls.Add("clear-secrets");
        foreach (var field in _values.Keys.Where(IsPassword).ToList()) _values[field] = string.Empty;
        return Task.CompletedTask;
    }

    public Task<PageMatch?> FindAsync(IReadOnlyList<string> selectors, int timeoutMs, CancellationToken ct)
    {
        Tick();
        return Task.FromResult(Drawn(selectors) is null ? null : new PageMatch(null));
    }

    public Task<bool> FillAsync(IReadOnlyList<string> selectors, string value, int timeoutMs, CancellationToken ct)
    {
        if (Drawn(selectors) is not { } field) return Task.FromResult(false);

        _values[field] = value;
        _filled.Add(Describe(field));
        return Task.FromResult(true);
    }

    public Task<bool> ClickAsync(IReadOnlyList<string> selectors, int timeoutMs, CancellationToken ct)
    {
        if (Drawn(selectors) is not { } target) return Task.FromResult(false);

        Press("click", target);
        return Task.FromResult(true);
    }

    public Task<bool> AnswerAsync(IReadOnlyList<string> selectors, string value, int timeoutMs, CancellationToken ct)
    {
        if (Drawn(selectors) is not { } field) return Task.FromResult(false);

        _values[field] = value;
        Press("enter", field);
        return Task.FromResult(true);
    }

    public Task<bool> ClickControlAsync(ControlSearch search, int timeoutMs, CancellationToken ct)
    {
        if (ControlPick.Choose(search, Facts(search)) is not { } pick) return Task.FromResult(false);

        Press("click", HtmlQuery.All(_document, search.Selectors[pick.Selector])[pick.Nth]);
        return Task.FromResult(true);
    }

    public Task<FieldFill> FieldAsync(IReadOnlyList<string> selectors, CancellationToken ct)
    {
        foreach (var selector in selectors)
        {
            if (HtmlQuery.All(_document, selector).FirstOrDefault(IsDrawn) is not { } field) continue;

            return Task.FromResult(_values.TryGetValue(field, out var value) && value.Length > 0
                ? FieldFill.Filled
                : FieldFill.Empty);
        }

        return Task.FromResult(FieldFill.Absent);
    }

    /// what PageControls.Script answers in a browser, read off the markup: the typed values stay in _values
    public Task<string?> ControlsAsync(CancellationToken ct)
    {
        Tick();
        var drawn = _document.Elements().Where(node => IsControl(node) && IsDrawn(node)).ToList();
        var controls = drawn.Take(PageControls.Cap).Select(Control).ToList();

        var answer = JsonSerializer.SerializeToElement(new { controls, more = drawn.Count - controls.Count });
        return Task.FromResult<string?>(PageControls.Describe(answer));
    }

    private Dictionary<string, object?> Control(HtmlNode node)
    {
        var type = node.Attribute("type")?.ToLowerInvariant();
        var form = FormOf(node);
        var control = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["tag"] = node.Name,
            ["type"] = type,
            ["id"] = node.Attribute("id"),
            ["name"] = node.Attribute("name"),
            ["labelledBy"] = node.Attribute("aria-labelledby"),
            ["form"] = form?.Attribute("id") ?? form?.Attribute("name"),
            ["to"] = node.Name == "a" ? node.Attribute("href")?.Split('?')[0] : null,
        };

        if (type == "password") control["empty"] = !(_values.TryGetValue(node, out var value) && value.Length > 0);

        return control;
    }

    private HtmlNode? FormOfField(IReadOnlyList<string> field)
    {
        var holder = field
            .Select(selector => HtmlQuery.All(_document, selector).FirstOrDefault(IsDrawn))
            .FirstOrDefault(found => found is not null);

        return holder is null ? null : FormOf(holder);
    }

    private List<ControlFacts> Facts(ControlSearch search)
    {
        var form = search.InFormOf is { } field ? FormOfField(field) : null;

        return [.. search.Selectors.SelectMany((selector, index) => HtmlQuery.All(_document, selector)
            .Select((node, nth) => (Node: node, Nth: nth))
            .Where(found => Says(search, found.Node))
            .Take(ControlPick.PerSelector)
            .Select(found => new ControlFacts
            {
                Selector = index,
                Nth = found.Nth,
                Drawn = IsDrawn(found.Node),
                InForm = search.InFormOf is null || (form is not null && ReferenceEquals(FormOf(found.Node), form)),
                Names = NamesOf(found.Node),
            }))];
    }

    private bool Says(ControlSearch search, HtmlNode node)
    {
        if (search.Says.Count == 0) return true;

        var labelled = node.Attribute("aria-labelledby") is { } id
            ? _document.Elements().FirstOrDefault(n => n.Attribute("id") == id)
            : null;
        var label = $"{node.Text()} {labelled?.Text()}";

        return search.Says.Any(word => label.Contains(word, StringComparison.OrdinalIgnoreCase))
            && !search.NeverSays.Any(word => label.Contains(word, StringComparison.OrdinalIgnoreCase));
    }

    private void Tick()
    {
        foreach (var due in _later.Where(later => later.Due()).ToList())
        {
            _later.Remove(due);
            due.Then(this);
        }
    }

    private void Press(string action, HtmlNode target)
    {
        _calls.Add(action);
        _pressed.Add($"{action} {Describe(target)}");

        foreach (var (selector, then) in _onPress)
        {
            if (!HtmlQuery.All(_document, selector).Contains(target)) continue;

            then(this);
            return;
        }
    }

    private HtmlNode? Drawn(IReadOnlyList<string> selectors) =>
        selectors.Select(selector => HtmlQuery.First(_document, selector)).FirstOrDefault(hit => hit is not null && IsDrawn(hit));

    private HtmlNode? FormOf(HtmlNode node)
    {
        if (node.Attribute("form") is { } id) return _document.Elements().FirstOrDefault(n => n.Attribute("id") == id);

        for (var up = node.Parent; up is not null; up = up.Parent)
        {
            if (up.Name == "form") return up;
        }

        return null;
    }

    private static readonly string[] NameAttributes = ["id", "name", "aria-labelledby"];

    private static List<string> NamesOf(HtmlNode node)
    {
        var names = new List<string>();
        var depth = 0;

        for (var at = node; at is { Kind: HtmlNodeKind.Element } && at.Name != "form" && depth < ControlPick.WrapperDepth; at = at.Parent, depth++)
        {
            names.AddRange(NameAttributes.Select(at.Attribute).OfType<string>());
        }

        return names;
    }

    private static bool IsDrawn(HtmlNode node)
    {
        if (node.Name == "input" && string.Equals(node.Attribute("type"), "hidden", StringComparison.OrdinalIgnoreCase)) return false;

        for (var at = node; at is { Kind: HtmlNodeKind.Element }; at = at.Parent)
        {
            if (at.Attribute("hidden") is not null) return false;
            if ((at.Attribute("class") ?? string.Empty).Contains("aok-hidden", StringComparison.Ordinal)) return false;
        }

        return true;
    }

    private static bool IsControl(HtmlNode node) =>
        node.Name is "input" or "button" or "select" or "textarea" || node.Attribute("role") == "button"
        || (node.Name == "a" && (node.Attribute("class") ?? string.Empty).Contains("button", StringComparison.OrdinalIgnoreCase));

    private static bool IsPassword(HtmlNode node) =>
        node.Name == "input" && string.Equals(node.Attribute("type"), "password", StringComparison.OrdinalIgnoreCase);

    private static string Describe(HtmlNode node)
    {
        if (node.Attribute("id") is { } id) return $"{node.Name}#{id}";
        if (node.Attribute("aria-labelledby") is { } labelledBy) return $"{node.Name}[aria-labelledby={labelledBy}]";
        if (node.Attribute("name") is { } name) return $"{node.Name}[name={name}]";

        var first = (node.Attribute("class") ?? string.Empty).Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
        return first is null ? node.Name : $"{node.Name}.{first}";
    }
}

/// moves only when the adapter waits, by what it waits: a settle budget then reads as the seconds a live run would spend
internal sealed class StepClock(DateTimeOffset start) : TimeProvider
{
    public DateTimeOffset Start { get; } = start;

    public DateTimeOffset Now { get; private set; } = start;

    public TimeSpan Elapsed => Now - Start;

    public override DateTimeOffset GetUtcNow() => Now;

    public void Advance(TimeSpan by) => Now += by;
}

/// amazon.nl has no callback to wait for: every wait passes the time it asked for and sees nothing
internal sealed class ClockedWaiter(StepClock clock) : IRedirectWaiter
{
    public int Waits { get; private set; }

    public Task<string?> WaitAsync(TimeSpan timeout, CancellationToken ct)
    {
        Waits++;
        clock.Advance(timeout);
        return Task.FromResult<string?>(null);
    }
}

/// a page holding a secret yields no bytes, like the redactor: a picture back proves the password left the DOM first
internal sealed class AmazonStubBrowser : IBrowserLease
{
    private static readonly byte[] Png = [0x89, 0x50, 0x4E, 0x47];

    private readonly AmazonStubPage _page;

    public AmazonStubBrowser(AmazonStubPage page) => _page = page;

    public bool Started => true;

    public int Captures { get; private set; }

    public CropRegion? LastCrop { get; private set; }

    public Task<byte[]> ScreenshotAsync(CropRegion? crop, CancellationToken ct)
    {
        Captures++;
        LastCrop = crop;

        return Task.FromResult(_page.HoldsSecret ? Array.Empty<byte>() : Png);
    }

    public Task<Microsoft.Playwright.IPage> PageAsync(CancellationToken ct) => throw Refused();

    public Task<string> StorageStateAsync(CancellationToken ct) => throw Refused();

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    private static InvalidOperationException Refused() =>
        new("this test drives the page through the adapter's seam and must not start a browser");
}
