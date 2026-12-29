namespace Munni.Api.Connectors;

// how the runs over older receipts end, per shop and month: numbers for the operator, no person and no connection
public class HistoryRunCount
{
    public required string Provider { get; set; }

    /// <summary>yyyy-MM, UTC.</summary>
    public required string Month { get; set; }

    public required string Outcome { get; set; }

    public int Count { get; set; }
}
