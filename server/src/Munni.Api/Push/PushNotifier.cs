using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using WebPush;

namespace Munni.Api.Push;

// fcm rows keep the device token in Endpoint and leave the keys null
public class PushSubscriptionRow
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public string Kind { get; set; } = "webpush";
    public required string Endpoint { get; set; }
    public string? P256dh { get; set; }
    public string? Auth { get; set; }
    // the device's UI language: native pushes carry a visible notification block, localized server-side
    // (iOS shows nothing for data-only messages)
    public string Lang { get; set; } = "en";
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

/// <summary>The server posts to a web-push endpoint on every notification: one naming any other host than a browser's
/// push service would make it reach whatever the caller points it at, inside the network included.</summary>
public static class WebPushServices
{
    private static readonly string[] Hosts = ["fcm.googleapis.com", "push.services.mozilla.com", "notify.windows.com", "push.apple.com"];

    public static bool IsKnown(string? endpoint) =>
        Uri.TryCreate(endpoint, UriKind.Absolute, out var uri)
        && uri.Scheme == Uri.UriSchemeHttps
        && uri.IsDefaultPort
        && Hosts.Any(host => uri.IdnHost.Equals(host, StringComparison.OrdinalIgnoreCase) || uri.IdnHost.EndsWith("." + host, StringComparison.OrdinalIgnoreCase));

    /// fcm rows hold a device token, not an address: the routing sender takes them to Google's API
    public static bool MaySend(PushSubscriptionRow subscription) => subscription.Kind == "fcm" || IsKnown(subscription.Endpoint);
}

public interface IPushSender
{
    /// <returns>false when the subscription is gone (410/404) and should be deleted</returns>
    Task<bool> SendAsync(PushSubscriptionRow subscription, string payload, CancellationToken ct);
}

/// <summary>Used when no VAPID keys are configured — notifications silently off.</summary>
public sealed class NoopPushSender : IPushSender
{
    public Task<bool> SendAsync(PushSubscriptionRow subscription, string payload, CancellationToken ct) =>
        Task.FromResult(true);
}

public sealed class WebPushSender(IConfiguration config) : IPushSender
{
    private readonly VapidDetails _vapid = new(
        config["Push:Subject"] ?? "mailto:admin@localhost",
        config["Push:VapidPublicKey"],
        config["Push:VapidPrivateKey"]);

    public async Task<bool> SendAsync(PushSubscriptionRow subscription, string payload, CancellationToken ct)
    {
        using var client = new WebPushClient();
        try
        {
            await client.SendNotificationAsync(
                new PushSubscription(subscription.Endpoint, subscription.P256dh!, subscription.Auth!),
                payload, _vapid, ct);
            return true;
        }
        catch (WebPushException ex) when (ex.StatusCode is System.Net.HttpStatusCode.Gone or System.Net.HttpStatusCode.NotFound)
        {
            return false; // expired/unsubscribed — caller removes the row
        }
    }
}

// payloads carry raw facts; the service worker localizes the visible text
public sealed class PushNotifier(AppDbContext db, IPushSender sender, ILogger<PushNotifier> logger)
{
    /// <summary>"n new transactions arrived" to the members who keep the space's notifications on (#549), the space
    /// named (#551)</summary>
    public async Task NotifyNewTransactionsAsync(string spaceId, int count, CancellationToken ct)
    {
        var userIds = await db.SpaceMembers.Where(m => m.SpaceId == spaceId && m.Notify).Select(m => m.UserId).ToListAsync(ct);
        if (userIds.Count == 0) return;
        // a space deleted on a device keeps its members and its accounts here: nobody is told about one they can no longer open
        if (await db.EntityRows.AnyAsync(r => r.SpaceId == spaceId && r.Entity == "space" && r.EntityId == spaceId && r.Deleted, ct)) return;
        await SendToUsersAsync(userIds, new { type = "new-transactions", spaceId, spaceName = await SpaceNameAsync(spaceId, ct), count }, ct);
    }

    public Task NotifyFriendRequestAsync(Guid toUserId, string? fromName, CancellationToken ct) =>
        SendToUsersAsync([toUserId], new { type = "friend-request", fromName }, ct);

    public Task NotifyFriendAcceptedAsync(Guid toUserId, string? fromName, CancellationToken ct) =>
        SendToUsersAsync([toUserId], new { type = "friend-accept", fromName }, ct);

    public Task NotifySpaceInviteAsync(Guid toUserId, string? fromName, string? spaceName, CancellationToken ct) =>
        SendToUsersAsync([toUserId], new { type = "space-invite", fromName, spaceName }, ct);

    /// <summary>"{fromName} joined {spaceName}" — closes the inviter's loop, unless the space's notifications are off
    /// for them (#549); the tap opens that space's members (#551)</summary>
    public async Task NotifySpaceJoinAsync(Guid toUserId, string? fromName, string spaceId, string? spaceName, CancellationToken ct)
    {
        if (!await WantsAsync(toUserId, spaceId, ct)) return;
        await SendToUsersAsync([toUserId], new { type = "space-join", fromName, spaceId, spaceName }, ct);
    }

    /// <summary>#172/#173: "You were removed from {spaceName} by {fromName}" — to the removed member, whose choice
    /// for that space left with the membership</summary>
    public Task NotifyMemberRemovedAsync(Guid toUserId, string? spaceName, string? actorName, CancellationToken ct) =>
        SendToUsersAsync([toUserId], new { type = "member-removed", fromName = actorName, spaceName }, ct);

    /// <summary>#172: "Your role in {spaceName} is now {role}" — to the affected member, unless the space's
    /// notifications are off for them (#549)</summary>
    public async Task NotifyMemberRoleChangedAsync(Guid toUserId, string spaceId, string? spaceName, string role, CancellationToken ct)
    {
        if (!await WantsAsync(toUserId, spaceId, ct)) return;
        await SendToUsersAsync([toUserId], new { type = "member-role", spaceId, spaceName, role }, ct);
    }

    /// <summary>#538: something happened in a split event — invited, let in, settled with the receiver's own
    /// figure, a payment marked paid, a deletion planned…; the service worker words it by `kind`</summary>
    public Task NotifySplitAsync(IReadOnlyCollection<Guid> toUserIds, string kind, Split split, string? fromName, long? cents, CancellationToken ct) =>
        toUserIds.Count == 0
            ? Task.CompletedTask
            : SendToUsersAsync(toUserIds, new { type = "split", kind, splitId = split.Id, splitName = split.Name, currency = split.Currency, fromName, cents }, ct);

    /// <summary>q8: someone else connected an account the receivers hold with their own bank sign-in ("joined"), or showed
    /// it in a space it was not in before ("attached", that space named); the receivers need not be members of it</summary>
    public async Task NotifyAccountHeldAsync(IReadOnlyCollection<Guid> toUserIds, string kind, string? fromName, string? accountName, string? spaceId, CancellationToken ct)
    {
        if (toUserIds.Count == 0) return;
        var spaceName = spaceId is null ? null : await SpaceNameAsync(spaceId, ct);
        await SendToUsersAsync(toUserIds, new { type = FcmTexts.AccountHeld, kind, fromName, accountName, spaceName }, ct);
    }

    /// <summary>"{fromName} shared {eventName} with {spaceName}": to the members of the space the event now shows in who
    /// keep that space's notifications on, never to whoever shared it</summary>
    public async Task NotifyEventSharedAsync(string scopeId, string eventId, string spaceId, Guid actorId, CancellationToken ct)
    {
        var userIds = await db.SpaceMembers.Where(m => m.SpaceId == spaceId && m.Notify && m.UserId != actorId).Select(m => m.UserId).ToListAsync(ct);
        if (userIds.Count == 0) return;
        var fromName = await db.Users.Where(u => u.Id == actorId).Select(u => u.DisplayName).FirstOrDefaultAsync(ct);
        var eventName = await NameAsync(scopeId, Events.EventScopes.InfoEntity, eventId, ct);
        await SendToUsersAsync(userIds, new { type = FcmTexts.EventShared, spaceId, spaceName = await SpaceNameAsync(spaceId, ct), eventId, eventName, fromName }, ct);
    }

    // "Test notification" to every device of ONE user; sent from a space's settings it names that space (#551).
    // returns how many devices were tried
    public async Task<int> NotifyTestAsync(Guid userId, string? spaceId, CancellationToken ct)
    {
        var member = spaceId is { Length: > 0 and <= 64 }
            && await db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == userId, ct);
        return member
            ? await SendToUsersAsync([userId], new { type = "test", spaceId, spaceName = await SpaceNameAsync(spaceId!, ct) }, ct)
            : await SendToUsersAsync([userId], new { type = "test" }, ct);
    }

    private Task<bool> WantsAsync(Guid userId, string spaceId, CancellationToken ct) =>
        db.SpaceMembers.AnyAsync(m => m.SpaceId == spaceId && m.UserId == userId && m.Notify, ct);

    /// <summary>The name off the space's own materialized row (the server relays it, it never owns one); null when
    /// the row is missing or unreadable — the device then says "munni".</summary>
    private Task<string?> SpaceNameAsync(string spaceId, CancellationToken ct) => NameAsync(spaceId, "space", spaceId, ct);

    private async Task<string?> NameAsync(string spaceId, string entity, string entityId, CancellationToken ct)
    {
        var json = await db.EntityRows
            .Where(r => r.SpaceId == spaceId && r.Entity == entity && r.EntityId == entityId && !r.Deleted)
            .Select(r => r.DataJson)
            .FirstOrDefaultAsync(ct);
        if (string.IsNullOrEmpty(json)) return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var name = doc.RootElement.ValueKind == JsonValueKind.Object
                && doc.RootElement.TryGetProperty("name", out var value)
                && value.ValueKind == JsonValueKind.String
                ? value.GetString()?.Trim()
                : null;
            // a push payload is small (web push caps it at 4 kB) — a long name is cut, never the push
            return string.IsNullOrEmpty(name) ? null : name[..Math.Min(name.Length, 80)];
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private async Task<int> SendToUsersAsync(IReadOnlyCollection<Guid> userIds, object payload, CancellationToken ct)
    {
        // a notification names spaces and people: somebody whose access is suspended is told nothing
        var subscriptions = await db.PushSubscriptions
            .Where(s => userIds.Contains(s.UserId) && !db.Users.Any(u => u.Id == s.UserId && u.SuspendedAt != null)).ToListAsync(ct);
        if (subscriptions.Count == 0) return 0;

        var json = JsonSerializer.Serialize(payload);
        var tried = 0;
        foreach (var subscription in subscriptions)
        {
            // a row stored before the rule may name any host: it goes the way a row its push service let go of goes
            if (!WebPushServices.MaySend(subscription))
            {
                db.PushSubscriptions.Remove(subscription);
                continue;
            }
            tried++;
            try
            {
                if (!await sender.SendAsync(subscription, json, ct))
                {
                    db.PushSubscriptions.Remove(subscription);
                }
            }
            catch (Exception ex)
            {
                // one broken push service must not block the caller
                logger.LogWarning(ex, "push send failed for user {UserId}", subscription.UserId);
            }
        }
        await db.SaveChangesAsync(ct);
        return tried;
    }
}
