using Microsoft.EntityFrameworkCore;
using Munni.Api.Accounts;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;

namespace Munni.Api.Events;

/// what a push into a scope may write. A reader of a scope receives all of it, so the guarantee rests on this rule and
/// on what is taken out again: every op is held to the rule of its entity, the rest is left out
public static partial class EventScopes
{
    /// <summary>The 409 body of a push whose link names a space the server has not seen yet.</summary>
    public const string UnbornError = "space-unborn";

    public sealed record Opened(Space Space, EventSpace Scope);

    public sealed record Admission(List<SyncOpDto> Admitted, bool SpaceUnborn);

    // Drop first: a verdict not given yet never admits
    private enum Verdict { Drop, Admit, Unborn }

    /// a device keeps its queue on a 409 and pushes the space first
    public static IResult Unborn() => Results.Json(new { error = UnbornError }, statusCode: StatusCodes.Status409Conflict);

    /// a push to an id of a scope's shape goes to a scope when no space has that id yet, when a scope has it, or when it
    /// was erased; an older ordinary space with the prefix stays one
    public static async Task<bool> TakesPushAsync(AppDbContext db, string spaceId, Space? space) =>
        IsScopeShaped(spaceId)
        && (space is null || await db.EventSpaces.AnyAsync(e => e.Id == spaceId) || await SpaceErasure.IsErasedAsync(db, spaceId));

    /// the scope a push writes into: born with the pusher as its maker (never with a member row), else the pusher's role
    /// decides; Refused says why not
    public static async Task<(Opened? Opened, IResult? Refused)> OpenAsync(
        AppDbContext db, string scopeId, Guid userId, Space? space, IReadOnlyList<SyncOpDto> ops)
    {
        if (await SpaceErasure.IsErasedAsync(db, scopeId)) return (null, SpaceErasure.Gone());
        if (space is null) return Born(db, scopeId, userId, ops);
        if (await db.EventSpaces.FindAsync([scopeId]) is not { } scope) return (null, Results.Forbid());
        var role = await RoleAsync(db, userId, scopeId);
        if (role is null) return (null, Results.Forbid());
        if (role == SpaceRoles.Reader) return (null, SpaceRoles.ReadOnly());
        return (new Opened(space, scope), null);
    }

    private static (Opened? Opened, IResult? Refused) Born(AppDbContext db, string scopeId, Guid userId, IReadOnlyList<SyncOpDto> ops)
    {
        if (EventIdOf(scopeId, ops) is not { } eventId) return (null, Results.Forbid());
        var space = new Space { Id = scopeId };
        var scope = new EventSpace { Id = scopeId, EventId = eventId, CreatedBy = userId };
        db.Spaces.Add(space);
        db.EventSpaces.Add(scope);
        return (new Opened(space, scope), null);
    }

    /// the event a scope id stands for: one the push names whose scope it is (a hashed id cannot be read back), else
    /// the id after the prefix
    internal static string? EventIdOf(string scopeId, IEnumerable<SyncOpDto> ops)
    {
        var named = ops.Select(op => op.Entity == InfoEntity ? op.EntityId : Text(op.Fields, EventIdField)).OfType<string>();
        var rest = scopeId[Prefix.Length..];
        return named.FirstOrDefault(id => ScopeId(id) == scopeId) ?? (ScopeId(rest) == scopeId ? rest : null);
    }

    /// <summary>Pushed into an ordinary space or a feed, the scope entities are left out.</summary>
    public static List<SyncOpDto> OutsideScopes(IReadOnlyList<SyncOpDto> ops) => [.. ops.Where(op => !ScopeEntities.Contains(op.Entity))];

    // a reader receives the whole scope, so an entity without a rule here never enters one
    private static readonly Dictionary<string, Func<Admitting, SyncOpDto, Task<Verdict>>> Rules = new(StringComparer.Ordinal)
    {
        [InfoEntity] = (admitting, op) => Task.FromResult(admitting.Info(op)),
        [LinkEntity] = (admitting, op) => admitting.LinkAsync(op),
        [TxEntity] = (admitting, op) => admitting.Claims.ClaimAsync(op),
        [FileEntity] = (admitting, op) => admitting.Claims.FileAsync(op),
        // anyone who writes the scope writes these, and the gate before the rules saw to that
        [SplitEntity] = (_, _) => Task.FromResult(Verdict.Admit),
        [ActivityEntity] = (_, _) => Task.FromResult(Verdict.Admit),
    };

    /// an op that breaks its rule is left out, never a 400 (that would park the device's queue); a link to a space the
    /// server has not seen yet holds the whole push back
    public static async Task<Admission> AdmitAsync(AppDbContext db, EventSpace scope, Guid userId, IReadOnlyList<SyncOpDto> ops)
    {
        var storedLinks = await db.SpaceEventLinks.CountAsync(l => l.EventSpaceId == scope.Id);
        var admitting = new Admitting(db, scope, userId, storedLinks);
        var verdicts = new Verdict[ops.Count];
        // links first, then claims: a rule may lean on a link or a claim the same push makes
        foreach (var index in Enumerable.Range(0, ops.Count).OrderBy(i => AdmitOrder(ops[i].Entity)))
        {
            var op = ops[index];
            var verdict = Rules.TryGetValue(op.Entity, out var rule) ? await rule(admitting, op) : Verdict.Drop;
            if (verdict == Verdict.Unborn) return new Admission([], true);
            verdicts[index] = verdict;
        }
        return new Admission([.. ops.Where((_, index) => verdicts[index] == Verdict.Admit).Select(op => op.Entity == TxEntity ? EventClaimCard.Cleaned(op) : op)], false);
    }

    private static int AdmitOrder(string entity) => entity switch
    {
        LinkEntity => 0,
        TxEntity => 1,
        _ => 2,
    };

    private sealed class Admitting(AppDbContext db, EventSpace scope, Guid userId, int storedLinks)
    {
        private readonly Dictionary<string, Verdict> _spaces = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _linkedInPush = new(StringComparer.Ordinal);

        public Claiming Claims { get; } = new(db, scope, userId);

        /// the event's own row; removing it is removing the event, which only its last space does
        public Verdict Info(SyncOpDto op) =>
            op.EntityId == scope.EventId && (!op.Deleted || storedLinks <= 1) ? Verdict.Admit : Verdict.Drop;

        /// a link names the one space it puts the event in, for good, and only a writer of that space makes or ends it
        public async Task<Verdict> LinkAsync(SyncOpDto op)
        {
            var linked = await LinkedSpaceAsync(op);
            if (linked is null || op.EntityId != EventSpaceId(scope.EventId, linked)) return Verdict.Drop;
            if (Text(op.Fields, EventIdField) is { } eventId && eventId != scope.EventId) return Verdict.Drop;
            if (!_spaces.TryGetValue(linked, out var verdict))
            {
                verdict = await MayLinkAsync(linked);
                _spaces[linked] = verdict;
            }
            if (verdict == Verdict.Admit) _linkedInPush[op.EntityId] = linked;
            if (verdict == Verdict.Admit && !op.Deleted) Claims.Linked(linked);
            return verdict;
        }

        // a tombstone carries no fields: the stored row (or an earlier op of this push) names the space
        private async Task<string?> LinkedSpaceAsync(SyncOpDto op)
        {
            var row = await db.EntityRows.FindAsync([scope.Id, LinkEntity, op.EntityId]);
            var kept = row is null ? _linkedInPush.GetValueOrDefault(op.EntityId) : Text(Parse(row.DataJson), LinkedSpaceField);
            var named = Text(op.Fields, LinkedSpaceField);
            if (kept is not null && named is not null && named != kept) return null;
            return named ?? kept;
        }

        /// an ordinary space the pusher writes: never a feed, a scope or an erased space
        private async Task<Verdict> MayLinkAsync(string spaceId)
        {
            if (await SpaceErasure.IsErasedAsync(db, spaceId)
                || await db.FeedSpaces.AnyAsync(f => f.Id == spaceId)
                || await db.EventSpaces.AnyAsync(e => e.Id == spaceId))
                return Verdict.Drop;
            // a feed or a scope is never born by a push of the space itself, so waiting for one would wait forever
            if (!await db.Spaces.AnyAsync(s => s.Id == spaceId))
                return FeedAccess.IsFeedShaped(spaceId) || IsScopeShaped(spaceId) ? Verdict.Drop : Verdict.Unborn;
            var role = await db.SpaceMembers.Where(m => m.SpaceId == spaceId && m.UserId == userId).Select(m => m.Role).FirstOrDefaultAsync();
            return role is not null && SpaceRoles.CanWrite(role) ? Verdict.Admit : Verdict.Drop;
        }
    }
}
