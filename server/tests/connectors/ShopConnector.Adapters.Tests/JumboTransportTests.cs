using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Connector.Kit.Errors;
using Connector.Kit.Security;
using ShopConnector.Adapters.Jumbo;
using ShopConnector.Adapters.Tests.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// Akamai fronts jumbo.com: 403, 502 and 504 are blocks, never credential failures
// reading them as one sends the user to reset a good password and is permanent for that session
public sealed class JumboTransportTests
{
    private static readonly JumboOptions Options = new();

    private static JumboGraphQlRequest Operation() => new()
    {
        OperationName = "GetOnlineOrdersAndStoreReceipts",
        Query = "query GetOnlineOrdersAndStoreReceipts { x }",
        Variables = new JsonObject
        {
            ["ordersInput"] = new JsonObject { ["offset"] = 0, ["limit"] = 10 },
            ["page"] = 0,
            ["pageSize"] = 10,
        },
    };

    [Theory]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.BadGateway)]
    [InlineData(HttpStatusCode.GatewayTimeout)]
    public async Task A_refusal_is_blocked_by_provider_and_never_invalid_credentials(HttpStatusCode status)
    {
        var handler = new StubHttpHandler((_, _) => Stub.Status(status));
        using var ctx = new FakeJobContext(handler) { Material = JumboFixtures.LiveSession };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => new HttpJumboGraphQlClient(Options).ExecuteAsync(
                ctx, Operation(), "device-fixture", CancellationToken.None));

        Assert.Equal(ErrorCode.BlockedByProvider, error.Code);
        Assert.NotEqual(ErrorCode.InvalidCredentials, error.Code);

        // We stop; we do not escalate. There is no retry through a block.
        Assert.False(error.Retriable);
        Assert.Contains(ErrorCode.BlockedByProvider, ErrorCatalog.NeverRetry);
    }

    [Fact]
    public async Task An_akamai_interstitial_where_json_was_promised_is_a_shape_change()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Html());
        using var ctx = new FakeJobContext(handler) { Material = JumboFixtures.LiveSession };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => new HttpJumboGraphQlClient(Options).ExecuteAsync(
                ctx, Operation(), "device-fixture", CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    [Fact]
    public async Task A_rejected_cookie_ends_the_session_rather_than_blaming_a_password()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Status(HttpStatusCode.Unauthorized));
        using var ctx = new FakeJobContext(handler) { Material = JumboFixtures.LiveSession };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => new HttpJumboGraphQlClient(Options).ExecuteAsync(
                ctx, Operation(), "device-fixture", CancellationToken.None));

        // The human never gave us a password for a fetch, so a rejection here
        // is a dead session, not a wrong credential.
        Assert.Equal(ErrorCode.SessionExpired, error.Code);
        Assert.NotEqual(ErrorCode.InvalidCredentials, error.Code);
    }

    [Fact]
    public async Task Rate_limiting_is_reported_as_rate_limiting()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Status(HttpStatusCode.TooManyRequests));
        using var ctx = new FakeJobContext(handler) { Material = JumboFixtures.LiveSession };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => new HttpJumboGraphQlClient(Options).ExecuteAsync(
                ctx, Operation(), "device-fixture", CancellationToken.None));

        Assert.Equal(ErrorCode.RateLimited, error.Code);
    }

    // the confirmed working client's headers; JUMBO_MOBILE-orders is corroborated nowhere,
    // and a mobile version 30.14.0 beside a web client name is an inconsistent fingerprint
    [Fact]
    public async Task Every_call_carries_the_web_client_headers_and_the_cookies()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Fixture("jumbo/orders-and-receipts.json"));
        using var ctx = new FakeJobContext(handler) { Material = JumboFixtures.LiveSession };

        using var document = await new HttpJumboGraphQlClient(Options)
            .ExecuteAsync(ctx, Operation(), "device-fixture", CancellationToken.None);

        var request = Assert.Single(handler.Requests);

        Assert.Equal("JUMBO_WEB-orders", request.Header("apollographql-client-name"));
        Assert.Equal("JUMBO_WEB-orders", request.Header("x-source"));
        Assert.Equal("master-v29.2.0-web", request.Header("apollographql-client-version"));

        // A real browser UA, because Akamai scores requests that have none.
        Assert.Contains("Mozilla/5.0", request.Header("User-Agent"), StringComparison.Ordinal);

        // Only jumbo.com cookies, and the session cookie (expires: -1) is not
        // filtered out as "already expired".
        var cookies = request.Header("Cookie");
        Assert.NotNull(cookies);
        Assert.Contains("JMB_SESSION=jumbo-session-cookie-fixture", cookies, StringComparison.Ordinal);
        Assert.Contains("jmb-consent=all", cookies, StringComparison.Ordinal);
        Assert.DoesNotContain("should-not-be-sent", cookies, StringComparison.Ordinal);
    }

    // made-up jar: a cookie the sign-in host keeps to itself is one a browser would not send to the API's host either
    [Fact]
    public async Task A_cookie_kept_to_another_jumbo_host_is_not_sent()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Fixture("jumbo/orders-and-receipts.json"));
        using var ctx = new FakeJobContext(handler)
        {
            Material = new SessionMaterial
            {
                StorageState =
                    """
                    {"cookies":[
                      {"name":"site-wide","value":"a","domain":".jumbo.com","expires":-1},
                      {"name":"api-host","value":"b","domain":"www.jumbo.com","expires":-1},
                      {"name":"sign-in-host","value":"c","domain":"login.jumbo.com","expires":-1}
                    ]}
                    """,
            },
        };

        using var document = await new HttpJumboGraphQlClient(Options)
            .ExecuteAsync(ctx, Operation(), "device-fixture", CancellationToken.None);

        Assert.Equal("site-wide=a; api-host=b", Assert.Single(handler.Requests).Header("Cookie"));
    }

    // a device id that changes every run is a fraud signal; omitted when absent, since the working client sends none
    [Fact]
    public async Task The_device_header_is_carried_when_there_is_one_and_omitted_when_there_is_not()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Fixture("jumbo/orders-and-receipts.json"));
        using var ctx = new FakeJobContext(handler) { Material = JumboFixtures.LiveSession };

        using (await new HttpJumboGraphQlClient(Options)
                   .ExecuteAsync(ctx, Operation(), "device-fixture", CancellationToken.None))
        {
            Assert.Equal("device-fixture", handler.Requests[0].Header("jmb-device-id"));
        }

        using (await new HttpJumboGraphQlClient(Options)
                   .ExecuteAsync(ctx, Operation(), null, CancellationToken.None))
        {
            Assert.Null(handler.Requests[1].Header("jmb-device-id"));
        }
    }

    [Fact]
    public async Task An_operator_can_stop_sending_the_unconfirmed_device_header()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Fixture("jumbo/orders-and-receipts.json"));
        using var ctx = new FakeJobContext(handler) { Material = JumboFixtures.LiveSession };

        using var document = await new HttpJumboGraphQlClient(Options with { SendDeviceIdHeader = false })
            .ExecuteAsync(ctx, Operation(), "device-fixture", CancellationToken.None);

        Assert.Null(Assert.Single(handler.Requests).Header("jmb-device-id"));
    }

    [Fact]
    public async Task A_session_with_no_jumbo_cookies_is_expired_before_any_call()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Fixture("jumbo/orders-and-receipts.json"));
        using var ctx = new FakeJobContext(handler)
        {
            Material = new SessionMaterial { StorageState = """{"cookies":[],"origins":[]}""" },
        };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => new HttpJumboGraphQlClient(Options).ExecuteAsync(
                ctx, Operation(), "device-fixture", CancellationToken.None));

        // The cookies ARE the credential; there is nothing else to present.
        Assert.Equal(ErrorCode.SessionExpired, error.Code);
        Assert.Empty(handler.Requests);
    }

    /// <summary>
    /// CONFIRMED: the working client posts a plain document and never an
    /// <c>extensions.persistedQuery</c> object. There is no handshake to speak
    /// and no hash to capture.
    /// </summary>
    [Fact]
    public void The_request_body_is_a_plain_document_with_no_persisted_query_extension()
    {
        var body = HttpJumboGraphQlClient.Body(Operation());

        Assert.Equal("GetOnlineOrdersAndStoreReceipts", body["operationName"]!.GetValue<string>());
        Assert.Equal(
            "query GetOnlineOrdersAndStoreReceipts { x }", body["query"]!.GetValue<string>());
        Assert.Equal(10, body["variables"]!["ordersInput"]!["limit"]!.GetValue<int>());
        Assert.Equal(0, body["variables"]!["page"]!.GetValue<int>());

        Assert.False(body.ContainsKey("extensions"));
    }

    [Fact]
    public async Task The_document_reaches_the_wire_intact()
    {
        var handler = new StubHttpHandler((_, _) => Stub.Fixture("jumbo/orders-and-receipts.json"));
        using var ctx = new FakeJobContext(handler) { Material = JumboFixtures.LiveSession };

        var options = new JumboOptions();
        using var document = await new HttpJumboGraphQlClient(options).ExecuteAsync(
            ctx,
            new JumboGraphQlRequest
            {
                OperationName = options.ListOperationName,
                Query = options.ListDocument,
                Variables = new JsonObject(),
            },
            "device-fixture",
            CancellationToken.None);

        var sent = JsonNode.Parse(Assert.Single(handler.Requests).Body!)!;

        // The two aliases the whole parse layer is addressed by.
        var query = sent["query"]!.GetValue<string>();
        Assert.Contains("storeReceipts: receiptOverview", query, StringComparison.Ordinal);
        Assert.Contains("onlineOrders: orders(input: $ordersInput)", query, StringComparison.Ordinal);
        Assert.DoesNotContain("persistedQuery", Assert.Single(handler.Requests).Body!, StringComparison.Ordinal);
    }

    [Fact]
    public void A_successful_body_carries_no_errors_to_raise()
    {
        using var document = Fixture.Doc("jumbo/orders-and-receipts.json");

        var raised = Record.Exception(() => JumboGraphQlErrors.Throw(document.RootElement));

        Assert.Null(raised);
    }

    [Theory]
    [InlineData("UNAUTHENTICATED")]
    [InlineData("FORBIDDEN")]
    [InlineData("NOT_AUTHENTICATED")]
    public void An_auth_error_in_the_body_is_a_dead_session(string code)
    {
        using var document = JsonDocument.Parse(Errors(code, "no"));

        // GraphQL transports failures in a 200 body, so the errors array has
        // to be read before the data is trusted.
        var error = Assert.Throws<ConnectorException>(() => JumboGraphQlErrors.Throw(document.RootElement));

        Assert.Equal(ErrorCode.SessionExpired, error.Code);
        Assert.NotEqual(ErrorCode.InvalidCredentials, error.Code);
    }

    [Fact]
    public void Any_other_error_in_the_body_is_a_shape_change()
    {
        using var document = JsonDocument.Parse(
            Errors("GRAPHQL_VALIDATION_FAILED", "Unknown field \"getOnlineOrdersAndStoreReceipts\""));

        var error = Assert.Throws<ConnectorException>(() => JumboGraphQlErrors.Throw(document.RootElement));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
    }

    private static string Errors(string code, string message) => new JsonObject
    {
        ["errors"] = new JsonArray(new JsonObject
        {
            ["message"] = message,
            ["extensions"] = new JsonObject { ["code"] = code },
        }),
    }.ToJsonString();
}
