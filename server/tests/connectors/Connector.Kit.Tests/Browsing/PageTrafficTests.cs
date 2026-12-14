using Connector.Kit.Browsing;
using Xunit;

namespace Connector.Kit.Tests.Browsing;

// the description lands in a run's record an operator reads: what it may say, and what it must never carry, is decided
// here; which requests a press starts is the browser's and is tested where a browser runs
public sealed class PageTrafficTests
{
    // asserted whole: a description that dropped a part would still hold every looser substring
    [Fact]
    public void A_round_trip_reads_as_its_documents_the_other_requests_the_frames_and_the_script_errors()
    {
        var traffic = new PageTraffic
        {
            Documents =
            [
                new DocumentCall("POST", "/ax/claim", DocumentAnswer.Answered, 302, null, TimeSpan.FromMilliseconds(840)),
                new DocumentCall("GET", "/ap/cvf/request", DocumentAnswer.Failed, null, "net::ERR_ABORTED", TimeSpan.FromSeconds(10)),
                new DocumentCall("POST", "/ax/claim", DocumentAnswer.Unanswered, null, null, TimeSpan.FromSeconds(24.26)),
            ],
            Others = 12,
            OthersUnanswered = 3,
            OthersFailed = 1,
            Failures = ["xhr vendor.test/token net::ERR_FAILED"],
            Frames = ["vendor.test/widget"],
            ScriptErrors = 2,
            FirstErrors = ["ReferenceError: PublicKeyCredential is not defined"],
        };

        Assert.Equal(
            "documents: POST /ax/claim answered 302 after 0.8s, GET /ap/cvf/request failed after 10.0s (net::ERR_ABORTED), "
            + "POST /ax/claim unanswered for 24.3s; 12 other request(s), 3 unanswered, 1 failed (xhr vendor.test/token net::ERR_FAILED); "
            + "frames: vendor.test/widget; script errors: 2 (ReferenceError: PublicKeyCredential is not defined)",
            traffic.Describe());

        Assert.True(traffic.Asked);
        Assert.True(traffic.Unanswered);
    }

    [Fact]
    public void A_press_that_moved_nothing_says_so()
    {
        var traffic = new PageTraffic();

        Assert.Equal(
            "no document was asked for; 0 other request(s), 0 unanswered, 0 failed; frames: none; script errors: 0",
            traffic.Describe());

        Assert.False(traffic.Asked);
        Assert.False(traffic.Unanswered);
    }

    /// #734: a press that asked for no document went somewhere; which kinds of request it made, and what a script asked
    /// the shop itself, is where
    [Fact]
    public void A_press_a_script_took_names_the_kinds_of_request_and_what_the_script_asked()
    {
        var traffic = new PageTraffic
        {
            Others = 9,
            Kinds = ["6 image", "2 fetch", "1 ping"],
            Calls = ["fetch POST shop.test/ax/claim/validate answered 200", "fetch GET vendor.test/token unanswered"],
        };

        Assert.Equal(
            "no document was asked for; 9 other request(s), 0 unanswered, 0 failed; kinds: 6 image, 2 fetch, 1 ping; "
            + "scripts asked: fetch POST shop.test/ax/claim/validate answered 200, fetch GET vendor.test/token unanswered; "
            + "frames: none; script errors: 0",
            traffic.Describe());
    }

    [Fact]
    public void Only_the_newest_document_decides_whether_an_answer_is_still_on_its_way()
    {
        var superseded = new PageTraffic
        {
            Documents =
            [
                new DocumentCall("POST", "/signin", DocumentAnswer.Unanswered, null, null, TimeSpan.FromSeconds(3)),
                new DocumentCall("GET", "/orders", DocumentAnswer.Answered, 200, null, TimeSpan.FromSeconds(1)),
            ],
        };

        Assert.False(superseded.Unanswered);
    }

    [Fact]
    public void A_long_list_of_documents_is_cut_and_the_rest_counted()
    {
        var traffic = new PageTraffic
        {
            Documents = [.. Enumerable.Range(0, 8).Select(_ => new DocumentCall("GET", "/a", DocumentAnswer.Answered, 200, null, TimeSpan.Zero))],
        };

        Assert.Contains(" and 2 more; ", traffic.Describe(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("https://www.shop.test/ap/signin?arb=made-up#top", "shop.test/ap/signin")]
    [InlineData("https://a.b.challenge.vendor.test/widget/12345678/frame", "vendor.test/widget/{n}/frame")]
    [InlineData("http://localhost:4173/x", "localhost/x")]
    [InlineData("about:blank", "(no address)")]
    [InlineData(null, "(no address)")]
    public void An_address_is_named_by_its_site_and_masked_path_never_its_query(string? url, string expected) =>
        Assert.Equal(expected, PageTraffic.SiteAndPath(url));

    [Fact]
    public void A_scripts_own_words_lose_every_query_and_anything_shaped_like_a_mailbox_and_are_cut_short()
    {
        var error = PageTraffic.Error(
            "TypeError: cannot read token\n    at submit (https://static.shop.test/js/auth.js?v=made-up:1:200) for shopper@example.test "
            + new string('x', 300));

        Assert.StartsWith("TypeError: cannot read token at submit (shop.test/js/auth.js) for (withheld) xxx", error, StringComparison.Ordinal);
        Assert.Equal(140, error.Length);
        Assert.Equal(string.Empty, PageTraffic.Error(null));
    }
}
