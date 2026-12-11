using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Push;
using Munni.Api.Sync;

namespace Munni.Api.Accounts;

/// tells the holders of an account what someone else did with it: connected it with their own bank sign-in (a member of
/// a space it is in reconnecting it), or showed it in a space it was not in before. Whoever brings a verified source
/// holds the account like the one who connected it first, so the others are told, never asked
public static class HolderNotices
{
    public const string JoinedKind = "joined";

    public const string AttachedKind = "attached";

    /// <summary>The history line of each space the account is in when someone connects it with their own sign-in.</summary>
    public const string JoinActivity = "accountJoin";

    private const int NameMaximum = 80;

    /// <summary>Everyone who holds the feed, a capped holder too, but the one named.</summary>
    public static async Task<List<Guid>> OtherHoldersAsync(AppDbContext db, FeedSpace feed, Guid except, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(feed);
        var holders = await db.FeedOwners.Where(o => o.FeedSpaceId == feed.Id).Select(o => o.UserId).ToListAsync(ct);
        holders.Add(feed.OwnerUserId);
        return holders.Where(h => h != except).Distinct().ToList();
    }

    /// <summary>A history line in every space the account is in, and one notification to each holder there was before.</summary>
    /// <returns>The spaces that got a line.</returns>
    public static async Task<List<string>> JoinedAsync(
        AppDbContext db, PushNotifier? push, (string FeedId, string AccountId) account, User newcomer, IReadOnlyCollection<Guid> holders, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(newcomer);
        ArgumentNullException.ThrowIfNull(holders);
        var name = await AccountNameAsync(db, account.FeedId, account.AccountId, ct);
        var spaces = await db.SpaceAccountLinks
            .Where(l => l.FeedSpaceId == account.FeedId && l.AccountId == account.AccountId && !l.Archived)
            .Select(l => l.SpaceId)
            .Distinct()
            .ToListAsync(ct);
        foreach (var spaceId in spaces)
        {
            if (await db.Spaces.FindAsync([spaceId], ct) is not { } space) continue;
            // one line per person, account and space: connecting it once more later moves that line, never adds one
            var lineId = ImportIds.OpId($"holder-join:{spaceId}:{account.FeedId}:{account.AccountId}:{newcomer.Id}");
            await new SyncWriter(db).ApplyAsync(space, null, [JoinLine(spaceId, lineId, newcomer, name)]);
        }
        await db.SaveChangesAsync(ct);
        if (push is not null) await push.NotifyAccountHeldAsync(holders, JoinedKind, newcomer.DisplayName, name, spaceId: null, ct);
        return spaces;
    }

    /// <summary>One notification to the account's other holders: the space it now shows in is named.</summary>
    public static async Task AttachedAsync(AppDbContext db, PushNotifier? push, SpaceAccountLink link, Guid attacher, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(link);
        if (push is null || await db.FeedSpaces.FindAsync([link.FeedSpaceId], ct) is not { } feed) return;
        var holders = await OtherHoldersAsync(db, feed, attacher, ct);
        if (holders.Count == 0) return;
        var who = await db.Users.Where(u => u.Id == attacher).Select(u => u.DisplayName).FirstOrDefaultAsync(ct);
        var name = await AccountNameAsync(db, link.FeedSpaceId, link.AccountId, ct);
        await push.NotifyAccountHeldAsync(holders, AttachedKind, who, name, link.SpaceId, ct);
    }

    private static SyncOpDto JoinLine(string spaceId, string lineId, User newcomer, string? accountName)
    {
        var at = DateTimeOffset.UtcNow.ToString("O", System.Globalization.CultureInfo.InvariantCulture);
        var fields = new Dictionary<string, JsonElement>
        {
            ["kind"] = JsonSerializer.SerializeToElement(JoinActivity),
            ["actorSub"] = JsonSerializer.SerializeToElement(newcomer.Sub),
            ["at"] = JsonSerializer.SerializeToElement(at),
        };
        if (newcomer.DisplayName is { Length: > 0 } actor) fields["actorName"] = JsonSerializer.SerializeToElement(actor);
        if (accountName is not null) fields["detail"] = JsonSerializer.SerializeToElement(accountName);
        return new SyncOpDto(ImportIds.OpId($"{lineId}:{at}"), spaceId, "activity", lineId, fields, ServerHlc.Now());
    }

    // the name the feed gives the account; a space's own name for it stays in that space
    private static async Task<string?> AccountNameAsync(AppDbContext db, string feedId, string accountId, CancellationToken ct)
    {
        var json = await db.EntityRows
            .Where(r => r.SpaceId == feedId && r.Entity == "account" && r.EntityId == accountId && !r.Deleted)
            .Select(r => r.DataJson)
            .FirstOrDefaultAsync(ct);
        if (string.IsNullOrEmpty(json)) return null;
        using var data = JsonDocument.Parse(json);
        var name = data.RootElement.ValueKind == JsonValueKind.Object && data.RootElement.TryGetProperty("name", out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()?.Trim()
            : null;
        return string.IsNullOrEmpty(name) ? null : name[..Math.Min(name.Length, NameMaximum)];
    }
}
