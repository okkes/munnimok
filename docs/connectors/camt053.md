# Reading a CAMT.053 statement entry

Three readers turn the same ISO 20022 CAMT.053 file into transactions:

| Reader | Code | Used by |
|---|---|---|
| connector | `server/src/connectors/BankConnector.Adapters/Parsing/Camt053Parser.cs` | bank adapters that download a statement |
| watch | `server/src/Munni.Api/ImportWatch/CamtParser.cs` | a file dropped in the server's import folder |
| web | `apps/web/src/lib/camt053/parse.ts` | a file imported on a device (`features/accounts/importCamt.ts`) |

The watch and web readers are twins and are together called the **file readers** below. This page is the
reference all three are tested against: the made-up statements in [`camt053-fixtures/`](camt053-fixtures/) and the
expected reading stored next to each (`*.expected.json`) are read by the tests of all three
(`Camt053ParserTests`, `CamtSharedFixtureTests` in `ImportWatchTests.cs`, `lib/camt053/parse.test.ts`).

"Not provided" means: the element is absent, or its text is empty after trimming spaces.

## One entry (`Stmt/Ntry`)

**Amount.** `Ntry/Amt` is the size, always positive. `Ntry/CdtDbtInd` gives the sign: `DBIT` is money out (negative),
`CRDT` money in. The currency is `Amt/@Ccy`, else the statement's `Acct/Ccy`. Amounts are whole cents: at most two
decimals.

**Date.** The booking date `BookgDt/Dt`, else the value date `ValDt/Dt`, as `yyyy-mm-dd`.

**Counterparty.** Read from the entry's transaction details (`NtryDtls/TxDtls/RltdPties`): for money out the creditor
(`Cdtr/Nm`, `CdtrAcct/Id/IBAN`), for money in the debtor (`Dbtr/Nm`, `DbtrAcct/Id/IBAN`).

**Merchant text.** When no party name is given and `AddtlNtryInf` holds a `>`, the counterparty name is the text before
the first `>`, trimmed. Card payments (ASN, SNS) carry no party block and write `Shop name >CITY …` there.

**Description.** The remittance lines (`RmtInf/Ustrd`) joined with one space; when there are none, `AddtlNtryInf`.

**Id.** The first reference provided, in this order:

1. `Ntry/AcctSvcrRef`
2. `TxDtls/Refs/AcctSvcrRef`
3. `TxDtls/Refs/EndToEndId`
4. `Ntry/NtryRef`
5. `TxDtls/Refs/TxId`

`NOTPROVIDED` is the ISO placeholder for "no end-to-end reference" and does not identify an entry. When no reference is
provided, the id is built from the entry's content (see the exceptions for how each reader does that). The stored row id
is derived from the account's IBAN and this reference (`uuidv5("tx:<iban>:<ref>")` on both file routes), so a dropped
file and the same file imported on a device give identical rows.

**Rounding.** None is needed for an amount with at most two decimals, and all three readers agree on those.

## Kept exceptions

An imported row's id decides whether a later import recognises it. Rows already stored got their ids from the readers
as they are, so a difference that would change the id a reader gives an entry it could read before is kept, not
aligned. The shared fixtures state exceptions 1 to 3 entry by entry (`keptException`).

1. **Reference order, connector.** The connector reads `Ntry/AcctSvcrRef`, `Ntry/NtryRef`, then the transaction
   details' `AcctSvcrRef`, `EndToEndId`, `TxId`. An entry with both `NtryRef` and an `EndToEndId` (an ASN transfer) gets
   the `NtryRef` through the connector and the `EndToEndId` through a file. Moving either side would re-import every
   such row already stored by it.
2. **`NOTPROVIDED`, file readers.** The file readers accept `NOTPROVIDED` as a reference; every entry whose only
   reference is that placeholder gets the same id within one account, and a later one is taken for the first. The
   connector refuses it and builds an id from the content. Changing the file readers would give the one row already
   stored under that reference a new id.
3. **Content-built id.** With no reference the file readers use
   `<date>:<cents, unsigned>:<counterparty name>:<first 40 characters of the description>`. The connector uses
   `syn-` and a hash of the account, date, signed amount, currency, description and how often that same content
   occurred before in the statement, so identical rows on one day stay apart.
4. **A third decimal.** The connector refuses an amount with more than two decimals. The file readers round it: web
   rounds the binary number half up (`1.005` reads as 100 cents), watch rounds the decimal half to even (`0.125` reads
   as 12). The cents are part of the content-built id, so neither is changed; a euro amount has at most two
   decimals.
5. **Counterparty details, file readers.** The file readers read the first transaction detail only, the named side only,
   and the party name only directly under `Cdtr`/`Dbtr`. The connector also reads the other side when the named one is
   empty, the `Pty/Nm` wrapper of camt.053.001.08, and gives no counterparty to a batched entry (several transaction
   details). The file readers' counterparty name is part of their content-built id, so they keep their rule;
   the IBAN is not, but it stays with the name so that both always come from the same party.
6. **Description, connector.** The connector joins the remittance lines of every transaction detail and falls back to
   `TxDtls/AddtlTxInf` after `AddtlNtryInf`; the file readers read the first transaction detail only. The description
   is part of both content-built ids.
7. **Dates and refusals.** The connector also reads `DtTm` timestamps and refuses an entry with no date, no amount or
   no `CdtDbtInd`, and a statement whose opening balance plus its entries is not its closing balance. The file readers
   skip an entry without an amount, take any indicator other than `DBIT` as money in, and keep an entry with no date
   (empty date).
