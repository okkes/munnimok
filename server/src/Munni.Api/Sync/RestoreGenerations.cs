using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Sync;

/// <summary>One time the database was put back from a backup: its name, what devices are to do about it, and whether who
/// has access was taken over from the database it replaced or stands as the backup had it.</summary>
public sealed record ServerRestore(string Id, string Mode, string Access = RestoreGenerations.AsOfBackup);

/// <summary>What a device is told about the database it syncs with: the restore it stands at, and every restore on
/// record, oldest first.</summary>
public sealed record RestoreGenerationResponse(string Generation, IReadOnlyList<ServerRestore> Restores);

// a device keeps a cursor per space and forgets a change once the server took it: both are only true for the database
// that answered. A database put back from a backup is another one, so every restore leaves a row the restore procedure
// writes (deploy/nas/restore.sh), and every sync answer names the newest: a device that held another name starts over
public static class RestoreGenerations
{
    public const string Header = "X-Munni-Generation";

    /// <summary>The name of a database that was never put back.</summary>
    public const string None = "0";

    /// <summary>The rows live in the settings table, which every backup holds: a restore needs no table of its own, so
    /// the procedure can write its row into a database older than this code.</summary>
    public const string KeyPrefix = "restore:";

    /// <summary>The database a restore set aside, named by the restore procedure beside its own row.</summary>
    public const string BeforePrefix = "restore-before:";

    /// <summary>What <see cref="RestoreAccessCarry"/> took over from it: written once, when it is done.</summary>
    public const string CarriedPrefix = "restore-carried:";

    /// <summary>Written by the restore procedure where nothing can say what was removed since the backup: a server that was
    /// made anew. Without this row a restore without a database from before is one from an older procedure.</summary>
    public const string HoldPrefix = "restore-hold:";

    /// <summary>When the bank and shop connections of the backup were put on hold for that restore: once.</summary>
    public const string HeldPrefix = "restore-held:";

    /// <summary>The sign-in service's database the same restore set aside; absent where that one was not put back.</summary>
    public const string SignInsBeforePrefix = "restore-before-sign-in:";

    /// <summary>What <see cref="RestoreSignInCarry"/> found there to take away again: written once.</summary>
    public const string SignInsCarriedPrefix = "restore-carried-sign-in:";

    /// <summary>Everybody who lost access between the backup and the restore is without it again.</summary>
    public const string Carried = "carried";

    /// <summary>All or part of who has access stands as it did that night: somebody has to look at it.</summary>
    public const string AsOfBackup = "as-of-backup";

    /// <summary>Written on the server itself, by whoever runs it: people are let in although that restore could not be
    /// settled, on who had access at the backup (<see cref="RestoreGate"/>).</summary>
    public const string OpenPrefix = "restore-open:";

    private const string OwnersPrefix = "restore-owners:";

    /// <summary>The devices send back what they still hold and the server lost.</summary>
    public const string Recover = "recover";

    /// <summary>The newer state was put away on purpose: the devices take the server's and send nothing back.</summary>
    public const string Rollback = "rollback";

    /// <summary>The word of the 409 a request gets that names another database than the one that answers.</summary>
    public const string Moved = "generation-moved";

    private const int Listed = 50;

    /// <summary>The restore the database stands at; <see cref="None"/> when it was never put back.</summary>
    public static async Task<string> CurrentAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var newest = await Rows(db).OrderByDescending(s => s.Key).Select(s => s.Key).FirstOrDefaultAsync(ct);
        return newest is null ? None : newest[KeyPrefix.Length..];
    }

    /// <summary>The last restores on record, oldest first. A mode this code does not know reads as "recover": that one
    /// discards nothing a device holds.</summary>
    public static async Task<List<ServerRestore>> ListAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var newest = await Rows(db).OrderByDescending(s => s.Key).Take(Listed).ToListAsync(ct);
        newest.Reverse();
        var carried = await db.AppSettings.AsNoTracking().Where(s => s.Key.StartsWith(CarriedPrefix)).ToDictionaryAsync(s => s.Key[CarriedPrefix.Length..], s => s.Value, ct);
        var signIns = await db.AppSettings.AsNoTracking()
            .Where(s => s.Key.StartsWith(SignInsBeforePrefix) || s.Key.StartsWith(SignInsCarriedPrefix)).ToDictionaryAsync(s => s.Key, s => s.Value, ct);
        return newest.ConvertAll(s =>
        {
            var id = s.Key[KeyPrefix.Length..];
            return new ServerRestore(id, ModeOf(s.Value), SignInsStand(signIns, id) ? AsOfBackup : AccessOf(carried.GetValueOrDefault(id)));
        });
    }

    /// <summary>The sign-in service was put back too, and what changed there since is not or not wholly known.</summary>
    private static bool SignInsStand(Dictionary<string, string> rows, string id) =>
        rows.ContainsKey(SignInsBeforePrefix + id)
        && (!rows.TryGetValue(SignInsCarriedPrefix + id, out var carried) || JsonSerializer.Deserialize<SignInsCarried>(carried) is not { Whole: true });

    private static string AccessOf(string? carried) =>
        carried is not null && JsonSerializer.Deserialize<AccessCarried>(carried) is { Whole: true } ? Carried : AsOfBackup;

    /// <summary>A space made after the backup is not on this server; its owner's device makes it again, and nobody
    /// else's may. False when that is kept already. The caller saves.</summary>
    internal static async Task<bool> KeepForOwnersAsync(AppDbContext db, string spaceId, IReadOnlyList<Guid> owners, CancellationToken ct)
    {
        if (await db.AppSettings.FindAsync([OwnersPrefix + spaceId], ct) is not null) return false;
        db.AppSettings.Add(new AppSetting { Key = OwnersPrefix + spaceId, Value = string.Join(',', owners) });
        return true;
    }

    /// <summary>Whether a push may make this space: true for every space no restore is known to have lost.</summary>
    internal static async Task<bool> MayMakeAsync(AppDbContext db, string spaceId, Guid userId, CancellationToken ct = default)
    {
        var owners = await db.AppSettings.AsNoTracking().Where(s => s.Key == OwnersPrefix + spaceId).Select(s => s.Value).FirstOrDefaultAsync(ct);
        return owners is null || owners.Split(',').Contains(userId.ToString(), StringComparer.Ordinal);
    }

    internal static string ModeOf(string? value) =>
        string.Equals(value?.Trim(), Rollback, StringComparison.OrdinalIgnoreCase) ? Rollback : Recover;

    private static IQueryable<AppSetting> Rows(AppDbContext db) =>
        db.AppSettings.AsNoTracking().Where(s => s.Key.StartsWith(KeyPrefix));
}
