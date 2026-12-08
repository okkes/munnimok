using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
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
