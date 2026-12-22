using System.Text.Json;
using ShopConnector.Adapters.Bol;
using ShopConnector.Adapters.Jumbo;
using ShopConnector.Adapters.LidlPlus;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// the method decides how a receipt is matched to a bank line, and a cash receipt is never matched:
// a short payment word found inside a longer, unrelated one names the wrong method
public sealed class PaymentWordsTests
{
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
