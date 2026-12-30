using System.Text.Json.Nodes;
using Munni.Api.Accounts;
using Munni.Api.Data;

namespace Munni.Api.Sync;

/// <summary><c>Spaces</c>: space rows that still held a pick as one list; <c>Changes</c>: what was written for them.</summary>
public sealed record TickSetsFoldCounts(int Spaces, int Changes);

/// what a person picks for a space (the accounts of a pool, the main categories switched off) was one list in one field,
/// so of two devices that changed it apart one lost its change. Each becomes a set of ticks on the same row, a field per
/// member. Once per database. Every device writes the very same ops for what it holds
/// (apps/web/src/domain/tickSetsFold.ts). Both sides read the same vectors in server/tests/fixtures/tick-sets-vectors.json
public static class TickSetsFold
{
    public const string SettingKey = "fold:tick-sets:2026-12-29";

    /// <c>Ruled</c>: no list meant a rule there (every savings account), not that nothing is picked
    private sealed record OldList(string Field, string Set, bool Ruled);

    private const string SetAsides = "spendSetAsides";
    private const string BandAccounts = "balanceBandAccounts";
    private const string GoalPool = "goalPoolAccountIds";
    private const string PlanPool = "planPoolAccountIds";
    private const string SpendAccounts = "spendAccountIds";
    private const string HiddenMains = "hiddenMains";
    /// the set the switched-off mains are kept in
    internal const string MainsOff = "mainsOff";

    private static readonly OldList[] OldLists =
    [
        new(SetAsides, "setAsides", Ruled: false),
        new(BandAccounts, "bandAccounts", Ruled: false),
        new(GoalPool, "goalPool", Ruled: true),
        new(PlanPool, "planPool", Ruled: true),
        new(SpendAccounts, "spendAccounts", Ruled: true),
        new(HiddenMains, MainsOff, Ruled: false),
    ];

    private static readonly string SetAsidesMark = $"\"{SetAsides}\"";
    private static readonly string BandAccountsMark = $"\"{BandAccounts}\"";
    private static readonly string GoalPoolMark = $"\"{GoalPool}\"";
    private static readonly string PlanPoolMark = $"\"{PlanPool}\"";
    private static readonly string SpendAccountsMark = $"\"{SpendAccounts}\"";
    private static readonly string HiddenMainsMark = $"\"{HiddenMains}\"";

    public static async Task<TickSetsFoldCounts?> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return null;
        var counts = await FoldAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{counts} at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("space picks: {Spaces} space(s) moved their lists to ticks in {Changes} change(s)", counts.Spaces, counts.Changes);
        }
        return counts;
    }

    /// safe to run again, also after a start cut short: every op is known by its id
    public static async Task<TickSetsFoldCounts> FoldAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var (spaces, changes) = await RowFold.FoldSpacesAsync(
            db,
            r => r.DataJson.Contains(SetAsidesMark) || r.DataJson.Contains(BandAccountsMark) || r.DataJson.Contains(GoalPoolMark)
                || r.DataJson.Contains(PlanPoolMark) || r.DataJson.Contains(SpendAccountsMark) || r.DataJson.Contains(HiddenMainsMark),
            row => OpsFor(row.SpaceId, row.Data, row.Stamps),
            ct);
        return new TickSetsFoldCounts(spaces, changes);
    }

    /// <summary>What a space row in the old shape writes; nothing for one in the new shape.</summary>
    public static List<SyncOpDto> OpsFor(string spaceId, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        ArgumentNullException.ThrowIfNull(data);
        ArgumentNullException.ThrowIfNull(stamps);
        return [.. OldLists.Select(list => ListOp(spaceId, list, data, stamps)).OfType<SyncOpDto>()];
    }

    private static SyncOpDto? ListOp(string spaceId, OldList list, JsonObject data, IReadOnlyDictionary<string, string> stamps)
    {
        var (field, set, ruled) = list;
        if (!stamps.TryGetValue(field, out var stamp) || stamp.Length == 0) return null;
        var picked = RowFold.Texts(data[field]);
        if (picked is null && (!ruled || RowFold.HasMoved(stamps, field, set))) return null;
        var ticks = ruled ? RowFold.Ticks(set, picked) : RowFold.Members(set, picked ?? []);
        var hlc = ReceiptFeeds.Behind(stamp);
        return new SyncOpDto(
            ImportIds.OpId($"fold:tick-sets:{spaceId}:{field}:{hlc}"), spaceId, RowFold.SpaceEntity, spaceId, RowFold.Fields([new(field, null), .. ticks]), hlc);
    }
}
