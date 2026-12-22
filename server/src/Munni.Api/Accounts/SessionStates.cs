namespace Munni.Api.Accounts;

/// <summary>Session states after which a connection fetches nothing until its person signs in again.</summary>
public static class SessionStates
{
    // one list for every reader: the source ranking and the reconnect prompt must agree on what has ended
    public static readonly IReadOnlySet<string> Ended = new HashSet<string>(StringComparer.Ordinal) { "needs_reauth", "blocked", "failed", "expired", "disabled" };
}
