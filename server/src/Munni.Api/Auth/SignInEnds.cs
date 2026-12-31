using System.Globalization;
using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Admin;
using Munni.Api.Data;
using Munni.Api.Owed;
using Munni.Api.Sync;

namespace Munni.Api.Auth;

/// <summary>Takes away at the sign-in service what a restore brought back there: a role, a sign-in, an invitation.</summary>
public sealed class SignInEnds(AppDbContext db, ILogtoManagement logto, TimeProvider time, ILogger<SignInEnds> logger) : IOwedStepHandler
{
    public const string StepKind = "sign-in-end";

    private sealed record Detail(string What, string Id, string? Value = null);

    private const string Role = "role";
    private const string Person = "person";
    private const string DeletedPerson = "deleted-person";
    private const string Invitation = "invitation";

    public string Kind => StepKind;

    /// <summary>Written with the caller's save. Whoever loses a role is refused as an operator from that save on.</summary>
    public static async Task OweAsync(AppDbContext db, SignInAction action, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        var detail = action switch
        {
            TakeRole role => new Detail(Role, role.Sub, role.RoleId),
            EndSignIn person => new Detail(person.Deleted ? DeletedPerson : Person, person.Sub),
            EndInvitation invitation => new Detail(Invitation, invitation.InvitationId, invitation.Status),
            _ => throw new ArgumentOutOfRangeException(nameof(action)),
        };
        await OwedSteps.OweAsync(db, new OwedStep
        {
            Kind = StepKind,
            Key = detail.What == Role ? $"{Role}:{detail.Id}:{detail.Value}" : $"{detail.What}:{detail.Id}",
            DetailJson = JsonSerializer.Serialize(detail),
        }, now, ct);
        if (detail.What == Role) await OperatorEnds.NoteAsync(db, detail.Id, null, ct);
        // no longer a matter of the service having heard it: whatever token they hold is refused here from this save on
        if (detail.What is Person or DeletedPerson) await AccessSuspensions.SuspendAsync(db, detail.Id, AccessSuspensions.BySignIn, now, ct);
    }

    internal static bool IsAboutPerson(string key, string sub) => key == $"{Person}:{sub}" || key == $"{DeletedPerson}:{sub}";

    public async Task<StepAnswer> TryAsync(OwedStep step, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(step);
        var detail = JsonSerializer.Deserialize<Detail>(step.DetailJson!)!;
        try
        {
            if (await logto.ConnectAsync(ct) is not { } session)
            {
                logger.LogWarning("restore access: no machine app for the sign-in service here — what was taken away there since the backup waits");
                return new StepAnswer(StepEnd.Away);
            }
            var status = await AskAsync(session, detail, ct);
            if (status is null)
            {
                if (detail.What == Role) await OperatorEnds.NoteAsync(db, detail.Id, time.GetUtcNow(), ct);
                return new StepAnswer(StepEnd.Done);
            }
            if (status == HttpStatusCode.Unauthorized) logto.Forget();
            logger.LogWarning("restore access: the sign-in service answered {Status} to taking away a {What}; it is asked again", (int)status, detail.What);
            return new StepAnswer(StepEnd.Refused, ((int)status).ToString(CultureInfo.InvariantCulture));
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            if (ex is HttpRequestException { StatusCode: HttpStatusCode.Unauthorized }) logto.Forget();
            logger.LogWarning(ex, "restore access: the sign-in service did not answer to taking away a {What}; it is asked again", detail.What);
            return new StepAnswer(StepEnd.Away);
        }
    }

    /// <summary>Null when it is done; the service's status when it refused. What it no longer knows is done.</summary>
    private async Task<HttpStatusCode?> AskAsync(LogtoSession session, Detail detail, CancellationToken ct)
    {
        if (detail.What is Person or DeletedPerson) return await SuspendAsync(session, detail, ct);
        var id = Uri.EscapeDataString(detail.Id);
        using var request = detail.What == Role
            ? session.Request(HttpMethod.Delete, $"/api/users/{id}/roles/{Uri.EscapeDataString(detail.Value!)}")
            : session.Request(HttpMethod.Put, $"{AdminInvitationEndpoints.TokensPath}/{id}/status", new { status = detail.Value });
        using var response = await session.Http.SendAsync(request, ct);
        return response.IsSuccessStatusCode || response.StatusCode == HttpStatusCode.NotFound ? null : response.StatusCode;
    }

    private async Task<HttpStatusCode?> SuspendAsync(LogtoSession session, Detail detail, CancellationToken ct)
    {
        // an operator gave the access back while this waited
        if (await AccessSuspensions.StandingAsync(db, detail.Id, ct) != true) return null;
        // an account an invitation made and nobody signed in to goes as it went before; any other is suspended, because a
        // missing row alone erases nothing
        if (detail.What == DeletedPerson && await InvitationEndpoints.RemoveUnusedPersonAsync(session, detail.Id, ct)) return null;
        return await SignInStandings.TellAsync(session, db, detail.Id, ct);
    }
}

// the api reads a role from the token alone, and the sign-in service hands tokens out until it has heard that the role is
// gone: such a person is refused as an operator until a token that was made after that
public static class OperatorEnds
{
    internal const string Prefix = "operator-ended:";

    /// <param name="db">the caller saves</param>
    /// <param name="sub">who lost a role</param>
    /// <param name="endedAt">when the sign-in service confirmed it; null while it still has to</param>
    /// <param name="ct">stops the lookup</param>
    internal static async Task NoteAsync(AppDbContext db, string sub, DateTimeOffset? endedAt, CancellationToken ct)
    {
        var value = endedAt?.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture) ?? string.Empty;
        if (await db.AppSettings.FindAsync([Prefix + sub], ct) is { } row) row.Value = value;
        else db.AppSettings.Add(new AppSetting { Key = Prefix + sub, Value = value });
    }

    /// <summary>Whether the scope a token carries still counts.</summary>
    public static async Task<bool> StandsAsync(ClaimsPrincipal user, AppDbContext db, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(user);
        ArgumentNullException.ThrowIfNull(db);
        if (user.FindFirst("sub")?.Value is not { } sub) return true;
        var ended = await db.AppSettings.AsNoTracking().Where(s => s.Key == Prefix + sub).Select(s => s.Value).FirstOrDefaultAsync(ct);
        if (ended is null) return true;
        return long.TryParse(ended, NumberStyles.Integer, CultureInfo.InvariantCulture, out var at)
            && long.TryParse(user.FindFirst("iat")?.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var issued)
            && issued > at;
    }
}
