namespace Munni.Api.Rates;

/// <summary>One published fixing: how many units of <see cref="Currency"/> one euro bought on <see cref="Day"/>. Shared by
/// everyone, owned by nobody: no person or space is part of the key.</summary>
public class ExchangeRate
{
    public const string Ecb = "ECB";

    public required string Source { get; set; }

    public DateOnly Day { get; set; }

    public required string Currency { get; set; }

    public decimal PerEur { get; set; }

    public DateTimeOffset FetchedAt { get; set; }
}
