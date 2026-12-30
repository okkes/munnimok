using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Accounts;
using Munni.Api.Connectors;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests.Connectors;

// a removal an old app made, or one that never reached the relay, leaves the connection's account references behind
public class RemovedConnectionSweepTests
{
    private static readonly Guid Person = Guid.NewGuid();
    private static readonly Guid Stranger = Guid.NewGuid();
    private const string Connections = "feed-connections";

    private sealed class CapturingLogger : ILogger
    {
        public List<(LogLevel Level, string Message)> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add((logLevel, formatter(state, exception)));
    }

    private static AppDbContext Db() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"removed-{Guid.NewGuid():N}").Options);

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);

    /// <summary>The connection as the app lists it in the person's own feed, and its removal there.</summary>
    private static async Task ListedAsync(AppDbContext db, string connectionId, bool removed)
    {
        if (await db.FeedSpaces.FindAsync(Connections) is null)
        {
            db.FeedSpaces.Add(new FeedSpace { Id = Connections, OwnerUserId = Person, AccountRef = ImportIds.ConnectionsFeedRef });
        }
        var feed = await db.Spaces.FindAsync(Connections) ?? db.Spaces.Add(new Space { Id = Connections }).Entity;
        var writer = new SyncWriter(db);
        var fields = new Dictionary<string, JsonElement> { ["store"] = Json("mock-bank"), ["displayName"] = Json("Bank") };
        await writer.ApplyAsync(feed, null, [new SyncOpDto(Guid.NewGuid().ToString("N"), Connections, "storeConn", connectionId, fields, ServerHlc.Now())]);
        if (removed)
        {
            await writer.ApplyAsync(feed, null, [new SyncOpDto(Guid.NewGuid().ToString("N"), Connections, "storeConn", connectionId, new(), ServerHlc.Now(1), Deleted: true)]);
        }
        await db.SaveChangesAsync();
    }

    private static async Task ReferenceAsync(AppDbContext db, string id, Guid user, string? connectionId, string feedId, string? tracks = null)
    {
        db.ConnectorAccountRefs.Add(new ConnectorAccountRef
        {
            Id = id,
            UserId = user,
            Provider = "mock-bank",
            ExternalId = id,
            AccountRef = $"NL00MOCK{feedId}",
            FeedSpaceId = feedId,
            AccountEntityId = $"acct-{feedId}",
            Currency = "EUR",
            ConnectionId = connectionId,
        });
        if (tracks is null)
        {
            await db.SaveChangesAsync();
            return;
        }
        db.ConnectorPendingTxs.Add(new ConnectorPendingTx { AccountRefId = id, EntityId = tracks });
        var feed = await db.Spaces.FindAsync(feedId) ?? db.Spaces.Add(new Space { Id = feedId }).Entity;
        var fields = new Dictionary<string, JsonElement>
        {
            ["accountId"] = Json($"acct-{feedId}"),
            ["date"] = Json("2026-10-06"),
            ["amountCents"] = Json(-1300),
            ["pending"] = Json(1),
        };
        await new SyncWriter(db).ApplyAsync(feed, null, [new SyncOpDto(Guid.NewGuid().ToString("N"), feedId, "transaction", tracks, fields, ServerHlc.Now())]);
        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task Only_references_of_a_connection_the_person_removed_and_nothing_binds_are_settled_at_every_start()
    {
        using var db = Db();
        var ct = CancellationToken.None;
        var log = new CapturingLogger();
        await ListedAsync(db, "conn-removed", removed: true);
        await ListedAsync(db, "conn-expired", removed: false);
        await ListedAsync(db, "conn-bound", removed: true);
        await ListedAsync(db, "conn-elsewhere", removed: true);
        await ReferenceAsync(db, "acc_removed_x", Person, "conn-removed", "feed-x", tracks: "res-x");
        await ReferenceAsync(db, "acc_removed_y", Person, "conn-removed", "feed-y", tracks: "res-y");
        // a session that expired drops its binding while the connection waits to be signed in again
        await ReferenceAsync(db, "acc_expired_x", Person, "conn-expired", "feed-x", tracks: "res-expired");
        // removed in the app, but the party never answered the removal: the binding stands
        await ReferenceAsync(db, "acc_bound", Person, "conn-bound", "feed-z", tracks: "res-bound");
        db.ConnectorSessions.Add(new ConnectorSession { Id = "ses_bound", UserId = Person, Provider = "mock-bank", ConnectionId = "conn-bound", State = "active" });
        await ReferenceAsync(db, "acc_unlisted", Person, "conn-unlisted", "feed-u", tracks: "res-unlisted");
        await ReferenceAsync(db, "acc_unnamed", Person, null, "feed-n");
        await ReferenceAsync(db, "acc_stranger", Stranger, "conn-elsewhere", "feed-s", tracks: "res-stranger");

        var counts = await RemovedConnectionSweep.SweepAsync(db, log, ct);

        Assert.Equal(new RemovedConnectionCounts(Forgotten: 2, Reserved: 2, Tombstoned: 1, Unproven: 3, StillBound: 1), counts);
        Assert.True(await db.ConnectorSessions.AnyAsync(s => s.Id == "ses_bound", ct));
        var line = Assert.Single(log.Lines);
        Assert.Equal(LogLevel.Information, line.Level);
        Assert.DoesNotContain("conn-", line.Message, StringComparison.Ordinal);
        var left = await db.ConnectorAccountRefs.Select(a => a.Id).OrderBy(id => id).ToListAsync(ct);
        Assert.Equal(["acc_bound", "acc_expired_x", "acc_stranger", "acc_unlisted", "acc_unnamed"], left);
        bool Deleted(string id) => db.EntityRows.Single(r => r.Entity == "transaction" && r.EntityId == id).Deleted;
        List<string> TrackedBy(string id) => [.. db.ConnectorPendingTxs.Where(p => p.EntityId == id).Select(p => p.AccountRefId).OrderBy(r => r)];
        Assert.False(Deleted("res-x"));
        Assert.Equal(["acc_expired_x"], TrackedBy("res-x"));
        Assert.True(Deleted("res-y"));
        Assert.Empty(TrackedBy("res-y"));
        foreach (var (row, by) in new[] { ("res-expired", "acc_expired_x"), ("res-bound", "acc_bound"), ("res-unlisted", "acc_unlisted"), ("res-stranger", "acc_stranger") })
        {
            Assert.False(Deleted(row));
            Assert.Equal([by], TrackedBy(row));
        }
        Assert.False((await db.EntityRows.SingleAsync(r => r.Entity == "storeConn" && r.EntityId == "conn-expired", ct)).Deleted);

        // a removal that never reached the relay is settled at the next start
        await ReferenceAsync(db, "acc_removed_later", Person, "conn-removed", "feed-l", tracks: "res-later");
        Assert.Equal(new RemovedConnectionCounts(1, 1, 1, 3, 1), await RemovedConnectionSweep.SweepAsync(db, log, ct));
        Assert.False(await db.ConnectorAccountRefs.AnyAsync(a => a.Id == "acc_removed_later", ct));
        Assert.True(Deleted("res-later"));
    }

    [Fact]
    public async Task A_start_with_nothing_to_settle_or_count_says_nothing()
    {
        using var db = Db();
        var log = new CapturingLogger();
        await ListedAsync(db, "conn-expired", removed: false);
        await ReferenceAsync(db, "acc_expired", Person, "conn-expired", "feed-e", tracks: "res-expired");

        Assert.Equal(new RemovedConnectionCounts(0, 0, 0, 1, 0), await RemovedConnectionSweep.SweepAsync(db, log, CancellationToken.None));
        Assert.Empty(log.Lines);
    }
}

// the removal reached the server only by sync, so the binding stayed and the nightly run kept fetching a connection the
// person had removed: it is ended at the party and forgotten, once the person's own data proves the removal
public class RemovedConnectionEndingTests(ConnectorApiFactory factory) : IClassFixture<ConnectorApiFactory>
{
    private const string MockBank = "mock-bank-simple";

    [Fact]
    public async Task A_removal_that_arrives_by_sync_ends_the_binding_at_the_party_and_forgets_it_with_its_references()
    {
        const string sub = "removed-while-away";
        using var client = factory.ClientFor(sub);
        var bundle = await LoginAsync(client, "conn-removed-away");
        await SyncAsync(client, "conn-removed-away", bundle);
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        var sessionId = factory.Read(db => db.ConnectorSessions.Single(s => s.UserId == userId).Id);
        Assert.True(factory.Read(db => db.ConnectorAccountRefs.Any(a => a.UserId == userId)));
        var connections = await ConnectionsFeedAsync(client, sub);
        await PushConnectionAsync(client, connections, "conn-removed-away", removed: false);
        Assert.True(factory.Read(db => db.ConnectorSessions.Any(s => s.Id == sessionId)));

        await PushConnectionAsync(client, connections, "conn-removed-away", removed: true);

        Assert.False(factory.Read(db => db.ConnectorSessions.Any(s => s.Id == sessionId)));
        Assert.False(factory.Read(db => db.ConnectorAccountRefs.Any(a => a.UserId == userId)));
        Assert.All(factory.Read(db => db.AccountSources.Where(s => s.UserId == userId).ToList()), s => Assert.Equal(SourceRoles.Retired, s.Role));
        Assert.Equal(Connector.Kit.Sessions.SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(sessionId));
    }

    [Fact]
    public async Task At_start_only_a_binding_whose_removal_the_persons_own_data_proves_is_ended_and_once()
    {
        const string sub = "removed-before-start";
        using var client = factory.ClientFor(sub);
        await LoginAsync(client, "conn-proven");
        await LoginAsync(client, "conn-listed");
        await LoginAsync(client, "conn-twice");
        var userId = factory.Read(db => db.Users.Single(u => u.Sub == sub).Id);
        var connections = ImportIds.PersonalFeedSpaceId(ImportIds.ConnectionsFeedRef, sub);
        var elsewhere = ImportIds.PersonalFeedSpaceId(ImportIds.ConnectionsFeedRef, "another-device-of-theirs");
        // rows that arrived before a push could end anything: the removal is in the data, the binding still here
        factory.Write(db =>
        {
            db.FeedSpaces.Add(new FeedSpace { Id = connections, OwnerUserId = userId, AccountRef = ImportIds.ConnectionsFeedRef });
            db.FeedSpaces.Add(new FeedSpace { Id = elsewhere, OwnerUserId = userId, AccountRef = ImportIds.ConnectionsFeedRef });
            db.EntityRows.AddRange(
                Listed(connections, "conn-proven", deleted: true),
                Listed(connections, "conn-listed", deleted: false),
                Listed(connections, "conn-twice", deleted: true),
                Listed(elsewhere, "conn-twice", deleted: false));
        });
        var proven = factory.Read(db => db.ConnectorSessions.Single(s => s.ConnectionId == "conn-proven").Id);

        using var scope = factory.Services.CreateScope();
        var startDb = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var disconnector = scope.ServiceProvider.GetRequiredService<ConnectorDisconnector>();
        var counts = await RemovedConnectionSweep.SweepAsync(startDb, NullLogger.Instance, CancellationToken.None, disconnector);

        Assert.Equal((1, 0), (counts.Ended, counts.StillBound));
        // a start tells the control plane nothing itself: the background round does
        await ActivatorUtilities.CreateInstance<Munni.Api.Owed.OwedStepService>(factory.Services).RunOnceAsync(CancellationToken.None);
        Assert.Equal(["conn-listed", "conn-twice"], factory.Read(db => db.ConnectorSessions.Where(s => s.UserId == userId).Select(s => s.ConnectionId).OrderBy(c => c).ToList()));
        Assert.Equal(Connector.Kit.Sessions.SessionState.Disabled, await factory.ControlPlane.SessionStateAsync(proven));
        Assert.Equal(0, (await RemovedConnectionSweep.SweepAsync(startDb, NullLogger.Instance, CancellationToken.None, disconnector)).Ended);
    }

    private static EntityRow Listed(string feedId, string connectionId, bool deleted) => new()
    {
        SpaceId = feedId,
        Entity = ReceiptFeeds.StoreConnEntity,
        EntityId = connectionId,
        Deleted = deleted,
        DataJson = deleted ? "{}" : $$"""{"store":"{{MockBank}}"}""",
        FieldVersionsJson = "{}",
    };

    private static async Task<string> ConnectionsFeedAsync(HttpClient client, string sub)
    {
        var feedId = ImportIds.PersonalFeedSpaceId(ImportIds.ConnectionsFeedRef, sub);
        using var registered = await client.PostAsJsonAsync("/feeds", new RegisterFeedRequest(feedId, ImportIds.ConnectionsFeedRef));
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        return feedId;
    }

    private static async Task PushConnectionAsync(HttpClient client, string feedId, string connectionId, bool removed)
    {
        var fields = removed
            ? new Dictionary<string, JsonElement>()
            : new Dictionary<string, JsonElement> { ["store"] = JsonSerializer.SerializeToElement(MockBank) };
        var op = new SyncOpDto(Guid.NewGuid().ToString("N"), feedId, ReceiptFeeds.StoreConnEntity, connectionId, fields, ServerHlc.Now(removed ? 1 : 0), Deleted: removed);
        using var pushed = await client.PostAsJsonAsync($"/sync/{feedId}/push", new PushRequest("dev1", [op]));
        Assert.Equal(HttpStatusCode.OK, pushed.StatusCode);
    }

    private static async Task<string> LoginAsync(HttpClient client, string connectionId)
    {
        using var login = await client.PostAsJsonAsync($"/connectors/{MockBank}/login", new
        {
            connectionId,
            inputs = new Dictionary<string, string> { ["username"] = "shopper", ["password"] = "not-a-real-password" },
        });
        var view = await login.Content.ReadFromJsonAsync<JsonObject>();
        Assert.True(login.StatusCode == HttpStatusCode.OK, view!.ToJsonString());
        return view["bundle"]!.GetValue<string>();
    }

    private static async Task SyncAsync(HttpClient client, string connectionId, string bundle)
    {
        using var sync = await client.PostAsJsonAsync($"/connectors/{MockBank}/sync", new { connectionId, bundle });
        var status = sync.StatusCode;
        var body = await sync.Content.ReadFromJsonAsync<JsonObject>();
        while (status == HttpStatusCode.Accepted)
        {
            var jobId = body!["jobId"]!.GetValue<string>();
            var clock = System.Diagnostics.Stopwatch.StartNew();
            while (body["state"]?.GetValue<string>() != "succeeded" && clock.Elapsed < TimeSpan.FromSeconds(30))
            {
                await Task.Delay(100);
                body = await client.GetFromJsonAsync<JsonObject>($"/connectors/{MockBank}/jobs/{jobId}");
                Assert.False(body!["state"]?.GetValue<string>() is "failed" or "expired", body.ToJsonString());
            }
            using var collect = await client.PostAsJsonAsync($"/connectors/{MockBank}/jobs/{jobId}/collect", new { bundle });
            status = collect.StatusCode;
            body = await collect.Content.ReadFromJsonAsync<JsonObject>();
        }
        Assert.True(status == HttpStatusCode.OK, body!.ToJsonString());
    }
}
