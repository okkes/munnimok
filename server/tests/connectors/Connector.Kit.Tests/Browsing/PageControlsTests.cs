using System.Text.Json;
using Connector.Kit.Browsing;
using Xunit;

namespace Connector.Kit.Tests.Browsing;

// the diagnosis lands in an error detail an operator reads: structure only, so the reader (the half that decides what
// leaves) is tested; the script runs in a browser and is unreachable offline
public sealed class PageControlsTests
{
    private static JsonElement Read(string json) => JsonDocument.Parse(json).RootElement;

    // asserted whole: a description that dropped the form or the field's state would still hold every looser substring
    [Fact]
    public void A_password_step_reads_as_its_controls_their_forms_and_whether_the_field_is_empty()
    {
        var described = PageControls.Describe(Read("""
            {"controls": [
              {"tag": "input", "type": "submit", "id": null, "name": null, "labelledBy": "auth-passkey-button-announce", "form": "signIn"},
              {"tag": "input", "type": "password", "id": "ap_password", "name": "password", "labelledBy": null, "form": "signIn", "empty": false},
              {"tag": "button", "type": "submit", "id": "go", "name": null, "labelledBy": null, "form": null}
            ], "more": 0}
            """));

        Assert.Equal(
            "input[type=submit][aria-labelledby=auth-passkey-button-announce] in form signIn, "
            + "input[type=password]#ap_password[name=password] in form signIn (filled), "
            + "button[type=submit]#go",
            described);
    }

    // #734: the one way on was a link drawn as a button, and the description named only the button beside it
    [Fact]
    public void A_link_drawn_as_a_button_says_where_it_leads_without_the_long_numbers_in_it()
    {
        var described = PageControls.Describe(Read("""
            {"controls": [{"tag": "a", "type": null, "id": null, "form": null, "to": "/ax/claim/password/12345678"}]}
            """));

        Assert.Equal("a[to=/ax/claim/password/{n}]", described);
    }

    // a page can put anything in an id; a token that is not a plain identifier is withheld whole, not stripped
    [Fact]
    public void An_attribute_holding_an_address_or_words_is_withheld()
    {
        var described = PageControls.Describe(Read("""
            {"controls": [
              {"tag": "input", "type": "text", "id": "claim-shopper@example.test", "name": "Sign in now"},
              {"tag": "input", "type": "text", "id": "row-123456789"}
            ]}
            """));

        Assert.Equal("input[type=text]#(withheld)[name=(withheld)], input[type=text]#row-{n}", described);
        Assert.DoesNotContain("example", described, StringComparison.Ordinal);
    }

    [Fact]
    public void Only_the_named_keys_are_read_so_a_value_or_a_text_in_the_answer_goes_nowhere()
    {
        var described = PageControls.Describe(Read("""
            {"controls": [{"tag": "input", "type": "password", "value": "made-up secret", "text": "Inloggen", "empty": true}]}
            """));

        Assert.Equal("input[type=password] (empty)", described);
    }

    [Fact]
    public void A_cut_list_says_so()
    {
        Assert.Equal("input; 4 more not shown", PageControls.Describe(Read("""{"controls": [{"tag": "input"}], "more": 4}""")));
        Assert.Equal("none drawn", PageControls.Describe(Read("{}")));
    }

    [Theory]
    [InlineData("https://shop.example.test/ax/claim?arb=made-up&email=shopper%40example.test#top", "/ax/claim")]
    [InlineData("https://shop.example.test/your-orders/123-4567890-1234567/invoice", "/your-orders/123-{n}-{n}/invoice")]
    [InlineData("https://shop.example.test/", "/")]
    [InlineData("about:blank", "blank")]
    [InlineData("not an address", "(no address)")]
    [InlineData(null, "(no address)")]
    public void An_address_is_reduced_to_its_path(string? url, string expected) =>
        Assert.Equal(expected, PageControls.PathOf(url));
}
