using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;

namespace Munni.Api.Tests.Connectors;

internal static class SyncFollowing
{
    private static readonly string[] Counted = ["records", "receipts", "accounts", "transactions", "positions", "dropped"];

    private static readonly TimeSpan JobLimit = TimeSpan.FromSeconds(60);

    /// 200 inline or 202 with a job are both correct, and a collect may answer 202 with the NEXT pass's job: which
    /// arrives depends on load (the test host's one-second window makes 202 routine on CI). The answer is the sum of
    /// every step.
    public static async Task<JsonObject> SyncToTheEndAsync(
        this HttpClient client, string provider, string connectionId, string bundle, string? since = null)
    {
        using var sync = await client.PostAsJsonAsync($"/connectors/{provider}/sync", new { connectionId, bundle, since });
        var status = sync.StatusCode;
        var body = (await sync.Content.ReadFromJsonAsync<JsonObject>())!;
        if (status == HttpStatusCode.OK) return body;

        var sessionId = body["sessionId"]?.GetValue<string>();
        var ingested = Counted.ToDictionary(key => key, key => Count(body, key));
        var session = body["session"]?.DeepClone();
        while (status == HttpStatusCode.Accepted)
        {
            var jobId = body["jobId"]!.GetValue<string>();
            bundle = await JobAsync(client, provider, jobId) ?? bundle;
            using var collect = await client.PostAsJsonAsync($"/connectors/{provider}/jobs/{jobId}/collect", new { bundle, since });
            status = collect.StatusCode;
            body = (await collect.Content.ReadFromJsonAsync<JsonObject>())!;
            foreach (var key in Counted) ingested[key] += Count(body, key);
            if (body["session"] is JsonObject rotated)
            {
                session = rotated.DeepClone();
                bundle = rotated["bundle"]?.GetValue<string>() ?? bundle;
            }
        }
        Assert.True(status == HttpStatusCode.OK, body.ToJsonString());

        var sum = new JsonObject();
        foreach (var key in Counted) sum[key] = ingested[key];
        var answer = new JsonObject { ["sessionId"] = sessionId, ["state"] = "active", ["ingested"] = sum };
        if (session is not null) answer["session"] = session;
        return answer;
    }

    private static int Count(JsonObject body, string key) => body["ingested"]?[key]?.GetValue<int>() ?? 0;

    /// <summary>The bundle the job rotated, when it did: the collect after it has to carry that one.</summary>
    private static async Task<string?> JobAsync(HttpClient client, string provider, string jobId)
    {
        string? rotated = null;
        var clock = Stopwatch.StartNew();
        while (true)
        {
            var view = (await client.GetFromJsonAsync<JsonObject>($"/connectors/{provider}/jobs/{jobId}"))!;
            if (view["session"]?["bundle"]?.GetValue<string>() is { } fresh) rotated = fresh;
            var state = view["state"]!.GetValue<string>();
            if (state == "succeeded") return rotated;
            Assert.False(state is "failed" or "expired", view.ToJsonString());
            Assert.True(clock.Elapsed < JobLimit, view.ToJsonString());
            await Task.Delay(100);
        }
    }
}
