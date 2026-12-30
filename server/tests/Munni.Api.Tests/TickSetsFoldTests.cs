using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

/// a space's picks leave their whole lists: a field for each tick
/// the vectors in server/tests/fixtures/tick-sets-vectors.json are read by apps/web/src/application/tickSetsFold.test.ts
public class TickSetsFoldTests
{
    private const string Space = "space-1";
    private const string Later = "0mj4k3000-0000-devZ";
    private static readonly CancellationToken Ct = CancellationToken.None;
    private static readonly string[] OneKind = ["goals"];
    private static readonly JsonObject Vectors = Load();

    public static TheoryData<string> Cases
    {
        get
        {
            var data = new TheoryData<string>();
            foreach (var one in Vectors["cases"]!.AsArray()) data.Add(one!["name"]!.GetValue<string>());
            return data;
        }
    }

    private static JsonObject Load()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "fixtures", "tick-sets-vectors.json");
            if (File.Exists(path)) return (JsonObject)JsonNode.Parse(File.ReadAllText(path))!;
        }
        throw new FileNotFoundException("server/tests/fixtures/tick-sets-vectors.json");
    }

    private static JsonObject Case(string name) => Vectors["cases"]!.AsArray().Select(c => c!.AsObject()).Single(c => c["name"]!.GetValue<string>() == name);

    /// MUNNI_TEST_POSTGRES names a server (Host=…;Username=…;Password=…): the fold then runs on the engine production
    /// runs, each test in a database of its own
    private static AppDbContext Db()
    {
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        if (string.IsNullOrEmpty(server))
        {
            return new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"tick-sets-{Guid.NewGuid():N}").Options);
        }
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql($"{server};Database=tick_sets_{Guid.NewGuid():N}").Options);
        db.Database.Migrate();
        return db;
    }

    private static Dictionary<string, string> Stamps(JsonObject vector) =>
        vector["fieldVersions"]!.AsObject().ToDictionary(p => p.Key, p => p.Value!.GetValue<string>(), StringComparer.Ordinal);

    private static async Task<int> ApplyAsync(AppDbContext db, string spaceId, params SyncOpDto[] ops)
    {
        var space = await db.Spaces.FindAsync([spaceId], Ct) ?? db.Spaces.Add(new Space { Id = spaceId }).Entity;
        var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, ops);
        await db.SaveChangesAsync(Ct);
        return accepted;
    }

    private static SyncOpDto Op(string spaceId, string entity, string id, object fields, string hlc, bool deleted = false) =>
        new(Guid.NewGuid().ToString("N"), spaceId, entity, id, JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(JsonSerializer.Serialize(fields))!, hlc, deleted);

    /// a space row as devices wrote it: one change per stamp
    private static async Task SpaceRowAsync(AppDbContext db, string spaceId, JsonObject row, Dictionary<string, string> stamps)
    {
        foreach (var group in stamps.GroupBy(s => s.Value, StringComparer.Ordinal))
        {
            await ApplyAsync(db, spaceId, Op(spaceId, "space", spaceId, group.ToDictionary(s => s.Key, s => row[s.Key]), group.Key));
        }
    }

    private static SyncOpDto[] Expected(JsonObject vector) =>
        [.. vector["ops"]!.AsArray().Select(op => new SyncOpDto(
            op!["opId"]!.GetValue<string>(), Space, op["entity"]!.GetValue<string>(), op["entityId"]!.GetValue<string>(),
            op["fields"].Deserialize<Dictionary<string, JsonElement>>()!, op["hlc"]!.GetValue<string>()))];

    private static string Rows(AppDbContext db) => string.Join('\n', db.EntityRows.AsNoTracking().AsEnumerable()
        .OrderBy(r => r.Entity, StringComparer.Ordinal).ThenBy(r => r.EntityId, StringComparer.Ordinal)
        .Select(r => $"{r.Entity} {r.EntityId} {r.Deleted} {Sorted(r.DataJson)} {Sorted(r.FieldVersionsJson)}"));

    private static string Sorted(string json) =>
        string.Join(',', JsonNode.Parse(json)!.AsObject().OrderBy(p => p.Key, StringComparer.Ordinal).Select(p => $"{p.Key}={p.Value?.ToJsonString() ?? "null"}"));

    [Theory]
    [MemberData(nameof(Cases))]
    public void Each_vector_gives_the_changes_a_device_writes(string name)
    {
        var vector = Case(name);
        var ops = TickSetsFold.OpsFor(Space, vector["row"]!.AsObject(), Stamps(vector));

        var expected = Expected(vector);
        Assert.Equal(expected.Select(op => (op.OpId, op.Entity, op.EntityId, op.Hlc)), ops.Select(op => (op.OpId, op.Entity, op.EntityId, op.Hlc)));
        foreach (var (wanted, op) in expected.Zip(ops))
        {
            Assert.True(JsonNode.DeepEquals(JsonSerializer.SerializeToNode(wanted.Fields), JsonSerializer.SerializeToNode(op.Fields)), JsonSerializer.Serialize(op.Fields));
        }
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public async Task The_server_first_or_a_device_first_the_rows_end_the_same_and_nothing_is_written_twice(string name)
    {
        var vector = Case(name);
        using var server = Db();
        await SpaceRowAsync(server, Space, vector["row"]!.AsObject(), Stamps(vector));
        var counts = await TickSetsFold.FoldAsync(server, Ct);
        Assert.Equal(Expected(vector).Length, counts.Changes);
        var rows = Rows(server);
        // the device's own copies arrive afterwards
        Assert.Equal(0, await ApplyAsync(server, Space, Expected(vector)));
        Assert.Equal(rows, Rows(server));

        using var device = Db();
        await SpaceRowAsync(device, Space, vector["row"]!.AsObject(), Stamps(vector));
        await ApplyAsync(device, Space, Expected(vector));
        Assert.Equal(new TickSetsFoldCounts(0, 0), await TickSetsFold.FoldAsync(device, Ct));
        Assert.Equal(rows, Rows(device));

        // and a second run finds nothing left
        Assert.Equal(new TickSetsFoldCounts(0, 0), await TickSetsFold.FoldAsync(server, Ct));
        Assert.Equal(rows, Rows(server));
    }

    [Fact]
    public async Task Every_space_moves_once_per_database_and_a_removed_one_stays_as_it_is()
    {
        using var db = Db();
        // more spaces than one save takes
        for (var i = 0; i < 60; i++)
        {
            await ApplyAsync(db, $"s-{i:D2}", Op($"s-{i:D2}", "space", $"s-{i:D2}", new { spendSetAsides = OneKind }, "0mj4k2a00-0000-devA"));
        }
        await ApplyAsync(db, "s-gone", Op("s-gone", "space", "s-gone", new { spendSetAsides = OneKind }, "0mj4k2a00-0000-devA"));
        await ApplyAsync(db, "s-gone", Op("s-gone", "space", "s-gone", new { }, Later, deleted: true));

        Assert.Equal(new TickSetsFoldCounts(60, 60), await TickSetsFold.RunOnceAsync(db, NullLogger.Instance, Ct));

        Assert.Equal(60, (await db.EntityRows.AsNoTracking().ToListAsync(Ct)).Count(r => r.DataJson.Contains("\"setAsides/goals\":1", StringComparison.Ordinal)));
        Assert.NotNull(await db.AppSettings.FindAsync([TickSetsFold.SettingKey], Ct));
        Assert.Null(await TickSetsFold.RunOnceAsync(db, NullLogger.Instance, Ct));
    }
}
