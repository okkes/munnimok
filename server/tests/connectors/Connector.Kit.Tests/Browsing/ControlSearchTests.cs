using System.Text.Json;
using Connector.Kit.Browsing;
using Xunit;

namespace Connector.Kit.Tests.Browsing;

// the browser only reports structure and ControlPick decides: a sign-in that pressed the passkey button beside its submit
// waited four minutes on a prompt nobody answered, so the rule that keeps it unpressed is proved here, offline
public sealed class ControlSearchTests
{
    private static readonly ControlSearch Submit = new(["#named", "input[type='submit']"]) { Avoid = ["passkey", "webauthn"] };

    private static ControlFacts Found(int selector, int nth, bool drawn = true, bool inForm = true, string[]? names = null) =>
        new() { Selector = selector, Nth = nth, Drawn = drawn, InForm = inForm, Names = names ?? [] };

    [Fact]
    public void The_selector_listed_first_wins_over_the_element_the_document_puts_first()
    {
        var pick = ControlPick.Choose(Submit, [Found(1, 0), Found(0, 2)]);

        Assert.NotNull(pick);
        Assert.Equal(0, pick.Selector);
        Assert.Equal(2, pick.Nth);
    }

    // unlike PageOps, where a hidden first match times its selector out: an undrawn twin ahead of the control costs nothing
    [Fact]
    public void An_undrawn_match_is_passed_over_for_the_next_drawn_one()
    {
        var pick = ControlPick.Choose(Submit, [Found(1, 0, drawn: false), Found(1, 1)]);

        Assert.Equal(1, pick?.Nth);
    }

    [Fact]
    public void A_control_outside_the_fields_form_is_never_taken()
    {
        var inForm = Submit with { InFormOf = ["input[type='password']"] };

        Assert.Null(ControlPick.Choose(inForm, [Found(1, 0, inForm: false)]));
        Assert.Equal(1, ControlPick.Choose(inForm, [Found(1, 0, inForm: false), Found(1, 1)])?.Nth);
    }

    [Theory]
    [InlineData("auth-passkey-signin-button-announce")]
    [InlineData("PassKey-wrapper")]
    [InlineData("webauthn-get")]
    public void A_word_that_rules_a_control_out_counts_on_the_control_and_on_its_wrappers(string name)
    {
        // the names run from the control up through its wrappers: the second is a wrapper's id
        var passkey = Found(1, 0, names: ["a-autoid-0-announce", name]);

        Assert.True(ControlPick.RuledOut(passkey, Submit.Avoid));
        Assert.Equal(1, ControlPick.Choose(Submit, [passkey, Found(1, 1, names: ["auth-signin-button-announce"])])?.Nth);
    }

    [Fact]
    public void A_control_whose_label_did_not_pass_the_searchs_words_is_never_taken()
    {
        var pick = ControlPick.Choose(Submit, [Found(0, 0) with { Says = false }, Found(1, 1)]);

        Assert.Equal(1, pick?.Nth);
    }

    [Fact]
    public void Nothing_that_qualifies_is_no_pick_rather_than_a_guess()
    {
        Assert.Null(ControlPick.Choose(Submit, [Found(0, 0, drawn: false), Found(1, 0, names: ["passkey"])]));
        Assert.Null(ControlPick.Choose(Submit, []));
    }

    [Fact]
    public void The_scripts_answer_is_read_and_an_entry_it_cannot_read_is_left_out()
    {
        var answer = JsonDocument.Parse("""
            [
              {"selector": 1, "nth": 0, "drawn": true, "inForm": true, "says": true, "names": ["a-autoid-0-announce", "passkey-wrapper"]},
              {"selector": 0, "drawn": true},
              null,
              {"selector": 0, "nth": 3, "drawn": false, "inForm": false, "names": [null, ""]}
            ]
            """).RootElement;

        var facts = ControlPick.Read(answer);

        Assert.Equal(2, facts.Count);

        string[] names = ["a-autoid-0-announce", "passkey-wrapper"];
        Assert.Equal(names, facts[0].Names);
        Assert.True(facts[0].Drawn && facts[0].InForm && facts[0].Says);
        Assert.False(facts[1].Drawn || facts[1].InForm || facts[1].Says);
        Assert.Empty(facts[1].Names);

        Assert.Empty(ControlPick.Read(JsonDocument.Parse("{}").RootElement));
    }

    [Theory]
    [InlineData("filled", FieldFill.Filled)]
    [InlineData("empty", FieldFill.Empty)]
    [InlineData("absent", FieldFill.Absent)]
    [InlineData(null, FieldFill.Absent)]
    public void A_fields_answer_is_one_of_three_words(string? answer, FieldFill expected) =>
        Assert.Equal(expected, ControlPick.ReadField(answer));

    // the scripts run only in a browser: what they may read is pinned here instead
    [Fact]
    public void The_scripts_read_no_text_and_hand_back_no_value()
    {
        foreach (var script in new[] { ControlPick.FieldScript, PageControls.Script })
        {
            Assert.DoesNotContain("textContent", script, StringComparison.Ordinal);
            Assert.DoesNotContain("innerText", script, StringComparison.Ordinal);
            Assert.DoesNotContain("innerHTML", script, StringComparison.Ordinal);
        }

        // a label is read to be compared in the page: what goes out is whether it passed, and of the inputs only a button's caption is read
        Assert.Contains(
            "facts.push({ selector: i, nth: n, drawn: drawn(el), inForm: inForm(el), says: true, names: names(el) })",
            ControlPick.FactsScript, StringComparison.Ordinal);
        Assert.Single(ControlPick.FactsScript.Split("facts.push").Skip(1));
        Assert.Equal(
            "['submit', 'button'].includes(el.type) ? el.value : ''",
            ControlPick.FactsScript[ControlPick.FactsScript.IndexOf("['submit'", StringComparison.Ordinal)..][..54]);
        Assert.Single(ControlPick.FactsScript.Split(".value").Skip(1));
        Assert.Contains("return el.value ? 'filled' : 'empty'", ControlPick.FieldScript, StringComparison.Ordinal);
        Assert.Contains("control.empty = el.value.length === 0", PageControls.Script, StringComparison.Ordinal);
    }
}
