import { legacyHundredths, toMinor } from '@/domain/currency';

// CAMT.053 (ISO 20022) parser; runs in the browser via DOMParser: bank files never leave the device, import works offline

export interface CamtEntry {
  /** signed minor units of `currency`; DBIT = negative */
  amountCents: number;
  currency: string;
  /** yyyy-mm-dd booking date */
  date: string;
  counterpartyName?: string;
  counterpartyIban?: string;
  description: string;
  /** bank-side reference for idempotent import (AcctSvcrRef / EndToEndId) */
  ref: string;
}

export interface CamtStatement {
  iban: string;
  currency: string;
  closingBalanceCents: number | null;
  /** date the closing balance was true (yyyy-mm-dd) — decides whether it may overwrite a newer manual balance */
  balanceAsOf?: string | null;
  entries: CamtEntry[];
}

const text = (parent: Element | null, ...path: string[]): string | undefined => {
  let el: Element | null = parent;
  for (const name of path) {
    if (!el) return undefined;
    el = Array.from(el.children).find((c) => c.localName === name) ?? null;
  }
  return el?.textContent?.trim() || undefined;
};

const children = (parent: Element, name: string): Element[] =>
  Array.from(parent.children).filter((c) => c.localName === name);

/** an `Amt` in minor units of the currency it states, else of the statement's */
function amountOf(amt: Element | undefined, statementCurrency: string): { minor: number; currency: string } | null {
  const value = amt?.textContent?.trim();
  const currency = amt?.getAttribute('Ccy') ?? statementCurrency;
  const minor = value ? toMinor(value, currency) : null;
  return minor === null ? null : { minor, currency };
}

function parseClosingBalance(stmt: Element, statementCurrency: string): { cents: number; date: string | null } | null {
  let closing: { cents: number; date: string | null } | null = null;
  for (const bal of children(stmt, 'Bal')) {
    if (text(bal, 'Tp', 'CdOrPrtry', 'Cd') !== 'CLBD') continue;
    const amount = amountOf(children(bal, 'Amt')[0], statementCurrency);
    if (amount === null) continue;
    closing = {
      cents: text(bal, 'CdtDbtInd') === 'DBIT' ? -amount.minor : amount.minor,
      date: text(bal, 'Dt', 'Dt') ?? text(bal, 'Dt', 'DtTm')?.slice(0, 10) ?? null,
    };
  }
  return closing;
}

function parseEntry(ntry: Element, statementCurrency: string): CamtEntry | null {
  const amount = amountOf(children(ntry, 'Amt')[0], statementCurrency);
  if (amount === null) return null;
  const debit = text(ntry, 'CdtDbtInd') === 'DBIT';
  const date = text(ntry, 'BookgDt', 'Dt') ?? text(ntry, 'ValDt', 'Dt') ?? '';

  const txDtls = children(ntry, 'NtryDtls').flatMap((d) => children(d, 'TxDtls'))[0] ?? null;
  const relatedParty = debit ? 'Cdtr' : 'Dbtr';
  let counterpartyName = text(txDtls, 'RltdPties', relatedParty, 'Nm');
  const counterpartyIban = text(txDtls, `RltdPties`, `${relatedParty}Acct`, 'Id', 'IBAN');

  const remittance = txDtls
    ? children(txDtls, 'RmtInf')
        .flatMap((r) => children(r, 'Ustrd'))
        .map((u) => u.textContent?.trim() ?? '')
        .filter(Boolean)
        .join(' ')
    : '';
  const addtlInfo = text(ntry, 'AddtlNtryInf') ?? '';
  const description = (remittance || addtlInfo).trim();

  // POS/card entries (ASN, SNS…) carry no party block — the merchant
  // sits in AddtlNtryInf before the '>' column ("Albert Heijn 1842 >CITY …")
  if (!counterpartyName && addtlInfo.includes('>')) {
    counterpartyName = addtlInfo.split('>')[0].trim() || undefined;
  }

  // ING exports carry AcctSvcrRef/EndToEndId (order preserved so ids of
  // past imports never change); ASN only numbers entries via NtryRef/TxId. The built one keeps the amount in
  // hundredths of the major unit, the scale every earlier import used, whatever the currency
  const ref =
    text(ntry, 'AcctSvcrRef') ??
    text(txDtls, 'Refs', 'AcctSvcrRef') ??
    text(txDtls, 'Refs', 'EndToEndId') ??
    text(ntry, 'NtryRef') ??
    text(txDtls, 'Refs', 'TxId') ??
    `${date}:${legacyHundredths(amount.minor, amount.currency)}:${counterpartyName ?? ''}:${description.slice(0, 40)}`;

  return {
    amountCents: debit ? -amount.minor : amount.minor,
    currency: amount.currency,
    date,
    counterpartyName,
    counterpartyIban,
    description,
    ref,
  };
}

export function parseCamt053(xml: string): CamtStatement[] {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('Invalid XML');
  const root = doc.documentElement;
  if (root.localName !== 'Document') throw new Error('Not a CAMT.053 document');
  const bkToCstmr = children(root, 'BkToCstmrStmt')[0];
  if (!bkToCstmr) throw new Error('Not a CAMT.053 document');

  return children(bkToCstmr, 'Stmt').map((stmt) => {
    const iban = text(stmt, 'Acct', 'Id', 'IBAN') ?? '';
    const currency = text(stmt, 'Acct', 'Ccy') ?? 'EUR';
    const entries = children(stmt, 'Ntry')
      .map((ntry) => parseEntry(ntry, currency))
      .filter((entry): entry is CamtEntry => entry !== null);
    const closing = parseClosingBalance(stmt, currency);
    return { iban, currency, closingBalanceCents: closing?.cents ?? null, balanceAsOf: closing?.date ?? null, entries };
  });
}
