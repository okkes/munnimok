using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Playwright;

namespace Connector.Kit.Browsing;

public enum DocumentAnswer
{
    Unanswered,

    Answered,

    Failed,
}

/// <summary>One request for the page's own document: its method and path, never a query, a header or a body.</summary>
public sealed record DocumentCall(string Method, string Path, DocumentAnswer Answer, int? Status, string? Failure, TimeSpan Took);

// what a page did on the wire since a press whose effect is in doubt: the page alone cannot tell "nothing was sent" from
// "sent, and the answer is still on its way". Structure only, so it may stand in an operator's diagnosis
public sealed partial record PageTraffic
{
    private const int Shown = 6;

    private const int ErrorLength = 140;

    public IReadOnlyList<DocumentCall> Documents { get; init; } = [];

    public int Others { get; init; }

    public int OthersUnanswered { get; init; }

    public int OthersFailed { get; init; }

    /// <summary>The first few failed sub-requests: kind, site, path and the browser's reason.</summary>
    public IReadOnlyList<string> Failures { get; init; } = [];

    /// <summary>How many of the other requests were of each kind, most first: a press that only loaded pictures asked the shop nothing.</summary>
    public IReadOnlyList<string> Kinds { get; init; } = [];

    /// <summary>The first few requests a script made itself: kind, method, site, path and how they were answered.</summary>
    public IReadOnlyList<string> Calls { get; init; } = [];

    /// <summary>Site and path of each frame inside the page: a challenge is usually one.</summary>
    public IReadOnlyList<string> Frames { get; init; } = [];

    public int ScriptErrors { get; init; }

    public IReadOnlyList<string> FirstErrors { get; init; } = [];

    /// <summary>The page asked for a new document: something left it.</summary>
    public bool Asked => Documents.Count > 0;

    /// <summary>The newest document request has no answer yet: a round trip is under way.</summary>
    public bool Unanswered => Documents.Count > 0 && Documents[^1].Answer is DocumentAnswer.Unanswered;

    [GeneratedRegex(@"https?://[^\s'""<>)]+")]
    private static partial Regex Address { get; }

    [GeneratedRegex(@"\S+@\S+")]
    private static partial Regex Mailbox { get; }

    [GeneratedRegex(@"\s+")]
    private static partial Regex Blank { get; }

    public string Describe()
    {
        var text = new StringBuilder();

        text.Append(Documents.Count == 0
            ? "no document was asked for"
            : "documents: " + string.Join(", ", Documents.Take(Shown).Select(One)));

        if (Documents.Count > Shown) text.Append(Invariant($" and {Documents.Count - Shown} more"));

        text.Append(Invariant($"; {Others} other request(s), {OthersUnanswered} unanswered, {OthersFailed} failed"));
        if (Failures.Count > 0) text.Append(" (").Append(string.Join(", ", Failures)).Append(')');
        if (Kinds.Count > 0) text.Append("; kinds: ").Append(string.Join(", ", Kinds));
        if (Calls.Count > 0) text.Append("; scripts asked: ").Append(string.Join(", ", Calls));

        text.Append("; frames: ").Append(Frames.Count == 0 ? "none" : string.Join(", ", Frames));

        text.Append(Invariant($"; script errors: {ScriptErrors}"));
        if (FirstErrors.Count > 0) text.Append(" (").Append(string.Join(" | ", FirstErrors)).Append(')');

        return text.ToString();
    }

    /// <summary>The site (the host's last two labels) and the masked path: enough to name a vendor, never a query.</summary>
    public static string SiteAndPath(string? url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var address) || address.Host.Length == 0) return "(no address)";

        var labels = address.Host.Split('.');
        var site = labels.Length <= 2 ? address.Host : string.Join('.', labels[^2..]);
        return site + PageControls.PathOf(url);
    }

    // a script's own words, cut short: an address inside them loses its query, and anything shaped like a mailbox goes whole
    public static string Error(string? raw)
    {
        var text = Address.Replace(raw ?? string.Empty, match => SiteAndPath(match.Value));
        text = Blank.Replace(Mailbox.Replace(text, "(withheld)"), " ").Trim();
        return text.Length > ErrorLength ? text[..ErrorLength] : text;
    }

    private static string One(DocumentCall call)
    {
        var took = Invariant($"{call.Took.TotalSeconds:0.0}s");
        return call.Answer switch
        {
            DocumentAnswer.Answered => Invariant($"{call.Method} {call.Path} answered {call.Status} after {took}"),
            DocumentAnswer.Failed => Invariant($"{call.Method} {call.Path} failed after {took} ({call.Failure})"),
            _ => Invariant($"{call.Method} {call.Path} unanswered for {took}"),
        };
    }

    private static string Invariant(FormattableString text) => text.ToString(CultureInfo.InvariantCulture);
}

// the browser half: listens from the mark on and answers in memory. Handlers only count: Playwright raises them on its
// own dispatch, where a slow or throwing handler holds every other event back
internal sealed class PageTrafficWatch
{
    private const int Kept = 12;

    private const int FailuresKept = 3;

    private const int ErrorsKept = 3;

    private const int CallsKept = 8;

    private readonly IPage _page;
    private readonly Lock _gate = new();
    private readonly List<Entry> _documents = [];
    private readonly HashSet<IRequest> _open = [];
    private readonly List<string> _failures = [];
    private readonly List<string> _errors = [];
    private readonly List<CallEntry> _calls = [];
    private readonly Dictionary<string, int> _kinds = new(StringComparer.Ordinal);
    private int _others;
    private int _othersFailed;
    private int _scriptErrors;
    private bool _attached;

    public PageTrafficWatch(IPage page) => _page = page;

    public void Mark()
    {
        lock (_gate)
        {
            _documents.Clear();
            _open.Clear();
            _failures.Clear();
            _errors.Clear();
            _calls.Clear();
            _kinds.Clear();
            _others = 0;
            _othersFailed = 0;
            _scriptErrors = 0;

            if (_attached) return;
            _attached = true;
        }

        _page.Request += OnRequest;
        _page.Response += OnResponse;
        _page.RequestFinished += OnFinished;
        _page.RequestFailed += OnFailed;
        _page.Console += OnConsole;
        _page.PageError += OnPageError;
    }

    public PageTraffic Read()
    {
        var now = Stopwatch.GetTimestamp();
        var frames = Frames();

        lock (_gate)
        {
            return new PageTraffic
            {
                Documents = [.. _documents.Select(entry => entry.Call(now))],
                Others = _others,
                OthersUnanswered = _open.Count,
                OthersFailed = _othersFailed,
                Failures = [.. _failures],
                Kinds = [.. _kinds.OrderByDescending(kind => kind.Value).ThenBy(kind => kind.Key, StringComparer.Ordinal).Select(kind => $"{kind.Value} {kind.Key}")],
                Calls = [.. _calls.Select(call => call.Describe())],
                Frames = frames,
                ScriptErrors = _scriptErrors,
                FirstErrors = [.. _errors],
            };
        }
    }

    private List<string> Frames()
    {
        try
        {
            var main = _page.MainFrame;
            return [.. _page.Frames.Where(frame => !ReferenceEquals(frame, main)).Take(Kept).Select(frame => PageTraffic.SiteAndPath(frame.Url))];
        }
        catch (Exception ex) when (PageOps.IsSelectorMiss(ex))
        {
            return [];
        }
    }

    private void OnRequest(object? sender, IRequest request)
    {
        var document = IsDocument(request);
        var kind = request.ResourceType;

        lock (_gate)
        {
            if (!document)
            {
                _others++;
                _open.Add(request);
                _kinds[kind] = _kinds.GetValueOrDefault(kind) + 1;

                // what a script asks the shop is where a press that moved no document went
                if (kind is "xhr" or "fetch" && _calls.Count < CallsKept)
                {
                    _calls.Add(new CallEntry(request, $"{kind} {request.Method} {PageTraffic.SiteAndPath(request.Url)}"));
                }

                return;
            }

            if (_documents.Count < Kept) _documents.Add(new Entry(request, Stopwatch.GetTimestamp()));
        }
    }

    private void OnResponse(object? sender, IResponse response)
    {
        lock (_gate)
        {
            if (_calls.FirstOrDefault(call => ReferenceEquals(call.Request, response.Request)) is { } asked)
            {
                asked.Status = response.Status;
                return;
            }

            if (_documents.FirstOrDefault(entry => ReferenceEquals(entry.Request, response.Request)) is not { } entry) return;

            entry.Status = response.Status;
            entry.Ended = Stopwatch.GetTimestamp();
        }
    }

    private void OnFinished(object? sender, IRequest request)
    {
        lock (_gate) _open.Remove(request);
    }

    private void OnFailed(object? sender, IRequest request)
    {
        var reason = request.Failure ?? "no reason given";

        lock (_gate)
        {
            if (_documents.FirstOrDefault(entry => ReferenceEquals(entry.Request, request)) is { } entry)
            {
                entry.Failure = reason;
                entry.Ended = Stopwatch.GetTimestamp();
                return;
            }

            if (!_open.Remove(request)) return;

            if (_calls.FirstOrDefault(call => ReferenceEquals(call.Request, request)) is { } asked) asked.Failed = true;

            _othersFailed++;
            if (_failures.Count < FailuresKept) _failures.Add($"{request.ResourceType} {PageTraffic.SiteAndPath(request.Url)} {reason}");
        }
    }

    private void OnConsole(object? sender, IConsoleMessage message)
    {
        if (message.Type == "error") Script(message.Text);
    }

    private void OnPageError(object? sender, string error) => Script(error);

    private void Script(string text)
    {
        lock (_gate)
        {
            _scriptErrors++;
            if (_errors.Count < ErrorsKept) _errors.Add(PageTraffic.Error(text));
        }
    }

    // a worker's request has no frame to ask for, and asking throws
    private bool IsDocument(IRequest request)
    {
        try
        {
            return request.IsNavigationRequest && ReferenceEquals(request.Frame, _page.MainFrame);
        }
        catch (Exception ex) when (PageOps.IsSelectorMiss(ex))
        {
            return false;
        }
    }

    private sealed class CallEntry(IRequest request, string face)
    {
        public IRequest Request { get; } = request;

        public int? Status { get; set; }

        public bool Failed { get; set; }

        public string Describe() => (Failed, Status) switch
        {
            (true, _) => $"{face} failed",
            (false, { } status) => string.Create(CultureInfo.InvariantCulture, $"{face} answered {status}"),
            _ => $"{face} unanswered",
        };
    }

    private sealed class Entry(IRequest request, long started)
    {
        public IRequest Request { get; } = request;

        public int? Status { get; set; }

        public string? Failure { get; set; }

        public long? Ended { get; set; }

        public DocumentCall Call(long now)
        {
            var answer = (Failure, Status) switch
            {
                (not null, _) => DocumentAnswer.Failed,
                (null, null) => DocumentAnswer.Unanswered,
                _ => DocumentAnswer.Answered,
            };

            return new DocumentCall(
                Request.Method, PageControls.PathOf(Request.Url), answer, Status, Failure, Stopwatch.GetElapsedTime(started, Ended ?? now));
        }
    }
}
