import type { AccountRow, RecurringRow, SpaceRow, TxView } from '@/db/types';
import type { Cat, Catalog } from './catalog';
import { fromMinor } from './currency';
import { periodHistory } from './periods';
import { cleanBankText } from '@/lib/text';
import { currencyIndex, givenCents, netCentsOf, netCreditCents } from './reimbursement';

// munni reads your banks, so it must let you leave; splits expand to one row per part so spreadsheet pivots work

export interface ExportContext {
  accounts: readonly AccountRow[];
  catalog: Catalog;
  catName: (cat: Cat) => string;
  typeName: (txType: TxView['txType']) => string;
  recurrings?: readonly RecurringRow[];
  events?: readonly { id: string; name: string }[];
  /** the space being exported: a bank row is stored in its feed, which is another space */
  spaceId: string;
  /** set when exporting several spaces into one file — becomes a leading column */
  spaceName?: string;
}

// ids come last: names can repeat or change, and the readable columns keep their place
export const CSV_COLUMNS = [
  'date', 'time', 'account', 'merchant', 'description', 'amount', 'currency', 'net_amount',
  'category', 'main_category', 'type', 'status', 'split', 'notes', 'counterparty_iban',
  'recurring', 'event',
  'tx_id', 'account_id', 'category_id', 'space_id',
] as const;

export interface ExportWindow {
  from: string;
  to: string;
}

export type ExportRange = 'period' | 'year' | 'all' | 'custom';

/** the dates one space's export covers (null = everything): "this period" is the space's own period */
export function exportWindow(
  range: ExportRange,
  space: Partial<Pick<SpaceRow, 'periodType' | 'periodDay'>>,
  today: string,
  custom: ExportWindow,
): ExportWindow | null {
  if (range === 'all') return null;
  if (range === 'year') return { from: `${today.slice(0, 4)}-01-01`, to: today };
  if (range === 'custom') return custom;
  const period = periodHistory(space.periodType ?? 'month', space.periodDay ?? 1, 1)[0];
  return { from: period.start, to: period.end };
}

const statusOf = (tx: TxView): string => {
  if (tx.pending === 1) return 'pending';
  return tx.needsReview === 1 ? 'unreviewed' : 'reviewed';
};

type BaseRow = (
  split: string,
  catOf: Cat,
  mainOf: Cat,
  amount: number,
  typeOf?: TxView['txType'],
  eventOf?: string,
) => string[];

/** #211: a row's own category spread exports one row per entry, marked `cat` (it is not a part) */
function pushCatRows(rows: string[][], tx: TxView, catalog: Catalog, base: BaseRow): void {
  for (const entry of tx.cats ?? []) {
    const entryCat = catalog.byId(entry.catId);
    const entryMain = entryCat.parentId ? catalog.byId(entryCat.parentId) : entryCat;
    rows.push(base('cat', entryCat, entryMain, Math.sign(tx.amountCents) * Math.abs(entry.amountCents)));
  }
}

/** parts carry the parent's sign and their OWN type/event; a part spread across categories exports one row per entry */
function pushPartRows(rows: string[][], tx: TxView, catalog: Catalog, base: BaseRow): void {
  for (const part of tx.splits ?? []) {
    const entries = part.cats?.length ? part.cats : [{ catId: part.catId, amountCents: part.amountCents }];
    for (const entry of entries) {
      const partCat = catalog.byId(entry.catId);
      const partMain = partCat.parentId ? catalog.byId(partCat.parentId) : partCat;
      rows.push(
        base(
          part.label ? `part:${part.label}` : 'part',
          partCat,
          partMain,
          Math.sign(tx.amountCents) * Math.abs(entry.amountCents),
          part.txType ?? tx.txType,
          part.eventId ?? tx.eventId,
        ),
      );
    }
  }
}

export function toCsvRows(txs: readonly TxView[], ctx: ExportContext): string[][] {
  const accountById = new Map(ctx.accounts.map((a) => [a.id, a]));
  const recurringById = new Map((ctx.recurrings ?? []).map((r) => [r.id, r.name]));
  const eventById = new Map((ctx.events ?? []).map((e) => [e.id, e.name]));
  const spaceColumn = ctx.spaceName === undefined ? [] : ['space'];
  const header = [...spaceColumn, ...CSV_COLUMNS];
  const rows: string[][] = [header];

  const currencyOf = currencyIndex(txs);
  const sorted = [...txs].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? ''));
  for (const tx of sorted) {
    const cat = ctx.catalog.byId(tx.catId);
    const main = cat.parentId ? ctx.catalog.byId(cat.parentId) : cat;
    const net = tx.amountCents > 0 ? netCreditCents(tx, givenCents(txs, tx.id)) : netCentsOf(tx, currencyOf);
    const base = (split: string, catOf: Cat, mainOf: Cat, amount: number, typeOf = tx.txType, eventOf = tx.eventId): string[] => [
      ...(ctx.spaceName === undefined ? [] : [ctx.spaceName]),
      tx.date,
      tx.time ?? '',
      accountById.get(tx.accountId)?.name ?? '',
      cleanBankText(tx.merchant),
      cleanBankText(tx.description),
      fromMinor(amount, tx.currency),
      tx.currency,
      fromMinor(net, tx.currency),
      ctx.catName(catOf),
      ctx.catName(mainOf),
      ctx.typeName(typeOf),
      statusOf(tx),
      split,
      tx.notes ?? '',
      tx.counterIban ?? '',
      tx.recurringId ? (recurringById.get(tx.recurringId) ?? '') : '',
      eventOf ? (eventById.get(eventOf) ?? '') : '',
      tx.id,
      tx.accountId,
      catOf.id,
      ctx.spaceId,
    ];
    rows.push(base('', cat, main, tx.amountCents));
    pushCatRows(rows, tx, ctx.catalog, base);
    pushPartRows(rows, tx, ctx.catalog, base);
  }
  return rows;
}

/** a spreadsheet runs a cell that starts like this as a formula, and a payer chooses the text of a payment; an amount the app wrote stays a number */
const asText = (field: string): string =>
  /^[=+\-@\t\r]/.test(field) && !/^-?\d+(\.\d+)?$/.test(field) ? `'${field}` : field;

/** RFC 4180 quoting; BOM so Excel reads UTF-8 (€, ş, ğ) correctly */
export function serializeCsv(rows: readonly string[][], delimiter: ',' | ';'): string {
  const quote = (cell: string): string => {
    const field = asText(cell);
    return /[",;\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
  };
  return `﻿${rows.map((row) => row.map(quote).join(delimiter)).join('\r\n')}\r\n`;
}

/** NL/TR Excel expects semicolons; EN expects commas */
export const delimiterForLang = (lang: string): ',' | ';' => (lang === 'en' ? ',' : ';');
