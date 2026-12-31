using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;
using Munni.Api.Data;
using Munni.Api.Owed;
using Munni.Api.Sync;

namespace Munni.Api.Auth;

// whether a person's remote access is suspended is munni's own fact, on the row every request loads anyway: it counts for
// whatever token they hold and needs no answer of the sign-in service, which hears of it through an owed step
public static class AccessSuspensions
{
    public const string ErrorCode = "access-suspended";

    /// <summary>Put on in munni's own admin console: only that console lifts it.</summary>
    public const string ByMunni = "munni";

    /// <summary>Put on in the sign-in service: it goes when the service says so, or in munni's console.</summary>
    public const string BySignIn = "sign-in";

    public const int MaxBy = 16;

    /// <summary>Somebody suspended who has no row here yet: a token from before would make them one.</summary>
    internal const string MarkPrefix = "access-suspended:";

    private const string RetryAfterSeconds = "60";

    /// <summary>One change at a time per person: the operator's and the one read from the sign-in service.</summary>
    internal static Task<IDisposable> LockAsync(string sub, CancellationToken ct) => KeyedLock.AcquireAsync("access-suspension:" + sub, ct);

    /// <summary>The caller saves. False when it stood already.</summary>
    internal static async Task<bool> SuspendAsync(AppDbContext db, string sub, string by, DateTimeOffset now, CancellationToken ct)
    {
        if (await db.Users.FirstOrDefaultAsync(u => u.Sub == sub, ct) is not { } user)
        {
            if (await db.AppSettings.FindAsync([MarkPrefix + sub], ct) is not null) return false;
            db.AppSettings.Add(new AppSetting { Key = MarkPrefix + sub, Value = now.ToString("O", CultureInfo.InvariantCulture) });
            return true;
        }
        if (user.SuspendedAt is not null) return false;
        (user.SuspendedAt, user.SuspendedBy) = (now, by);
        return true;
    }

    /// <summary>The caller saves. False when there was nothing to lift.</summary>
    internal static async Task<bool> LiftAsync(AppDbContext db, string sub, CancellationToken ct)
    {
        var lifted = false;
        if (await db.AppSettings.FindAsync([MarkPrefix + sub], ct) is { } mark)
        {
            db.AppSettings.Remove(mark);
            lifted = true;
        }
        if (await db.Users.FirstOrDefaultAsync(u => u.Sub == sub, ct) is { SuspendedAt: not null } user)
        {
            (user.SuspendedAt, user.SuspendedBy) = (null, null);
            lifted = true;
        }
        return lifted;
    }

    /// <summary>Null for somebody munni holds nothing about: there is nothing to tell of them.</summary>
    internal static async Task<bool?> StandingAsync(AppDbContext db, string sub, CancellationToken ct)
    {
        if (await db.AppSettings.AsNoTracking().AnyAsync(s => s.Key == MarkPrefix + sub, ct)) return true;
        return await db.Users.AsNoTracking().Where(u => u.Sub == sub).Select(u => (bool?)(u.SuspendedAt != null)).FirstOrDefaultAsync(ct);
    }

    /// <summary>Takes over what was marked for somebody who had no row. The caller saves it with the new row.</summary>
    internal static async Task FollowMarkAsync(AppDbContext db, User made, CancellationToken ct)
    {
        if (await db.AppSettings.FindAsync([MarkPrefix + made.Sub], ct) is not { } mark) return;
        made.SuspendedAt = DateTimeOffset.Parse(mark.Value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);
        made.SuspendedBy = BySignIn;
        db.AppSettings.Remove(mark);
    }

    // 503, never 403 or 410: an app reads those as "taken out of this space" and "erase yourself", and a 401 as "sign in
    // again". A server that is away is the one answer after which it keeps everything and asks again later
    internal static Task RefuseAsync(HttpContext http) => Refusal.LaterAsync(http, ErrorCode, RetryAfterSeconds);
}

// what munni decided, told to the sign-in service. The step holds no yes or no: it brings the service to what stands here
// at the moment it is asked, so a suspension that was lifted again meanwhile never arrives late
public sealed class SignInStandings(AppDbContext db, ILogtoManagement logto, ILogger<SignInStandings> logger) : IOwedStepHandler
{
    public const string StepKind = "sign-in-standing";

    public string Kind => StepKind;

    /// <summary>Written with the caller's save. A step for each change: one that is under way may have asked already.</summary>
    internal static Task OweAsync(AppDbContext db, string sub, DateTimeOffset now, CancellationToken ct) =>
        OwedSteps.OweAsync(db, new OwedStep { Kind = StepKind, Key = $"{sub}:{Guid.NewGuid():N}", DetailJson = JsonSerializer.Serialize(sub) }, now, ct);

    /// <summary>Whether the sign-in service still has to hear something about this person, so what it says of them is old.</summary>
    internal static async Task<bool> AnyOwedAsync(AppDbContext db, string sub, CancellationToken ct)
    {
        var keys = await db.OwedSteps.AsNoTracking().Where(s => s.Kind == StepKind || s.Kind == SignInEnds.StepKind).Select(s => new { s.Kind, s.Key }).ToListAsync(ct);
        return keys.Exists(s => s.Kind == StepKind ? s.Key.StartsWith(sub + ":", StringComparison.Ordinal) : SignInEnds.IsAboutPerson(s.Key, sub));
    }

    public async Task<StepAnswer> TryAsync(OwedStep step, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(step);
        var sub = JsonSerializer.Deserialize<string>(step.DetailJson!)!;
        try
        {
            if (await logto.ConnectAsync(ct) is not { } session)
            {
                logger.LogWarning("access: no machine app for the sign-in service here, so it is not told who is suspended; munni refuses them by itself");
                return new StepAnswer(StepEnd.Away);
            }
            var status = await TellAsync(session, db, sub, ct);
            if (status is null) return new StepAnswer(StepEnd.Done);
            if (status == System.Net.HttpStatusCode.Unauthorized) logto.Forget();
            logger.LogWarning("access: the sign-in service answered {Status} when told whether somebody is suspended; it is asked again", (int)status);
            return new StepAnswer(StepEnd.Refused, ((int)status).ToString(CultureInfo.InvariantCulture));
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            if (ex is HttpRequestException { StatusCode: System.Net.HttpStatusCode.Unauthorized }) logto.Forget();
            logger.LogWarning(ex, "access: the sign-in service did not answer when told whether somebody is suspended; it is asked again");
            return new StepAnswer(StepEnd.Away);
        }
    }

    /// <summary>Null when the service has it now, or one of the two no longer knows the person; else its status.</summary>
    internal static async Task<System.Net.HttpStatusCode?> TellAsync(LogtoSession session, AppDbContext db, string sub, CancellationToken ct)
    {
        // two steps about one person must not overtake each other on the way
        using var turn = await KeyedLock.AcquireAsync("sign-in-standing:" + sub, ct);
        if (await AccessSuspensions.StandingAsync(db, sub, ct) is not { } suspended) return null;
        using var request = session.Request(HttpMethod.Patch, $"/api/users/{Uri.EscapeDataString(sub)}/is-suspended", new { isSuspended = suspended });
        using var response = await session.Http.SendAsync(request, ct);
        return response.IsSuccessStatusCode || response.StatusCode == System.Net.HttpStatusCode.NotFound ? null : response.StatusCode;
    }
}

/// <summary>Brings a suspension put on or lifted in the sign-in service's own console to munni, every minute. While the
/// service is away, or says something that is no answer, what stands here stands.</summary>
public sealed class SuspensionPass(
    IServiceScopeFactory scopes, ILogtoManagement logto, RestoreGate gate, SpaceEventBroadcaster events, TimeProvider time, DatabaseOutage outage, ILogger<SuspensionPass> logger)
    : RetryLoop(time, outage, logger, "suspensions")
{
    private const int PageSize = 100;

    private readonly TimeProvider _time = time;
    private bool _away;

    /// <returns>how many people's access changed here</returns>
    public override async Task<int> RunOnceAsync(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        // put back to the backup as well, the service may name as free whoever was suspended since
        if (!await gate.IsOpenAsync(scope.ServiceProvider.GetRequiredService<AppDbContext>(), ct)) return 0;
        LogtoSession? session;
        Dictionary<string, bool> people;
        try
        {
            session = await logto.ConnectAsync(ct);
            if (session is null) return 0;
            people = await PeopleAsync(session, ct);
            _away = false;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            NoteAway(ex);
            return 0;
        }
        var changed = 0;
        foreach (var sub in await DifferentAsync(scope.ServiceProvider.GetRequiredService<AppDbContext>(), people, ct))
        {
            if (await FollowAsync(session, sub, ct)) changed++;
        }
        return changed;
    }

    private void NoteAway(Exception ex)
    {
        if (ex is HttpRequestException { StatusCode: System.Net.HttpStatusCode.Unauthorized }) logto.Forget();
        if (_away) return;
        _away = true;
        logger.LogWarning(ex, "access: the sign-in service could not say who is suspended; what stands here stands, and it is asked again every minute");
    }

    /// <summary>Only who the service names by id with a plain yes or no is in it.</summary>
    private static async Task<Dictionary<string, bool>> PeopleAsync(LogtoSession session, CancellationToken ct)
    {
        var people = new Dictionary<string, bool>(StringComparer.Ordinal);
        var page = 0;
        bool more;
        do
        {
            page++;
            using var listed = await ReadAsync(session, $"/api/users?page={page}&page_size={PageSize}", ct)
                ?? throw new JsonException("the sign-in service has no list of people");
            if (listed.RootElement.ValueKind != JsonValueKind.Array) throw new JsonException("the sign-in service's list of people is no list");
            var before = people.Count;
            foreach (var person in listed.RootElement.EnumerateArray())
            {
                if (Standing(person) is { } known) people[known.Sub] = known.Suspended;
            }
            // a page with nobody new ends it too: a list that never gets shorter must not be read for ever
            more = listed.RootElement.GetArrayLength() >= PageSize && people.Count != before;
        }
        while (more);
        return people;
    }

    private static (string Sub, bool Suspended)? Standing(JsonElement person) =>
        person.ValueKind == JsonValueKind.Object
        && person.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String
        && person.TryGetProperty("isSuspended", out var held) && held.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? (id.GetString()!, held.GetBoolean())
            : null;

    private static async Task<JsonDocument?> ReadAsync(LogtoSession session, string path, CancellationToken ct)
    {
        using var request = session.Request(HttpMethod.Get, path);
        using var response = await session.Http.SendAsync(request, ct);
        if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
        response.EnsureSuccessStatusCode();
        return JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
    }

    private static async Task<List<string>> DifferentAsync(AppDbContext db, Dictionary<string, bool> people, CancellationToken ct)
    {
        var held = await db.Users.AsNoTracking().Where(u => u.SuspendedAt != null).Select(u => new { u.Sub, u.SuspendedBy }).ToListAsync(ct);
        var marks = await db.AppSettings.AsNoTracking().Where(s => s.Key.StartsWith(AccessSuspensions.MarkPrefix)).Select(s => s.Key).ToListAsync(ct);
        var marked = marks.ConvertAll(k => k[AccessSuspensions.MarkPrefix.Length..]);
        // marked while their first request made them a row: the row has to say it
        var missed = marked.Count == 0 ? [] : await db.Users.AsNoTracking().Where(u => u.SuspendedAt == null && marked.Contains(u.Sub)).Select(u => u.Sub).ToListAsync(ct);
        var here = held.Select(u => u.Sub).Concat(marked.Except(missed)).ToHashSet(StringComparer.Ordinal);
        var ours = held.Where(u => u.SuspendedBy == AccessSuspensions.ByMunni).Select(u => u.Sub).ToHashSet(StringComparer.Ordinal);
        return
        [
            .. people.Where(p => p.Value && !here.Contains(p.Key)).Select(p => p.Key),
            // lifted only where the service names the person as free: somebody it does not list says nothing
            .. here.Where(sub => !ours.Contains(sub) && people.TryGetValue(sub, out var suspended) && !suspended),
        ];
    }

    // asked for by itself once more, under the person's lock: the list may be older than what an operator just did here
    private async Task<bool> FollowAsync(LogtoSession session, string sub, CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        using var turn = await AccessSuspensions.LockAsync(sub, ct);
        if (await SignInStandings.AnyOwedAsync(db, sub, ct)) return false;
        if (await AskedAsync(session, sub, ct) is not { } suspended) return false;
        var user = await db.Users.FirstOrDefaultAsync(u => u.Sub == sub, ct);
        if (!suspended && user?.SuspendedBy == AccessSuspensions.ByMunni) return false;
        var changed = suspended
            ? await AccessSuspensions.SuspendAsync(db, sub, AccessSuspensions.BySignIn, _time.GetUtcNow(), ct)
            : await AccessSuspensions.LiftAsync(db, sub, ct);
        if (!changed) return false;
        await db.SaveChangesAsync(ct);
        if (suspended && user is not null) events.EndFor(user.Id);
        if (suspended) logger.LogInformation("access: a suspension put on in the sign-in service counts here from now on");
        else logger.LogInformation("access: a suspension lifted in the sign-in service is lifted here too");
        return true;
    }

    /// <summary>Null when the service gave no plain answer about this very person.</summary>
    private async Task<bool?> AskedAsync(LogtoSession session, string sub, CancellationToken ct)
    {
        try
        {
            using var asked = await ReadAsync(session, $"/api/users/{Uri.EscapeDataString(sub)}", ct);
            return asked is not null && Standing(asked.RootElement) is { } standing && standing.Sub == sub ? standing.Suspended : null;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            NoteAway(ex);
            return null;
        }
    }
}

public static class AccessSuspensionSetup
{
    public static IServiceCollection AddAccessSuspensions(this IServiceCollection services)
    {
        services.AddScoped<IOwedStepHandler, SignInStandings>();
        services.AddHostedService<SuspensionPass>();
        return services;
    }
}
