namespace Munni.Api.Accounts;

/// one source a holder brought to one account row of a feed, and who vouches for it; a removed source stays as retired
/// so the record keeps what fed the account and until when
public class AccountSource
{
    public Guid Id { get; set; }

    public required string FeedSpaceId { get; set; }

    public required string AccountEntityId { get; set; }

    public Guid UserId { get; set; }

    /// <summary>One of <see cref="SourceKinds"/>.</summary>
    public required string Kind { get; set; }

    /// <summary>One of <see cref="SourceProofs"/>.</summary>
    public required string Proof { get; set; }

    /// <summary>The party that feeds it; <c>camt053</c> for a statement file, <c>unknown</c> where nothing tells.</summary>
    public required string Provider { get; set; }

    public string? ConnectionId { get; set; }

    /// <summary>One of <see cref="SourceRoles"/>.</summary>
    public required string Role { get; set; }

    /// <summary>The first day its rows count for the account; null: from its first row.</summary>
    public DateOnly? CountsFrom { get; set; }

    /// <summary>The last day its rows count; set when the source is retired, and for a file beside a live source its newest row.</summary>
    public DateOnly? CountsUntil { get; set; }

    /// <summary>When a verified run first proved it; null for an asserted source.</summary>
    public DateTimeOffset? ProvenAt { get; set; }

    public DateTimeOffset? LastFetchAt { get; set; }
}

public static class SourceKinds
{
    /// <summary>An open-banking consent the bank itself granted.</summary>
    public const string Aggregator = "aggregator";

    /// <summary>A bank sign-in run by this environment's own machines.</summary>
    public const string MunniAgent = "munni_agent";

    /// <summary>A bank sign-in run on a machine the person enrolled.</summary>
    public const string OwnAgent = "own_agent";

    public const string File = "file";

    /// <summary>Rows from before sources were recorded, or a run whose machine could not be told.</summary>
    public const string Legacy = "legacy";
}

public static class SourceProofs
{
    public const string Verified = "verified";

    public const string Asserted = "asserted";
}

public static class SourceRoles
{
    public const string Primary = "primary";

    public const string Standby = "standby";

    public const string History = "history";

    public const string Retired = "retired";
}
