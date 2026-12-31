using System.Net;
using System.Text.Json;
using System.Threading.Channels;
using Munni.Api.Admin;
using Munni.Api.Sync;
using Munni.Api.Validation;

namespace Munni.Api.Auth;

/// <summary>What an invitation link carries; in the body, so neither value lands in an access log.</summary>
public sealed record InvitationRequest(string Token, string Email);

/// <summary>Whether the link can still be used, and the providers this environment offers (Logto's connector targets).</summary>
public sealed record InvitationLook(bool Open, IReadOnlyList<string> Ways);

// #779: with sign-up closed Logto makes an account from the link itself only, and then asks for a username and a password,
// while Google or Apple match an account that exists already, by its address. So the account of somebody who picks a provider
// is made here first. The link stays good until the first sign-in: a person who took another Google account can try again
public static class InvitationEndpoints
{
    public const string ErrorClosed = "invitation-closed";
    internal const string InvitedMark = "munniInvited";

    private const string UsersPath = "/api/users";
    private const string EmailField = "primaryEmail";

    public static void MapInvitations(this IEndpointRouteBuilder app)
    {
        // an invitation withdrawn since a backup is open again until the restore is settled
        app.MapPost("/invitations/look", Look).AllowAnonymous().WithMetadata(WaitsForRestore.Mark).WithValidation<InvitationRequest>();
        app.MapPost("/invitations/account", MakeAccount).AllowAnonymous().WithMetadata(WaitsForRestore.Mark).WithValidation<InvitationRequest>();
    }

    private static Task<IResult> Look(InvitationRequest body, HttpContext http, ILogtoManagement logto, TimeProvider time) =>
        AdminInvitationEndpoints.WithLogtoAsync(http, logto, async (session, ct) =>
        {
            if (await OpenTokenAsync(session, body, time.GetUtcNow(), ct) is null) return Results.Ok(new InvitationLook(false, []));
            using var settings = await GetAsync(session, "/api/sign-in-exp", ct);
            return Results.Ok(new InvitationLook(true, Targets(settings.RootElement)));
        });

    private static Task<IResult> MakeAccount(InvitationRequest body, HttpContext http, ILogtoManagement logto, TimeProvider time) =>
        AdminInvitationEndpoints.WithLogtoAsync(http, logto, async (session, ct) =>
        {
            if (await OpenTokenAsync(session, body, time.GetUtcNow(), ct) is not { } tokenId)
                return Results.Json(new { error = ErrorClosed }, statusCode: StatusCodes.Status410Gone);

            var email = Address(body.Email);
            var account = await AccountAsync(session, email, ct);
            if (account is null)
            {
                using var request = session.Request(HttpMethod.Post, UsersPath, new Dictionary<string, object>
                {
                    [EmailField] = email,
                    ["customData"] = new Dictionary<string, bool> { [InvitedMark] = true },
                });
                using var response = await session.Http.SendAsync(request, ct);
                // 422: a second tap made it first
                if (response.StatusCode != HttpStatusCode.UnprocessableEntity) response.EnsureSuccessStatusCode();
            }
            // somebody with a sign-in of their own has no use for the link, and it would open their account to whoever holds it
            else if (!account.OnlyInvited)
            {
                await CloseAsync(session, tokenId, ct);
            }
            return Results.NoContent();
        });

    /// <summary>The id of the open token this link holds; null when it is used, revoked, too old or not one of ours.</summary>
    private static async Task<string?> OpenTokenAsync(LogtoSession session, InvitationRequest body, DateTimeOffset now, CancellationToken ct) =>
        (await OpenTokensAsync(session, Address(body.Email), now, ct)).FirstOrDefault(t => t.Token == body.Token).Id;

    private static async Task<List<(string Id, string Token)>> OpenTokensAsync(LogtoSession session, string email, DateTimeOffset now, CancellationToken ct)
    {
        using var listed = await GetAsync(session, $"{AdminInvitationEndpoints.TokensPath}?email={Uri.EscapeDataString(email)}&status=active&page_size=100", ct);
        return
        [
            .. listed.RootElement.EnumerateArray()
                .Select(token => (Read: AdminInvitationEndpoints.Read(token, string.Empty, now), Token: token.GetProperty("token").GetString() ?? string.Empty))
                // Logto calls a token past its end active until somebody tries it
                .Where(t => t.Read.Email == email && t.Read.Status == "active")
                .Select(t => (t.Read.Id, t.Token)),
        ];
    }

    private static async Task CloseAsync(LogtoSession session, string tokenId, CancellationToken ct)
    {
        using var request = session.Request(HttpMethod.Put, $"{AdminInvitationEndpoints.TokensPath}/{Uri.EscapeDataString(tokenId)}/status", new { status = "consumed" });
        using var response = await session.Http.SendAsync(request, ct);
        response.EnsureSuccessStatusCode();
    }

    /// <summary>Ends every open link of the person who just signed in for the first time.</summary>
    internal static async Task<int> CloseForAsync(LogtoSession session, string sub, DateTimeOffset now, CancellationToken ct)
    {
        using var request = session.Request(HttpMethod.Get, $"{UsersPath}/{Uri.EscapeDataString(sub)}");
        using var response = await session.Http.SendAsync(request, ct);
        if (response.StatusCode == HttpStatusCode.NotFound) return 0;
        response.EnsureSuccessStatusCode();
        using var person = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        if (!person.RootElement.TryGetProperty(EmailField, out var held) || held.GetString() is not { Length: > 0 } email) return 0;

        var open = await OpenTokensAsync(session, Address(email), now, ct);
        foreach (var (id, _) in open) await CloseAsync(session, id, ct);
        return open.Count;
    }

    /// <summary>The account a revoked invitation had already made, when nobody ever signed in to it.</summary>
    internal static async Task RemoveUnusedAsync(LogtoSession session, string email, CancellationToken ct)
    {
        if (await AccountAsync(session, Address(email), ct) is { OnlyInvited: true } account) await RemoveAsync(session, account.Id, ct);
    }

    /// <summary>The same for a person known by their id: true when it was such an account and is gone, or was not there.</summary>
    internal static async Task<bool> RemoveUnusedPersonAsync(LogtoSession session, string sub, CancellationToken ct)
    {
        using var request = session.Request(HttpMethod.Get, $"{UsersPath}/{Uri.EscapeDataString(sub)}");
        using var response = await session.Http.SendAsync(request, ct);
        if (response.StatusCode == HttpStatusCode.NotFound) return true;
        response.EnsureSuccessStatusCode();
        using var person = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        if (!MadeByInvitation(person.RootElement) || SignedIn(person.RootElement)) return false;
        await RemoveAsync(session, sub, ct);
        return true;
    }

    private static async Task RemoveAsync(LogtoSession session, string sub, CancellationToken ct)
    {
        using var request = session.Request(HttpMethod.Delete, $"{UsersPath}/{Uri.EscapeDataString(sub)}");
        using var response = await session.Http.SendAsync(request, ct);
        if (response.StatusCode != HttpStatusCode.NotFound) response.EnsureSuccessStatusCode();
    }

    private static async Task<Account?> AccountAsync(LogtoSession session, string email, CancellationToken ct)
    {
        using var found = await GetAsync(session, $"{UsersPath}?search.{EmailField}={Uri.EscapeDataString(email)}&mode.{EmailField}=exact&page_size=1", ct);
        if (found.RootElement.EnumerateArray().FirstOrDefault() is not { ValueKind: JsonValueKind.Object } person) return null;
        return new Account(person.GetProperty("id").GetString()!, MadeByInvitation(person) && !SignedIn(person));
    }

    private static bool MadeByInvitation(JsonElement person) =>
        person.TryGetProperty("customData", out var data) && data.ValueKind == JsonValueKind.Object
        && data.TryGetProperty(InvitedMark, out var mark) && mark.ValueKind == JsonValueKind.True;

    private static bool SignedIn(JsonElement person) =>
        person.TryGetProperty("lastSignInAt", out var last) && last.ValueKind == JsonValueKind.Number;

    private static List<string> Targets(JsonElement settings) =>
        settings.TryGetProperty("socialSignInConnectorTargets", out var targets) && targets.ValueKind == JsonValueKind.Array
            ? [.. targets.EnumerateArray().Select(t => t.GetString()).OfType<string>()]
            : [];

    private static async Task<JsonDocument> GetAsync(LogtoSession session, string path, CancellationToken ct)
    {
        using var request = session.Request(HttpMethod.Get, path);
        using var response = await session.Http.SendAsync(request, ct);
        response.EnsureSuccessStatusCode();
        return JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
    }

    private static string Address(string email) => email.Trim().ToLowerInvariant();

    private sealed record Account(string Id, bool OnlyInvited);
}

/// <summary>Notes who was seen for the first time; their invitation link is ended behind the request.</summary>
public sealed class FirstSignIns
{
    private readonly Channel<string> _subs = Channel.CreateBounded<string>(new BoundedChannelOptions(100) { FullMode = BoundedChannelFullMode.DropWrite });

    public void Note(string sub) => _subs.Writer.TryWrite(sub);

    public IAsyncEnumerable<string> ReadAllAsync(CancellationToken ct) => _subs.Reader.ReadAllAsync(ct);
}

// #779: somebody who came in with Google or Apple never spent the link, and it would go on opening their account.
// No retry: a link nobody could end here runs out by itself within two days
public sealed class InvitationCloser(FirstSignIns first, ILogtoManagement logto, TimeProvider time, ILogger<InvitationCloser> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var sub in first.ReadAllAsync(stoppingToken)) await CloseAsync(sub, stoppingToken);
    }

    internal async Task<int> CloseAsync(string sub, CancellationToken ct)
    {
        try
        {
            return await logto.ConnectAsync(ct) is { } session ? await InvitationEndpoints.CloseForAsync(session, sub, time.GetUtcNow(), ct) : 0;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(ex, "invitations: the link of a person who just signed in could not be ended");
            return 0;
        }
    }
}
