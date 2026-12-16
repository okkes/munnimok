using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Connector.Kit.Normalization;

namespace Connector.Kit.Browsing;

// what an operator reads when a step nobody has seen ends without a verdict: which controls it draws, by structure only.
// Never a value (a password field says only whether it is empty), never a text, never the query string or a host
public static partial class PageControls
{
    /// <summary>The most controls described; the rest are counted, so a cut list cannot pass for a complete one.</summary>
    public const int Cap = 30;

    private const int TokenLength = 60;

    public const string Script = """
    (cap) => {
      const drawn = el => !!(el.offsetParent || el.getClientRects().length);
      const attr = (el, a) => el.getAttribute(a) || null;
      const path = el => { try { return el.tagName === 'A' ? new URL(el.href).pathname : null; } catch (e) { return null; } };
      const all = [...document.querySelectorAll('input, button, select, textarea, [role=button], a[class*=button i]')]
        .filter(el => drawn(el) && (attr(el, 'type') || '').toLowerCase() !== 'hidden');
      const controls = all.slice(0, cap).map(el => {
        const type = (attr(el, 'type') || '').toLowerCase();
        const form = el.form || el.closest('form');
        const control = {
          tag: el.tagName.toLowerCase(), type: type || null, id: el.id || null, name: attr(el, 'name'),
          labelledBy: attr(el, 'aria-labelledby'), form: form ? (form.id || attr(form, 'name')) : null, to: path(el),
        };
        if (type === 'password') control.empty = el.value.length === 0;
        return control;
      });
      return { controls, more: all.length - controls.length };
    }
    """;

    [GeneratedRegex(@"\d{4,}")]
    private static partial Regex DigitRun { get; }

    [GeneratedRegex(@"^[A-Za-z0-9_\-:.{}]+$")]
    private static partial Regex Plain { get; }

    // only named keys are read, and every token is checked again here: a page that put an address in an id still says nothing
    public static string Describe(JsonElement read)
    {
        var described = read.Items("controls").Objects().Select(One).ToList();
        var more = read.Int32("more") ?? 0;

        var text = new StringBuilder(described.Count == 0 ? "none drawn" : string.Join(", ", described));
        if (more > 0) text.Append("; ").Append(more).Append(" more not shown");

        return text.ToString();
    }

    /// <summary>The address's path, its long numbers masked: never the host, the query string or the fragment.</summary>
    public static string PathOf(string? url)
    {
        return Uri.TryCreate(url, UriKind.Absolute, out var address) ? Masked(address.AbsolutePath) : "(no address)";
    }

    private static string Masked(string path) =>
        string.Join('/', path.Split('/').Select(segment => segment.Length == 0 ? segment : Token(segment)));

    private static string One(JsonElement control)
    {
        var text = new StringBuilder(Token(control.Text("tag")) ?? "?");

        if (Token(control.Text("type")) is { } type) text.Append("[type=").Append(type).Append(']');
        if (Token(control.Text("id")) is { } id) text.Append('#').Append(id);
        if (Token(control.Text("name")) is { } name) text.Append("[name=").Append(name).Append(']');
        if (Token(control.Text("labelledBy")) is { } labelledBy) text.Append("[aria-labelledby=").Append(labelledBy).Append(']');
        if (control.Text("to") is { Length: > 0 } to) text.Append("[to=").Append(Masked(to)).Append(']');
        if (Token(control.Text("form")) is { } form) text.Append(" in form ").Append(form);

        if (control.Has("empty", out var empty)) text.Append(empty.ValueKind == JsonValueKind.True ? " (empty)" : " (filled)");

        return text.ToString();
    }

    // a token that is not a plain identifier is withheld whole: stripping characters out of an address would still carry it
    private static string? Token(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;

        var masked = DigitRun.Replace(raw.Trim(), "{n}");
        if (masked.Length > TokenLength) masked = masked[..TokenLength];

        return Plain.IsMatch(masked) ? masked : "(withheld)";
    }
}
