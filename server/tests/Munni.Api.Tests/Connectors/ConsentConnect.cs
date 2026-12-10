using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using BankConnector.Adapters.MockBank;

namespace Munni.Api.Tests.Connectors;

/// <summary>A consent at the stand-in aggregator, given at its bank's page: the relay keeps it for its scheduler.</summary>
internal static class ConsentConnect
{
    internal const string Provider = MockBankConsentAdapter.ProviderId;
    internal const string ReturnUrl = "https://app.test/gc-callback";

    internal static async Task<(string SessionId, Guid UserId)> ConnectAsync(ConnectorApiFactory factory, string sub, string connectionId)
    {
        using var client = factory.ClientFor(sub);
        using var response = await client.PostAsJsonAsync($"/connectors/{Provider}/login", new
        {
            connectionId,
            inputs = new Dictionary<string, string> { ["country"] = "NL", ["institution"] = MockBankConsentAdapter.Institution },
            config = new Dictionary<string, string> { ["return_url"] = ReturnUrl },
        });
        var view = await response.Content.ReadFromJsonAsync<JsonObject>();
        Assert.True(response.StatusCode is HttpStatusCode.OK or HttpStatusCode.Accepted, view!.ToJsonString());
        var sessionId = view["sessionId"]!.GetValue<string>();

        var awaiting = await AwaitStateAsync(client, sessionId, "awaiting_input");
        var challenge = Assert.IsType<JsonObject>(awaiting["challenge"]);
        Assert.Equal("redirect", challenge["type"]!.GetValue<string>());
        Assert.Equal(ReturnUrl + "*", challenge["returnPattern"]!.GetValue<string>());
        var code = challenge["code"]!.GetValue<string>();
        using var answered = await client.PostAsJsonAsync($"/connectors/{Provider}/login/{sessionId}/answer",
            new { challengeId = challenge["id"]!.GetValue<string>(), value = $"{ReturnUrl}?ref={code}" });
        Assert.True(answered.IsSuccessStatusCode, await answered.Content.ReadAsStringAsync());
        await AwaitStateAsync(client, sessionId, "active");
        return (sessionId, factory.Read(db => db.Users.Single(u => u.Sub == sub).Id));
    }

    private static async Task<JsonObject> AwaitStateAsync(HttpClient client, string sessionId, string state)
    {
        JsonObject? last = null;
        for (var i = 0; i < 150; i++)
        {
            last = await client.GetFromJsonAsync<JsonObject>($"/connectors/{Provider}/login/{sessionId}");
            if (last!["state"]?.GetValue<string>() == state) return last;
            await Task.Delay(100);
        }
        Assert.Fail($"session never reached '{state}': {last?.ToJsonString()}");
        throw new UnreachableException();
    }
}
