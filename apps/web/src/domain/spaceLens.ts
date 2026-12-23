import { convert } from './fx';
import type { Converted, RateBook } from './fx';

// A total in one currency adds a row only after converting it at the row's own day. A row without a rate is left out
// and named, so the screen says so instead of showing a figure that mixes currencies.

export interface SpaceLens {
  currency: string;
  book: RateBook;
}

export interface Tally {
  cents: number;
  /** a converted amount is part of the figure */
  estimated: boolean;
  /** ids of the rows left out for want of a rate */
  missing: string[];
}

export const emptyTally = (): Tally => ({ cents: 0, estimated: false, missing: [] });

/** a book that knows no rate: every amount of another currency is left out and named, never added as it stands */
export const NO_RATE_BOOK: RateBook = { between: () => null };

/** `on` is the flow's own day, or 'latest' for a balance */
export const inLens = (lens: SpaceLens, cents: number, currency: string, on: string): Converted =>
  convert({ cents, currency }, lens.currency, on, lens.book);

/** adds one row's amount, in its own currency at its own day, into the tally it is given */
export function addInto(tally: Tally, lens: SpaceLens, row: { id: string; currency: string; on: string }, cents: number): void {
  // nothing to add is nothing missing: a zero row of an unpriced currency does not ask for a rate
  if (cents === 0 || !Number.isFinite(cents)) return;
  const out = inLens(lens, cents, row.currency, row.on);
  if (out.kind === 'noRate') {
    if (!tally.missing.includes(row.id)) tally.missing.push(row.id);
    return;
  }
  tally.cents += out.cents;
  tally.estimated = tally.estimated || out.kind === 'estimated';
}

/** dated rows, each at its own date */
export function tallyRows<T extends { id: string; currency: string; date: string }>(
  rows: readonly T[],
  lens: SpaceLens,
  cents: (row: T) => number,
): Tally {
  const tally = emptyTally();
  for (const row of rows) addInto(tally, lens, { id: row.id, currency: row.currency, on: row.date }, cents(row));
  return tally;
}

/** the distinct rows left out across several tallies */
export const missingAcross = (tallies: readonly Tally[]): string[] => [...new Set(tallies.flatMap((t) => t.missing))];
