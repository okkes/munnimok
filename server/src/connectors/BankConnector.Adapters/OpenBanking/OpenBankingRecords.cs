using System.Globalization;
using System.Text.RegularExpressions;
using Connector.Kit.Normalization;

namespace BankConnector.Adapters.OpenBanking;

public sealed record AggregatorTransaction
{
    /// <summary>The bank's own reference (GoCardless <c>transactionId</c>, Enable Banking <c>entry_reference</c>).</summary>
    public string? Reference { get; init; }

    /// <summary>True when <see cref="Reference"/> was derived from the row's facts because the bank stated none.</summary>
    public bool ReferenceIsDerived { get; init; }

    /// <summary>GoCardless's fallback when the bank gives no reference.</summary>
    public string? InternalReference { get; init; }

    public string? BookingDate { get; init; }

    public string? ValueDate { get; init; }

    /// <summary>Signed, major units, as text ("-12.34").</summary>
    public required string Amount { get; init; }

    public required string Currency { get; init; }

    public string? CreditorName { get; init; }

    public string? DebtorName { get; init; }

    public string? CreditorIban { get; init; }

    public string? DebtorIban { get; init; }

    public string? Remittance { get; init; }

    public bool Pending { get; init; }
}

internal static partial class OpenBankingRecords
{
    // the id the consumer's ingest keys on: transactionId ?? internalTransactionId as the old integration did,
    // pending under "pending:"; kept exact so a reconnected bank continues its history without duplicates
    public static string? ExternalId(AggregatorTransaction tx)
    {
        ArgumentNullException.ThrowIfNull(tx);
        var reference = FirstNonBlank(tx.Reference, tx.InternalReference);
        if (reference is null) return null;
        return tx.Pending ? $"pending:{reference}" : reference;
    }

    public static TransactionDraft? ToDraft(AggregatorTransaction tx)
    {
        ArgumentNullException.ThrowIfNull(tx);
        var externalId = ExternalId(tx);
        var booked = ParseDay(tx.BookingDate) ?? ParseDay(tx.ValueDate);
        // no identity or no day: cannot be keyed or placed; dropped and counted, as the old ingest did
        if (externalId is null || booked is null) return null;
        var currency = tx.Currency.ToUpperInvariant();
        var amount = new Money(MoneyParser.ToMinor(tx.Amount, MoneyUnit.MajorString, format: MoneyFormat.Machine, currency: currency), currency);
        var outgoing = amount.Value < 0;
        var counterName = outgoing ? tx.CreditorName : tx.DebtorName;
        var counterIban = outgoing ? tx.CreditorIban : tx.DebtorIban;
        var description = CleanBankText(tx.Remittance);
        return new TransactionDraft
        {
            ExternalId = externalId,
            // only when the derived reference is the one the id was taken from, not a fallback behind it
            IdIsDerived = tx.ReferenceIsDerived && !string.IsNullOrWhiteSpace(tx.Reference),
            BookedAt = booked.Value,
            ValueAt = ParseDay(tx.ValueDate),
            Amount = amount,
            Counterparty = counterName is null && counterIban is null ? null : new Counterparty { Name = counterName, Iban = counterIban },
            Description = description ?? counterName,
            Kind = TransactionKind.Other,
        };
    }

    public static AccountDraft ToAccount(ConsentAccount account, ConsentMaterial consent, Balance? balance)
    {
        ArgumentNullException.ThrowIfNull(account);
        ArgumentNullException.ThrowIfNull(consent);
        var iban = string.IsNullOrWhiteSpace(account.Iban) ? null : account.Iban.Replace(" ", string.Empty, StringComparison.Ordinal).ToUpperInvariant();
        return new AccountDraft
        {
            ExternalId = account.Id,
            // an aggregator says nothing about the type; an IBAN is a current
            // account until the person says otherwise, a wallet is unknown
            Type = iban is null ? AccountType.Unknown : AccountType.Current,
            DisplayName = FirstNonBlank(account.Name, consent.InstitutionName) ?? account.Id,
            Currency = FirstNonBlank(account.Currency, "EUR")!,
            Iban = iban,
            MaskedNumber = iban is { Length: > 4 } ? iban[^4..] : null,
            Balance = balance,
            // the institution as the lookup listed it: the app fetches the same logo for the account row
            Institution = string.IsNullOrWhiteSpace(consent.InstitutionId) ? null : consent.InstitutionId,
            Identity = string.IsNullOrWhiteSpace(account.Identity) ? null : account.Identity,
        };
    }

    private static readonly string[] BalanceOrder = ["closingBooked", "interimBooked", "expected", "interimAvailable", "closingAvailable"];

    private static readonly HashSet<string> NeverTheBalance = new(StringComparer.Ordinal)
    {
        "openingBooked", "openingAvailable", "previouslyClosedBooked", "forwardAvailable", "nonInvoiced",
    };

    public static Balance? PickBalance(IReadOnlyList<(string Type, string Amount, string Currency, string? Date)> balances, DateOnly today)
    {
        ArgumentNullException.ThrowIfNull(balances);
        // what is booked, else what the bank expects, else what can be spent (which may hold a credit line), else a
        // kind this reader does not know. Never what the day opened with or what is still to come: no balance is
        // better than another day's
        var picked = BalanceOrder.Select(type => balances.FirstOrDefault(b => b.Type == type)).FirstOrDefault(b => b != default);
        if (picked == default) picked = balances.FirstOrDefault(b => !NeverTheBalance.Contains(b.Type));
        if (picked == default) return null;
        var currency = picked.Currency.ToUpperInvariant();
        var money = new Money(MoneyParser.ToMinor(picked.Amount, MoneyUnit.MajorString, "balance", MoneyFormat.Machine, currency: currency), currency);
        return BankRecords.BalanceOn(money, ParseDay(picked.Date) ?? today);
    }

    public static DateOnly? ParseDay(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        var day = text.Length > 10 ? text[..10] : text;   // a timestamp's date part is the day
        return DateOnly.TryParseExact(day, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed) ? parsed : null;
    }

    /// <summary>ING hands remittance lines over with literal <c>&lt;br&gt;</c> tags; nobody wants them in a description.</summary>
    public static string? CleanBankText(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        var cleaned = Whitespace().Replace(BreakTag().Replace(text, " "), " ").Trim();
        return cleaned.Length == 0 ? null : cleaned;
    }

    private static string? FirstNonBlank(params string?[] values) =>
        values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v))?.Trim();

    [GeneratedRegex("<br\\s*/?>", RegexOptions.IgnoreCase)]
    private static partial Regex BreakTag();

    [GeneratedRegex("\\s+")]
    private static partial Regex Whitespace();
}
