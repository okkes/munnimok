using System.Text.Json;
using System.Text.Json.Nodes;
using Connector.Kit.Errors;
using Connector.Kit.Jobs;
using Connector.Kit.Manifests;
using Connector.Kit.Normalization;
using Connector.Kit.Security;
using ShopConnector.Adapters.Jumbo;
using ShopConnector.Adapters.Tests.Support;
using Xunit;

namespace ShopConnector.Adapters.Tests;

// six adapter defaults were wrong: response paths, two independent paginations, where line items come from, in-store
// receipts having none, a persisted-query handshake that is not in play; the money unit is pinned in JumboParsingTests
public sealed class JumboAdapterTests
{
    private static readonly DateTimeOffset Now = new(2026, 7, 26, 9, 0, 0, TimeSpan.Zero);

    private static JumboAdapter Adapter(IJumboGraphQlClient graphql, JumboOptions? options = null) =>
        new(options ?? new JumboOptions(), graphql, new FixedTimeProvider(Now));

    private static ResourceRequest SinceJuly => Requests.Receipts(since: Requests.Day(2026, 7, 1));

    private static readonly string[] NewestFirstIds = ["order-90211", "receipt-TX-2026-07-19-778812", "order-90118"];

    private static readonly long[] NewestFirstTotals = [3113L, 1106L, 1240L];

    private static readonly int[] OrderOffsets = [0, 2, 4];

    private static readonly int[] ReceiptPages = [0, 1, 2];

    [Fact]
    public void The_manifest_validates_and_is_honest_about_a_daily_login()
    {
        var manifest = Adapter(new FakeJumboGraphQl()).Describe();

        ManifestValidator.Validate(manifest);

        Assert.Equal(ProviderRuntime.BrowserInteractive, manifest.Runtime);
        Assert.False(manifest.UnattendedFetch);
        Assert.Equal(86_400, manifest.Auth.Session.TtlSeconds);

        // not refreshable though Auth0 supports refresh_token and offline_access: the web client's code is exchanged server-side
        // and the browser gets only a cookie
        Assert.False(manifest.Auth.Session.Refreshable);
    }

    [Fact]
    public async Task Fetch_emits_both_online_orders_and_till_receipts_from_the_confirmed_shapes()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        // one of the till receipts is the till record of an order: three purchases, not four
        Assert.Equal(3, result.Receipts.Count);
        Assert.Equal(NewestFirstIds, result.Receipts.Select(r => r.ExternalId));

        Assert.Equal(NewestFirstTotals, result.Receipts.Select(r => r.Total?.Value ?? 0));
        Assert.All(result.Receipts, r => Assert.Equal("EUR", r.Total?.Currency));
        Assert.All(result.Receipts, r => Assert.True(r.Reconciled));
        Assert.All(result.Receipts, r => Assert.Equal(TimeSpan.FromHours(2), r.PurchasedAt.Offset));

        Assert.Equal("graphql", result.Via);
        Assert.True(result.Complete);

        Assert.Null(result.RefreshedMaterial);

        Assert.Equal(4, graphql.Calls.Count);
        Assert.Single(graphql.ListCalls);
        Assert.Equal(2, graphql.Calls.Count(c => c.OperationName == "OrderPagesOrder"));
        Assert.Single(graphql.Calls, c => c.OperationName == "GetDigitalReceipt");

        Assert.All(graphql.DeviceIds, id => Assert.Equal("device-fixture", id));
    }

    // a till record carries its order's id in its transaction id: emitting both counts one weekly shop twice,
    // indistinguishable from a real purchase
    [Fact]
    public async Task An_online_order_s_till_receipt_is_not_emitted_a_second_time()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        Assert.DoesNotContain(result.Receipts, r => r.ExternalId == "receipt-90211-2026-07-20-0001");

        Assert.DoesNotContain(graphql.Calls, c =>
            c.OperationName == "GetDigitalReceipt" &&
            c.Variables["transactionId"]!.GetValue<string>() == "90211-2026-07-20-0001");
    }

    // the order is dated by its delivery and the till record by the evening before: the order belongs to a later window,
    // and its till record must not stand in for it in this one
    [Fact]
    public async Task An_online_order_s_till_receipt_stays_out_when_the_order_falls_outside_the_window()
    {
        var page = FixtureCatalog.Read("jumbo/orders-and-receipts.json")
            .Replace("\"deliveryDate\": \"2026-07-20\"", "\"deliveryDate\": \"2026-07-21\"", StringComparison.Ordinal);
        var graphql = FakeJumboGraphQl.Recorded(page);
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(
            ctx, Requests.Receipts(since: Requests.Day(2026, 7, 1), until: Requests.Day(2026, 7, 20)), CancellationToken.None);

        Assert.DoesNotContain(result.Receipts, r => r.ExternalId == "order-90211");
        Assert.DoesNotContain(result.Receipts, r => r.ExternalId == "receipt-90211-2026-07-20-0001");
        Assert.Contains(result.Receipts, r => r.ExternalId == "order-90118");
    }

    [Fact]
    public async Task An_operator_can_turn_the_deduplication_off()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var options = new JumboOptions { DeduplicateOnlineStoreReceipts = false };
        var result = await Adapter(graphql, options).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        Assert.Equal(4, result.Receipts.Count);
        Assert.Contains(result.Receipts, r => r.ExternalId == "receipt-90211-2026-07-20-0001");
    }

    // two systems with two cursors: orders page by offset/limit inside ordersInput, receipts by a top-level zero-based page
    [Fact]
    public async Task Orders_and_receipts_advance_their_own_cursors()
    {
        var graphql = FakeJumboGraphQl.Recorded(
            FixtureCatalog.Read("jumbo/walk-page-1.json"),
            FixtureCatalog.Read("jumbo/walk-page-2.json"));

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };
        var options = new JumboOptions { OrdersPageSize = 2, ReceiptsPageSize = 1 };

        var result = await Adapter(graphql, options).FetchAsync(
            ctx, Requests.Receipts(since: Requests.Day(2026, 7, 1), items: false), CancellationToken.None);

        var list = graphql.ListCalls;
        Assert.Equal(3, list.Count);

        Assert.Equal(OrderOffsets, list.Select(c => c.Variables["ordersInput"]!["offset"]!.GetValue<int>()));
        Assert.Equal(ReceiptPages, list.Select(c => c.Variables["page"]!.GetValue<int>()));

        Assert.Equal(5, result.Receipts.Count);
        Assert.True(result.Complete);
    }

    [Fact]
    public Task A_window_of_the_history_holds_what_the_whole_read_holds_of_those_days() => WindowedReads.HoldWhatTheWholeReadHoldsAsync(async (since, until) =>
    {
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };
        var graphql = FakeJumboGraphQl.Recorded(FixtureCatalog.Read("jumbo/walk-page-1.json"), FixtureCatalog.Read("jumbo/walk-page-2.json"));
        return await Adapter(graphql, new JumboOptions { OrdersPageSize = 2, ReceiptsPageSize = 1 })
            .FetchAsync(ctx, Requests.Receipts(since, until, items: false), CancellationToken.None);
    });

    [Fact]
    public async Task The_confirmed_order_input_is_sent_verbatim()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        var input = Assert.Single(graphql.ListCalls).Variables["ordersInput"]!;

        Assert.Equal("DESC", input["direction"]!.GetValue<string>());
        Assert.Equal("deliveryDate", input["sortBy"]!.GetValue<string>());

        // statusCategory CLOSED restricts the list to completed orders; without it open baskets come back
        Assert.Equal("CLOSED", input["statusCategory"]!.GetValue<string>());
    }

    // the router accepts plain documents from an authenticated session: no APQ handshake
    [Fact]
    public async Task Every_call_sends_a_plain_document_and_never_a_persisted_query()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        Assert.All(graphql.Calls, call =>
        {
            Assert.False(string.IsNullOrWhiteSpace(call.Query));
            Assert.False(call.Variables.ContainsKey("extensions"));

            var body = HttpJumboGraphQlClient.Body(call);
            Assert.False(body.ContainsKey("extensions"));
        });
    }

    // the name matters: OrdersPageOrders is corroborated nowhere and would be a schema validation error.
    // $orderId is Float!, a number on the wire
    [Fact]
    public async Task Line_items_are_asked_for_by_the_confirmed_operation_with_a_numeric_order_id()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        var detail = graphql.Calls.First(c => c.OperationName == "OrderPagesOrder");

        Assert.Contains("OrderPagesOrder(", detail.Query, StringComparison.Ordinal);
        Assert.Contains("$orderId: Float!", detail.Query, StringComparison.Ordinal);
        Assert.DoesNotContain("OrdersPageOrders", detail.Query, StringComparison.Ordinal);

        Assert.Equal(90211d, detail.Variables["orderId"]!.GetValue<double>());
    }

    [Fact]
    public void A_non_numeric_order_id_is_a_shape_change_rather_than_a_bad_request()
    {
        var error = Assert.Throws<ConnectorException>(() => JumboAdapter.OrderDetailVariables("ORD-90211"));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("Float!", error.Detail, StringComparison.Ordinal);
    }

    // Jumbo builds a receipt from two documents (online vs in store): a raw covering one would arrive half-empty
    [Fact]
    public async Task Raw_covers_both_an_online_order_and_a_till_receipt()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(
            ctx, Requests.Receipts(since: Requests.Day(2026, 7, 1), raw: true), CancellationToken.None);

        // keyed by the receipts' external id, or a consumer cannot pair them
        Assert.All(result.Receipts, r =>
            Assert.Contains(r.ExternalId, (IDictionary<string, string>)result.Raw!));

        using var order = JsonDocument.Parse(result.Raw!["order-90211"]);
        using var till = JsonDocument.Parse(result.Raw!["receipt-TX-2026-07-19-778812"]);

        // the DETAIL document (data.order envelope), not the list row: it is the richer one, worth keeping when a field moves
        Assert.True(order.RootElement.TryGetProperty("data", out var orderData));
        Assert.True(orderData.TryGetProperty("order", out _));

        Assert.True(till.RootElement.TryGetProperty("data", out var tillData));
        Assert.True(tillData.TryGetProperty("receipt", out _));
    }

    // no detail call without items, so the list row stands in: returning nothing would read as "Jumbo sent nothing"
    [Fact]
    public async Task Raw_without_items_falls_back_to_the_list_row_rather_than_nothing()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(
            ctx,
            Requests.Receipts(since: Requests.Day(2026, 7, 1), items: false, raw: true),
            CancellationToken.None);

        Assert.DoesNotContain(graphql.Calls, c => c.OperationName == "OrderPagesOrder");

        using var order = JsonDocument.Parse(result.Raw!["order-90211"]);
        Assert.Equal("90211", order.RootElement.GetProperty("orderId").GetString());
    }

    [Fact]
    public async Task A_caller_that_did_not_ask_for_raw_is_handed_none()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        Assert.NotEmpty(result.Receipts);
        Assert.Empty(result.Raw ?? new Dictionary<string, string>(StringComparer.Ordinal));
    }

    [Fact]
    public async Task Without_items_no_order_detail_is_fetched_at_all()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(
            ctx, Requests.Receipts(since: Requests.Day(2026, 7, 1), items: false), CancellationToken.None);

        Assert.DoesNotContain(graphql.Calls, c => c.OperationName == "OrderPagesOrder");

        Assert.Equal(3113, result.Receipts.First(r => r.ExternalId == "order-90211").Total?.Value);

        // a till receipt's list entry has no total, so its detail is fetched whether or not items were asked for
        Assert.Single(graphql.Calls, c => c.OperationName == "GetDigitalReceipt");
        Assert.Equal(1106, result.Receipts.First(r => r.ExternalId.StartsWith("receipt-", StringComparison.Ordinal))
            .Total?.Value);
    }

    // a total without items is still a purchase: emitted and flagged, never claiming to reconcile
    // (an empty list reconciles trivially)
    [Fact]
    public async Task A_receipt_whose_items_will_not_parse_is_emitted_unreconciled_rather_than_dropped()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        graphql.DigitalReceipts["*"] = FixtureCatalog.Read("jumbo/digital-receipt-no-items.json");

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };
        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        var till = Assert.Single(result.Receipts, r => r.ExternalId == "receipt-TX-2026-07-19-778812");

        Assert.Equal(1106, till.Total?.Value);
        Assert.Empty(till.Items);
        Assert.False(till.Reconciled);

        Assert.Equal(3, result.Receipts.Count);
        Assert.All(result.Receipts.Where(r => r.ExternalId.StartsWith("order-", StringComparison.Ordinal)),
            r => Assert.True(r.Reconciled));
    }

    // a till receipt still proves the purchase without a readable total: kept with the total missing, and said
    [Fact]
    public async Task A_receipt_with_no_readable_total_is_kept_without_one_and_names_what_was_missing()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        graphql.DigitalReceipts["*"] = FixtureCatalog.Read("jumbo/digital-receipt-no-total.json");

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        var till = Assert.Single(result.Receipts, r => r.ExternalId.Contains("TX-2026-07-19-778812", StringComparison.Ordinal));
        Assert.Equal(((Money?)null, "EUR", (bool?)null), (till.Total, till.Currency, till.Reconciled));
        Assert.True(result.Complete);
        Assert.Contains(ctx.Notes, n => n.Contains("TX-2026-07-19-778812", StringComparison.Ordinal) && n.Contains("Totaal", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_receipt_rendered_as_a_picture_is_kept_as_the_purchase_it_proves()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        graphql.DigitalReceipts["*"] = FixtureCatalog.Read("jumbo/digital-receipt-image-only.json");

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        var till = Assert.Single(result.Receipts, r => !r.ExternalId.StartsWith("order-", StringComparison.Ordinal));
        Assert.Equal(((Money?)null, "EUR", 0), (till.Total, till.Currency, till.Items.Count));
        Assert.Contains(ctx.Notes, n => n.Contains("JSON", StringComparison.Ordinal));
    }

    // escape hatch: an operator can keep syncing past a legacy image-only receipt; the pass reports itself partial
    [Fact]
    public async Task An_operator_can_skip_an_unreadable_receipt_and_the_pass_says_it_is_partial()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        graphql.DigitalReceipts["*"] = FixtureCatalog.Read("jumbo/digital-receipt-image-only.json");

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };
        var options = new JumboOptions { SkipUnreadableStoreReceipts = true };

        var result = await Adapter(graphql, options).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        Assert.Equal(2, result.Receipts.Count);
        Assert.All(result.Receipts, r => Assert.StartsWith("order-", r.ExternalId, StringComparison.Ordinal));
        Assert.False(result.Complete);
    }

    // the list row is the one statement of an order's total; without it the lines give an estimate, marked as one
    [Fact]
    public async Task An_order_whose_row_states_no_readable_total_is_kept_with_a_total_worked_out_from_its_lines()
    {
        var page = JumboFixtures.OrdersFixture();
        JumboFixtures.Orders(page)[0]!.AsObject().Remove("totalToPayMoneyType");
        var graphql = FakeJumboGraphQl.Recorded(page.ToJsonString());

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        Assert.Equal(3, result.Receipts.Count);
        Assert.True(result.Complete);

        var order = Assert.Single(result.Receipts, r => r.ExternalId == "order-90211");
        Assert.Equal((3113L, true, (bool?)null), (order.Total?.Value, order.TotalIsDerived, order.Reconciled));
        Assert.NotEmpty(order.Items);

        Assert.Contains(ctx.Notes, n => n.Contains("90211", StringComparison.Ordinal) && n.Contains("total", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Such_an_order_fetched_without_its_lines_is_kept_with_no_total_at_all()
    {
        var page = JumboFixtures.OrdersFixture();
        JumboFixtures.Orders(page)[0]!["totalToPayMoneyType"]!.AsObject()["amount"] = "31,1,3";
        var graphql = FakeJumboGraphQl.Recorded(page.ToJsonString());

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(
            ctx, Requests.Receipts(since: Requests.Day(2026, 7, 1), items: false), CancellationToken.None);

        var order = Assert.Single(result.Receipts, r => r.ExternalId == "order-90211");
        Assert.Equal(((Money?)null, "EUR", 0), (order.Total, order.Currency, order.Items.Count));

        Assert.Equal(1240, result.Receipts.First(r => r.ExternalId == "order-90118").Total?.Value);
        Assert.DoesNotContain(graphql.Calls, c => c.OperationName == "OrderPagesOrder");
    }

    [Fact]
    public async Task A_page_of_orders_with_no_readable_total_among_them_ends_the_run_as_a_changed_list()
    {
        var page = JumboFixtures.OrdersFixture();
        foreach (var order in JumboFixtures.Orders(page)) order!.AsObject().Remove("totalToPayMoneyType");
        var graphql = FakeJumboGraphQl.Recorded(page.ToJsonString());

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None));

        Assert.Equal(ErrorCode.ProviderChanged, error.Code);
        Assert.Contains("totalToPayMoneyType", error.Detail, StringComparison.Ordinal);
        Assert.DoesNotContain(graphql.Calls, c => c.OperationName == "OrderPagesOrder");
    }

    [Fact]
    public async Task An_order_row_without_an_id_is_counted_and_leaves_the_pass_partial()
    {
        var page = JsonNode.Parse(FixtureCatalog.Read("jumbo/orders-and-receipts.json"))!;
        page["data"]!["onlineOrders"]!["orders"]![1]!.AsObject().Remove("orderId");
        var graphql = FakeJumboGraphQl.Recorded(page.ToJsonString());

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        Assert.Equal(2, result.Receipts.Count);
        Assert.False(result.Complete);
        Assert.Contains(ctx.Notes, n => n.Contains("1 row(s)", StringComparison.Ordinal));
    }

    [Fact]
    public async Task The_till_receipt_detail_budget_bounds_a_pass_and_reports_it_partial()
    {
        var graphql = FakeJumboGraphQl.Recorded(
            FixtureCatalog.Read("jumbo/walk-page-1.json"),
            FixtureCatalog.Read("jumbo/walk-page-2.json"));

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };
        var options = new JumboOptions
        {
            OrdersPageSize = 2,
            ReceiptsPageSize = 1,
            StoreReceiptDetailBudget = 1,
        };

        var result = await Adapter(graphql, options).FetchAsync(
            ctx, Requests.Receipts(since: Requests.Day(2026, 7, 1), items: false), CancellationToken.None);

        // Newest first, so the budget cuts the oldest.
        Assert.Single(graphql.Calls, c => c.OperationName == "GetDigitalReceipt");
        Assert.Contains(result.Receipts, r => r.ExternalId == "receipt-TX-2026-07-19-778812");
        Assert.DoesNotContain(result.Receipts, r => r.ExternalId == "receipt-TX-2026-07-05-771204");
        Assert.False(result.Complete);
    }

    [Fact]
    public async Task A_page_entirely_older_than_the_window_ends_the_walk()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var result = await Adapter(graphql).FetchAsync(
            ctx, Requests.Receipts(since: Requests.Day(2026, 8, 1)), CancellationToken.None);

        // newest first: one whole page below the window means every later page is older.
        // walking full history each sync risks tripping protection
        Assert.Empty(result.Receipts);
        Assert.Single(graphql.ListCalls);
    }

    [Fact]
    public async Task A_page_that_repeats_stops_the_walk_instead_of_replaying_it()
    {
        var graphql = FakeJumboGraphQl.Recorded(FixtureCatalog.Read("jumbo/walk-page-1.json"));

        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };
        var options = new JumboOptions { OrdersPageSize = 2, ReceiptsPageSize = 1 };

        var result = await Adapter(graphql, options).FetchAsync(
            ctx, Requests.Receipts(since: Requests.Day(2026, 7, 1), items: false), CancellationToken.None);

        Assert.Equal(2, graphql.ListCalls.Count);
        Assert.Equal(3, result.Receipts.Count);
    }

    // the device header is not required (the confirmed client sends none):
    // a bundle without one must not be bounced through an Auth0 login behind Akamai
    [Fact]
    public async Task A_session_with_no_device_id_is_still_fetched_for()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext
        {
            Material = new SessionMaterial { StorageState = FixtureCatalog.Read("jumbo/storage-state.json") },
        };

        var result = await Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None);

        Assert.Equal(3, result.Receipts.Count);
        Assert.All(graphql.DeviceIds, Assert.Null);
    }

    [Fact]
    public async Task An_auth_error_in_the_body_ends_the_session()
    {
        var graphql = FakeJumboGraphQl.Recorded(FixtureCatalog.Read("jumbo/graphql-errors.json"));
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter(graphql).FetchAsync(ctx, SinceJuly, CancellationToken.None));

        // A fetch never had a password, so a rejection here is a dead cookie
        // and not a wrong credential.
        Assert.Equal(ErrorCode.SessionExpired, error.Code);
        Assert.NotEqual(ErrorCode.InvalidCredentials, error.Code);
    }

    [Fact]
    public async Task An_unknown_resource_is_refused_before_any_call()
    {
        var graphql = FakeJumboGraphQl.Recorded();
        using var ctx = new FakeJobContext { Material = JumboFixtures.LiveSession };

        var error = await Assert.ThrowsAsync<ConnectorException>(
            () => Adapter(graphql).FetchAsync(
                ctx, new ResourceRequest { ResourceId = "orders" }, CancellationToken.None));

        Assert.Equal(ErrorCode.UnsupportedResource, error.Code);
        Assert.Empty(graphql.Calls);
    }
}
