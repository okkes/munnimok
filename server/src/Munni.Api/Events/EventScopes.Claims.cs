using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Social;
using Munni.Api.Sync;
using Munni.Currency;

namespace Munni.Api.Events;

/// a claim is the one row that carries a space's payment to the other spaces of an event, so it is held to the space it
/// names: only a writer of that space, while the space is in the event, writes it or its pictures
public static partial class EventScopes
{
    internal const string TxIdField = "txId";
    internal const string KeyField = "key";
    internal const string ClaimSpaceField = "claimSpaceId";
    internal const string HomeField = "home";
    internal const string ClaimIdField = "claimId";
    internal const string DataUrlField = "dataUrl";
    private const string AbsCentsField = "absCents";
    private const string CurrencyField = "currency";

    // the amount in hundredths of its major unit in every currency, then the index among the payment's units of that amount
    [GeneratedRegex("^([0-9]{1,15})#[0-9]{1,4}$")]
    private static partial Regex UnitKey();

    // the currency is what the claim says of the payment, not part of whose and which it is
    private sealed record Claim(string? EventId, string? TxId, string? Key, string? SpaceId, string? Home, string? Currency);

    private static Claim ClaimIn(IReadOnlyDictionary<string, JsonElement> fields) =>
        new(Text(fields, EventIdField), Text(fields, TxIdField), Text(fields, KeyField), Text(fields, ClaimSpaceField), Text(fields, HomeField),
            Text(fields, CurrencyField));

    private sealed class Claiming(AppDbContext db, EventSpace scope, Guid userId)
    {
        private readonly Dictionary<string, Claim> _claims = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _files = new(StringComparer.Ordinal);
        private readonly Dictionary<string, bool> _writes = new(StringComparer.Ordinal);
        private readonly HashSet<string> _linkedInPush = new(StringComparer.Ordinal);

        /// <summary>A link the same push makes, admitted before any claim is looked at.</summary>
        public void Linked(string spaceId) => _linkedInPush.Add(spaceId);

        /// a claim names its own unit and its space for good; the space's writers write it, and a writer of another space
        /// of the event may only end it, where that space shows the payment's account too (the payment is its own there)
        public async Task<Verdict> ClaimAsync(SyncOpDto op)
        {
            if (await ClaimOfAsync(op) is not { SpaceId: { } spaceId } claim) return Verdict.Drop;
            var admitted = await WritesAsync(spaceId)
                           || (op.Deleted && claim.Home is { } home && await AlsoShowsAsync(home));
            if (!admitted) return Verdict.Drop;
            _claims[op.EntityId] = claim;
            return Verdict.Admit;
        }

        /// a picture belongs to one claim for good and goes where that claim goes; only a picture is copied
        public async Task<Verdict> FileAsync(SyncOpDto op)
        {
            var kept = _files.GetValueOrDefault(op.EntityId) ?? await StoredFileClaimAsync(op.EntityId);
            var named = Text(op.Fields, ClaimIdField);
            if (kept is not null && named is not null && named != kept) return Verdict.Drop;
            if (Text(op.Fields, EventIdField) is { } eventId && eventId != scope.EventId) return Verdict.Drop;
            if (op.Fields.TryGetValue(DataUrlField, out var data) && !IsPicture(data)) return Verdict.Drop;
            if ((named ?? kept) is not { } claimId) return Verdict.Drop;
            var claim = _claims.GetValueOrDefault(claimId) ?? await StoredClaimAsync(claimId);
            if (claim?.SpaceId is null || !await WritesAsync(claim.SpaceId)) return Verdict.Drop;
            _files[op.EntityId] = claimId;
            return Verdict.Admit;
        }

        private async Task<Claim?> ClaimOfAsync(SyncOpDto op)
        {
            var kept = _claims.GetValueOrDefault(op.EntityId) ?? await StoredClaimAsync(op.EntityId);
            var named = ClaimIn(op.Fields);
            if (kept is not null && Changes(named, kept)) return null;
            var claim = kept is null ? named : kept with { Home = kept.Home ?? named.Home, Currency = named.Currency ?? kept.Currency };
            if (claim.EventId != scope.EventId || claim.TxId is null || claim.Key is null || claim.SpaceId is null) return null;
            if (UnitKey().Match(claim.Key) is not { Success: true } unit || !KeyedAmount(op.Fields, unit.Groups[1].Value, claim.Currency)) return null;
            return op.EntityId == EventTxId(claim.EventId, claim.TxId, claim.Key, claim.SpaceId) ? claim : null;
        }

        private static bool Changes(Claim named, Claim kept) =>
            Differs(named.EventId, kept.EventId) || Differs(named.TxId, kept.TxId) || Differs(named.Key, kept.Key)
            || Differs(named.SpaceId, kept.SpaceId) || Differs(named.Home, kept.Home);

        private static bool Differs(string? named, string? kept) => named is not null && kept is not null && named != kept;

        // the amount a claim states is the amount its id was made of
        private static bool KeyedAmount(Dictionary<string, JsonElement> fields, string keyCents, string? currency) =>
            !fields.TryGetValue(AbsCentsField, out var cents)
            || (cents.ValueKind == JsonValueKind.Number && cents.TryGetInt64(out var value)
                && long.TryParse(keyCents, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var keyed)
                && (Keys(value, keyed, currency) || HundredthsStill(fields, value, keyed, currency)));

        // a change queued by a build that kept hundredths for every currency states the key's digits and no mark; the
        // device's own rescale of the row follows it and wins
        private static bool HundredthsStill(Dictionary<string, JsonElement> fields, long value, long keyCents, string? currency) =>
            value == keyCents && value is >= 0 and <= MaxKeyedMinor && CurrencyMinorUnits.Of(currency) != 2 && !fields.ContainsKey(MinorUnitFields.Marker);

        // keys hold hundredths of the major unit for good; a no-decimal amount rescaled from them was rounded, so its key's
        // hundredths, rescaled the same way, give the amount
        private static bool Keys(long minor, long keyCents, string? currency) =>
            minor is >= 0 and <= MaxKeyedMinor
            && (CurrencyMinorUnits.LegacyHundredths(minor, currency) == keyCents
                || (CurrencyMinorUnits.Of(currency) < 2 && CurrencyMinorUnits.ToMinor(keyCents / 100m, currency) == minor));

        // far above any real amount, and below one whose hundredths would overflow a long
        private const long MaxKeyedMinor = 10_000_000_000_000_000;

        private static bool IsPicture(JsonElement data) =>
            data.ValueKind == JsonValueKind.Null
            || (data.ValueKind == JsonValueKind.String && data.GetString() is { } url
                && (url.Length == 0 || (url.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("data:image/svg", StringComparison.OrdinalIgnoreCase))));

        private async Task<Claim?> StoredClaimAsync(string claimId) =>
            await db.EntityRows.FindAsync([scope.Id, TxEntity, claimId]) is { } row ? ClaimIn(Parse(row.DataJson)) : null;

        private async Task<string?> StoredFileClaimAsync(string fileId) =>
            await db.EntityRows.FindAsync([scope.Id, FileEntity, fileId]) is { } row ? Text(Parse(row.DataJson), ClaimIdField) : null;

        /// a writer of the space, while the space is in the event (a link the same push makes counts)
        private async Task<bool> WritesAsync(string spaceId)
        {
            if (_writes.TryGetValue(spaceId, out var known)) return known;
            var linked = _linkedInPush.Contains(spaceId)
                         || await db.SpaceEventLinks.AnyAsync(l => l.SpaceId == spaceId && l.EventSpaceId == scope.Id);
            var role = linked
                ? await db.SpaceMembers.Where(m => m.SpaceId == spaceId && m.UserId == userId).Select(m => m.Role).FirstOrDefaultAsync()
                : null;
            var writes = role is not null && SpaceRoles.CanWrite(role);
            _writes[spaceId] = writes;
            return writes;
        }

        /// a space of the event the pusher writes shows the account the payment came from, and still takes its rows
        private async Task<bool> AlsoShowsAsync(string home)
        {
            var linked = await db.SpaceEventLinks.Where(l => l.EventSpaceId == scope.Id).Select(l => l.SpaceId).ToListAsync();
            linked.AddRange(_linkedInPush);
            var roles = await db.SpaceMembers.Where(m => m.UserId == userId && linked.Contains(m.SpaceId)).Select(m => new { m.SpaceId, m.Role }).ToListAsync();
            var written = roles.Where(r => SpaceRoles.CanWrite(r.Role)).Select(r => r.SpaceId).ToList();
            return written.Count > 0 && await db.SpaceAccountLinks.AnyAsync(a => a.FeedSpaceId == home && !a.Archived && written.Contains(a.SpaceId));
        }
    }
}
