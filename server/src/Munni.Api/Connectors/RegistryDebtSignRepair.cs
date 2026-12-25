using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Connectors;

// a registry states what is owed as a plain amount and the ingest wrote it as it came, while the app reads a debt from
// a balance below zero: such a debt showed as nothing owed and raised the net worth. Once per database the balances the
// registry feeds hold above zero are turned, as the server's own ops so every device follows
public static class RegistryDebtSignRepair
{
    public const string SettingKey = "repair:registry-debt-sign:2026-12-22";
    private const string Entity = "account";
    private const string Field = "balanceCents";

    public static async Task<int> RunOnceAsync(AppDbContext db, ILogger logger, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(logger);
        if (await db.AppSettings.FindAsync([SettingKey], ct) is not null) return 0;
        var turned = await RepairAsync(db, ct);
        db.AppSettings.Add(new AppSetting { Key = SettingKey, Value = $"{turned} balances at {DateTimeOffset.UtcNow:O}" });
        await db.SaveChangesAsync(ct);
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("registry debt repair: {Balances} balance(s) of a registry's debts turned below zero", turned);
        }
        return turned;
    }

    public static async Task<int> RepairAsync(AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var reference = ImportIds.Normalize(ConnectorIngest.RegistryFeedRef);
        var feedIds = await db.FeedSpaces.Where(f => f.AccountRef == reference).Select(f => f.Id).ToListAsync(ct);
        var turned = 0;
        foreach (var feedId in feedIds) turned += await RepairFeedAsync(db, feedId, ct);
        return turned;
    }

    private static async Task<int> RepairFeedAsync(AppDbContext db, string feedId, CancellationToken ct)
    {
        var feed = await db.Spaces.FindAsync([feedId], ct);
        if (feed is null) return 0;
        var rows = await db.EntityRows
            .Where(r => r.SpaceId == feedId && r.Entity == Entity && !r.Deleted)
            .Select(r => new { r.EntityId, r.DataJson })
            .ToListAsync(ct);
        var ops = new List<SyncOpDto>();
        foreach (var row in rows)
        {
            using var data = JsonDocument.Parse(row.DataJson);
            if (!data.RootElement.TryGetProperty(Field, out var balance) || balance.ValueKind != JsonValueKind.Number) continue;
            if (!balance.TryGetInt64(out var cents) || cents <= 0) continue;
            ops.Add(new SyncOpDto(
                ImportIds.OpId($"repair:registry-debt-sign:{feedId}:{row.EntityId}"),
                feedId,
                Entity,
                row.EntityId,
                new Dictionary<string, JsonElement> { [Field] = JsonSerializer.SerializeToElement(-cents) },
                ServerHlc.Now(ops.Count)));
        }
        if (ops.Count == 0) return 0;
        var (_, accepted) = await new SyncWriter(db).ApplyAsync(feed, null, ops);
        await db.SaveChangesAsync(ct);
        return accepted;
    }
}
