using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Sync;
using Kit = Connector.Kit.Normalization;

namespace Munni.Api.Tests.Connectors;

/// what a fetched record is decided "changed" by: every field munni stores from the source, whatever the connector's own
/// content hash covers; a person's field is neither a change nor overwritten by one
public class ConnectorChangeDetectionTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    // the connector's hash stays the same in every variant: it is what leaves these fields out
    private const string ReceiptJson = """
        {"id":"rcp_1","external_id":"order-1","purchased_at":"2026-11-02T10:00:00+01:00",
         "total":{"value":1250,"currency":"EUR"},"merchant":{"id":"shop","name":"Voorbeeldwinkel"},
         "payment":{"method":"card","card_last4":"1111"},
         "items":[{"name":"Appels","quantity":2,"unit_price":{"value":400,"currency":"EUR"},"total":{"value":800,"currency":"EUR"},"kind":"product"},
                  {"name":"Brood","quantity":1,"unit_price":{"value":450,"currency":"EUR"},"total":{"value":450,"currency":"EUR"},"kind":"product"}],
         "content_hash":"sha256:receipt-unchanged"}
        """;

    private const string DebtJson = """
        {"id":"sdt_1","external_id":"debt",
         "total":{"value":1000000,"currency":"EUR"},"total_is_derived":true,
         "phase":"repayment","phase_label":"TERUGBETAALPERIODE",
         "interest_rate":2.57,"interest_regime":"SF35","as_of":"2026-08-01",
         "monthly_amount":{"value":20000,"currency":"EUR"},"next_payment_due":"2026-09-01",
         "content_hash":"sha256:debt-unchanged"}
        """;

    [Theory]
    [InlineData("card")]
    [InlineData("method")]
    [InlineData("merchant")]
    [InlineData("discount")]
    [InlineData("unitPrice")]
    [InlineData("kind")]
    public async Task Each_stored_receipt_field_the_source_changes_reaches_the_row(string field)
    {
        var sub = $"rcp-change-{field}";
        var (userId, feedId) = await ReceiptFeedAsync(sub);
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt());

        var changed = Receipt();
        var apples = changed["items"]![0]!.AsObject();
        switch (field)
        {
            case "card": changed["payment"]!["card_last4"] = "2222"; break;
            case "method": changed["payment"]!["method"] = "ideal"; break;
            case "merchant": changed["merchant"]!["name"] = "Voorbeeldwinkel Centrum"; break;
            case "discount": apples["discount"] = JsonNode.Parse("""{"amount":{"value":100,"currency":"EUR"},"label":"2e halve prijs"}"""); break;
            case "unitPrice": apples["unit_price"] = JsonNode.Parse("""{"value":350,"currency":"EUR"}"""); break;
            default: apples["kind"] = "deposit"; break;
        }
        await IngestAsync(userId, "shop", "conn-shop", "receipt", changed);

        var data = RowData(feedId, "receipt");
        var line = data.GetProperty("items")[0];
        switch (field)
        {
            case "card": Assert.Equal("2222", data.GetProperty("payment").GetProperty("accountTail").GetString()); break;
            case "method": Assert.Equal("ideal", data.GetProperty("payment").GetProperty("method").GetString()); break;
            case "merchant": Assert.Equal("Voorbeeldwinkel Centrum", data.GetProperty("merchant").GetString()); break;
            case "discount": Assert.Equal(100, line.GetProperty("discountCents").GetInt64()); break;
            case "unitPrice": Assert.Equal(350, line.GetProperty("unitCents").GetInt64()); break;
            default: Assert.Equal("deposit", line.GetProperty("kind").GetString()); break;
        }
    }

    // a total the shop starts to state is no longer an estimate: the mark goes with the change
    [Fact]
    public async Task A_total_that_turns_from_worked_out_to_stated_loses_its_mark()
    {
        var (userId, feedId) = await ReceiptFeedAsync("rcp-change-sure");
        var estimated = Receipt();
        estimated["total_is_derived"] = true;
        await IngestAsync(userId, "shop", "conn-shop", "receipt", estimated);
        Assert.Equal("est", RowData(feedId, "receipt").GetProperty("totalSure").GetString());

        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt());

        Assert.Equal(JsonValueKind.Null, RowData(feedId, "receipt").GetProperty("totalSure").ValueKind);
    }

    // a receipt that never carried the mark is not written again for it
    [Fact]
    public async Task A_stated_total_fetched_again_writes_nothing_for_the_mark()
    {
        var (userId, feedId) = await ReceiptFeedAsync("rcp-change-sure-none");
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt());

        var again = await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt());

        Assert.Equal(0, again.Counts.Receipts);
        Assert.False(RowData(feedId, "receipt").TryGetProperty("totalSure", out _));
    }

    // the shop's hash is the same in both fetches: the state alone is what moved
    [Theory]
    [InlineData("pending", "cancelled")]
    [InlineData("pending", "refunded")]
    [InlineData("pending", "unknown")]
    [InlineData("cancelled", "pending")]
    [InlineData(null, "refunded")]
    [InlineData("confirmed", "cancelled")]
    public async Task An_order_whose_state_alone_moved_updates_its_row(string? before, string after)
    {
        var (userId, feedId) = await ReceiptFeedAsync($"rcp-state-{before}-{after}");
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt(before));

        var moved = await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt(after));

        Assert.Equal(1, moved.Counts.Receipts);
        Assert.Equal(after, RowData(feedId, "receipt").GetProperty("orderState").GetString());
        Assert.Equal(1250, RowData(feedId, "receipt").GetProperty("totalCents").GetInt64());
    }

    // a confirmed order and one whose shop states nothing are the same to the app: no state at all
    [Theory]
    [InlineData("confirmed")]
    [InlineData(null)]
    public async Task An_order_that_becomes_confirmed_loses_its_state(string? after)
    {
        var (userId, feedId) = await ReceiptFeedAsync($"rcp-state-done-{after}");
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt("pending"));
        Assert.Equal("pending", RowData(feedId, "receipt").GetProperty("orderState").GetString());

        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt(after));
        Assert.Equal(JsonValueKind.Null, RowData(feedId, "receipt").GetProperty("orderState").ValueKind);

        // and once it is gone there is nothing left to write
        var again = await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt(after));
        Assert.Equal(0, again.Counts.Receipts);
    }

    [Theory]
    [InlineData("confirmed")]
    [InlineData(null)]
    public async Task A_confirmed_order_is_written_without_a_state(string? state)
    {
        var (userId, feedId) = await ReceiptFeedAsync($"rcp-state-none-{state}");

        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt(state));

        Assert.False(RowData(feedId, "receipt").TryGetProperty("orderState", out _));
    }

    // a word of a newer connector is never taken for a completed purchase
    [Fact]
    public async Task A_state_munni_does_not_know_is_stored_as_unknown()
    {
        var (userId, feedId) = await ReceiptFeedAsync("rcp-state-newer");

        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt("on_hold"));

        Assert.Equal("unknown", RowData(feedId, "receipt").GetProperty("orderState").GetString());
    }

    [Theory]
    [InlineData("monthly")]
    [InlineData("due")]
    [InlineData("phase")]
    public async Task Each_stored_student_debt_field_the_source_changes_reaches_the_row(string field)
    {
        var sub = $"sdt-change-{field}";
        var userId = await UserAsync(sub);
        await IngestAsync(userId, "duo", "conn-duo", "student_debt", Debt());

        var changed = Debt();
        switch (field)
        {
            case "monthly": changed["monthly_amount"] = JsonNode.Parse("""{"value":15000,"currency":"EUR"}"""); break;
            case "due": changed["next_payment_due"] = "2026-09-24"; break;
            default: changed["phase_label"] = "AFLOSVRIJE PERIODE"; break;
        }
        await IngestAsync(userId, "duo", "conn-duo", "student_debt", changed);

        var data = RowData(ImportIds.PersonalFeedSpaceId(ConnectorIngest.RegistryFeedRef, sub), "account");
        switch (field)
        {
            case "monthly": Assert.Equal(15_000, data.GetProperty("paymentCents").GetInt64()); break;
            case "due": Assert.Equal(24, data.GetProperty("paymentDay").GetInt32()); break;
            default: Assert.Equal("AFLOSVRIJE PERIODE · SF35", data.GetProperty("note").GetString()); break;
        }
    }

    [Fact]
    public async Task A_value_that_returns_to_an_earlier_one_is_written_again()
    {
        const string sub = "sdt-change-back";
        var userId = await UserAsync(sub);
        var lowered = Debt();
        lowered["monthly_amount"] = JsonNode.Parse("""{"value":15000,"currency":"EUR"}""");

        await IngestAsync(userId, "duo", "conn-duo", "student_debt", Debt());
        await IngestAsync(userId, "duo", "conn-duo", "student_debt", lowered);
        await IngestAsync(userId, "duo", "conn-duo", "student_debt", Debt());

        var data = RowData(ImportIds.PersonalFeedSpaceId(ConnectorIngest.RegistryFeedRef, sub), "account");
        Assert.Equal(20_000, data.GetProperty("paymentCents").GetInt64());
    }

    [Fact]
    public async Task A_bank_rows_text_that_returns_to_an_earlier_one_is_written_again_and_an_unchanged_row_writes_nothing()
    {
        const string sub = "txn-change-back";
        var userId = await UserAsync(sub);
        await IngestAsync(userId, "enablebanking", "conn-bank", "account", new JsonObject
        {
            ["id"] = "acc_back",
            ["external_id"] = "NL00TEST0000794001",
            ["iban"] = "NL00TEST0000794001",
            ["display_name"] = "Betaalrekening",
            ["currency"] = "EUR",
            ["type"] = "current",
        });
        // the connector's hash follows the text, as its own does: the first text brings the first hash back
        static JsonObject Row(string description) => new()
        {
            ["id"] = "txn_back",
            ["external_id"] = "REF-BACK",
            ["account_id"] = "acc_back",
            ["booked_at"] = "2026-11-02",
            ["amount"] = new JsonObject { ["value"] = -2_500L, ["currency"] = "EUR" },
            ["counterparty"] = new JsonObject { ["name"] = "Made-up Bakery" },
            ["description"] = description,
            ["content_hash"] = $"sha256:{description}",
        };

        await IngestAsync(userId, "enablebanking", "conn-bank", "transaction", Row("first text"));
        await IngestAsync(userId, "enablebanking", "conn-bank", "transaction", Row("second text"));
        await IngestAsync(userId, "enablebanking", "conn-bank", "transaction", Row("first text"));

        var row = factory.Read(db => db.EntityRows.Single(r => r.Entity == "transaction" && r.DataJson.Contains("REF-BACK")));
        Assert.Equal("first text", JsonDocument.Parse(row.DataJson).RootElement.GetProperty("description").GetString());

        var before = OpCount(row.SpaceId);
        await IngestAsync(userId, "enablebanking", "conn-bank", "transaction", Row("first text"));
        Assert.Equal(before, OpCount(row.SpaceId));
    }

    // rows already stored are fetched again after this change: an unchanged one must cost no op at all
    [Fact]
    public async Task A_stored_record_fetched_again_unchanged_writes_nothing()
    {
        const string sub = "rcp-change-none";
        var (userId, feedId) = await ReceiptFeedAsync(sub);
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt());
        var before = OpCount(feedId);

        var again = await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt());

        Assert.Equal(0, again.Counts.Receipts);
        Assert.Equal(before, OpCount(feedId));
        Assert.Single(factory.Read(db => db.EntityRows.Where(r => r.SpaceId == feedId && r.Entity == "receipt").ToList()));
    }

    [Fact]
    public async Task A_persons_field_is_no_change_and_a_source_change_does_not_overwrite_it()
    {
        const string sub = "rcp-change-person";
        var (userId, feedId) = await ReceiptFeedAsync(sub);
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt());
        var entityId = factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.Entity == "receipt").EntityId);

        // the person renames the shop and answers a line's category, from a phone, after the fetch
        var later = ServerHlc.Encode(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 60_000, 0).Replace("-server", "-phone1", StringComparison.Ordinal);
        await PersonWritesAsync(feedId, userId, new SyncOpDto("person-edit-1", feedId, "receipt", entityId, new()
        {
            ["merchant"] = JsonSerializer.SerializeToElement("Mijn winkel"),
            ["lineCats"] = JsonSerializer.SerializeToElement(new { line0 = "cat-food" }),
        }, later));
        var before = OpCount(feedId);

        var same = await IngestAsync(userId, "shop", "conn-shop", "receipt", Receipt());
        Assert.Equal(0, same.Counts.Receipts);
        Assert.Equal(before, OpCount(feedId));

        var changed = Receipt();
        changed["merchant"]!["name"] = "Voorbeeldwinkel Centrum";
        changed["payment"]!["card_last4"] = "2222";
        await IngestAsync(userId, "shop", "conn-shop", "receipt", changed);

        var data = RowData(feedId, "receipt");
        Assert.Equal("2222", data.GetProperty("payment").GetProperty("accountTail").GetString());
        Assert.Equal("Mijn winkel", data.GetProperty("merchant").GetString());
        Assert.Equal("cat-food", data.GetProperty("lineCats").GetProperty("line0").GetString());
    }

    // stored before the exact price was kept, then fetched again with it: the same receipt, not one line of it written
    [Fact]
    public async Task A_stored_receipt_fetched_again_with_an_exact_unit_price_is_left_as_it_is()
    {
        var (userId, feedId) = await ReceiptFeedAsync("rcp-exact-stored");
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Fuel(exact: false));
        var receiptId = factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.Entity == "receipt").EntityId);
        // the payment it is on, the lines filed under it and the reader's answers all name the receipt and its lines as they are
        var filed = ServerHlc.Encode(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 1, 0).Replace("-server", "-phone1", StringComparison.Ordinal);
        await PersonWritesAsync(feedId, userId, new SyncOpDto("person-files-1", feedId, "receipt", receiptId,
            new() { ["lineCats"] = JsonSerializer.SerializeToElement(new Dictionary<string, object> { ["0"] = new { of = "mark", s = "cat", k = "fuel", v = "1" } }) }, filed));
        await PersonWritesAsync(feedId, userId, new SyncOpDto("person-files-2", feedId, "receiptLink", "link-fuel",
            new() { ["receiptId"] = JsonSerializer.SerializeToElement(receiptId), ["txId"] = JsonSerializer.SerializeToElement("tx-fuel"), ["picks"] = JsonSerializer.SerializeToElement(new[] { new { line = 0, catId = "fuel", amountCents = 7670 } }) }, filed));
        var link = RowData(feedId, "receiptLink").GetRawText();
        var before = RowData(feedId, "receipt").GetRawText();
        Assert.Equal(7670, RowData(feedId, "receipt").GetProperty("totalCents").GetInt64());
        var ops = OpCount(feedId);

        var again = await IngestAsync(userId, "shop", "conn-shop", "receipt", Fuel(exact: true));

        Assert.Equal((0, ops), (again.Counts.Receipts, OpCount(feedId)));
        Assert.Equal(before, RowData(feedId, "receipt").GetRawText());
        Assert.Equal(link, RowData(feedId, "receiptLink").GetRawText());
        Assert.Single(factory.Read(db => db.EntityRows.Where(r => r.SpaceId == feedId && r.Entity == "receipt").ToList()));
    }

    [Fact]
    public async Task A_new_receipt_keeps_its_exact_unit_price_and_an_older_agent_does_not_take_it_away()
    {
        var (userId, feedId) = await ReceiptFeedAsync("rcp-exact-new");
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Fuel(exact: true));

        var line = RowData(feedId, "receipt").GetProperty("items")[0];
        Assert.Equal((186L, "1.859", 41.237m, 7666L, "est"), (line.GetProperty("unitCents").GetInt64(), line.GetProperty("unitExact").GetString(),
            line.GetProperty("qty").GetDecimal(), line.GetProperty("totalCents").GetInt64(), line.GetProperty("sure").GetString()));
        Assert.Equal(7666, RowData(feedId, "receipt").GetProperty("totalCents").GetInt64());

        Assert.Equal(0, (await IngestAsync(userId, "shop", "conn-shop", "receipt", Fuel(exact: true))).Counts.Receipts);
        Assert.Equal(0, (await IngestAsync(userId, "shop", "conn-shop", "receipt", Fuel(exact: false))).Counts.Receipts);
        Assert.Equal("1.859", RowData(feedId, "receipt").GetProperty("items")[0].GetProperty("unitExact").GetString());
    }

    // a price some shops' readers can only send exact, as it is no whole number of cents
    [Fact]
    public async Task An_exact_unit_price_alone_brings_its_rounded_one_and_text_that_is_no_price_brings_neither()
    {
        var (userId, feedId) = await ReceiptFeedAsync("rcp-exact-alone");
        var receipt = Receipt();
        receipt["items"]![0]!.AsObject().Remove("unit_price");
        receipt["items"]![0]!["unit_price_exact"] = "4.005";
        receipt["items"]![1]!["unit_price_exact"] = "4,505";

        await IngestAsync(userId, "shop", "conn-shop", "receipt", receipt);

        var items = RowData(feedId, "receipt").GetProperty("items");
        Assert.Equal((401L, "4.005"), (items[0].GetProperty("unitCents").GetInt64(), items[0].GetProperty("unitExact").GetString()));
        Assert.Equal(450, items[1].GetProperty("unitCents").GetInt64());
        Assert.False(items[1].TryGetProperty("unitExact", out _));
    }

    [Fact]
    public async Task What_the_shop_itself_changed_still_reaches_a_receipt_stored_without_the_exact_price()
    {
        var (userId, feedId) = await ReceiptFeedAsync("rcp-exact-changed");
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Fuel(exact: false));
        var changed = Fuel(exact: true);
        changed["items"]![0]!["name"] = "Euro 98";

        Assert.Equal(1, (await IngestAsync(userId, "shop", "conn-shop", "receipt", changed)).Counts.Receipts);

        var line = RowData(feedId, "receipt").GetProperty("items")[0];
        Assert.Equal(("Euro 98", "1.859"), (line.GetProperty("name").GetString(), line.GetProperty("unitExact").GetString()));
    }

    // removed by the person: the op the first fetch wrote is known, so the same receipt with one more field stays away
    [Fact]
    public async Task A_removed_receipt_fetched_again_with_an_exact_unit_price_stays_removed()
    {
        var (userId, feedId) = await ReceiptFeedAsync("rcp-exact-removed");
        await IngestAsync(userId, "shop", "conn-shop", "receipt", Fuel(exact: false));
        var entityId = factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.Entity == "receipt").EntityId);
        var later = ServerHlc.Encode(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 1, 0).Replace("-server", "-phone1", StringComparison.Ordinal);
        await PersonWritesAsync(feedId, userId, new SyncOpDto("person-removal-1", feedId, "receipt", entityId, [], later, Deleted: true));

        await IngestAsync(userId, "shop", "conn-shop", "receipt", Fuel(exact: true));

        Assert.True(factory.Read(db => db.EntityRows.Single(r => r.SpaceId == feedId && r.Entity == "receipt").Deleted));
    }

    /// <summary>A fuel receipt whose line total and total are worked out, as the connector sent it before it kept the exact
    /// price and as it sends it now: the hash is the connector's own, and the same for both.</summary>
    private static JsonObject Fuel(bool exact)
    {
        var line = new Kit.ReceiptItem
        {
            Name = "Euro 95", Quantity = 41.237m, QuantityUnit = "l", UnitPrice = Kit.Money.Eur(186), UnitPriceExact = exact ? "1.859" : null,
            Total = Kit.LineTotal.Times(Kit.Money.Eur(186), exact ? "1.859" : null, 41.237m), TotalIsDerived = true,
        };
        var receipt = new Kit.Receipt
        {
            Id = "rcp_fuel", ExternalId = "fuel-1", Merchant = new Kit.Merchant { Id = "shop", Name = "Voorbeeldpomp" },
            PurchasedAt = new DateTimeOffset(2026, 11, 2, 10, 0, 0, TimeSpan.FromHours(1)), Total = line.Total, TotalIsDerived = true, Items = [line],
        };
        return JsonNode.Parse(JsonSerializer.Serialize(receipt with { ContentHash = Kit.ContentHash.Of(receipt) }, Connector.Kit.ConnectorWireJson.Options))!.AsObject();
    }

    private static JsonObject Receipt() => JsonNode.Parse(ReceiptJson)!.AsObject();

    private static JsonObject Receipt(string? orderState)
    {
        var receipt = Receipt();
        if (orderState is not null) receipt["order_state"] = orderState;
        return receipt;
    }

    private static JsonObject Debt() => JsonNode.Parse(DebtJson)!.AsObject();

    private async Task<Guid> UserAsync(string sub)
    {
        using var client = factory.ClientFor(sub);
        Assert.True((await client.GetAsync("/connectors")).IsSuccessStatusCode);   // provisions the user
        return factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
    }

    private async Task<(Guid UserId, string FeedId)> ReceiptFeedAsync(string sub) =>
        (await UserAsync(sub), ImportIds.PersonalFeedSpaceId(ImportIds.ReceiptFeedRef("conn-shop"), sub));

    private async Task<ConnectorIngestResult> IngestAsync(Guid userId, string provider, string connectionId, string shape, JsonObject record)
    {
        using var scope = factory.Services.CreateScope();
        var ingest = scope.ServiceProvider.GetRequiredService<ConnectorIngest>();
        return await ingest.IngestAsync(userId, provider, provider.ToUpperInvariant(), connectionId, shape, [record], CancellationToken.None);
    }

    private async Task PersonWritesAsync(string spaceId, Guid userId, SyncOpDto op)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var space = await db.Spaces.FindAsync(spaceId) ?? throw new InvalidOperationException("no feed");
        await new SyncWriter(db).ApplyAsync(space, userId, [op]);
        await db.SaveChangesAsync();
    }

    private int OpCount(string spaceId) => factory.Read(db => db.SyncOps.Count(o => o.SpaceId == spaceId));

    private JsonElement RowData(string spaceId, string entity) =>
        JsonDocument.Parse(factory.Read(db => db.EntityRows.Single(r => r.SpaceId == spaceId && r.Entity == entity).DataJson)).RootElement;
}
