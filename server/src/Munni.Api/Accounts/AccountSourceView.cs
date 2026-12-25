using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Sync;

namespace Munni.Api.Accounts;

/// what the app is told of an account's sources, on the account row itself: the live ones with their roles, and the
/// last time the lead moved. Connection ids only: whose a source is, the app tells from its own connections
public static class AccountSourceView
{
    public const string SourcesField = "sources";

    public const string SwitchField = "sourceSwitch";

    private const string AccountEntity = "account";
    private const string DayFormat = "yyyy-MM-dd";

    private static readonly JsonSerializerOptions JsonWeb = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>The fields that tell it, the primary's party and connection stamped as the account's; empty while no
    /// live source feeds the account (a statement file's own account says nothing of the kind).</summary>
    public static Dictionary<string, JsonElement> Fields(IReadOnlyCollection<AccountSource> sources)
    {
        ArgumentNullException.ThrowIfNull(sources);
        var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        var live = sources
            .Where(s => s.Role is SourceRoles.Primary or SourceRoles.Standby && s.ConnectionId is not null)
            .OrderBy(s => s.Role == SourceRoles.Primary ? 0 : 1)
            .ThenByDescending(s => AccountSourceBook.Rank(s.Kind))
            .ThenBy(s => s.Id)
            .ToList();
        if (live.Count == 0) return fields;

        fields[SourcesField] = Json(live.Select(s => new
        {
            id = s.Id,
            kind = s.Kind,
            provider = s.Provider,
            connectionId = s.ConnectionId,
            role = s.Role,
            since = s.Role == SourceRoles.Primary ? s.PrimarySince : null,
        }));
        var primary = live.Find(s => s.Role == SourceRoles.Primary);
        if (primary is null) return fields;
        fields["provider"] = Json(primary.Provider);
        fields["connectionId"] = Json(primary.ConnectionId!);
        fields[SwitchField] = SwitchOf(primary, sources);
        return fields;
    }

    private static JsonElement SwitchOf(AccountSource primary, IReadOnlyCollection<AccountSource> sources)
    {
        if (primary.PrimaryBecause is not { } reason || primary.PrimarySince is not { } at) return JsonSerializer.SerializeToElement<object?>(null);
        var before = sources.FirstOrDefault(s => s.Id == primary.TookOverFrom);
        return Json(new
        {
            at,
            reason,
            from = before is null ? null : new { provider = before.Provider, connectionId = before.ConnectionId },
            to = new { provider = primary.Provider, connectionId = primary.ConnectionId },
            countsFrom = primary.CountsFrom?.ToString(DayFormat, CultureInfo.InvariantCulture),
        });
    }

    /// <summary>Writes the view onto the account row where the row is there to carry it, and only where the row holds
    /// another view. The caller saves.</summary>
    public static async Task<bool> WriteAsync(
        AppDbContext db, string feedSpaceId, string accountEntityId, IReadOnlyCollection<AccountSource> sources, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var fields = Fields(sources);
        if (fields.Count == 0) return false;
        // a view alone must never make an account the feed does not have
        var row = await db.EntityRows.FindAsync([feedSpaceId, AccountEntity, accountEntityId], ct);
        if (row is null || row.Deleted) return false;
        var space = await db.Spaces.FindAsync([feedSpaceId], ct);
        if (space is null) return false;
        var held = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(row.DataJson) ?? [];
        if (fields.All(f => held.TryGetValue(f.Key, out var value) && JsonElement.DeepEquals(value, f.Value))) return false;
        var op = OpOf(feedSpaceId, accountEntityId, fields, row.FieldVersionsJson);
        if (db.SyncOps.Local.Any(o => o.SpaceId == feedSpaceId && o.OpId == op.OpId)) return false;
        var (_, accepted) = await new SyncWriter(db).ApplyAsync(space, null, [op]);
        return accepted > 0;
    }

    // the row's stamps take part: a view returning to an earlier one is a new event, not a repeat of the first
    internal static SyncOpDto OpOf(string feedSpaceId, string accountEntityId, Dictionary<string, JsonElement> fields, string rowVersions)
    {
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(fields) + rowVersions)), 0, 16);
        return new SyncOpDto(ImportIds.OpId($"srcview:{feedSpaceId}:{accountEntityId}:{hash}"), feedSpaceId, AccountEntity, accountEntityId, fields, ServerHlc.Now());
    }

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value, JsonWeb);
}
