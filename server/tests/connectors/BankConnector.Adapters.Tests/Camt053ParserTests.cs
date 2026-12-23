using System.Text.RegularExpressions;
using BankConnector.Adapters.Parsing;
using Connector.Kit.Normalization;
using Xunit;

namespace BankConnector.Adapters.Tests;

// two dialect fixtures: their differences are fixture problems, not code branches (namespace version, missing
// currency, entry reference, proprietary codes, batched entry)
public sealed partial class Camt053ParserTests
{
    [GeneratedRegex(@"<BookgDt>\s*<Dt>2026-06-02</Dt>")]
    private static partial Regex BookedOnTheSecond();

    private const string SessionId = "ses_0123456789abcdef0123456789abcdef";

    private static Camt053Options Options(AccountType type = AccountType.Unknown, string? displayName = null) => new()
    {
        SessionId = SessionId,
        ProviderId = "test-bank",
        AccountType = type,
        DisplayName = displayName,
    };

    private static Camt053Statement Ing() => Assert.Single(Camt053Parser.Parse(
        BankFixtures.Read(BankFixtures.Camt053IngSavings), Options(AccountType.Savings)));

    private static Camt053Statement Asn() => Assert.Single(Camt053Parser.Parse(
        BankFixtures.Read(BankFixtures.Camt053AsnCurrent), Options(AccountType.Current)));

    [Fact]
    public void The_account_comes_from_the_elements_the_bank_actually_populated()
    {
        var statement = Ing();

        Assert.Equal("NL91INGB0417164300-2026-06", statement.StatementId);
        Assert.Equal("NL91INGB0417164300", statement.Account.ExternalId);
        Assert.Equal("NL91INGB0417164300", statement.Account.Iban);
        Assert.Equal("EUR", statement.Account.Currency);

        Assert.Equal("Oranje Spaarrekening", statement.Account.DisplayName);

        // CAMT.053 has no notion of "savings": the standard identifies an
        // account but never says what kind it is, so the adapter declares it.
        Assert.Equal(AccountType.Savings, statement.Account.Type);
    }

    // a statement in another currency is read in that currency's minor units: a yen has no decimals and a dinar three
    [Theory]
    [InlineData("JPY", 1L, 0)]
    [InlineData("EUR", 100L, null)]
    [InlineData("KWD", 1_000L, 3)]
    public void Amounts_are_read_in_the_minor_units_of_the_statement_s_own_currency(string currency, long factor, int? decimals)
    {
        var xml = BankFixtures.Read(BankFixtures.Camt053IngSavings)
            .Replace(">12500.45<", ">12500<", StringComparison.Ordinal)
            .Replace(">13254.62<", ">13254<", StringComparison.Ordinal)
            .Replace(">4.17<", ">4<", StringComparison.Ordinal)
            .Replace("EUR", currency, StringComparison.Ordinal);

        var statement = Assert.Single(Camt053Parser.Parse(xml, Options(AccountType.Savings)));

        Assert.Equal(new Money(12_500 * factor, currency, decimals), statement.Opening?.Amount);
        Assert.Equal(new Money(13_254 * factor, currency, decimals), statement.Closing?.Amount);
        Assert.Equal(
            new[] { 4 * factor, 250 * factor, 500 * factor, 500 * factor },
            statement.Transactions.Select(t => Math.Abs(t.Amount.Value)).Order());
        Assert.All(statement.Transactions, t => Assert.Equal(decimals, t.Amount.MinorUnits));
    }

    [Fact]
    public void Opening_and_closing_balances_are_read_with_their_dates()
    {
        var statement = Ing();

        Assert.NotNull(statement.Opening);
        Assert.Equal(1_250_045, statement.Opening.Amount.Value);
        Assert.Equal(new DateTimeOffset(2026, 6, 1, 0, 0, 0, TimeSpan.Zero), statement.Opening.AsOf);

        Assert.NotNull(statement.Closing);
        Assert.Equal(1_325_462, statement.Closing.Amount.Value);
        Assert.Equal(new DateTimeOffset(2026, 6, 30, 0, 0, 0, TimeSpan.Zero), statement.Closing.AsOf);

        // The account carries the closing figure: it is the one a consumer
        // should show.
        Assert.Equal(statement.Closing, statement.Account.Balance);
    }

    [Fact]
    public void Debits_are_negative_and_credits_are_positive()
    {
        var statement = Ing();

        Assert.Equal(4, statement.Transactions.Count);

        // CRDT, DBIT, CRDT, CRDT. A silently inverted sign is the single most
        // damaging thing a bank parser can do, which is why the direction is
        // read from CdtDbtInd and never inferred from anything else.
        Assert.Equal([50_000, -25_000, 50_000, 417], statement.Transactions.Select(t => t.Amount.Value));
        Assert.All(statement.Transactions, t => Assert.Equal("EUR", t.Amount.Currency));
    }

    [Fact]
    public void Opening_plus_every_entry_equals_closing()
    {
        var statement = Ing();

        // The redundancy CAMT.053 actually offers, and the reason a dropped
        // entry or a flipped indicator cannot pass unnoticed.
        Assert.NotNull(statement.Opening);
        Assert.NotNull(statement.Closing);
        Assert.Equal(
            statement.Closing.Amount.Value,
            statement.Opening.Amount.Value + statement.Transactions.Sum(t => t.Amount.Value));
    }

    [Fact]
    public void Booking_and_value_dates_are_both_carried()
    {
        var statement = Ing();
        var first = statement.Transactions[0];

        Assert.Equal(new DateOnly(2026, 6, 3), first.BookedAt);
        Assert.Equal(new DateOnly(2026, 6, 3), first.ValueAt);
        Assert.Equal(new DateOnly(2026, 6, 30), statement.Transactions[3].BookedAt);
    }

    // a stamp is booked on the day it names where it was written: half past midnight in Amsterdam is still the
    // day before in UTC
    [Theory]
    [InlineData("2026-06-02T00:30:00+02:00")]
    [InlineData("2026-06-02T23:30:00-05:00")]
    [InlineData("2026-06-02T00:30:00")]
    public void A_booking_stamp_is_read_on_the_day_it_names(string stamp)
    {
        var xml = BankFixtures.Read(BankFixtures.Camt053AsnCurrent);
        var stamped = BookedOnTheSecond().Replace(xml, $"<BookgDt><DtTm>{stamp}</DtTm>", 1);
        Assert.NotEqual(xml, stamped);

        var statement = Assert.Single(Camt053Parser.Parse(stamped, Options(AccountType.Current)));

        Assert.Equal(new DateOnly(2026, 6, 2), statement.Transactions[0].BookedAt);
    }

    [Fact]
    public void The_counterparty_is_the_creditor_on_a_debit_and_the_debtor_on_a_credit()
    {
        var statement = Ing();

        var credit = statement.Transactions[0];
        Assert.Equal("O DOKER", credit.Counterparty?.Name);
        Assert.Equal("NL18ASNB0123456789", credit.Counterparty?.Iban);

        var debit = statement.Transactions[1];
        Assert.Equal("O DOKER", debit.Counterparty?.Name);
        Assert.Equal("NL18ASNB0123456789", debit.Counterparty?.Iban);
    }

    [Fact]
    public void The_remitter_s_own_message_is_preferred_over_the_bank_s_rendering()
    {
        var statement = Ing();

        Assert.Equal("Maandelijkse inleg", statement.Transactions[0].Description);
        Assert.Equal("Opname naar betaalrekening", statement.Transactions[1].Description);

        // The interest entry has no RmtInf at all, so AddtlNtryInf stands in.
        Assert.Equal("Rente tweede kwartaal 2026", statement.Transactions[3].Description);
    }

    [Fact]
    public void Iso_transaction_codes_are_classified()
    {
        var statement = Ing();

        Assert.Equal(TransactionKind.Transfer, statement.Transactions[0].Kind);   // Fmly RCDT
        Assert.Equal(TransactionKind.Transfer, statement.Transactions[1].Kind);   // Fmly ICDT
        Assert.Equal(TransactionKind.Interest, statement.Transactions[3].Kind);   // Domn INTR
    }

    [Fact]
    public void The_account_servicer_reference_is_the_external_id()
    {
        var statement = Ing();

        Assert.Equal(
            ["INGB2026060300012", "INGB2026061500047", "INGB2026062400091", "INGB2026063000004"],
            statement.Transactions.Select(t => t.ExternalId));

        // The first entry's EndToEndId is the ISO placeholder NOTPROVIDED.
        // Treating that as an id would collapse every such row onto one, so
        // the stated AcctSvcrRef has to win.
        Assert.DoesNotContain(statement.Transactions, t => t.ExternalId == "NOTPROVIDED");
    }

    [Fact]
    public void No_per_entry_balance_is_invented()
    {
        var statement = Ing();

        // CAMT.053 states none. Deriving one from the opening figure and then
        // "verifying" it would check our own arithmetic against itself.
        Assert.All(statement.Transactions, t => Assert.Null(t.ResultingBalance));

        // Which also means the chain check has nothing to object to, rather
        // than passing on numbers we made up.
        Assert.Null(BalanceChain.FindBreak(statement.Transactions));
    }

    [Fact]
    public void Ids_and_hashes_are_deterministic_so_a_re_parse_deduplicates()
    {
        var first = Ing();
        var second = Ing();

        Assert.Equal(first.Account.Id, second.Account.Id);
        Assert.Equal(first.Account.ContentHash, second.Account.ContentHash);
        Assert.Equal(first.Transactions.Select(t => t.Id), second.Transactions.Select(t => t.Id));
        Assert.Equal(first.Transactions.Select(t => t.ContentHash), second.Transactions.Select(t => t.ContentHash));

        Assert.All(first.Transactions, t => Assert.Equal(first.Account.Id, t.AccountId));
        Assert.All(first.Transactions, t => Assert.StartsWith("txn_", t.Id, StringComparison.Ordinal));
    }

    [Fact]
    public void A_different_message_version_is_read_by_the_same_parser()
    {
        var statement = Asn();

        // The namespace encodes the message version. Binding to it would mean
        // a parser per version for a schema whose element names did not
        // change.
        Assert.Equal("0000006", statement.StatementId);
        Assert.Equal(5, statement.Transactions.Count);
    }

    [Fact]
    public void A_statement_with_no_account_currency_takes_it_from_the_first_entry()
    {
        var statement = Asn();

        Assert.Equal("EUR", statement.Account.Currency);
        Assert.All(statement.Transactions, t => Assert.Equal("EUR", t.Amount.Currency));
    }

    [Fact]
    public void A_statement_with_no_account_name_falls_back_to_the_identifier()
    {
        var statement = Asn();

        Assert.Equal("NL18ASNB0123456789", statement.Account.DisplayName);
    }

    [Fact]
    public void An_adapter_supplied_display_name_overrides_the_bank_s()
    {
        var statement = Assert.Single(Camt053Parser.Parse(
            BankFixtures.Read(BankFixtures.Camt053AsnCurrent),
            Options(AccountType.Current, displayName: "Betaalrekening")));

        Assert.Equal("Betaalrekening", statement.Account.DisplayName);
    }

    [Fact]
    public void Proprietary_dutch_mutation_codes_are_classified()
    {
        var statement = Asn();

        // Banks that predate the ISO code set still emit two-letter codes
        // under Prtry, and dropping those on the floor would leave every
        // Dutch transaction classified as "other".
        Assert.Equal(TransactionKind.DirectDebit, statement.Transactions[0].Kind);   // IC
        Assert.Equal(TransactionKind.CardPayment, statement.Transactions[1].Kind);   // BA
        Assert.Equal(TransactionKind.Transfer, statement.Transactions[3].Kind);      // OV
    }

    [Fact]
    public void The_party_moved_under_a_pty_wrapper_is_still_found()
    {
        var statement = Asn();

        // From camt.053.001.08 the party sits under an extra Pty element to
        // make room for an agent identification. Both shapes are in
        // production simultaneously.
        Assert.Equal("WONINGSTICHTING DE KLEINE", statement.Transactions[0].Counterparty?.Name);
        Assert.Equal("NL22RABO0123409876", statement.Transactions[0].Counterparty?.Iban);

        Assert.Equal("JUMBO 1234 UTRECHT", statement.Transactions[1].Counterparty?.Name);
        Assert.Null(statement.Transactions[1].Counterparty?.Iban);
    }

    [Fact]
    public void A_batched_entry_gets_no_counterparty_because_it_has_no_single_one()
    {
        var statement = Asn();
        var batched = statement.Transactions[2];

        // Two TxDtls under one entry. Picking the first would be an
        // invention; the batch label in AddtlNtryInf is what the bank
        // actually said.
        Assert.Null(batched.Counterparty);
        Assert.Equal("Verzamelboeking 2 betalingen", batched.Description);
        Assert.Equal(-1_890, batched.Amount.Value);
    }

    [Fact]
    public void Repeated_unstructured_remittance_lines_are_joined()
    {
        var statement = Asn();

        // Banks split a long message across several Ustrd elements, and
        // taking only the first silently truncates what the user wrote.
        Assert.Equal("Salaris juni 2026 periode 06", statement.Transactions[3].Description);
    }

    [Fact]
    public void An_entry_with_no_value_date_still_books()
    {
        var statement = Asn();
        var last = statement.Transactions[4];

        // Some banks date an entry only by booking; absent is optional, not
        // a shape change.
        Assert.Equal(new DateOnly(2026, 6, 28), last.BookedAt);
        Assert.Null(last.ValueAt);
    }

    [Fact]
    public void The_entry_reference_element_may_be_ntryref_instead_of_acctsvcrref()
    {
        var statement = Asn();

        Assert.Equal(
            ["0000006-001", "0000006-002", "0000006-003", "0000006-004", "0000006-005"],
            statement.Transactions.Select(t => t.ExternalId));
    }

    private static Transaction CardEntry(string parties) => Assert.Single(Assert.Single(Camt053Parser.Parse($"""
        <Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Id>T-1</Id>
          <Acct><Id><IBAN>NL00TEST0000000001</IBAN></Id><Ccy>EUR</Ccy></Acct>
          <Ntry><NtryRef>T-1-001</NtryRef><Amt Ccy="EUR">4.20</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-01-05</Dt></BookgDt>
            {parties}<AddtlNtryInf>Test Grocery 0042 &gt;TESTCITY 05.01.26</AddtlNtryInf></Ntry>
        </Stmt></BkToCstmrStmt></Document>
        """, Options())).Transactions);

    [Fact]
    public void A_card_payment_names_the_shop_written_before_the_column_mark()
    {
        var entry = CardEntry(parties: "");

        Assert.Equal("Test Grocery 0042", entry.Counterparty?.Name);
        Assert.Equal("Test Grocery 0042 >TESTCITY 05.01.26", entry.Description);
    }

    [Fact]
    public void A_named_party_outranks_the_shop_text()
    {
        var entry = CardEntry(parties:
            "<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Test Payee</Nm></Cdtr></RltdPties></TxDtls></NtryDtls>");

        Assert.Equal("Test Payee", entry.Counterparty?.Name);
    }

    private static string Shared(string name) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Camt053Fixtures", name));

    // the reading all three CAMT.053 readers are held to: docs/connectors/camt053.md; "syn-*" is an id built from content
    [Fact]
    public void The_shared_fixtures_read_as_the_specification_says_kept_exceptions_included()
    {
        using var expected = System.Text.Json.JsonDocument.Parse(Shared("entries.expected.json"));
        var root = expected.RootElement;
        var statement = Assert.Single(Camt053Parser.Parse(Shared("entries.xml"), Options()));

        Assert.True(statement.Reconciled);
        Assert.Equal(root.GetProperty("iban").GetString(), statement.Account.Iban);
        Assert.Equal(root.GetProperty("closingBalanceCents").GetInt64(), statement.Closing?.Amount.Value);
        var wanted = root.GetProperty("entries").EnumerateArray().ToList();
        Assert.Equal(wanted.Count, statement.Transactions.Count);
        foreach (var (want, tx) in wanted.Zip(statement.Transactions))
        {
            Assert.Equal(want.GetProperty("amountCents").GetInt64(), tx.Amount.Value);
            Assert.Equal(want.GetProperty("currency").GetString(), tx.Amount.Currency);
            Assert.Equal(want.GetProperty("date").GetString(), tx.BookedAt.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture));
            Assert.Equal(want.GetProperty("counterpartyName").GetString(), tx.Counterparty?.Name);
            Assert.Equal(want.GetProperty("counterpartyIban").GetString(), tx.Counterparty?.Iban);
            Assert.Equal(want.GetProperty("description").GetString(), tx.Description);

            var id = want.GetProperty("ref").GetProperty("connector").GetString()!;
            if (id == "syn-*") Assert.StartsWith("syn-", tx.ExternalId, StringComparison.Ordinal);
            else Assert.Equal(id, tx.ExternalId);
            Assert.Equal(id == "syn-*", tx.IdIsDerived);
        }
    }

    [Fact]
    public void A_closing_balance_dated_by_timestamp_is_read_as_its_day()
    {
        var statement = Asn();

        Assert.NotNull(statement.Closing);
        Assert.Equal(319_369, statement.Closing.Amount.Value);
        Assert.Equal(new DateTimeOffset(2026, 6, 30, 0, 0, 0, TimeSpan.Zero), statement.Closing.AsOf);

        Assert.NotNull(statement.Opening);
        Assert.Equal(184_230, statement.Opening.Amount.Value);
        Assert.Equal(
            statement.Closing.Amount.Value,
            statement.Opening.Amount.Value + statement.Transactions.Sum(t => t.Amount.Value));
    }
}
