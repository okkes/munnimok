using System.Text.Json.Serialization;
using Connector.Kit.Normalization;

namespace Connector.Kit.Jobs;

// closed like JobStep, so the app can say each line in the person's own language
[JsonConverter(typeof(JsonStringEnumConverter<JobLogKind>))]
public enum JobLogKind
{
    Opening,
    SigningIn,

    /// <summary>The run looks for what there is, before it can say where.</summary>
    Searching,

    FindingAccounts,
    Fetching,
    Fetched,
    LoggingOut,
}

public sealed record JobLogLine
{
    public required JobLogKind Kind { get; init; }

    /// <summary>The last characters of the account's number, never the number; null for all accounts at once.</summary>
    public string? Account { get; init; }

    /// <summary>What kind of account it is, where it has no number to be named by; null beside a number and for all at once.</summary>
    public AccountType? Type { get; init; }

    public DateOnly? From { get; init; }

    public DateOnly? To { get; init; }

    public int? Count { get; init; }
}

/// What a run did so far, for the person who waits on it. A general line is said once and gives way to the exact one.
public sealed class JobLog
{
    // per job: a person with twenty accounts still reads the whole pass
    public const int MaximumLines = 60;

    private const int TailLength = 4;

    private readonly Lock _gate = new();
    private readonly List<JobLogLine> _lines = [];

    public void Step(JobStep step)
    {
        JobLogKind? kind = step switch
        {
            JobStep.OpeningProvider => JobLogKind.Opening,
            JobStep.Authenticating => JobLogKind.SigningIn,
            JobStep.Downloading => JobLogKind.Searching,
            JobStep.SelectingAccounts => JobLogKind.FindingAccounts,
            JobStep.LoggingOut => JobLogKind.LoggingOut,
            _ => null,
        };

        if (kind is { } known) Once(known);
    }

    public void Fetching(Account? account, DateOnly from, DateOnly to)
    {
        lock (_gate)
        {
            _lines.RemoveAll(line => line.Kind == JobLogKind.Searching);
            Add(new JobLogLine { Kind = JobLogKind.Fetching, Account = Tail(account), Type = Unnumbered(account), From = from, To = to });
        }
    }

    public void Fetched(Account? account, int records)
    {
        lock (_gate)
        {
            Add(new JobLogLine { Kind = JobLogKind.Fetched, Account = Tail(account), Type = Unnumbered(account), Count = Math.Max(0, records) });
        }
    }

    public IReadOnlyList<JobLogLine> Lines
    {
        get
        {
            lock (_gate) return [.. _lines];
        }
    }

    private void Once(JobLogKind kind)
    {
        lock (_gate)
        {
            if (_lines.Exists(line => line.Kind == kind)) return;

            if (kind == JobLogKind.Searching
                && _lines.Exists(line => line.Kind is JobLogKind.FindingAccounts or JobLogKind.Fetching)) return;

            if (kind == JobLogKind.FindingAccounts) _lines.RemoveAll(line => line.Kind == JobLogKind.Searching);

            Add(new JobLogLine { Kind = kind });
        }
    }

    private void Add(JobLogLine line)
    {
        if (_lines.Count < MaximumLines) _lines.Add(line);
    }

    /// what the control plane keeps of an agent's report: the bounds this class writes by, whatever the agent sent
    public static IReadOnlyList<JobLogLine> Bounded(IReadOnlyList<JobLogLine> lines)
    {
        ArgumentNullException.ThrowIfNull(lines);

        return [.. lines.Take(MaximumLines).Select(line => line.Account is { Length: > TailLength } account
            ? line with { Account = account[^TailLength..] }
            : line)];
    }

    // a savings pot or a loan often has no number: unnamed, its line read as "all accounts", once per such account
    private static AccountType? Unnumbered(Account? account) => account is not null && Tail(account) is null ? account.Type : null;

    private static string? Tail(Account? account)
    {
        var number = account?.Iban ?? account?.MaskedNumber;
        if (string.IsNullOrWhiteSpace(number)) return null;

        var characters = number.Where(char.IsLetterOrDigit).ToArray();
        return characters.Length == 0 ? null : new string(characters[^Math.Min(TailLength, characters.Length)..]);
    }
}
