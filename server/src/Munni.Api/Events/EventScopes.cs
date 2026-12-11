using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Social;

namespace Munni.Api.Events;

/// an event lives in a sync space of its own: a member of a space that links it reads it whole, a writer of one writes
/// it, nothing else grants; read on every request, so leaving a space or unlinking needs no cleanup step
public static partial class EventScopes
{
    public const string Prefix = "ev-";

    public const string InfoEntity = "eventInfo";
    public const string LinkEntity = "eventSpace";
    public const string TxEntity = "eventTx";
    public const string FileEntity = "eventFile";
    public const string SplitEntity = "eventSplit";
    private const string ActivityEntity = "activity";

    private const string LinkedSpaceField = "linkedSpaceId";
    internal const string EventIdField = "eventId";

    /// <summary>The entities that live in a scope and nowhere else.</summary>
    public static readonly IReadOnlySet<string> ScopeEntities =
        new HashSet<string>(StringComparer.Ordinal) { InfoEntity, LinkEntity, TxEntity, FileEntity, SplitEntity };

    // the route filter takes ids up to 64 characters: a longer or odd event id gets a hashed scope id
    [GeneratedRegex("^[A-Za-z0-9_-]{1,61}$")]
    private static partial Regex PlainEventId();

    /// <summary>The scope of an event (client twin: apps/web/src/domain/eventIds.ts).</summary>
    public static string ScopeId(string eventId) =>
        Prefix + (PlainEventId().IsMatch(eventId) ? eventId : ImportIds.V5($"eventScope:{eventId}").ToString());

    /// <summary>The row in a scope that says the event is in a space.</summary>
    public static string EventSpaceId(string eventId, string spaceId) => ImportIds.V5($"eventSpace:{eventId}:{spaceId}").ToString();

    /// <summary>A space's claim of one unit of a payment (key: absolute cents "#" index among equal amounts).</summary>
    public static string EventTxId(string eventId, string txId, string key, string spaceId) =>
        ImportIds.V5($"eventTx:{eventId}:{txId}:{key}:{spaceId}").ToString();

    public static string EventFileId(string claimId, string slot) => ImportIds.V5($"eventFile:{claimId}:{slot}").ToString();

    public static string EventSplitId(string eventId, string splitId) => ImportIds.V5($"eventSplit:{eventId}:{splitId}").ToString();

    public static bool IsScopeShaped(string spaceId) => spaceId.StartsWith(Prefix, StringComparison.Ordinal);

    /// <summary>The shape alone proves nothing: an older ordinary space may start with the prefix too.</summary>
    public static async Task<bool> IsScopeAsync(AppDbContext db, string spaceId) =>
        IsScopeShaped(spaceId) && await db.EventSpaces.AnyAsync(e => e.Id == spaceId);

    /// contributor through a linked space the person writes, reader through one they only read; whoever made the scope
    /// writes it until a space links it. null: nothing
    public static async Task<string?> RoleAsync(AppDbContext db, Guid userId, string scopeId)
    {
        var linked = db.SpaceEventLinks.Where(l => l.EventSpaceId == scopeId).Select(l => l.SpaceId);
        var roles = await MembershipsOf(db, userId).Where(m => linked.Contains(m.SpaceId)).Select(m => m.Role).ToListAsync();
        if (roles.Exists(SpaceRoles.CanWrite)) return SpaceRoles.Contributor;
        if (roles.Count > 0) return SpaceRoles.Reader;
        return await Unlinked(db).AnyAsync(e => e.Id == scopeId && e.CreatedBy == userId) ? SpaceRoles.Contributor : null;
    }

    /// <summary>Every scope the person reaches, with their role, in a few queries (the sync round reads them all).</summary>
    public static async Task<Dictionary<string, string>> RolesAsync(AppDbContext db, Guid userId)
    {
        var reached = await db.SpaceEventLinks
            .Join(MembershipsOf(db, userId), l => l.SpaceId, m => m.SpaceId, (l, m) => new { l.EventSpaceId, m.Role })
            .ToListAsync();
        var roles = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var link in reached)
        {
            var writes = SpaceRoles.CanWrite(link.Role) || roles.GetValueOrDefault(link.EventSpaceId) == SpaceRoles.Contributor;
            roles[link.EventSpaceId] = writes ? SpaceRoles.Contributor : SpaceRoles.Reader;
        }
        foreach (var made in await Unlinked(db).Where(e => e.CreatedBy == userId).Select(e => e.Id).ToListAsync())
            roles[made] = SpaceRoles.Contributor;
        return roles;
    }

    // a feed's membership grants nothing by itself, here as anywhere
    private static IQueryable<SpaceMember> MembershipsOf(AppDbContext db, Guid userId) =>
        db.SpaceMembers.Where(m => m.UserId == userId && !db.FeedSpaces.Any(f => f.Id == m.SpaceId));

    private static IQueryable<EventSpace> Unlinked(AppDbContext db) =>
        db.EventSpaces.Where(e => !db.SpaceEventLinks.Any(l => l.EventSpaceId == e.Id));

    internal static Dictionary<string, JsonElement> Parse(string json) =>
        JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json) ?? new();

    internal static string? Text(IReadOnlyDictionary<string, JsonElement> fields, string name) =>
        fields.TryGetValue(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
