
using Npgsql;

namespace Munni.Api.Sync;

/// <summary>Of an invitation: its id at the sign-in service, how it stands there, and when it was made.</summary>
public sealed record InvitationFact(string Id, string Status, DateTimeOffset Since);

/// <summary>What a database of the sign-in service says about who may do what. A part that is null could not be read.</summary>
public sealed record SignInState
{
    /// <summary>The people, each with whether their sign-in is suspended.</summary>
    public IReadOnlyDictionary<string, bool>? People { get; init; }

    public IReadOnlySet<(string Sub, string RoleId)>? Roles { get; init; }

    public IReadOnlyList<InvitationFact>? Invitations { get; init; }
}

public static class SignInKinds
{
    public const string People = "sign-ins";
    public const string Roles = "operator roles";
    public const string Invitations = "sign-up invitations";
}

public abstract record SignInAction(string Kind);

public sealed record TakeRole(string Sub, string RoleId) : SignInAction(SignInKinds.Roles);

/// <param name="Sub">the person</param>
/// <param name="Deleted">the sign-in was deleted since, not only suspended</param>
public sealed record EndSignIn(string Sub, bool Deleted) : SignInAction(SignInKinds.People);

/// <param name="InvitationId">the invitation</param>
/// <param name="Status">what it ended as: withdrawn, or used by the person it was for</param>
public sealed record EndInvitation(string InvitationId, string Status) : SignInAction(SignInKinds.Invitations);

public sealed record SignInPlan(IReadOnlyList<SignInAction> Actions, IReadOnlyList<string> Unread);

// the same rule as RestoreAccessRule, for what only the sign-in service knows: what narrows since the backup is done
// again, what widens (a role given, a suspension lifted, an invitation made) is never carried
public static class RestoreSignInRule
{
    private const string Active = "active";
    private const string Expired = "expired";
    private const string Consumed = "consumed";
    private const string Revoked = "revoked";

    /// <summary>A database without a single person lost them itself.</summary>
    public static bool SaysNothing(SignInState now, SignInState before)
    {
        ArgumentNullException.ThrowIfNull(now);
        ArgumentNullException.ThrowIfNull(before);
        return before.People is null || now.People is null || (before.People.Count == 0 && now.People.Count > 0);
    }

    public static SignInPlan Plan(SignInState now, SignInState before, DateTimeOffset? restoredAt)
    {
        ArgumentNullException.ThrowIfNull(now);
        ArgumentNullException.ThrowIfNull(before);
        var actions = new List<SignInAction>();
        var unread = new List<string>();
        actions.AddRange(People(now.People ?? new Dictionary<string, bool>(), before.People ?? new Dictionary<string, bool>()));
        if (Roles(now, before) is { } roles) actions.AddRange(roles);
        else unread.Add(SignInKinds.Roles);
        if (Invitations(now, before, restoredAt) is { } invitations) actions.AddRange(invitations);
        else unread.Add(SignInKinds.Invitations);
        return new SignInPlan(actions, unread);
    }

    private static IEnumerable<SignInAction> People(IReadOnlyDictionary<string, bool> now, IReadOnlyDictionary<string, bool> before) =>
        now.Where(p => !p.Value && (!before.TryGetValue(p.Key, out var suspended) || suspended))
            .Select(p => p.Key).Order(StringComparer.Ordinal).Select(sub => new EndSignIn(sub, !before.ContainsKey(sub)));

    private static IEnumerable<SignInAction>? Roles(SignInState now, SignInState before)
    {
        if (now.Roles is not { } held || before.Roles is not { } then) return null;
        // everybody losing every role is a table that lost its rows: nobody could have run the environment since
        if (then.Count == 0 && held.Count > 1) return null;
        return held.Except(then).OrderBy(r => r.Sub, StringComparer.Ordinal).ThenBy(r => r.RoleId, StringComparer.Ordinal).Select(r => new TakeRole(r.Sub, r.RoleId));
    }

    private static IEnumerable<SignInAction>? Invitations(SignInState now, SignInState before, DateTimeOffset? restoredAt)
    {
        if (now.Invitations is not { } open || before.Invitations is not { } then) return null;
        var ended = then.ToDictionary(i => i.Id, i => i.Status, StringComparer.Ordinal);
        // one that ran out since has its last day on it and opens nothing
        return open
            .Where(i => i.Status == Active && (restoredAt is not { } at || i.Since <= at) && ended.GetValueOrDefault(i.Id) is not (Active or Expired))
            .Select(i => new EndInvitation(i.Id, ended.GetValueOrDefault(i.Id) == Consumed ? Consumed : Revoked));
    }
}

/// <summary>The databases of the sign-in service on this same server. They are only ever read.</summary>
public interface ISignInDatabases
{
    /// <summary>Throws when the database cannot be opened, or when the name is not the service's own or one a restore gives.</summary>
    Task<SignInState> ReadAsync(string database, CancellationToken ct);
}

public sealed class PostgresSignIns(string connectionString) : ISignInDatabases
{
    /// <summary>What every stack calls it (infra: initdb).</summary>
    public const string Live = "logto";

    public async Task<SignInState> ReadAsync(string database, CancellationToken ct)
    {
        if (database != Live && !PostgresAccessBefore.IsBeforeOf(Live, database)) throw new InvalidOperationException("the name of the sign-in service's database from before is not one a restore gives");
        await using var connection = await PostgresAccessBefore.OpenAsync(connectionString, database, ct);
        // the tenant people sign in to; the service's own console has another
        return new SignInState
        {
            People = (await PostgresAccessBefore.RowsAsync(
                connection, "select id, is_suspended from users where tenant_id = 'default'", r => (Id: r.GetString(0), Suspended: r.GetBoolean(1)), ct))?.ToDictionary(p => p.Id, p => p.Suspended, StringComparer.Ordinal),
            Roles = (await PostgresAccessBefore.RowsAsync(
                connection, "select user_id, role_id from users_roles where tenant_id = 'default'", r => (r.GetString(0), r.GetString(1)), ct))?.ToHashSet(),
            Invitations = await PostgresAccessBefore.RowsAsync(
                connection, "select id, status, created_at from one_time_tokens where tenant_id = 'default'",
                r => new InvitationFact(r.GetString(0), r.GetString(1), r.GetFieldValue<DateTimeOffset>(2)), ct),
        };
    }
}
