import type { TxType, TxView } from '@/db/types';
import { cleanBankText } from '@/lib/text';
import { majorValue } from './currency';
import { txSliceViews } from './txSlices';

export interface TxFilter {
  /** matches merchant and bank description, case/whitespace-insensitive */
  query?: string;
  /** empty/undefined set = all accounts */
  accountIds?: ReadonlySet<string>;
  onlyNeedsReview?: boolean;
  /** only rows still sitting on the hidden Uncategorized builtin */
  onlyUncategorized?: boolean;
  /** category ids to match — a main category passes itself plus its subs */
  catIds?: ReadonlySet<string>;
  txTypes?: ReadonlySet<TxType>;
  /** inclusive yyyy-mm-dd bounds (overview drill-down scopes to a period) */
  from?: string;
  to?: string;
  /** bounds on the amount's SIZE in cents: "between €10 and €50" finds a purchase and a refund alike */
  minCents?: number;
  maxCents?: number;
  /** the currency the bounds were typed in; none = one with two decimals */
  boundsCurrency?: string;
}

/** part labels are searched too; a numeric query also hits the amount by digit substring ('10' finds 10,99 and 210,15) */
function matchesQuery(tx: TxView, q: string, amountQ: string | null, signQ: -1 | 0 | 1): boolean {
  const labels = (tx.splits ?? []).map((s) => s.label ?? '').join(' ');
  const haystack = `${tx.titleOverride ?? ''} ${cleanBankText(tx.merchant)} ${cleanBankText(tx.description)} ${labels}`.toLowerCase();
  if (haystack.includes(q)) return true;
  if (!amountQ || !String(Math.abs(tx.amountCents)).includes(amountQ)) return false;
  // #267: a leading +/- constrains the money's direction
  return signQ === 0 || Math.sign(tx.amountCents) === signQ;
}

/** a row answers a category/type filter through its parts: the phone bill with a loan part shows under Debt payment too */
const anySlice = (tx: TxView, hit: (view: ReturnType<typeof txSliceViews>[number]) => boolean): boolean =>
  txSliceViews(tx).some(hit);

/** transfers carry no category by design: never uncategorized; an unfinished PART keeps its split findable (#126) */
const isUncategorized = (tx: TxView): boolean =>
  anySlice(tx, (v) => (v.catId === 'uncategorized' || v.catId == null) && v.effType !== 'transfer');

/** a leading +/- constrains the direction (0 = both) */
function querySign(q: string | undefined): -1 | 0 | 1 {
  if (q?.startsWith('+')) return 1;
  if (q?.startsWith('-')) return -1;
  return 0;
}

const withinBounds = (tx: TxView, filter: TxFilter): boolean => {
  if (filter.from && tx.date < filter.from) return false;
  if (filter.to && tx.date > filter.to) return false;
  // a bound is a number as typed: a row is held against it by the number it shows, whatever its currency's decimals
  const size = majorValue(Math.abs(tx.amountCents), tx.currency);
  if (filter.minCents !== undefined && size < majorValue(filter.minCents, filter.boundsCurrency)) return false;
  return filter.maxCents === undefined || size <= majorValue(filter.maxCents, filter.boundsCurrency);
};

export function filterTxs<T extends TxView>(txs: T[], filter: TxFilter): T[] {
  const q = filter.query?.trim().toLowerCase();
  const signQ = querySign(q);
  const digits = q?.replaceAll(/[\s.,€+-]/g, '') ?? '';
  const amountQ = /^\d+$/.test(digits) ? digits : null;
  return txs.filter((tx) => {
    if (filter.accountIds?.size && !filter.accountIds.has(tx.accountId)) return false;
    if (filter.onlyNeedsReview && tx.needsReview !== 1) return false;
    if (filter.onlyUncategorized && !isUncategorized(tx)) return false;
    if (filter.catIds?.size && !anySlice(tx, (v) => filter.catIds!.has(v.catId ?? ''))) return false;
    if (filter.txTypes?.size && !anySlice(tx, (v) => filter.txTypes!.has(v.effType))) return false;
    if (!withinBounds(tx, filter)) return false;
    return !q || matchesQuery(tx, q, amountQ, signQ);
  });
}

export const hasActiveFilter = (f: TxFilter): boolean =>
  Boolean(
    f.query?.trim() ||
      f.accountIds?.size ||
      f.onlyNeedsReview ||
      f.catIds?.size ||
      f.txTypes?.size ||
      f.from ||
      f.to ||
      f.minCents !== undefined ||
      f.maxCents !== undefined,
  );

// #126: a filtered list shows only the parts a filter matches; query/date/account filters keep whole-row semantics
export function matchingPartIndexes(
  tx: Pick<TxView, 'splits' | 'txType' | 'catId'>,
  filter: Pick<TxFilter, 'catIds' | 'txTypes' | 'onlyUncategorized'>,
): number[] {
  const parts = (tx.splits ?? []).filter((s) => s.catId !== 'reimbursed');
  const partitioning = Boolean(filter.catIds?.size || filter.txTypes?.size || filter.onlyUncategorized);
  const all = parts.map((_, i) => i);
  if (!partitioning) return all;
  return all.filter((i) => {
    const part = parts[i];
    const partCatIds = part.cats?.length ? part.cats.map((c) => c.catId) : [part.catId];
    if (filter.catIds?.size && !partCatIds.some((catId) => filter.catIds!.has(catId))) return false;
    if (filter.txTypes?.size && !filter.txTypes.has(part.txType ?? tx.txType)) return false;
    return !filter.onlyUncategorized || partCatIds.includes('uncategorized');
  });
}
