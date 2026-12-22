using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Sync;

/// the single write path into a space (merge, materialize, record ops), also for server-side producers:
/// the server is just another device emitting ops
public sealed class SyncWriter(AppDbContext db)
{
    /// two writers pushing the same new row (or a push racing the bank ingest) collide on a primary key at save
    /// (Postgres 23505); the LWW merge makes a clean re-read converge, so callers retry on exactly this signal
    public static bool IsUniqueViolation(DbUpdateException ex) =>
        ex.InnerException is Npgsql.PostgresException { SqlState: Npgsql.PostgresErrorCodes.UniqueViolation };

    /// idempotent by opId; the caller saves changes
    public async Task<(long LastSeq, int Accepted)> ApplyAsync(Space space, Guid? userId, IReadOnlyList<SyncOpDto> ops)
    {
        var incomingIds = ops.Select(o => o.OpId).ToList();
        var known = await db.SyncOps
            .Where(o => o.SpaceId == space.Id && incomingIds.Contains(o.OpId))
            .Select(o => o.OpId)
            .ToListAsync();
        var knownSet = known.ToHashSet();

        var accepted = 0;
        foreach (var op in ops)
        {
            if (!knownSet.Add(op.OpId)) continue;

            var row = await db.EntityRows.FindAsync(space.Id, op.Entity, op.EntityId);
            var local = row is null
                ? null
                : new EntityState
                {
                    Data = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(row.DataJson) ?? new(),
                    FieldVersions = JsonSerializer.Deserialize<Dictionary<string, string>>(row.FieldVersionsJson) ?? new(),
                    Deleted = row.Deleted,
                };
            var (state, _) = LwwMerge.Apply(local, op with { SpaceId = space.Id });

            if (row is null)
            {
                db.EntityRows.Add(new EntityRow
                {
                    SpaceId = space.Id,
                    Entity = op.Entity,
                    EntityId = op.EntityId,
                    Deleted = state.Deleted,
                    DataJson = JsonSerializer.Serialize(state.Data),
                    FieldVersionsJson = JsonSerializer.Serialize(state.FieldVersions),
                });
            }
            else
            {
                row.Deleted = state.Deleted;
                row.DataJson = JsonSerializer.Serialize(state.Data);
                row.FieldVersionsJson = JsonSerializer.Serialize(state.FieldVersions);
            }

            space.LastSeq++;
            db.SyncOps.Add(new SyncOpRow
            {
                SpaceId = space.Id,
                Seq = space.LastSeq,
                OpId = op.OpId,
                UserId = userId,
                Entity = op.Entity,
                EntityId = op.EntityId,
                Hlc = op.Hlc,
                PayloadJson = JsonSerializer.Serialize(LwwMerge.Fields(op)),
                Deleted = op.Deleted,
            });
            accepted++;
        }

        return (space.LastSeq, accepted);
    }
}

/// <summary>What a device may stamp a change with. The newest stamp wins for good, so a stamp has to be one the app
/// could have written: "~~~~" outranked every change that came after it, and a stamp from a far year did the same
/// and pulled every device's clock there with it.</summary>
public static partial class ClientHlc
{
    /// a wrong time zone or a device that has not set its clock yet stays inside this; a made-up year does not
    public static readonly TimeSpan Ahead = TimeSpan.FromHours(48);

    private const int WallWidth = 9;

    // what follows a "~" is the app's own "right behind that stamp": the data folds write the bare mark, a write
    // derived from the row it replaces adds a fingerprint. It orders stamps of one moment only, so it outranks nothing later
    [System.Text.RegularExpressions.GeneratedRegex("^[0-9a-z]{9}-[0-9a-z]{4}-[A-Za-z0-9_.:-]{1,40}(~[0-9a-z~]*)?$")]
    private static partial System.Text.RegularExpressions.Regex Shape();

    /// <summary>The stamp as it is kept: unchanged when the app could have written it now, otherwise this moment.
    /// Never a refusal: a refused op stays in the device's outbox and blocks everything queued behind it.</summary>
    public static string Admit(string hlc, DateTimeOffset now)
    {
        var nowMs = now.ToUnixTimeMilliseconds();
        if (!Shape().IsMatch(hlc)) return ServerHlc.Encode(nowMs, 0);
        long wall = 0;
        foreach (var c in hlc.AsSpan(0, WallWidth)) wall = wall * 36 + (c <= '9' ? c - '0' : c - 'a' + 10);
        if (wall <= nowMs + (long)Ahead.TotalMilliseconds) return hlc;
        // the device's own counter and name stay, so its changes of one push keep their order
        return string.Concat(ServerHlc.Encode(nowMs, 0).AsSpan(0, WallWidth), hlc.AsSpan(WallWidth));
    }

    public static List<SyncOpDto> Admit(IReadOnlyList<SyncOpDto> ops, DateTimeOffset now) =>
        [.. ops.Select(op => Admit(op.Hlc, now) is var kept && kept == op.Hlc ? op : op with { Hlc = kept })];
}

public static class ServerHlc
{
    public const string DeviceId = "server";

    private const int CounterRoom = 36 * 36 * 36 * 36;
    private static readonly Lock Gate = new();
    private static long lastWallMs;
    private static int lastCounter;

    /// Each stamp outranks every one this process gave before: a tie keeps the older value, so two writes of one field
    /// inside a millisecond (or across a clock set back) would otherwise lose the later one. <paramref name="counter"/>
    /// orders a batch's own writes and is the least the stamp's counter will be
    public static string Now(int counter = 0)
    {
        var wallMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (Gate)
        {
            if (wallMs > lastWallMs)
            {
                (lastWallMs, lastCounter) = (wallMs, counter);
            }
            else
            {
                lastCounter = Math.Max(lastCounter + 1, counter);
            }
            // the counter has four places: past them the stamp would sort wrong, so the wall moves on instead
            if (lastCounter >= CounterRoom) (lastWallMs, lastCounter) = (lastWallMs + 1, 0);
            return Encode(lastWallMs, lastCounter);
        }
    }

    /// the stamp that loses to every other: fills a field nobody set yet and never outranks an opinion
    /// a device holds or forms later
    public static readonly string Floor = Encode(0, 0);

    public static string Encode(long wallMs, int counter) =>
        $"{ToBase36(wallMs).PadLeft(9, '0')}-{ToBase36(counter).PadLeft(4, '0')}-{DeviceId}";

    /// <paramref name="stamp"/>, moved past every stamp in <paramref name="held"/> when it does not outrank them yet:
    /// two writes of one field inside the same millisecond tie, and a tie keeps the older value
    public static string After(string stamp, IEnumerable<string?> held)
    {
        var top = held.OfType<string>().Select(h => h.TrimEnd('~')).Max(StringComparer.Ordinal);
        if (top is null || string.CompareOrdinal(stamp, top) > 0) return stamp;
        var parts = top.Split('-');
        return Encode(FromBase36(parts[0]), (int)FromBase36(parts[1]) + 1);
    }

    private static long FromBase36(string text)
    {
        long value = 0;
        foreach (var c in text) value = value * 36 + (char.IsDigit(c) ? c - '0' : c - 'a' + 10);
        return value;
    }

    private static string ToBase36(long value)
    {
        const string chars = "0123456789abcdefghijklmnopqrstuvwxyz";
        if (value == 0) return "0";
        var buffer = new System.Text.StringBuilder(13);
        while (value > 0)
        {
            buffer.Insert(0, chars[(int)(value % 36)]);
            value /= 36;
        }
        return buffer.ToString();
    }
}
