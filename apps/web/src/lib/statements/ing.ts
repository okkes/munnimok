import { legacyHundredths } from '@/domain/currency';
import type { CamtEntry, CamtStatement } from '@/lib/camt053/parse';
import { statementMinor } from './amount';
import { normalizeDate, parseCsv } from './csv';

// ING offers no CAMT.053 to consumers: every shape ships in NL and EN, semicolon-separated (older current exports: comma);
// the EN credit-card file has DOT decimals. No file carries a bank id: the dedupe ref is synthesized (stable per-day
// ordinal, oldest-first) so overlapping exports re-import as skips. Balance-only files are zero-entry statements

export interface ParsedStatement extends CamtStatement {
  /** checking | savings | credit — drives the created account's type */
  accountType?: 'checking' | 'savings' | 'credit';
  accountName?: string;
}

/** NL: Af/Bij · EN: Debit/Credit */
const sign = (marker: string): 1 | -1 => {
  const m = marker.trim().toLowerCase();
  return m === 'bij' || m === 'credit' ? 1 : -1;
};

function tinyHash(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) >>> 0; // NOSONAR(S3776) djb2
  return h.toString(36);
}

interface RawEntry {
  date: string;
  amountCents: number;
  counterpartyName?: string;
  counterpartyIban?: string;
  description: string;
}

/** the files whose amount column names the euro */
const EURO = 'EUR';

function toEntries(raws: RawEntry[], currency: string): CamtEntry[] {
  const sorted = [...raws].sort((a, b) => a.date.localeCompare(b.date));
  const ordinals = new Map<string, number>();
  return sorted.map((raw) => {
    const content = `${raw.counterpartyName ?? ''}|${raw.description}`;
    // hundredths of the major unit whatever the currency, the scale every earlier import used: the refs stay the same
    const key = `${raw.date}:${legacyHundredths(raw.amountCents, currency)}:${tinyHash(content)}`;
    const ordinal = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, ordinal);
    return {
      amountCents: raw.amountCents,
      currency,
      date: raw.date,
      counterpartyName: raw.counterpartyName,
      counterpartyIban: raw.counterpartyIban,
      description: raw.description,
      ref: `ing:${key}:${ordinal}`,
    };
  });
}

const headerIndex = (header: string[], names: readonly string[]): number =>
  header.findIndex((h) => names.includes(h.trim()));

/** ING files are semicolon today, comma in older current-account exports */
function sniffRows(content: string): string[][] {
  const nl = content.indexOf('\n');
  const firstLine = content.slice(0, nl === -1 ? content.length : nl);
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  return parseCsv(content, delimiter);
}

function newestBalance(rows: string[][], dateCol: number, balanceCol: number, currency: string): { date: string; cents: number } | null {
  let closing: { date: string; cents: number } | null = null;
  for (const row of rows.slice(1)) {
    const date = normalizeDate(row[dateCol] ?? '');
    const cents = statementMinor(row[balanceCol] ?? '', currency);
    if (date && cents !== null && (!closing || date > closing.date)) closing = { date, cents };
  }
  return closing;
}

export function parseIngCurrentCsv(content: string): ParsedStatement[] {
  const rows = sniffRows(content);
  const header = rows[0];
  const col = {
    date: headerIndex(header, ['Datum', 'Date']),
    name: headerIndex(header, ['Naam / Omschrijving', 'Name / Description']),
    account: headerIndex(header, ['Rekening', 'Account']),
    counter: headerIndex(header, ['Tegenrekening', 'Counterparty']),
    afBij: headerIndex(header, ['Af Bij', 'Debit/credit']),
    amount: headerIndex(header, ['Bedrag (EUR)', 'Amount (EUR)']),
    kind: headerIndex(header, ['Mutatiesoort', 'Transaction type']),
    memo: headerIndex(header, ['Mededelingen', 'Notifications']),
    // newer ING exports include the running balance; older ones don't
    balance: headerIndex(header, ['Saldo na mutatie', 'Resulting balance']),
  };
  const iban = rows[1]?.[col.account]?.trim() ?? '';
  const raws: RawEntry[] = [];
  let closing: { date: string; cents: number } | null = null;
  for (const row of rows.slice(1)) {
    const date = normalizeDate(row[col.date] ?? '');
    const cents = statementMinor(row[col.amount] ?? '', EURO);
    if (!date || cents === null) continue;
    if (col.balance >= 0) {
      const balanceCents = statementMinor(row[col.balance] ?? '', EURO);
      // exports are newest-first: the first row of the newest day is the latest state
      if (balanceCents !== null && (!closing || date > closing.date)) closing = { date, cents: balanceCents };
    }
    raws.push({
      date,
      amountCents: sign(row[col.afBij] ?? '') * cents,
      counterpartyName: row[col.name]?.trim() || undefined,
      counterpartyIban: row[col.counter]?.trim() || undefined,
      description: [row[col.kind]?.trim(), row[col.memo]?.trim()].filter(Boolean).join(' · '),
    });
  }
  return [
    {
      iban,
      currency: EURO,
      closingBalanceCents: closing?.cents ?? null,
      balanceAsOf: closing?.date ?? null,
      entries: toEntries(raws, EURO),
      accountType: 'checking',
    },
  ];
}

export function parseIngSavingsCsv(content: string): ParsedStatement[] {
  const rows = sniffRows(content);
  const header = rows[0];
  const col = {
    date: headerIndex(header, ['Datum', 'Date']),
    description: headerIndex(header, ['Omschrijving', 'Description']),
    account: headerIndex(header, ['Rekening', 'Account']),
    accountName: headerIndex(header, ['Rekening naam', 'Account name']),
    counter: headerIndex(header, ['Tegenrekening', 'Counterparty']),
    afBij: headerIndex(header, ['Af Bij', 'Debit/credit']),
    amount: headerIndex(header, ['Bedrag', 'Amount']),
    currency: headerIndex(header, ['Valuta', 'Currency']),
    memo: headerIndex(header, ['Mededelingen', 'Notifications']),
    balance: headerIndex(header, ['Saldo na mutatie', 'Resulting balance']),
  };
  const accountRef = rows[1]?.[col.account]?.trim() ?? '';
  const accountName = rows[1]?.[col.accountName]?.trim() || undefined;
  const currency = rows[1]?.[col.currency]?.trim() || EURO;
  const raws: RawEntry[] = [];
  let closing: { date: string; cents: number } | null = null;
  for (const row of rows.slice(1)) {
    const date = normalizeDate(row[col.date] ?? '');
    const cents = statementMinor(row[col.amount] ?? '', currency);
    if (!date || cents === null) continue;
    const balanceCents = statementMinor(row[col.balance] ?? '', currency);
    if (balanceCents !== null && (!closing || date > closing.date)) closing = { date, cents: balanceCents };
    raws.push({
      date,
      amountCents: sign(row[col.afBij] ?? '') * cents,
      counterpartyIban: row[col.counter]?.trim() || undefined,
      description: [row[col.description]?.trim(), row[col.memo]?.trim()].filter(Boolean).join(' · '),
      counterpartyName: row[col.description]?.trim() || undefined,
    });
  }
  return [
    {
      iban: accountRef, // not an IBAN, but the stable account reference
      currency,
      closingBalanceCents: closing?.cents ?? null,
      balanceAsOf: closing?.date ?? null,
      entries: toEntries(raws, currency),
      accountType: 'savings',
      accountName,
    },
  ];
}

export function parseIngCreditcardCsv(content: string, fileName?: string): ParsedStatement[] {
  const rows = sniffRows(content);
  const header = rows[0];
  const col = {
    date: headerIndex(header, ['Datum', 'Date']),
    name: headerIndex(header, ['Naam / Omschrijving', 'Name / Description']),
    kind: headerIndex(header, ['Mutatiesoort', 'Transaction type']),
    afBij: headerIndex(header, ['Af Bij', 'Debit/credit']),
    amount: headerIndex(header, ['Bedrag (EUR)', 'Amount (EUR)']),
    memo: headerIndex(header, ['Mededelingen', 'Notifications']),
    card: headerIndex(header, ['Kaartnummer', 'Card number']),
  };
  // card number appears on charges only; fall back to the export's file name
  const card =
    rows.slice(1).find((row) => row[col.card]?.trim())?.[col.card]?.trim() ??
    /creditcard_(\d+)/i.exec(fileName ?? '')?.[1] ??
    'ING-CREDITCARD';
  const raws: RawEntry[] = [];
  for (const row of rows.slice(1)) {
    const date = normalizeDate(row[col.date] ?? '');
    const cents = statementMinor(row[col.amount] ?? '', EURO);
    if (!date || cents === null) continue;
    raws.push({
      date,
      amountCents: sign(row[col.afBij] ?? '') * cents,
      counterpartyName: row[col.name]?.trim() || undefined,
      description: [row[col.kind]?.trim(), row[col.memo]?.trim()].filter(Boolean).join(' · '),
    });
  }
  return [
    {
      iban: card.replaceAll(/[^0-9A-Za-z]/g, ''),
      currency: EURO,
      closingBalanceCents: null,
      entries: toEntries(raws, EURO),
      accountType: 'credit',
      accountName: 'ING Creditcard',
    },
  ];
}

export function parseIngBalanceCsv(content: string): ParsedStatement[] {
  const rows = sniffRows(content);
  const header = rows[0];
  const col = {
    date: headerIndex(header, ['Datum', 'Date']),
    account: headerIndex(header, ['Rekening', 'Account']),
    accountName: headerIndex(header, ['Rekening naam', 'Account name']),
    currency: headerIndex(header, ['Valuta', 'Currency']),
    balance: headerIndex(header, ['Boeksaldo', 'Book balance']),
  };
  const accountRef = rows[1]?.[col.account]?.trim() ?? '';
  const accountName = col.accountName >= 0 ? rows[1]?.[col.accountName]?.trim() || undefined : undefined;
  const currency = (col.currency >= 0 && rows[1]?.[col.currency]?.trim()) || EURO;
  const closing = newestBalance(rows, col.date, col.balance, currency);
  return [
    {
      iban: accountRef,
      currency,
      closingBalanceCents: closing?.cents ?? null,
      balanceAsOf: closing?.date ?? null,
      entries: [],
      // the savings balance file carries the account name; the current
      // account's does not — its ref is a real IBAN
      accountType: col.accountName >= 0 ? 'savings' : 'checking',
      accountName,
    },
  ];
}
