using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;

namespace Munni.Api.Tests.Connectors;

public class ConnectorRetentionTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string Admin = "openid profile admin";

    [Fact]
    public async Task A_run_is_written_step_by_step_ended_once_and_listed_to_its_operator_alone()
    {
        using var user = factory.ClientFor("retention-plain-user");
        Assert.Equal(HttpStatusCode.Forbidden, (await user.GetAsync("/lab/bench/retention/runs")).StatusCode);

        using var operatorClient = factory.ClientFor("retention-operator", scope: Admin);

        using var malformed = await operatorClient.PostAsJsonAsync("/lab/bench/retention/runs", new { provider = "Mock Store", resource = "receipts" });
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);

        using var created = await operatorClient.PostAsJsonAsync("/lab/bench/retention/runs", new { provider = "mock-store-persistent", resource = "receipts", agentId = "agt_kitchen", agentName = "the kitchen laptop", label = "first pass" });
        var run = await created.Content.ReadFromJsonAsync<JsonObject>();
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var runId = run!["id"]!.GetValue<string>();
        Assert.StartsWith("lrr_", runId, StringComparison.Ordinal);
        Assert.Equal("running", run["state"]!.GetValue<string>());
        Assert.Equal("agt_kitchen", run["agentId"]!.GetValue<string>());
        Assert.Empty(run["steps"]!.AsArray());

        using var first = await operatorClient.PostAsJsonAsync($"/lab/bench/retention/runs/{runId}/steps", new { name = "sign-in", state = "running" });
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        using var again = await operatorClient.PostAsJsonAsync($"/lab/bench/retention/runs/{runId}/steps", new { name = "sign-in", state = "pass", detail = "active in 2.1 s", sessionId = "ses_r1", jobId = "job_r1" });
        var afterSignIn = await again.Content.ReadFromJsonAsync<JsonObject>();
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        var steps = afterSignIn!["steps"]!.AsArray();
        var signIn = Assert.Single(steps);
        Assert.Equal("pass", signIn!["state"]!.GetValue<string>());
        Assert.Equal("ses_r1", afterSignIn["sessionId"]!.GetValue<string>());

        using var fetch = await operatorClient.PostAsJsonAsync($"/lab/bench/retention/runs/{runId}/steps", new { name = "fetch", state = "fail", detail = "session_expired" });
        Assert.Equal(HttpStatusCode.OK, fetch.StatusCode);
        using var odd = await operatorClient.PostAsJsonAsync($"/lab/bench/retention/runs/{runId}/steps", new { name = "fetch", state = "maybe" });
        Assert.Equal(HttpStatusCode.BadRequest, odd.StatusCode);

        using var finished = await operatorClient.PostAsJsonAsync($"/lab/bench/retention/runs/{runId}/finish", new { state = "failed" });
        var ended = await finished.Content.ReadFromJsonAsync<JsonObject>();
        Assert.Equal(HttpStatusCode.OK, finished.StatusCode);
        Assert.Equal("failed", ended!["state"]!.GetValue<string>());
        Assert.Equal(2, ended["steps"]!.AsArray().Count);

        using var late = await operatorClient.PostAsJsonAsync($"/lab/bench/retention/runs/{runId}/steps", new { name = "kept-login", state = "pass" });
        Assert.Equal(HttpStatusCode.Conflict, late.StatusCode);

        var listed = await operatorClient.GetFromJsonAsync<JsonArray>("/lab/bench/retention/runs");
        Assert.Contains(listed!, r => r!["id"]!.GetValue<string>() == runId && r["state"]!.GetValue<string>() == "failed");

        var one = await operatorClient.GetFromJsonAsync<JsonObject>($"/lab/bench/retention/runs/{runId}");
        Assert.Equal("first pass", one!["label"]!.GetValue<string>());

        using var other = factory.ClientFor("retention-other-operator", scope: Admin);
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync($"/lab/bench/retention/runs/{runId}")).StatusCode);
        Assert.DoesNotContain((await other.GetFromJsonAsync<JsonArray>("/lab/bench/retention/runs"))!, r => r!["id"]!.GetValue<string>() == runId);

        using var removed = await operatorClient.DeleteAsync($"/lab/bench/retention/runs/{runId}");
        Assert.Equal(HttpStatusCode.NoContent, removed.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await operatorClient.GetAsync($"/lab/bench/retention/runs/{runId}")).StatusCode);
        Assert.Empty(factory.Read(db => db.LabRetentionRuns.Where(r => r.Id == runId).ToList()));
    }

    [Fact]
    public async Task A_test_release_wipes_a_free_slot_and_is_refused_on_a_slot_a_person_holds()
    {
        using var operatorClient = factory.ClientFor("retention-release-operator", scope: Admin);
        using var holder = factory.ClientFor("retention-slot-holder");

        var freeSlot = await factory.ControlPlane.EnrollPrivateSlotAsync("munni test retention slot 1");
        var freeRun = await StartRunAsync(operatorClient, freeSlot);
        using var wiped = await operatorClient.PostAsync($"/lab/bench/retention/runs/{freeRun}/release", null);
        Assert.Equal(HttpStatusCode.NoContent, wiped.StatusCode);
        var afterWipe = (await operatorClient.GetFromJsonAsync<JsonObject>("/lab/private-agents"))!["slots"]!.AsArray()
            .Single(s => s!["agent"]!["id"]!.GetValue<string>() == freeSlot)!;
        Assert.True(afterWipe["agent"]!["resetting"]!.GetValue<bool>());

        var heldSlot = await factory.ControlPlane.EnrollPrivateSlotAsync("munni test retention slot 2");
        using var asked = await holder.PostAsync("/connectors/private-agents/requests", null);
        var requestId = (await asked.Content.ReadFromJsonAsync<JsonObject>())!["id"]!.GetValue<string>();
        using var approved = await operatorClient.PostAsync($"/lab/private-agents/requests/{requestId}/approve", null);
        Assert.Equal(HttpStatusCode.OK, approved.StatusCode);
        Assert.Equal(heldSlot, (await holder.GetFromJsonAsync<JsonObject>("/connectors/private-agents/mine"))!["agent"]!["id"]!.GetValue<string>());

        var heldRun = await StartRunAsync(operatorClient, heldSlot);
        using var refused = await operatorClient.PostAsync($"/lab/bench/retention/runs/{heldRun}/release", null);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("held by a person: a test may not release it", (await refused.Content.ReadFromJsonAsync<JsonObject>())!["error"]!.GetValue<string>());
        Assert.Equal(heldSlot, (await holder.GetFromJsonAsync<JsonObject>("/connectors/private-agents/mine"))!["agent"]!["id"]!.GetValue<string>());

        using var unpinned = await operatorClient.PostAsJsonAsync("/lab/bench/retention/runs", new { provider = "mock-store-persistent", resource = "receipts" });
        var unpinnedRun = (await unpinned.Content.ReadFromJsonAsync<JsonObject>())!["id"]!.GetValue<string>();
        Assert.Equal(HttpStatusCode.BadRequest, (await operatorClient.PostAsync($"/lab/bench/retention/runs/{unpinnedRun}/release", null)).StatusCode);

        using var other = factory.ClientFor("retention-release-other", scope: Admin);
        Assert.Equal(HttpStatusCode.NotFound, (await other.PostAsync($"/lab/bench/retention/runs/{heldRun}/release", null)).StatusCode);

        // the management action stays: the operator may still take a held slot back on purpose
        using var taken = await operatorClient.PostAsync($"/lab/private-agents/{heldSlot}/release", null);
        Assert.Equal(HttpStatusCode.NoContent, taken.StatusCode);
        Assert.Null((await holder.GetFromJsonAsync<JsonObject>("/connectors/private-agents/mine"))!["agent"]);
    }

    private static async Task<string> StartRunAsync(HttpClient operatorClient, string agentId)
    {
        using var created = await operatorClient.PostAsJsonAsync("/lab/bench/retention/runs", new { provider = "mock-store-persistent", resource = "receipts", agentId, agentName = "a test slot" });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        return (await created.Content.ReadFromJsonAsync<JsonObject>())!["id"]!.GetValue<string>();
    }
}
