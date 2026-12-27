using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Munni.Api.Data;
using Munni.Api.Sync;
using Munni.Api.Validation;

namespace Munni.Api.Tests;

/// <summary>Tests that move megabytes through a host run on their own: beside the others they take the time a test
/// waiting on a session's state does not have (the captcha login waited its ten seconds out, two full runs in a row).</summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class MovesMegabytes
{
    public const string Name = "moves megabytes";
}

[Collection(MovesMegabytes.Name)]
public class SyncEndpointsTests : IClassFixture<SyncApiFactory>
{
    private static readonly string[] WroteCategory = ["catId"];
    private readonly SyncApiFactory _factory;

    public SyncEndpointsTests(SyncApiFactory factory) => _factory = factory;

    private HttpClient ClientFor(string sub)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-User-Sub", sub);
        client.DefaultRequestHeaders.Add("X-Munni-Device", "test-device");
        return client;
    }

    private static SyncOpDto Op(string spaceId, string entityId, string field, string value, string hlc) =>
        new(Guid.NewGuid().ToString(), spaceId, "category", entityId,
            new() { [field] = JsonSerializer.SerializeToElement(value) }, hlc);

    [Fact]
    public async Task PushCreatesSpace_PullReturnsOps_RetryIsIdempotent()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");

        var op = Op(spaceId, "c1", "name", "Food", "000000100-0000-devA");
        var push = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [op]));
        Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());
        var result = await push.Content.ReadFromJsonAsync<PushResponse>();
        Assert.Equal(1, result!.Accepted);

        var retry = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [op]));
        var retryResult = await retry.Content.ReadFromJsonAsync<PushResponse>();
        Assert.Equal(0, retryResult!.Accepted);
        Assert.Equal(1, retryResult.Duplicates);
        Assert.Equal(result.LastSeq, retryResult.LastSeq);

        var pull = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        Assert.Single(pull!.Ops);
        Assert.Equal("c1", pull.Ops[0].EntityId);
    }

    private HttpClient ClientNaming(string sub, string? protocol)
    {
        var client = ClientFor(sub);
        client.DefaultRequestHeaders.Remove(ApiProtocol.Header);
        if (protocol is not null) client.DefaultRequestHeaders.Add(ApiProtocol.Header, protocol);
        return client;
    }

    [Theory]
    [InlineData(null)]
    [InlineData("10")]
    [InlineData("0")]
    [InlineData("-11")]
    [InlineData("eleven")]
    public async Task An_app_that_names_no_protocol_or_an_old_one_is_told_to_update_on_every_sync_route(string? protocol)
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var current = ClientFor("vera");
        await current.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "c1", "name", "Food", "000000100-0000-devA")]));
        var old = ClientNaming("vera", protocol);
        var late = new PushRequest("dev2", [Op(spaceId, "c2", "name", "Rent", "000000200-0000-devB")]);

        HttpResponseMessage[] refused =
        [
            await old.GetAsync("/me/spaces"),
            await old.GetAsync("/sync/heads"),
            await old.GetAsync("/sync/events"),
            await old.GetAsync($"/sync/{spaceId}/pull?since=0"),
            await old.GetAsync($"/sync/{spaceId}/bootstrap"),
            await old.PostAsJsonAsync($"/sync/{spaceId}/push", late),
        ];

        foreach (var answer in refused)
        {
            Assert.Equal(HttpStatusCode.UpgradeRequired, answer.StatusCode);
            var body = await answer.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(ClientProtocolFilter.Error, body.GetProperty("error").GetString());
            Assert.Equal(ApiProtocol.MinClient, body.GetProperty("minClientProtocol").GetInt32());
        }
        var held = await current.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        Assert.Equal("c1", Assert.Single(held!.Ops).EntityId);
    }

    [Fact]
    public async Task An_app_ahead_of_the_server_syncs_and_a_refused_one_still_reaches_what_shows_its_update_screen()
    {
        var ahead = ClientNaming("vera", (ApiProtocol.Version + 1).ToString(System.Globalization.CultureInfo.InvariantCulture));
        Assert.Equal(HttpStatusCode.OK, (await ahead.GetAsync("/me/spaces")).StatusCode);

        var unnamed = ClientNaming("vera", null);
        Assert.Equal(HttpStatusCode.OK, (await unnamed.GetAsync("/health")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await unnamed.GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task NonMemberIsForbidden()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        var mallory = ClientFor("mallory");

        await alice.PostAsJsonAsync($"/sync/{spaceId}/push",
            new PushRequest("dev1", [Op(spaceId, "c1", "name", "Food", "000000100-0000-devA")]));

        Assert.Equal(HttpStatusCode.Forbidden, (await mallory.GetAsync($"/sync/{spaceId}/pull?since=0")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await mallory.GetAsync($"/sync/{spaceId}/bootstrap")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await mallory.PostAsJsonAsync($"/sync/{spaceId}/push",
            new PushRequest("dev2", [Op(spaceId, "c1", "name", "Hijack", "000000999-0000-devM")]))).StatusCode);
    }

    [Fact]
    public async Task TwoDevicesConvergeThroughServer_StaleFieldRejected()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");

        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devA",
            [new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "category", "c1",
                new() { ["name"] = JsonSerializer.SerializeToElement("A"), ["color"] = JsonSerializer.SerializeToElement("red") },
                "000000100-0000-devA")]));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push",
            new PushRequest("devB", [Op(spaceId, "c1", "name", "B", "000000200-0000-devB")]));
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push",
            new PushRequest("devA", [Op(spaceId, "c1", "name", "stale", "000000150-0000-devA")]));

        var bootstrap = await alice.GetFromJsonAsync<BootstrapResponse>($"/sync/{spaceId}/bootstrap");
        var row = Assert.Single(bootstrap!.Rows);
        var data = row.Data.Deserialize<Dictionary<string, string>>()!;
        Assert.Equal("B", data["name"]);      // t=200 wins over stale t=150
        Assert.Equal("red", data["color"]);   // untouched field survives
        Assert.Equal(3, bootstrap.LatestSeq); // all ops recorded for pull replay
    }

    /// a row another source replaced, and the record a space keeps of the work it carried, are plain synced fields: the
    /// server takes and relays them like any other, an op a second device derived the same is kept once, and a
    /// stamp derived right behind another (old stamp + "~" + a fingerprint) outranks it but not a later edit
    [Fact]
    public async Task A_replacement_mark_and_a_carry_record_are_taken_relayed_and_merged()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        var raw = new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "transaction", "t-file",
            new()
            {
                ["accountId"] = JsonSerializer.SerializeToElement("acct-file"),
                ["amountCents"] = JsonSerializer.SerializeToElement(-2500),
                ["replacedBy"] = JsonSerializer.SerializeToElement("t-bank"),
            },
            "000000100-0000-devA");
        var record = new SyncOpDto("op-derived-1", spaceId, "txMeta", "meta-t-bank",
            new()
            {
                ["txId"] = JsonSerializer.SerializeToElement("t-bank"),
                ["catId"] = JsonSerializer.SerializeToElement("groceries"),
                ["carriedFrom"] = JsonSerializer.SerializeToElement("t-file"),
                ["carryBefore"] = JsonSerializer.SerializeToElement(new
                {
                    before = new { notes = "bank note" },
                    wrote = WroteCategory,
                    moved = new { rows = Array.Empty<object>(), receiptLinks = new[] { new { id = "rcpt", first = true, also = false, asked = false } }, entries = Array.Empty<string>() },
                }),
            },
            "000000000-0000-derived~0abc123");
        var push = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devA", [raw, record]));
        Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());
        Assert.Equal(2, (await push.Content.ReadFromJsonAsync<PushResponse>())!.Accepted);

        // a second device that did the same carry sent the very same op: one of them is kept
        var again = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devB", [record]));
        Assert.Equal(1, (await again.Content.ReadFromJsonAsync<PushResponse>())!.Duplicates);

        // taken apart: the mark cleared right behind the stamp that set it; an older device's copy loses to it
        var cleared = new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "transaction", "t-file",
            new() { ["replacedBy"] = JsonSerializer.SerializeToElement<string?>(null) }, "000000100-0000-devA~1f2e3d4");
        var stale = new SyncOpDto(Guid.NewGuid().ToString(), spaceId, "transaction", "t-file",
            new() { ["replacedBy"] = JsonSerializer.SerializeToElement("t-other") }, "000000099-0000-devC");
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devA", [cleared, stale]));

        var pull = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        var relayed = pull!.Ops.Single(o => o.EntityId == "meta-t-bank");
        Assert.Equal("t-file", relayed.Fields["carriedFrom"].GetString());
        Assert.Equal("bank note", relayed.Fields["carryBefore"].GetProperty("before").GetProperty("notes").GetString());
        Assert.Equal("rcpt", relayed.Fields["carryBefore"].GetProperty("moved").GetProperty("receiptLinks")[0].GetProperty("id").GetString());

        var bootstrap = await alice.GetFromJsonAsync<BootstrapResponse>($"/sync/{spaceId}/bootstrap");
        var row = bootstrap!.Rows.Single(r => r.EntityId == "t-file");
        Assert.Equal(JsonValueKind.Null, row.Data.GetProperty("replacedBy").ValueKind);
        Assert.Equal("000000100-0000-devA~1f2e3d4", row.FieldVersions["replacedBy"]);
        Assert.Equal("t-file", bootstrap.Rows.Single(r => r.EntityId == "meta-t-bank").Data.GetProperty("carriedFrom").GetString());
    }

    [Fact]
    public async Task NoAuthHeaderIsUnauthorized()
    {
        var anon = _factory.CreateClient();
        var response = await anon.GetAsync($"/sync/space_x/pull?since=0");
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public void UniqueViolationPredicate_MatchesOnlyPostgresDuplicateKey()
    {
        // #281: the push retry keys on exactly the concurrent-insert
        // signal — anything else must keep surfacing
        var dup = new DbUpdateException("save failed",
            new Npgsql.PostgresException("duplicate key", "ERROR", "ERROR", "23505"));
        Assert.True(SyncWriter.IsUniqueViolation(dup));
        Assert.False(SyncWriter.IsUniqueViolation(new DbUpdateException("save failed",
            new Npgsql.PostgresException("deadlock", "ERROR", "ERROR", "40P01"))));
        Assert.False(SyncWriter.IsUniqueViolation(new DbUpdateException("save failed", new InvalidOperationException())));
    }

    [Fact]
    public async Task A_snapshot_comes_in_pages_and_names_where_the_history_continues()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        var total = SyncEndpoints.SnapshotPageRows + 500;
        foreach (var chunk in Enumerable.Range(0, total).Chunk(1000))
        {
            var push = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
                [.. chunk.Select(i => Op(spaceId, $"c{i:D5}", "name", $"Category {i}", $"{100 + i:D9}-0000-devA"))]));
            Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());
        }

        var first = await alice.GetFromJsonAsync<BootstrapResponse>($"/sync/{spaceId}/bootstrap");
        Assert.Equal(SyncEndpoints.SnapshotPageRows, first!.Rows.Count);
        Assert.Equal(total, first.LatestSeq);
        Assert.NotNull(first.Next);

        // a change made between two pages lies after the first page's head: the pull that follows the snapshot brings it
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "c00000", "name", "Renamed", "000900000-0000-devA")]));

        var second = await alice.GetFromJsonAsync<BootstrapResponse>($"/sync/{spaceId}/bootstrap?after={Uri.EscapeDataString(first.Next!)}");
        Assert.Equal(500, second!.Rows.Count);
        Assert.Null(second.Next);
        Assert.Equal(total, first.Rows.Concat(second.Rows).Select(r => r.EntityId).Distinct().Count());
        var since = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since={first.LatestSeq}");
        Assert.Equal("Renamed", Assert.Single(since!.Ops).Fields["name"].GetString());

        Assert.Equal(HttpStatusCode.BadRequest, (await alice.GetAsync($"/sync/{spaceId}/bootstrap?after=nocolon")).StatusCode);
    }

    /// <summary>The in-memory database of these tests runs any expression; Postgres must be able to run the page as SQL.</summary>
    [Fact]
    public void A_snapshot_page_is_a_query_the_database_itself_runs()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql("Host=munni-db.invalid;Database=munni;Username=munni;Password=x").Options;
        using var db = new AppDbContext(options);

        var sql = SyncEndpoints.SnapshotRowsAfter(db, "space_1", ("category", "c1")).Take(SyncEndpoints.SnapshotPageRows + 1).ToQueryString();

        Assert.Contains("\"Entity\" > ", sql);
        Assert.Contains("\"EntityId\" > ", sql);
        Assert.Matches(@"ORDER BY \w+\.""Entity"", \w+\.""EntityId""", sql);
        Assert.Contains("LIMIT", sql);
    }

    [Fact]
    public async Task A_snapshot_page_ends_before_it_outgrows_one_download()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        var heavy = new string('x', SyncEndpoints.SnapshotPageChars * 45 / 100);
        foreach (var id in new[] { "p1", "p2", "p3" })
        {
            var push = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, id, "picture", heavy, "000000100-0000-devA")]));
            Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());
        }

        var first = await alice.GetFromJsonAsync<BootstrapResponse>($"/sync/{spaceId}/bootstrap");
        Assert.Equal(["p1", "p2"], first!.Rows.Select(r => r.EntityId));
        var second = await alice.GetFromJsonAsync<BootstrapResponse>($"/sync/{spaceId}/bootstrap?after={Uri.EscapeDataString(first.Next!)}");
        Assert.Equal(["p3"], second!.Rows.Select(r => r.EntityId));
        Assert.Null(second.Next);
    }

    /// <summary>#648: a photo deleted after a reading its owner trusts is not kept anywhere on the server.</summary>
    [Fact]
    public async Task A_removed_receipt_photo_leaves_the_row_and_the_log_and_a_replay_still_ends_at_a_removed_file()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        SyncOpDto File(string id, Dictionary<string, JsonElement> fields, string hlc, bool removed = false) =>
            new(Guid.NewGuid().ToString(), spaceId, ReceiptFileSplit.FileEntity, id, fields, hlc, removed);
        Dictionary<string, JsonElement> Picture(string content) => new()
        {
            ["ownerId"] = JsonSerializer.SerializeToElement("receipt-1"),
            ["dataUrl"] = JsonSerializer.SerializeToElement(content),
        };
        const string photo = "data:image/jpeg;base64,ZmFrZQ==";
        Assert.True((await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
            [File("gone", Picture(photo), "000000100-0000-devA"), File("kept", Picture(photo), "000000100-0000-devA")]))).IsSuccessStatusCode);

        Assert.True((await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1",
            [File("gone", new(), "000000200-0000-devA", removed: true)]))).IsSuccessStatusCode);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var rows = db.EntityRows.AsNoTracking().Where(r => r.SpaceId == spaceId).ToDictionary(r => r.EntityId);
        Assert.True(rows["gone"].Deleted);
        Assert.DoesNotContain("base64", rows["gone"].DataJson);
        Assert.Contains("receipt-1", rows["gone"].DataJson);
        Assert.Contains(photo, rows["kept"].DataJson);
        var log = db.SyncOps.AsNoTracking().Where(o => o.SpaceId == spaceId && o.EntityId == "gone").OrderBy(o => o.Seq).ToList();
        Assert.Equal([false, true], log.Select(o => o.Deleted));
        Assert.DoesNotContain("base64", log[0].PayloadJson);

        // a device that never held the photo replays the log: every change is still there, the picture is not
        var pull = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        Assert.Equal(3, pull!.Ops.Count);
        Assert.Equal(string.Empty, pull.Ops.First(o => o.EntityId == "gone" && !o.Deleted).Fields["dataUrl"].GetString());
        Assert.Equal(photo, pull.Ops.Single(o => o.EntityId == "kept").Fields["dataUrl"].GetString());
    }

    [Fact]
    public async Task A_photo_added_and_removed_in_one_sync_or_changed_late_after_its_removal_leaves_no_picture_in_the_log()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        SyncOpDto File(string id, string? content, string hlc, bool removed = false) =>
            new(Guid.NewGuid().ToString(), spaceId, ReceiptFileSplit.FileEntity, id,
                content is null ? new() : new() { ["ownerId"] = JsonSerializer.SerializeToElement("receipt-1"), ["dataUrl"] = JsonSerializer.SerializeToElement(content) },
                hlc, removed);
        const string photo = "data:image/jpeg;base64,ZmFrZQ==";
        async Task PushAsync(params SyncOpDto[] ops) =>
            Assert.True((await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [.. ops]))).IsSuccessStatusCode);

        await PushAsync(File("once", photo, "000000100-0000-devA"), File("once", null, "000000200-0000-devA", removed: true));
        await PushAsync(File("late", photo, "000000100-0000-devA"));
        await PushAsync(File("late", null, "000000300-0000-devA", removed: true));
        // made on another device before the removal, synced after it: the removal still stands
        await PushAsync(File("late", photo, "000000200-0000-devB"));

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.All(db.EntityRows.AsNoTracking().Where(r => r.SpaceId == spaceId).ToList(), row =>
        {
            Assert.True(row.Deleted);
            Assert.DoesNotContain("base64", row.DataJson);
        });
        var log = db.SyncOps.AsNoTracking().Where(o => o.SpaceId == spaceId).ToList();
        Assert.Equal(5, log.Count);
        Assert.All(log, op => Assert.DoesNotContain("base64", op.PayloadJson));
        var pull = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        Assert.All(pull!.Ops, op => Assert.DoesNotContain("base64", JsonSerializer.Serialize(op.Fields)));
    }

    [Fact]
    public async Task A_photo_written_again_after_its_removal_keeps_what_it_holds()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        SyncOpDto File(Dictionary<string, JsonElement> fields, string hlc, bool removed = false) =>
            new(Guid.NewGuid().ToString(), spaceId, ReceiptFileSplit.FileEntity, "photo", fields, hlc, removed);
        var later = new Dictionary<string, JsonElement> { ["dataUrl"] = JsonSerializer.SerializeToElement("data:image/jpeg;base64,bmlldXc=") };
        // the removal reaches the server after a newer picture did: the newer write wins and the file lives
        Assert.True((await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [File(later, "000000300-0000-devB")]))).IsSuccessStatusCode);
        Assert.True((await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [File(new(), "000000200-0000-devA", removed: true)]))).IsSuccessStatusCode);

        using var scope = _factory.Services.CreateScope();
        var row = scope.ServiceProvider.GetRequiredService<AppDbContext>().EntityRows.AsNoTracking().Single(r => r.SpaceId == spaceId);
        Assert.False(row.Deleted);
        Assert.Contains("bmlldXc=", row.DataJson);
    }

    /// <summary>#630: a photo or an invoice is one op, and a thousand of them were one answer.</summary>
    [Fact]
    public async Task A_pull_ends_its_page_before_it_outgrows_one_download_and_goes_on_from_there()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        var heavy = new string('x', SyncEndpoints.PullPageChars * 45 / 100);
        foreach (var id in new[] { "p1", "p2", "p3" })
        {
            var push = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, id, "picture", heavy, "000000100-0000-devA")]));
            Assert.True(push.IsSuccessStatusCode, await push.Content.ReadAsStringAsync());
        }
        // one op larger than a page still travels: alone
        var huge = new string('y', SyncEndpoints.PullPageChars + 10);
        await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [Op(spaceId, "p4", "picture", huge, "000000100-0000-devA"), Op(spaceId, "p5", "name", "small", "000000100-0000-devA")]));

        var first = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        Assert.Equal(["p1", "p2"], first!.Ops.Select(o => o.EntityId));
        Assert.Equal(2, first.NextSince);
        Assert.Equal(5, first.LatestSeq);
        var second = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since={first.NextSince}");
        Assert.Equal(["p3"], second!.Ops.Select(o => o.EntityId));
        var third = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since={second.NextSince}");
        Assert.Equal(["p4"], third!.Ops.Select(o => o.EntityId));
        var last = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since={third.NextSince}");
        Assert.Equal(["p5"], last!.Ops.Select(o => o.EntityId));
        Assert.Equal(5, last.NextSince);
    }

    [Fact]
    public async Task A_large_receipt_file_is_taken_and_a_change_too_heavy_to_keep_is_refused_without_a_trace()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var alice = ClientFor("alice");
        SyncOpDto File(string id, int dataUrlChars) => new(Guid.NewGuid().ToString(), spaceId, ReceiptFileSplit.FileEntity, id, new()
        {
            ["ownerId"] = JsonSerializer.SerializeToElement("receipt-1"),
            ["dataUrl"] = JsonSerializer.SerializeToElement("data:image/jpeg;base64," + new string('A', dataUrlChars)),
        }, "000000100-0000-devA");

        // three times a 2048 px photo as heavy as the app makes one
        var taken = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [File("photo", 10_000_000)]));
        Assert.True(taken.IsSuccessStatusCode, await taken.Content.ReadAsStringAsync());

        // the answer the app parks a change on instead of sending it again and again
        var refused = await alice.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("dev1", [File("heavy", SyncOpDtoValidator.MaxFieldBytes)]));
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, refused.StatusCode);
        var answer = await refused.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(SyncLimits.CodeChangeBytes, answer.GetProperty("limit").GetString());
        Assert.Equal(SyncOpDtoValidator.MaxFieldBytes, answer.GetProperty("max").GetInt64());

        var pull = await alice.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        Assert.Equal(["photo"], pull!.Ops.Select(o => o.EntityId));

        var push = _factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Single(e => e.RoutePattern.RawText == "/sync/{spaceId}/push");
        var bodyLimit = push.Metadata.GetMetadata<IRequestSizeLimitMetadata>()?.MaxRequestBodySize;
        Assert.True(bodyLimit > SyncOpDtoValidator.MaxFieldBytes, $"the push takes a body of {bodyLimit?.ToString() ?? "any size"}");
    }

    /// <summary>Postgres answers a text's size from its header; the page must ask it that way, not by reading every invoice.</summary>
    [Fact]
    public void The_sizes_of_a_page_are_asked_of_the_database_without_reading_the_rows()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql("Host=munni-db.invalid;Database=munni;Username=munni;Password=x").Options;
        using var db = new AppDbContext(options);

        var pull = SyncEndpoints.PullSizes(db, "space_1", 10, long.MaxValue).ToQueryString();
        Assert.Contains("octet_length(", pull);
        Assert.DoesNotContain("\"PayloadJson\",", pull);
        Assert.Contains("LIMIT", pull);

        var snapshot = SyncEndpoints.SnapshotSizes(SyncEndpoints.SnapshotRowsAfter(db, "space_1", null).Take(SyncEndpoints.SnapshotPageRows + 1)).ToQueryString();
        Assert.Contains("octet_length(", snapshot);
        Assert.DoesNotContain("\"FieldVersionsJson\"", snapshot);
    }

    [Theory]
    [InlineData(new int[0], 0)]
    [InlineData(new[] { 500 }, 1)]
    [InlineData(new[] { 40, 40, 40 }, 2)]
    [InlineData(new[] { 40, 60, 1 }, 2)]
    [InlineData(new[] { 10, 10, 10 }, 3)]
    public void A_page_takes_what_fits_and_always_its_first(int[] sizes, int expected) =>
        Assert.Equal(expected, SyncEndpoints.Fitting(sizes, 100));

    private static string StampAt(DateTimeOffset when, string device) =>
        string.Concat(ServerHlc.Encode(when.ToUnixTimeMilliseconds(), 0).AsSpan(0, 14), "-", device);

    /// <summary>#668: the newest stamp wins for good. A stamp the app cannot write ("~~~~"), or one from a far year,
    /// used to outrank every change made after it, the owner's included.</summary>
    [Theory]
    [InlineData("~~~~~~~~~~~~~~~~")]
    [InlineData("zzzzzzzzz-zzzz-devM")]
    [InlineData("000001765190000123:0000:devM")]
    public async Task A_made_up_stamp_does_not_outrank_what_is_written_after_it(string forged)
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var owner = ClientFor($"stamp-owner-{Guid.NewGuid():N}");
        var written = StampAt(DateTimeOffset.UtcNow.AddMinutes(-5), "devA");
        await owner.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devA", [Op(spaceId, "c1", "name", "original", written)]));

        var poisoned = await owner.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devM", [Op(spaceId, "c1", "name", "forged", forged)]));
        // taken, as a change made now: a refusal would block the device's whole outbox
        Assert.Equal(HttpStatusCode.OK, poisoned.StatusCode);

        var later = StampAt(DateTimeOffset.UtcNow.AddSeconds(5), "devA");
        await owner.PostAsJsonAsync($"/sync/{spaceId}/push", new PushRequest("devA", [Op(spaceId, "c1", "name", "repaired", later)]));

        var row = Assert.Single((await owner.GetFromJsonAsync<BootstrapResponse>($"/sync/{spaceId}/bootstrap"))!.Rows);
        Assert.Equal("repaired", row.Data.Deserialize<Dictionary<string, string>>()!["name"]);
        // what other devices are handed carries no stamp ahead of this clock's reach either
        var pulled = await owner.GetFromJsonAsync<PullResponse>($"/sync/{spaceId}/pull?since=0");
        var limit = StampAt(DateTimeOffset.UtcNow.Add(ClientHlc.Ahead), "~");
        Assert.All(pulled!.Ops, op => Assert.True(string.CompareOrdinal(op.Hlc, limit) < 0, op.Hlc));
    }

    [Fact]
    public void A_stamp_the_app_wrote_is_kept_as_it_is()
    {
        var now = DateTimeOffset.UtcNow;
        var own = StampAt(now, "a1b2c3d4e5f6");
        Assert.Equal(own, ClientHlc.Admit(own, now));
        // the app's "right behind that stamp", and a device whose clock runs a day ahead
        Assert.Equal(own + "~", ClientHlc.Admit(own + "~", now));
        // a write derived from the row it replaces, and one derived from that in turn
        Assert.Equal(own + "~0k3f9zq", ClientHlc.Admit(own + "~0k3f9zq", now));
        Assert.Equal(own + "~~1b7x2mc", ClientHlc.Admit(own + "~~1b7x2mc", now));
        var ahead = StampAt(now.AddHours(24), "a1b2c3d4e5f6");
        Assert.Equal(ahead, ClientHlc.Admit(ahead, now));
        Assert.Equal(ServerHlc.Floor, ClientHlc.Admit(ServerHlc.Floor, now));

        // past what a clock can be off by: this moment, with the device's own counter and name
        var far = string.Concat(StampAt(now.AddDays(400), "x").AsSpan(0, 9), "-00a7-a1b2c3d4e5f6");
        var kept = ClientHlc.Admit(far, now);
        Assert.EndsWith("-00a7-a1b2c3d4e5f6", kept);
        Assert.Equal(ServerHlc.Encode(now.ToUnixTimeMilliseconds(), 0)[..9], kept[..9]);
    }

    private async Task WriteRestoreAsync(string id, string mode)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.AppSettings.Add(new AppSetting { Key = RestoreGenerations.KeyPrefix + id, Value = mode });
        await db.SaveChangesAsync();
    }

    private static string GenerationOf(HttpResponseMessage answer) => Assert.Single(answer.Headers.GetValues(RestoreGenerations.Header));

    /// <summary>#829: a device keeps its place in the database that answered it. A database put back from a backup is
    /// another one, and every sync answer says which it is.</summary>
    [Fact]
    public async Task Every_sync_answer_names_the_restore_the_database_stands_at()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var vera = ClientFor($"restore-{Guid.NewGuid():N}");
        var push = new PushRequest("dev1", [Op(spaceId, "c1", "name", "Food", "000000100-0000-devA")]);
        var before = GenerationOf(await vera.PostAsJsonAsync($"/sync/{spaceId}/push", push));

        // the procedure names a restore by its moment, so the newest row is the one that sorts last
        var first = $"29990101T000000Z-{Guid.NewGuid():N}";
        await WriteRestoreAsync(first, RestoreGenerations.Recover);
        var second = $"29990102T000000Z-{Guid.NewGuid():N}";
        await WriteRestoreAsync(second, "ROLLBACK ");
        var third = $"29990103T000000Z-{Guid.NewGuid():N}";
        await WriteRestoreAsync(third, "a word from a later build");

        HttpResponseMessage[] answers =
        [
            await vera.GetAsync("/me/spaces"),
            await vera.GetAsync("/sync/heads"),
            await vera.GetAsync($"/sync/{spaceId}/pull?since=0"),
            await vera.GetAsync($"/sync/{spaceId}/bootstrap"),
            await vera.PostAsJsonAsync($"/sync/{spaceId}/push", push),
            await vera.GetAsync("/sync/generation"),
        ];
        Assert.All(answers, answer =>
        {
            Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
            Assert.Equal(third, GenerationOf(answer));
        });
        Assert.NotEqual(third, before);

        var listed = await answers[^1].Content.ReadFromJsonAsync<RestoreGenerationResponse>();
        Assert.Equal(third, listed!.Generation);
        var own = listed.Restores.Where(r => r.Id == first || r.Id == second || r.Id == third).ToList();
        Assert.Equal([first, second, third], own.Select(r => r.Id));
        // only the stated word takes anything away from a device: a word nobody knows reads as the one that keeps
        Assert.Equal([RestoreGenerations.Recover, RestoreGenerations.Rollback, RestoreGenerations.Recover], own.Select(r => r.Mode));
    }

    [Fact]
    public async Task A_request_in_step_with_another_database_is_refused_before_anything_of_it_is_kept()
    {
        var spaceId = $"space_{Guid.NewGuid():N}";
        var vera = ClientFor($"moved-{Guid.NewGuid():N}");
        var current = GenerationOf(await vera.GetAsync("/sync/heads"));

        using var stale = new HttpRequestMessage(HttpMethod.Post, $"/sync/{spaceId}/push")
        {
            Content = JsonContent.Create(new PushRequest("dev1", [Op(spaceId, "c1", "name", "Food", "000000100-0000-devA")])),
        };
        stale.Headers.Add(RestoreGenerations.Header, "the-one-before");
        var refused = await vera.SendAsync(stale);

        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal(current, GenerationOf(refused));
        Assert.Equal(RestoreGenerations.Moved, (await refused.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString());
        // the push would have made the space: it was not
        Assert.DoesNotContain(spaceId, (await vera.GetFromJsonAsync<List<string>>("/me/spaces"))!);

        using var inStep = new HttpRequestMessage(HttpMethod.Get, "/sync/heads");
        inStep.Headers.Add(RestoreGenerations.Header, current);
        Assert.Equal(HttpStatusCode.OK, (await vera.SendAsync(inStep)).StatusCode);
    }

    [Fact]
    public async Task The_list_of_restores_is_for_a_signed_in_app_on_a_current_protocol()
    {
        var anon = _factory.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.GetAsync("/sync/generation")).StatusCode);
        var old = ClientNaming("vera", "19");
        Assert.Equal(HttpStatusCode.UpgradeRequired, (await old.GetAsync("/sync/generation")).StatusCode);
    }
}

public class SyncApiFactory : MunniApiFactory
{
    protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
    {
        builder.UseSetting("Auth:TestMode", "true");
        builder.UseSetting("Db:AutoMigrate", "false");
        builder.UseSetting("environment", "Development");
        builder.UseSetting("TrustedProxies:0", RateLimitedApiFactory.Proxy);
        builder.ConfigureServices(services =>
        {
            services.AddTransient<Microsoft.AspNetCore.Hosting.IStartupFilter, PeerAddress>();
            // strip the Npgsql registration entirely (EF 10 also registers IDbContextOptionsConfiguration)
            foreach (var d in services
                         .Where(d =>
                             d.ServiceType == typeof(DbContextOptions<AppDbContext>) ||
                             d.ServiceType == typeof(DbContextOptions) ||
                             d.ServiceType == typeof(AppDbContext) ||
                             d.ServiceType.Name.Contains("IDbContextOptionsConfiguration"))
                         .ToList())
            {
                services.Remove(d);
            }
            services.AddDbContext<AppDbContext>(o => o.UseInMemoryDatabase("sync-tests"));
            // /geo must never reach the real ip-api.com from tests
            services.AddHttpClient("geo").ConfigurePrimaryHttpMessageHandler(() => new FakeGeoLookupHandler());
        });
    }
}

internal sealed class FakeGeoLookupHandler : HttpMessageHandler
{
    public static int Calls;
    public static readonly System.Collections.Concurrent.ConcurrentQueue<Uri> Asked = new();

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        Interlocked.Increment(ref Calls);
        Asked.Enqueue(request.RequestUri!);
        return Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)
        {
            Content = new StringContent("""{"success":true,"country_code":"NL"}""", System.Text.Encoding.UTF8, "application/json"),
        });
    }
}
