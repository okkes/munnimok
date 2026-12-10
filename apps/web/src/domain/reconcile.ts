import type { TransactionRow } from '@/db/types';
import { matchRows } from './rowMatch';

// a bank connection covering a statement-fed account is THE TRUTH: imported rows inside its coverage match or are mismatches
// rows outside the coverage are history the connection cannot see and always survive
// parsers write SYNTHETIC refs ('ing:…', 'paypal:…'); CAMT's real refs collide with provider rows by id, never as duplicates

const SYNTHETIC_REF = /^(ing|paypal):/;

export const isImportedRow = (tx: Pick<TransactionRow, 'importRef'>): boolean =>
  !!tx.importRef && SYNTHETIC_REF.test(tx.importRef);

export const isLinkedRow = (tx: Pick<TransactionRow, 'importRef'>): boolean =>
  !!tx.importRef && !SYNTHETIC_REF.test(tx.importRef);

export interface ReconcileMatch {
  imported: TransactionRow;
  linked: TransactionRow;
}

export interface ReconcilePlan {
  /** linked coverage, exclusive edges (yyyy-mm-dd) — null when no linked rows */
  coverage: { from: string; to: string } | null;
  matches: ReconcileMatch[];
  mismatched: TransactionRow[];
  /** unmatched rows somebody worked on: they stay whatever the bank says (which rows those are is the application's call) */
  guarded: TransactionRow[];
  kept: TransactionRow[];
}

export interface ReconcileOptions {
  /** a row an ING card dates by settlement may lie two weeks from its twin */
  wide?: (row: TransactionRow) => boolean;
}

// which import is which bank row is the shared matcher's call (domain/rowMatch); a linked row vouches for at most one import
export function reconcilePlan(rows: readonly TransactionRow[], options: ReconcileOptions = {}): ReconcilePlan {
  const live = rows.filter((r) => r.deleted === 0);
  const linked = live.filter(isLinkedRow);
  const imported = live.filter(isImportedRow);
  if (linked.length === 0 || imported.length === 0) {
    return { coverage: null, matches: [], mismatched: [], guarded: [], kept: imported };
  }

  const dates = linked.map((r) => r.date).sort((a, b) => a.localeCompare(b));
  const coverage = { from: dates[0], to: dates.at(-1)! };

  // edges are uncertain (a statement's partial first/last day): only rows STRICTLY inside the linked coverage are judged
  const inside = (row: TransactionRow): boolean => row.date > coverage.from && row.date < coverage.to;
  const judged = imported.filter(inside);
  const kept = imported.filter((row) => !inside(row));
  const { pairs, leftOnly } = matchRows(judged, linked, { wide: options.wide });
  const matches: ReconcileMatch[] = pairs.map((pair) => ({ imported: pair.left, linked: pair.right }));
  return { coverage, matches, mismatched: leftOnly, guarded: [], kept };
}
