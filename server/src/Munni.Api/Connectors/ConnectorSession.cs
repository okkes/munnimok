namespace Munni.Api.Connectors;

// ids and state, never a bundle, inputs or data; one row per connection: a re-login replaces the row, except that a
// renewal of a working consent leaves the old row fetching until the new one has fetched (ReplacesSessionId)
public class ConnectorSession
{
    public required string Id { get; set; }

    public Guid UserId { get; set; }

    public required string Provider { get; set; }

    // kept across re-logins so what a connection pulled is keyed by the connection, not by the session that fetched it
    public required string ConnectionId { get; set; }

    public required string State { get; set; }

    public string? Label { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset LastSeenAt { get; set; }

    // names an agent and a profile, holds no secret (§5.5); null for every other custody: the write-path scan proves a
    // client-custody bundle never lands here
    public string? KeptBundle { get; set; }

    public DateTimeOffset? LastScheduledSyncAt { get; set; }

    public string? LastScheduleError { get; set; }

    // a party's retry_after on a rate-limited refusal (§15): the scheduler waits it out
    public DateTimeOffset? ScheduleNotBefore { get; set; }

    // munni's own side broke off the turn's fetch: tried again at this moment, inside the same turn
    public DateTimeOffset? ScheduleRetryAt { get; set; }

    // the tries spent of this turn; 0 when the last fetch reached the party
    public int ScheduleRetries { get; set; }

    // #460: the older history a scheduled pass left; the next backfill pass asks from BackfillSince up to this day.
    // null when nothing is left
    public DateOnly? BackfillUntil { get; set; }

    // null: the party's floor
    public DateOnly? BackfillSince { get; set; }

    // a shop's receipts are whole up to this day, from BackfillUntil or, where that is null, from the party's floor on.
    // Null for a connection first fetched before this was kept: its first pass read the whole history
    public DateOnly? FetchedTo { get; set; }

    // the running step of the run over a shop's older receipts; null while none runs
    public string? HistoryJobId { get; set; }

    // the id that run was, or is to be, started under: stored before the control plane is asked, so a start whose answer
    // never came is found again under it. Without a HistoryJobId beside it, nobody has said yet whether the run exists
    public string? HistoryRunId { get; set; }

    // when a run stopped short of the end: the next one waits out the party's interval
    public DateTimeOffset? HistoryTriedAt { get; set; }

    public DateTimeOffset? HistoryDoneAt { get; set; }

    // #441 L1: the failed job whose picture waits on the person's answer; null when nothing waits
    public string? PendingArtifactsJobId { get; set; }

    // the working session of the same connection this sign-in renews: ended at the party, its consent with it, only
    // once this one has fetched, so an abandoned renewal leaves the connection as it was
    public string? ReplacesSessionId { get; set; }

    // a backup was put back and nobody can tell whether this connection was removed since: nothing is fetched from it until
    // its owner says it is still wanted (ConnectorGate)
    public DateTimeOffset? HeldAt { get; set; }
}
