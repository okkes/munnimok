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
  /** the entry's reference for idempotent import: the bank's own (AcctSvcrRef / EndToEndId …), else one built from content */
  ref: string;
  // only this reader says these two; the CSV readers that share the shape build every reference themselves
  /** `ref` was built from the entry's content because the bank gave none */
  refDerived?: boolean;
  /** every reference the bank gave the entry, the `NOTPROVIDED` placeholder left out: another route may carry any of them */
  bankRefs?: string[];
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

/** the ISO placeholder for "no end-to-end reference": it names no entry */
const isPlaceholder = (ref: string): boolean => ref.toUpperCase() === 'NOTPROVIDED';

type ReadEntry = Omit<CamtEntry, 'ref' | 'refDerived' | 'bankRefs'> & { bankRefs: string[]; builtRef: string };

function parseEntry(ntry: Element, statementCurrency: string): ReadEntry | null {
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
  // past imports never change); ASN only numbers entries via NtryRef/TxId
  const stated = [
    text(ntry, 'AcctSvcrRef'),
    text(txDtls, 'Refs', 'AcctSvcrRef'),
    text(txDtls, 'Refs', 'EndToEndId'),
    text(ntry, 'NtryRef'),
    text(txDtls, 'Refs', 'TxId'),
  ].filter((ref): ref is string => ref !== undefined);
  const bankRefs = [...new Set(stated.filter((ref) => !isPlaceholder(ref)))];

  return {
    amountCents: debit ? -amount.minor : amount.minor,
    currency: amount.currency,
    date,
    counterpartyName,
    counterpartyIban,
    description,
    bankRefs,
    // the amount stays in hundredths of the major unit, the scale every earlier import built with, whatever the currency
    builtRef: `${date}:${legacyHundredths(amount.minor, amount.currency)}:${counterpartyName ?? ''}:${description.slice(0, 40)}`,
  };
}

/** the bank's first reference, else the built one; identical built ones are numbered in the file's order and the first
 *  keeps the bare reference every earlier import gave it */
function withReferences(read: ReadEntry[]): CamtEntry[] {
  const seen = new Map<string, number>();
  return read.map(({ builtRef, ...entry }) => {
    if (entry.bankRefs.length > 0) return { ...entry, ref: entry.bankRefs[0], refDerived: false };
    const occurrence = seen.get(builtRef) ?? 0;
    seen.set(builtRef, occurrence + 1);
    return { ...entry, ref: occurrence === 0 ? builtRef : `${builtRef}#${occurrence + 1}`, refDerived: true };
  });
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
    const entries = withReferences(
      children(stmt, 'Ntry')
        .map((ntry) => parseEntry(ntry, currency))
        .filter((entry): entry is ReadEntry => entry !== null),
    );
    const closing = parseClosingBalance(stmt, currency);
    return { iban, currency, closingBalanceCents: closing?.cents ?? null, balanceAsOf: closing?.date ?? null, entries };
  });
}
