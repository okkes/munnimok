using System.Text.Json;
using Connector.Kit.Normalization;

namespace Connector.Kit.Browsing;

// a bare first match clicks whatever the document puts first: a sign-in page that grew a passkey button beside its submit
// sent the password to a prompt nobody answers, so a control is named by the form it belongs to and the words that rule it out
public sealed record ControlSearch
{
    public ControlSearch(IReadOnlyList<string> selectors)
    {
        ArgumentNullException.ThrowIfNull(selectors);
        Selectors = selectors;
    }

    /// <summary>Tried in order; within one selector, its first qualifying match in document order.</summary>
    public IReadOnlyList<string> Selectors { get; }

    /// <summary>The field whose form must hold the control (its first drawn match); null searches the whole page.</summary>
    public IReadOnlyList<string>? InFormOf { get; init; }

    /// <summary>Words that rule a control out when its own or a wrapper's id, name or aria-labelledby carries one.</summary>
    public IReadOnlyList<string> Avoid { get; init; } = [];

    /// <summary>
    /// Words of which the control's own label must hold one, for a control nothing in the markup names; empty asks nothing.
    /// The page compares and answers yes or no: the label itself never leaves it.
    /// </summary>
    public IReadOnlyList<string> Says { get; init; } = [];

    /// <summary>Words that rule a control out when its label holds one; only read beside <see cref="Says"/>.</summary>
    public IReadOnlyList<string> NeverSays { get; init; } = [];
}

/// <summary>One element a selector matched, by structure only: never a value or a text.</summary>
public sealed record ControlFacts
{
    /// <summary>Which of the search's selectors matched it.</summary>
    public required int Selector { get; init; }

    /// <summary>Its place among that selector's matches, in document order.</summary>
    public required int Nth { get; init; }

    public bool Drawn { get; init; }

    /// <summary>In the form of the search's field; true for every element of a search that names no field.</summary>
    public bool InForm { get; init; } = true;

    /// <summary>Its label passed the search's words; true for every element of a search that names none.</summary>
    public bool Says { get; init; } = true;

    /// <summary>The id, name and aria-labelledby of the element and of its wrappers inside its form.</summary>
    public IReadOnlyList<string> Names { get; init; } = [];
}

/// <summary>Whether a field is drawn and holds anything, never what it holds.</summary>
public enum FieldFill
{
    Absent,

    Empty,

    Filled,
}

// the browser only reports structure and this decides, so the rule that keeps a passkey button unclicked runs offline
public static class ControlPick
{
    /// <summary>How far up a ruling-out word is looked for: a design system nests a submit two spans deep in a named wrapper.</summary>
    public const int WrapperDepth = 4;

    /// <summary>The most elements one selector reports: a selector matching more than this names nothing in particular.</summary>
    public const int PerSelector = 20;

    // structure only: ids, names and aria-labelledby leave the page, a value or a text never does. A label is compared in
    // the page and goes out as yes or no, and of the inputs only a button's caption is read, never what somebody typed
    public const string FactsScript = """
    ([selectors, field, depth, cap, says, neverSays]) => {
      const drawn = el => !!(el.offsetParent || el.getClientRects().length);
      const all = s => { try { return [...document.querySelectorAll(s)]; } catch (e) { return []; } };
      let form = null;
      for (const s of field || []) {
        const holder = all(s).find(drawn);
        if (holder) { form = holder.form || holder.closest('form'); break; }
      }
      const names = el => {
        const out = [];
        for (let n = el, i = 0; n && i < depth && n.tagName !== 'FORM'; n = n.parentElement, i++) {
          for (const a of ['id', 'name', 'aria-labelledby']) {
            const v = n.getAttribute(a);
            if (v) out.push(v);
          }
        }
        return out;
      };
      const inForm = el => !field || (form !== null && (el.form === form || form.contains(el)));
      const label = el => [
        el.innerText, ['submit', 'button'].includes(el.type) ? el.value : '', el.getAttribute('aria-label'),
        ...(el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.innerText),
      ].filter(Boolean).join(' ').toLowerCase();
      const passes = el => {
        if (!says.length) return true;
        const text = label(el);
        return says.some(w => text.includes(w.toLowerCase())) && !neverSays.some(w => text.includes(w.toLowerCase()));
      };
      const facts = [];
      selectors.forEach((s, i) => all(s).map((el, n) => [el, n]).filter(([el]) => passes(el)).slice(0, cap).forEach(([el, n]) =>
        facts.push({ selector: i, nth: n, drawn: drawn(el), inForm: inForm(el), says: true, names: names(el) })));
      return facts;
    }
    """;

    // the first drawn match per selector, as FactsScript finds the field: a hidden autofill twin ahead of the real field is skipped
    public const string FieldScript = """
    (selectors) => {
      const drawn = el => !!(el.offsetParent || el.getClientRects().length);
      for (const s of selectors) {
        let els;
        try { els = [...document.querySelectorAll(s)]; } catch (e) { continue; }
        const el = els.find(drawn);
        if (el) return el.value ? 'filled' : 'empty';
      }
      return 'absent';
    }
    """;

    public static ControlFacts? Choose(ControlSearch search, IEnumerable<ControlFacts> found)
    {
        ArgumentNullException.ThrowIfNull(search);
        ArgumentNullException.ThrowIfNull(found);

        return found
            .Where(facts => facts.Drawn && facts.InForm && facts.Says && !RuledOut(facts, search.Avoid))
            .OrderBy(facts => facts.Selector)
            .ThenBy(facts => facts.Nth)
            .FirstOrDefault();
    }

    public static bool RuledOut(ControlFacts facts, IReadOnlyList<string> avoid)
    {
        ArgumentNullException.ThrowIfNull(facts);
        ArgumentNullException.ThrowIfNull(avoid);

        return facts.Names.Any(name => avoid.Any(word => name.Contains(word, StringComparison.OrdinalIgnoreCase)));
    }

    /// <summary>FactsScript's answer; an entry it cannot read is left out rather than guessed at.</summary>
    public static IReadOnlyList<ControlFacts> Read(JsonElement answer) =>
        answer.ValueKind != JsonValueKind.Array
            ? []
            : [.. answer.EnumerateArray().Objects()
                .Where(entry => entry.Int32("selector") is not null && entry.Int32("nth") is not null)
                .Select(entry => new ControlFacts
                {
                    Selector = entry.Int32("selector")!.Value,
                    Nth = entry.Int32("nth")!.Value,
                    Drawn = entry.Flag("drawn"),
                    InForm = entry.Flag("inForm"),
                    Says = entry.Flag("says"),
                    Names = [.. entry.Items("names").Select(name => name.Text()).OfType<string>()],
                })];

    public static FieldFill ReadField(string? answer) => answer switch
    {
        "filled" => FieldFill.Filled,
        "empty" => FieldFill.Empty,
        _ => FieldFill.Absent,
    };
}
