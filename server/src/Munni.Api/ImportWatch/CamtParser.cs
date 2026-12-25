using System.Globalization;
using System.Xml.Linq;
using Munni.Currency;

namespace Munni.Api.ImportWatch;

/// <summary>One statement entry — the C# twin of apps/web/src/lib/camt053/parse.ts.</summary>
public sealed record CamtEntry(
    long AmountCents, // minor units of Currency, signed; DBIT = negative
    string Currency,
    string Date, // yyyy-mm-dd booking date
    string? CounterpartyName,
    string? CounterpartyIban,
    string Description,
    string Ref,
    bool RefIsDerived, // Ref was built from the content: the bank gave none
    IReadOnlyList<string> BankRefs); // every reference the bank gave, the NOTPROVIDED placeholder left out

public sealed record CamtStatement(
    string Iban,
    string Currency,
    long? ClosingBalanceCents,
    string? BalanceAsOf,
    IReadOnlyList<CamtEntry> Entries);

// the entry REF derivation mirrors the client parser exactly: a dropped file and the same file
// imported on a device get identical ids
public static class CamtParser
{
    public static IReadOnlyList<CamtStatement> Parse(string xml)
    {
        var doc = XDocument.Parse(xml);
        var root = doc.Root ?? throw new FormatException("empty document");
        if (root.Name.LocalName != "Document") throw new FormatException("not a CAMT.053 document");
        var bkToCstmr = Child(root, "BkToCstmrStmt") ?? throw new FormatException("not a CAMT.053 document");

        return Children(bkToCstmr, "Stmt").Select(ParseStatement).ToList();
    }

    private static CamtStatement ParseStatement(XElement stmt)
    {
        var iban = Text(stmt, "Acct", "Id", "IBAN") ?? "";
        var currency = Text(stmt, "Acct", "Ccy") ?? "EUR";
        var entries = WithReferences(Children(stmt, "Ntry")
            .Select(ntry => ParseEntry(ntry, currency))
            .Where(entry => entry is not null)
            .Select(entry => entry!));
        var closing = ParseClosingBalance(stmt, currency);
        return new CamtStatement(iban, currency, closing?.Cents, closing?.Date, entries);
    }

    private sealed record Closing(long Cents, string? Date);

    private static Closing? ParseClosingBalance(XElement stmt, string currency)
    {
        Closing? closing = null;
        foreach (var bal in Children(stmt, "Bal"))
        {
            if (Text(bal, "Tp", "CdOrPrtry", "Cd") != "CLBD") continue;
            var amt = Child(bal, "Amt");
            var cents = ToMinor(amt?.Value.Trim(), amt?.Attribute("Ccy")?.Value ?? currency);
            if (cents is null) continue;
            var date = Text(bal, "Dt", "Dt") ?? Text(bal, "Dt", "DtTm")?[..10];
            closing = new Closing(Text(bal, "CdtDbtInd") == "DBIT" ? -cents.Value : cents.Value, date);
        }
        return closing;
    }

    private sealed record ReadEntry(CamtEntry Entry, string BuiltRef);

    // the bank's first reference, else the built one; identical built ones are numbered in the file's order and the first
    // keeps the bare reference every earlier import gave it
    private static List<CamtEntry> WithReferences(IEnumerable<ReadEntry> read)
    {
        var seen = new Dictionary<string, int>(StringComparer.Ordinal);
        var entries = new List<CamtEntry>();
        foreach (var (entry, builtRef) in read)
        {
            if (entry.BankRefs.Count > 0)
            {
                entries.Add(entry with { Ref = entry.BankRefs[0], RefIsDerived = false });
                continue;
            }
            seen.TryGetValue(builtRef, out var occurrence);
            seen[builtRef] = occurrence + 1;
            var reference = occurrence == 0 ? builtRef : $"{builtRef}#{(occurrence + 1).ToString(CultureInfo.InvariantCulture)}";
            entries.Add(entry with { Ref = reference, RefIsDerived = true });
        }
        return entries;
    }

    // the ISO placeholder for "no end-to-end reference": it names no entry
    private static bool IsPlaceholder(string reference) => string.Equals(reference, "NOTPROVIDED", StringComparison.OrdinalIgnoreCase);

    private static ReadEntry? ParseEntry(XElement ntry, string statementCurrency)
    {
        var amtEl = Children(ntry, "Amt").FirstOrDefault();
        var currency = amtEl?.Attribute("Ccy")?.Value ?? statementCurrency;
        var cents = ToMinor(amtEl?.Value.Trim(), currency);
        if (cents is null) return null;
        var debit = Text(ntry, "CdtDbtInd") == "DBIT";
        var date = Text(ntry, "BookgDt", "Dt") ?? Text(ntry, "ValDt", "Dt") ?? "";

        var txDtls = Children(ntry, "NtryDtls").SelectMany(d => Children(d, "TxDtls")).FirstOrDefault();
        var relatedParty = debit ? "Cdtr" : "Dbtr";
        var counterpartyName = Text(txDtls, "RltdPties", relatedParty, "Nm");
        var counterpartyIban = Text(txDtls, "RltdPties", $"{relatedParty}Acct", "Id", "IBAN");

        var remittance = txDtls is null
            ? ""
            : string.Join(' ', Children(txDtls, "RmtInf")
                .SelectMany(r => Children(r, "Ustrd"))
                .Select(u => u.Value.Trim())
                .Where(v => v.Length > 0));
        var addtlInfo = Text(ntry, "AddtlNtryInf") ?? "";
        // human-written remittance beats the bank's machine summary line
        var description = (remittance.Length > 0 ? remittance : addtlInfo).Trim();

        // POS/card entries carry no party block — the merchant sits in
        // AddtlNtryInf before the '>' column ("Albert Heijn 1842 >CITY …")
        if (string.IsNullOrEmpty(counterpartyName) && addtlInfo.Contains('>'))
        {
            var merchant = addtlInfo.Split('>')[0].Trim();
            counterpartyName = merchant.Length > 0 ? merchant : null;
        }

        // MUST match the client's fallback chain — ids depend on it
        var stated = new[]
        {
            Text(ntry, "AcctSvcrRef"),
            Text(txDtls, "Refs", "AcctSvcrRef"),
            Text(txDtls, "Refs", "EndToEndId"),
            Text(ntry, "NtryRef"),
            Text(txDtls, "Refs", "TxId"),
        }.OfType<string>().ToList();
        var bankRefs = stated.Where(r => !IsPlaceholder(r)).Distinct(StringComparer.Ordinal).ToList();
        // the amount stays in hundredths of the major unit, the scale every earlier import built with, whatever the currency
        var builtRef = $"{date}:{CurrencyMinorUnits.LegacyHundredths(cents.Value, currency)}:{counterpartyName ?? ""}:{Truncate(description, 40)}";

        var entry = new CamtEntry(
            debit ? -cents.Value : cents.Value,
            currency,
            date,
            counterpartyName,
            counterpartyIban,
            description,
            builtRef,
            true,
            bankRefs);
        return new ReadEntry(entry, builtRef);
    }

    private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];

    private static long? ToMinor(string? amount, string currency)
    {
        if (string.IsNullOrEmpty(amount)) return null;
        return decimal.TryParse(amount, NumberStyles.Number, CultureInfo.InvariantCulture, out var value)
            ? CurrencyMinorUnits.ToMinor(value, currency)
            : null;
    }

    private static XElement? Child(XElement parent, string localName) =>
        parent.Elements().FirstOrDefault(e => e.Name.LocalName == localName);

    private static IEnumerable<XElement> Children(XElement parent, string localName) =>
        parent.Elements().Where(e => e.Name.LocalName == localName);

    private static string? Text(XElement? parent, params string[] path)
    {
        var el = parent;
        foreach (var name in path)
        {
            if (el is null) return null;
            el = Child(el, name);
        }
        var value = el?.Value.Trim();
        return string.IsNullOrEmpty(value) ? null : value;
    }
}
