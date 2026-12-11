using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;

namespace Munni.Api.Accounts;

/// <summary>An account of a feed a bank connection fed and none fetches any more; Since is the last fetch (null: none told).</summary>
public sealed record AccountAttention(string AccountId, string? Since);

/// which accounts of a feed no live connection fetches any more: told to everyone who reads the feed, a holder or a
/// reader of a space it is in, so anyone who can sign in at the bank may reconnect it. Whose connection it was and why
/// it ended stay on the server
public static class FeedAttention
{
    // a session in one of these states fetches nothing until someone signs in again
    private static readonly HashSet<string> EndedStates = new(StringComparer.Ordinal) { "needs_reauth", "expired", "failed", "disabled" };

    /// <summary>Every feed named gets a list, empty when each of its accounts is fetched or none was ever connected.</summary>
    public static async Task<Dictionary<string, List<AccountAttention>>> OfAsync(AppDbContext db, IReadOnlyCollection<string> feedIds, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(feedIds);
        var result = feedIds.Distinct(StringComparer.Ordinal).ToDictionary(id => id, _ => new List<AccountAttention>(), StringComparer.Ordinal);
        if (result.Count == 0) return result;
        var ids = result.Keys.ToList();
        // a statement file never fetched anything, so an account only files fed needs no one to sign in
        var sources = await db.AccountSources.AsNoTracking()
            .Where(s => ids.Contains(s.FeedSpaceId) && s.ConnectionId != null && s.Kind != SourceKinds.File)
            .ToListAsync(ct);
        if (sources.Count == 0) return result;

        var live = await LiveConnectionsAsync(db, sources, ct);
        foreach (var account in sources.GroupBy(s => (s.FeedSpaceId, s.AccountEntityId)))
        {
            if (account.Any(s => Fetches(s, live))) continue;
            var since = account.Max(s => s.LastFetchAt);
            result[account.Key.FeedSpaceId].Add(new AccountAttention(account.Key.AccountEntityId, since?.ToString("O", System.Globalization.CultureInfo.InvariantCulture)));
        }
        return result;
    }

    private static bool Fetches(AccountSource source, HashSet<(Guid, string)> live) =>
        source.Role is SourceRoles.Primary or SourceRoles.Standby && live.Contains((source.UserId, source.ConnectionId!));

    private static async Task<HashSet<(Guid, string)>> LiveConnectionsAsync(AppDbContext db, List<AccountSource> sources, CancellationToken ct)
    {
        var users = sources.Select(s => s.UserId).Distinct().ToList();
        var connections = sources.Select(s => s.ConnectionId!).Distinct(StringComparer.Ordinal).ToList();
        var sessions = await db.ConnectorSessions.AsNoTracking()
            .Where(s => users.Contains(s.UserId) && connections.Contains(s.ConnectionId))
            .Select(s => new { s.UserId, s.ConnectionId, s.State })
            .ToListAsync(ct);
        return sessions.Where(s => !EndedStates.Contains(s.State)).Select(s => (s.UserId, s.ConnectionId)).ToHashSet();
    }
}
