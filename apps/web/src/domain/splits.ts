import type { TxSplit } from '@/db/types';

// split amounts must exactly partition the absolute transaction amount: no orphan cents

export function splitsTotalCents(splits: TxSplit[]): number {
  return splits.reduce((sum, s) => sum + s.amountCents, 0);
}

/** cents not yet assigned while editing (negative = over-assigned) */
export function splitRemainderCents(amountCents: number, splits: TxSplit[]): number {
  return Math.abs(amountCents) - splitsTotalCents(splits);
}

export type SplitError = 'tooFew' | 'emptyAmount' | 'duplicateCategory' | 'notBalanced';

export function validateSplits(amountCents: number, splits: TxSplit[]): SplitError | null {
  if (splits.length < 2) return 'tooFew';
  if (splits.some((s) => s.amountCents <= 0)) return 'emptyAmount';
  if (new Set(splits.map((s) => s.catId)).size !== splits.length) return 'duplicateCategory';
  if (splitRemainderCents(amountCents, splits) !== 0) return 'notBalanced';
  return null;
}

export function primaryCatId(splits: TxSplit[]): string | undefined {
  return [...splits].sort((a, b) => b.amountCents - a.amountCents)[0]?.catId;
}

/** #130: the first empty row, else the last as correction slot (always writing the last clobbered a filled value) */
export const balanceTargetIndex = (values: readonly number[]): number => {
  const empty = values.indexOf(0);
  return empty === -1 ? values.length - 1 : empty;
};

/** a forced index (the field balanced FROM) wins; never below zero */
export function balanceOpenRow(amountCents: number, splits: TxSplit[], forcedIndex?: number): TxSplit[] {
  if (splits.length === 0) return splits;
  const target = forcedIndex ?? balanceTargetIndex(splits.map((s) => s.amountCents));
  const others = splits.reduce((sum, s, i) => (i === target ? sum : sum + s.amountCents), 0);
  const open = Math.max(0, Math.abs(amountCents) - others);
  return splits.map((s, i) => (i === target ? { ...s, amountCents: open } : s));
}

export const splitsArePct = (splits: readonly TxSplit[] | undefined): boolean =>
  !!splits && splits.length > 0 && splits.every((s) => s.pct !== undefined);

/** remainder cents go to the largest slices so the partition stays exact */
export function resolveSplitsFor(amountCents: number, splits: readonly TxSplit[]): TxSplit[] {
  if (!splitsArePct(splits)) return [...splits];
  const abs = Math.abs(amountCents);
  // in whole hundredths of a percent: as a fraction 1.13 % of 100.00 came to 1.12
  const out = splits.map((s) => ({ ...s, amountCents: Math.floor((abs * Math.round(s.pct! * 100)) / 10_000) }));
  let leftover = abs - out.reduce((sum, s) => sum + s.amountCents, 0);
  const bySize = [...out].sort((a, b) => b.pct! - a.pct!);
  for (const slice of bySize) {
    if (leftover <= 0) break;
    slice.amountCents += 1;
    leftover -= 1;
  }
  return out;
}

export function validatePctSplits(splits: readonly TxSplit[]): SplitError | null {
  if (splits.length < 2) return 'tooFew';
  if (splits.some((s) => (s.pct ?? 0) <= 0)) return 'emptyAmount';
  if (new Set(splits.map((s) => s.catId)).size !== splits.length) return 'duplicateCategory';
  if (pctRemainder(splits) !== 0) return 'notBalanced';
  return null;
}

/** what is left of 100 %, counted in whole hundredths: as floats 5.1 + 64.1 + 30.8 is not 100 */
export const pctLeft = (pcts: readonly number[]): number =>
  (10_000 - pcts.reduce((sum, pct) => sum + Math.round(pct * 100), 0)) / 100;

export const pctRemainder = (splits: readonly TxSplit[]): number => pctLeft(splits.map((s) => s.pct ?? 0));

type RowLink = { linkedAccountId?: string | null; transferPeerId?: string | null };

/** a split container owns no counterparty of its own, its parts do: a write that lands parts gives up the row's link
 *  and peer in the same write, so the mirror plans retire the row's own leg. Nothing is carried onto a part by guess */
export function containerLinkFields<F extends RowLink & { splits?: readonly TxSplit[] | null }>(fields: F, stored: RowLink): F {
  if (!fields.splits?.length) return fields;
  const out: RowLink = { ...fields };
  if (stored.linkedAccountId || fields.linkedAccountId) out.linkedAccountId = null;
  if (stored.transferPeerId || fields.transferPeerId) out.transferPeerId = null;
  return out as F;
}

/** a stored container that still carries a row-level link or peer */
export const containerHoldsLink = (row: RowLink & { splits?: readonly TxSplit[] | null }): boolean =>
  !!row.splits?.length && (!!row.linkedAccountId || !!row.transferPeerId);
