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
(`Camt053ParserTests`, `CamtSharedFixtureTests` in `ImportWatchTests.cs`, `lib/camt053/parse.test.ts`), and the
rule of [One payment, two routes](#one-payment-two-routes) is tested on them in `importCamt.test.ts` and
`WatchFolderServiceTests`.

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

`NOTPROVIDED` is the ISO placeholder for "no end-to-end reference" and does not identify an entry: all three readers
treat it as not provided. When no reference is provided, the id is **built** from the entry's content (exception 2 says
how each reader builds it) and marked as built (`refDerived` / `RefIsDerived` in the file readers, `IdIsDerived` in
the connector). Identical built ids within one statement are **numbered** in the file's order: the first keeps the bare
id, so a row an earlier import stored under it is still recognised; in the file readers the second gets `#2`, the third
`#3`, and so on. The file readers also hand on every reference the bank gave the entry (`bankRefs` / `BankRefs`, the
placeholder left out), which the rule below compares.

The stored row id is derived from the account's IBAN and this reference (`uuidv5("tx:<iban>:<ref>")` on both file
routes), so a dropped file and the same file imported on a device give identical rows.

**Rounding.** None is needed for an amount with at most two decimals, and all three readers agree on those.

## One payment, two routes

A person can hold the same account through a bank connection and through statement files. Before a file's entry
becomes a new row, both file routes (`lib/camt053/sameEntry.ts` on a device, its twin `ImportWatch/SameEntry.cs` for
the watch folder) look for a row the account already holds under another id:

1. Only rows of the same account count, booked (not pending), brought by an import or a fetch (a row typed by hand
   or a balance correction never counts), on the same booking date, with the same signed amount and currency. Rows the
   statement's own entries map to are theirs and are left out.
2. When one of the entry's bank references is the row's reference, it is the same payment.
3. When both carry a bank reference and they differ, it is another payment. A reference some reader built (the
   connector's `syn-…` and `ing-d-…`, the file readers' built ones, the old `NOTPROVIDED`) is not a bank reference.
4. Otherwise the name decides: the row's merchant and the entry's counterparty name (else the first 40 characters of
   its description), compared without case and outer spaces. A row whose id a file reader built (the placeholder's
   included) must also carry the entry's description: that reader wrote it from the same entry.
5. Each row is taken once, in the file's order. Two identical entries take two identical rows; when the account holds
   fewer, the rest become rows of their own. When nothing decides, both rows stay: a visible duplicate a person can
   merge is better than a lost payment.

A row found this way is the entry: no new row is written, the row keeps its id and everything attached to it
(category, receipt, links), and only fields it left empty are filled from the file (the counterparty account, the
description). Nothing a person changed is written over.

The other way round, the connector's ingest follows a built id (`IdIsDerived`) to a row the account already holds on
the same date, with the same amount, currency and merchant (`DerivedRowReconciler`), whichever route brought that
row; identical rows are taken once each. An entry the bank gave a reference to is recognised by its id alone, so the
connector does not recognise a file's row for the entries of exception 1.

Where the two routes meet in one account: a file dropped in the watch folder lands in the IBAN's account whoever
feeds it; a file imported on a device lands in the bank's account only for the history before the bank's first row
(the "older history" choice), else beside it, and a fetch reaches back into that history only when its window does.

**Imports made before this rule.** Stored rows are not rewritten. Two identical entries without a reference, and every
entry whose only reference was the placeholder, were stored as one row per account; the others were taken for that
one and are not in the account. They come back only by importing (or dropping) the same file again: the rows already
there are recognised, the placeholder's one by its content, and exactly the entries that were collapsed are added.

## The closing balance

A statement states its closing balance (`Bal` of type `CLBD`) with the day it stands for. The watch folder writes it to
the account only when that day is not before the day of the balance the account already has: an older statement
dropped after a newer one adds its payments and leaves the balance alone. A statement that names no day brings no
balance to an account that has one.

## Kept exceptions

An imported row's id decides whether a later import recognises it. Rows already stored got their ids from the readers
as they are, so a difference that would change the id a reader gives an entry it could read before is kept, not
aligned. The shared fixtures state exceptions 1 and 2 entry by entry (`keptException`).

1. **Reference order, connector.** The connector reads `Ntry/AcctSvcrRef`, `Ntry/NtryRef`, then the transaction
   details' `AcctSvcrRef`, `EndToEndId`, `TxId`. An entry with both `NtryRef` and an `EndToEndId` (an ASN transfer) gets
   the `NtryRef` through the connector and the `EndToEndId` through a file. Moving either side would re-import every
   such row already stored by it. A file read after the connector still finds the connector's row, because the file
   readers hand on every reference (see [One payment, two routes](#one-payment-two-routes)); the connector reading after
   a file does not.
2. **Content-built id.** With no reference the file readers use
   `<date>:<hundredths, unsigned>:<counterparty name>:<first 40 characters of the description>` and `#2`, `#3` … for
   the repeats. The connector uses `syn-` and a hash of the account, date, signed amount, currency, description and how
   often that same content occurred before in the statement. Both are stored as row ids, so neither changes; a payment
   read by both routes is recognised by the rule above, not by its id. The connector's account id in that hash carries
   the session, which is why its built id is marked and followed.
3. **A third decimal.** The connector refuses an amount with more decimals than its currency has. Both file readers
   round the decimal text half away from zero (`1.005` EUR reads as 101 cents, `0.125` as 13). The amount is part of
   the content-built id; a euro amount has at most two decimals, so no stored id depends on the rounding and nothing
   is changed. The connector keeps refusing: a third decimal there means the export was misread.
4. **Counterparty details, file readers.** The file readers read the first transaction detail only, the named side only,
   and the party name only directly under `Cdtr`/`Dbtr`. The connector also reads the other side when the named one is
   empty, the `Pty/Nm` wrapper of camt.053.001.08, and gives no counterparty to a batched entry (several transaction
   details). The file readers' counterparty name is part of their content-built id, so they keep their rule;
   the IBAN is not, but it stays with the name so that both always come from the same party.
5. **Description, connector.** The connector joins the remittance lines of every transaction detail and falls back to
   `TxDtls/AddtlTxInf` after `AddtlNtryInf`; the file readers read the first transaction detail only. The description
   is part of both content-built ids.
6. **Dates and refusals.** The connector also reads `DtTm` timestamps and refuses an entry with no date, no amount or
   no `CdtDbtInd`, and a statement whose opening balance plus its entries is not its closing balance. The file readers
   skip an entry without an amount, take any indicator other than `DBIT` as money in, and keep an entry with no date
   (empty date). The date is part of the file readers' built id, and refusing would drop rows people import today.
