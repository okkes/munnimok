using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Tests;

/// lists of independent answers leave their one field: a field for each member
/// the vectors in server/tests/fixtures/member-lists-vectors.json are read by apps/web/src/application/memberListsFold.test.ts
public class MemberListsFoldTests
{
    private static readonly CancellationToken Ct = CancellationToken.None;
    private static readonly object[] OneGiven = [new { key = "recurring:rent", fundedCents = 900 }];
    private static readonly JsonObject Vectors = Load();

    public static TheoryData<string> Cases
    {
        get
        {
            var data = new TheoryData<string>();
            foreach (var one in Vectors["cases"]!.AsArray()) data.Add(NameOf(one!.AsObject()));
            return data;
        }
    }

    private static JsonObject Load()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "fixtures", "member-lists-vectors.json");
            if (File.Exists(path)) return (JsonObject)JsonNode.Parse(File.ReadAllText(path))!;
        }
        throw new FileNotFoundException("server/tests/fixtures/member-lists-vectors.json");
    }

    private static string NameOf(JsonObject vector) => $"{vector["entity"]}.{vector["field"]}: {vector["name"]}";

    private static JsonObject Case(string name) => Vectors["cases"]!.AsArray().Select(c => c!.AsObject()).Single(c => NameOf(c) == name);

    /// MUNNI_TEST_POSTGRES names a server (Host=…;Username=…;Password=…): the fold then runs on the engine production
    /// runs, each test in a database of its own
    private static AppDbContext Db()
    {
        var server = Environment.GetEnvironmentVariable("MUNNI_TEST_POSTGRES");
        if (string.IsNullOrEmpty(server))
        {
            return new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase($"member-lists-{Guid.NewGuid():N}").Options);
        }
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql($"{server};Database=member_lists_{Guid.NewGuid():N}").Options);
        db.Database.Migrate();
        return db;
    }

    private static string SpaceOf(JsonObject vector) => vector["spaceId"]!.GetValue<string>();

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

    /// the vector's row as devices wrote it: one change per stamp
    private static async Task StoreAsync(AppDbContext db, JsonObject vector)
    {
        var row = vector["row"]!.AsObject();
        var (entity, id) = (vector["entity"]!.GetValue<string>(), vector["entityId"]!.GetValue<string>());
        foreach (var group in Stamps(vector).GroupBy(s => s.Value, StringComparer.Ordinal))
        {
            var fields = group.Where(s => s.Key != LwwMerge.DeletedField).ToDictionary(s => s.Key, s => row[s.Key]);
            await ApplyAsync(db, SpaceOf(vector), Op(SpaceOf(vector), entity, id, fields, group.Key, group.Any(s => s.Key == LwwMerge.DeletedField)));
        }
    }

    private static SyncOpDto[] Expected(JsonObject vector) =>
        [.. vector["ops"]!.AsArray().Select(op => new SyncOpDto(
            op!["opId"]!.GetValue<string>(), SpaceOf(vector), op["entity"]!.GetValue<string>(), op["entityId"]!.GetValue<string>(),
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
        var ops = MemberListsFold.OpsFor(
            vector["entity"]!.GetValue<string>(), SpaceOf(vector), vector["entityId"]!.GetValue<string>(), vector["deleted"] is not null, vector["row"]!.AsObject(), Stamps(vector));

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
        await StoreAsync(server, vector);
        var counts = await MemberListsFold.FoldAsync(server, Ct);
        Assert.Equal(Expected(vector).Length, counts.Changes);
        var rows = Rows(server);
        // the device's own copies arrive afterwards
        Assert.Equal(0, await ApplyAsync(server, SpaceOf(vector), Expected(vector)));
        Assert.Equal(rows, Rows(server));
        Assert.Equal(vector["deleted"] is not null, (await server.EntityRows.AsNoTracking().SingleAsync(Ct)).Deleted);

        using var device = Db();
        await StoreAsync(device, vector);
        await ApplyAsync(device, SpaceOf(vector), Expected(vector));
        Assert.Equal(new MemberListsFoldCounts(0, 0), await MemberListsFold.FoldAsync(device, Ct));
        Assert.Equal(rows, Rows(device));

        // and a second run finds nothing left
        Assert.Equal(new MemberListsFoldCounts(0, 0), await MemberListsFold.FoldAsync(server, Ct));
        Assert.Equal(rows, Rows(server));
    }

    [Fact]
    public async Task Every_row_moves_once_per_database()
    {
        using var db = Db();
        // more rows than one save takes
        for (var i = 0; i < 60; i++)
        {
            await ApplyAsync(db, $"s-{i:D2}", Op($"s-{i:D2}", "plan", $"p-{i:D2}", new { oneOffs = OneGiven }, "0mj4k2a00-0000-devA"));
        }

        Assert.Equal(new MemberListsFoldCounts(60, 60), await MemberListsFold.RunOnceAsync(db, NullLogger.Instance, Ct));

        Assert.Equal(60, (await db.EntityRows.AsNoTracking().ToListAsync(Ct)).Count(r => r.DataJson.Contains("\"oneOff/recurring:rent\":900", StringComparison.Ordinal)));
        Assert.NotNull(await db.AppSettings.FindAsync([MemberListsFold.SettingKey], Ct));
        Assert.Null(await MemberListsFold.RunOnceAsync(db, NullLogger.Instance, Ct));
    }
}
