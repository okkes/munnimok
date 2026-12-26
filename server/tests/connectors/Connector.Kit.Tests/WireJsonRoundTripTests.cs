using System.Text.Json;
using Connector.Kit;
using Connector.Kit.AgentProtocol;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Normalization;
using Connector.Kit.Security;
using Xunit;

namespace Connector.Kit.Tests;

// control plane and agent must encode the protocol identically: ResourceRequest lacked [JsonPropertyName], so every
// agent-served fetch failed to deserialize and sat queued, while logins (Request null) kept working
public sealed class WireJsonRoundTripTests
{
    [Fact]
    public void ResourceRequest_round_trips_through_the_canonical_encoding()
    {
        var request = new ResourceRequest
        {
            ResourceId = "receipts",
            Since = new DateOnly(2026, 1, 1),
            Until = new DateOnly(2026, 7, 1),
            Selections = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal)
            {
                ["include"] = ["items"],
                ["accounts"] = ["savings", "credit_card"],
            },
        };

        var json = JsonSerializer.Serialize(request, ConnectorWireJson.Options);
        var back = JsonSerializer.Deserialize<ResourceRequest>(json, ConnectorWireJson.Options);

        Assert.NotNull(back);
        Assert.Equal("receipts", back.ResourceId);
        Assert.Equal(request.Since, back.Since);
        Assert.Equal(["items"], back.Include);
        Assert.Equal(["savings", "credit_card"], back.Accounts);
    }

    [Fact]
    public void The_wire_uses_snake_case_for_properties_without_an_explicit_name()
    {
        var json = JsonSerializer.Serialize(
            new ResourceRequest { ResourceId = "receipts" }, ConnectorWireJson.Options);

        Assert.Contains("\"resource_id\"", json, StringComparison.Ordinal);
        Assert.DoesNotContain("\"resourceId\"", json, StringComparison.Ordinal);
    }

    [Fact]
    public void A_leased_fetch_job_round_trips()
    {
        var job = new LeasedJob
        {
            JobId = Ids.New(Ids.Job),
            SessionId = Ids.New(Ids.Session),
            Provider = "ah",
            Kind = JobKind.Fetch,
            Material = new SessionMaterial { RefreshToken = "rt", DeviceId = "dev" },
            Config = new Dictionary<string, string>(StringComparer.Ordinal) { ["country"] = "NL" },
            Request = new ResourceRequest
            {
                ResourceId = "receipts",
                Since = new DateOnly(2026, 1, 1),
                Selections = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal)
                {
                    ["include"] = ["items"],
                },
            },
            LeaseExpiresAt = DateTimeOffset.UtcNow.AddMinutes(2),
        };

        var json = JsonSerializer.Serialize(job, ConnectorWireJson.Options);
        var back = JsonSerializer.Deserialize<LeasedJob>(json, ConnectorWireJson.Options);

        Assert.NotNull(back);
        Assert.Equal(JobKind.Fetch, back.Kind);
        Assert.NotNull(back.Request);
        Assert.Equal("receipts", back.Request.ResourceId);
        Assert.True(back.Request.WantsItems);
        Assert.Equal("rt", back.Material?.RefreshToken);
        Assert.Equal("NL", back.Config["country"]);
    }

    [Fact]
    public void A_leased_login_job_carries_no_request()
    {
        var job = new LeasedJob
        {
            JobId = Ids.New(Ids.Job),
            SessionId = Ids.New(Ids.Session),
            Provider = "ah",
            Kind = JobKind.Login,
            Inputs = new Dictionary<string, string>(StringComparer.Ordinal) { ["username"] = "u" },
            LeaseExpiresAt = DateTimeOffset.UtcNow.AddMinutes(2),
        };

        var back = JsonSerializer.Deserialize<LeasedJob>(
            JsonSerializer.Serialize(job, ConnectorWireJson.Options), ConnectorWireJson.Options);

        Assert.NotNull(back);
        Assert.Null(back.Request);
        Assert.Equal("u", back.Inputs["username"]);
    }

    [Theory]
    [InlineData(JobState.AwaitingInput, "awaiting_input")]
    [InlineData(JobState.Succeeded, "succeeded")]
    public void Enums_are_snake_case(JobState state, string expected)
    {
        Assert.Equal($"\"{expected}\"", JsonSerializer.Serialize(state, ConnectorWireJson.Options));
    }

    [Fact]
    public void Provider_runtime_survives_the_round_trip()
    {
        var json = JsonSerializer.Serialize(ProviderRuntime.BrowserOnce, ConnectorWireJson.Options);
        Assert.Equal("\"browser_once\"", json);
        Assert.Equal(ProviderRuntime.BrowserOnce,
            JsonSerializer.Deserialize<ProviderRuntime>(json, ConnectorWireJson.Options));
    }

    // an older agent states a total on every receipt, a verdict on every one, and nothing about worked-out lines
    [Fact]
    public void An_older_agent_s_job_result_with_receipts_still_reads()
    {
        const string result =
            """{"receipts":[{"id":"rcp_1","external_id":"r-1","merchant":{"id":"m","name":"Winkel"},"purchased_at":"2026-07-19T17:42:00+02:00","total":{"value":1000,"currency":"EUR"},"reconciled":true,"total_is_derived":false,"items":[{"name":"Kaas","total":{"value":1000,"currency":"EUR"}}]}]}""";

        var back = JsonSerializer.Deserialize<JobResultRequest>(result, ConnectorWireJson.Options);

        var receipt = Assert.Single(back!.Receipts);
        Assert.Equal(1_000, receipt.Total?.Value);
        Assert.True(receipt.Reconciled);
        Assert.Null(receipt.Currency);
        Assert.False(Assert.Single(receipt.Items).TotalIsDerived);
    }

    // a receipt whose total is missing still travels: absent on the wire, with the currency the source stated
    [Fact]
    public void A_receipt_without_a_total_round_trips_with_its_currency_and_no_verdict()
    {
        var receipt = new Receipt
        {
            Id = "rcp_1",
            ExternalId = "r-1",
            Merchant = new Merchant { Id = "m", Name = "Winkel" },
            PurchasedAt = new DateTimeOffset(2026, 7, 19, 17, 42, 0, TimeSpan.FromHours(2)),
            Currency = "EUR",
            Items = [new ReceiptItem { Name = "Kaas" }],
        };

        var json = JsonSerializer.Serialize(new JobResultRequest { Receipts = [receipt] }, ConnectorWireJson.Options);
        var back = Assert.Single(JsonSerializer.Deserialize<JobResultRequest>(json, ConnectorWireJson.Options)!.Receipts);

        Assert.DoesNotContain("\"total\"", json, StringComparison.Ordinal);
        Assert.DoesNotContain("\"reconciled\"", json, StringComparison.Ordinal);
        Assert.Contains("\"currency\":\"EUR\"", json, StringComparison.Ordinal);
        Assert.Null(back.Total);
        Assert.Equal("EUR", back.Currency);
        Assert.Null(Assert.Single(back.Items).Total);
    }

    // agents and the control plane deploy apart: a receipt without a state is written, and read, as it was before
    [Theory]
    [InlineData(null)]
    [InlineData(ReceiptOrderStates.Confirmed)]
    [InlineData(ReceiptOrderStates.Pending)]
    [InlineData(ReceiptOrderStates.Cancelled)]
    [InlineData(ReceiptOrderStates.Refunded)]
    [InlineData(ReceiptOrderStates.Unknown)]
    public void A_receipt_s_order_state_round_trips_and_is_absent_when_none_is_stated(string? state)
    {
        var receipt = new Receipt
        {
            Id = "rcp_1",
            ExternalId = "r-1",
            Merchant = new Merchant { Id = "m", Name = "Winkel" },
            PurchasedAt = new DateTimeOffset(2026, 7, 19, 17, 42, 0, TimeSpan.FromHours(2)),
            Total = Money.Eur(1_000),
            OrderState = state,
        };

        var json = JsonSerializer.Serialize(new JobResultRequest { Receipts = [receipt] }, ConnectorWireJson.Options);
        var back = Assert.Single(JsonSerializer.Deserialize<JobResultRequest>(json, ConnectorWireJson.Options)!.Receipts);

        Assert.Equal(state is not null, json.Contains($"\"order_state\":\"{state}\"", StringComparison.Ordinal));
        Assert.Equal(state is null, !json.Contains("order_state", StringComparison.Ordinal));
        Assert.Equal(state, back.OrderState);
    }

    [Fact]
    public void The_order_states_are_the_closed_list_the_contract_documents()
    {
        Assert.Equal(["confirmed", "pending", "cancelled", "refunded", "unknown"], ReceiptOrderStates.All);
    }

    // dictionary keys are data (adapter inputs, provider config, provider ids): renaming them would corrupt a payload
    [Fact]
    public void Dictionary_keys_are_left_exactly_as_written()
    {
        var json = JsonSerializer.Serialize(
            new Dictionary<string, string>(StringComparer.Ordinal) { ["redirect_url"] = "x", ["userName"] = "y" },
            ConnectorWireJson.Options);

        Assert.Contains("\"redirect_url\"", json, StringComparison.Ordinal);
        Assert.Contains("\"userName\"", json, StringComparison.Ordinal);
    }
}
