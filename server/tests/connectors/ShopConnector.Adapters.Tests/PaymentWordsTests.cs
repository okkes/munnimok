using System.Text.Json;
using ShopConnector.Adapters.Bol;
using ShopConnector.Adapters.Jumbo;
using ShopConnector.Adapters.LidlPlus;
using ShopConnector.Adapters.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// the method decides how a receipt is matched to a bank line, and a cash receipt is never matched:
// a short payment word found inside a longer, unrelated one names the wrong method
public sealed class PaymentWordsTests
{
    // one table for every shop: a word learned on one shop's receipt is known on every other's, and a gift card is a
    // card in name only, with no bank line to meet
    [Theory]
    [InlineData("iDEAL", "ideal")]
    [InlineData("Contant", "cash")]
    [InlineData("VISA", "card")]
    [InlineData("Bankpas", "card")]
    [InlineData("Betaalkaart", "card")]
    [InlineData("American Express", "card")]
    [InlineData("Cadeaukaart", "other")]
    [InlineData("Giftcard", "other")]
    public void Every_shop_reads_a_payment_word_the_same_way(string raw, string method)
    {
        using var detail = JsonDocument.Parse(JsonSerializer.Serialize(new { payments = new[] { new { type = raw } } }));

        Assert.Equal(method, PaymentWords.Method(raw));
        Assert.Equal(method, JumboReceipts.Method(raw));
        Assert.Equal(method, LidlPlusTicketParser.ParsePayment(detail.RootElement).Method);
    }

    [Fact]
    public void A_text_that_names_no_method_is_unknown_and_other_only_where_the_shop_says_so()
    {
        Assert.Null(PaymentWords.Method("Spinnaker pass"));
        Assert.Equal("other", PaymentWords.MethodOrOther("Spinnaker pass"));

        Assert.Null(PaymentWords.Method(" "));
        Assert.Null(PaymentWords.MethodOrOther(" "));
        Assert.Null(PaymentWords.MethodOrOther(null));
    }

    // bol keeps its two words of its own: pay-later settles days after the order and must not read as a missing payment
    [Theory]
    [InlineData("Achteraf betalen", "invoice")]
    [InlineData("Cadeaubon", "giftcard")]
    [InlineData("Bankpas", "card")]
    [InlineData("Contant", "cash")]
    public void Bol_adds_its_own_words_to_the_shared_table(string raw, string method) =>
        Assert.Equal(method, BolNormalize.Method(raw));

    [Theory]
    [InlineData("PIN", "card")]
    [InlineData("Pinbetaling", "card")]
    [InlineData("pin/maestro", "card")]
    [InlineData("Shopping voucher", "other")]
    [InlineData("Spinnaker pass", "other")]
    public void Jumbo_reads_pin_as_a_word_of_its_own(string raw, string method) =>
        Assert.Equal(method, JumboReceipts.Method(raw));

    [Theory]
    [InlineData("Pinpas", "card")]
    [InlineData("Shopping voucher", "other")]
    public void Bol_reads_pin_as_a_word_of_its_own(string raw, string method) =>
        Assert.Equal(method, BolNormalize.Method(raw));

    [Theory]
    [InlineData("Bar", "cash")]
    [InlineData("Bargeld", "cash")]
    [InlineData("Barclaycard", "card")]
    [InlineData("Shopping voucher", "other")]
    public void Lidl_reads_cash_and_pin_as_words_of_their_own(string raw, string method)
    {
        using var detail = JsonDocument.Parse(JsonSerializer.Serialize(new { payments = new[] { new { type = raw } } }));

        Assert.Equal(method, LidlPlusTicketParser.ParsePayment(detail.RootElement).Method);
    }
}
