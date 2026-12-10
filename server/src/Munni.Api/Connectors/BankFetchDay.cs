namespace Munni.Api.Connectors;

// the open-banking aggregators' banks allow as few as four fetches per account per day: the scheduler counts its runs
// here and never exceeds that. Counts only, no person: an account two people connected shares its bank's budget
public class BankFetchDay
{
    public required string Provider { get; set; }

    /// <summary>The normalised IBAN, or <c>CONN:{provider}:{external id}</c>, as <see cref="ConnectorAccountRef.AccountRef"/>.</summary>
    public required string AccountRef { get; set; }

    /// <summary>The calendar day in the bank's zone (<see cref="BankZones"/>): the bank states no window of its own.</summary>
    public DateOnly Day { get; set; }

    public int Count { get; set; }
}
