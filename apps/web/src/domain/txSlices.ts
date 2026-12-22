import type { TxSplit, TxSplitCat, TxType, TxView } from '@/db/types';
import { REIMBURSED_ID, UNCATEGORIZED_ID } from './categories';
import { resolveSplitsFor } from './splits';

// every category/type/event aggregate walks a row's parts through this: a split row is only its parts (R4),
// amounts come out signed
export interface TxSliceView {
  /** signed cents — the row's sign applied to the part's magnitude */
  amountCents: number;
  catId: string | undefined;
  effType: TxType;
  eventId: string | undefined;
  recurringId: string | undefined;
  linkedAccountId: string | undefined;
  transferPeerId: string | undefined;
  sliceId: string | undefined;
  /** the user's stored label; display defaults are the caller's job */
  label: string | undefined;
  /** true for a container PART (#211): parts aggregate as magnitudes, a whole row signed so refunds keep reducing spend */
  fromParts: boolean;
  /** the part itself, on a part's views — lists show the part the counted money came from (#579) */
  part?: TxSplit;
  index: number;
  count: number;
}

type SliceSource = Pick<
  TxView,
  'amountCents' | 'catId' | 'cats' | 'txType' | 'eventId' | 'recurringId' | 'linkedAccountId' | 'transferPeerId' | 'splits'
>;

export function txSliceViews(tx: SliceSource): TxSliceView[] {
  const parts = tx.splits?.filter((s) => s.amountCents !== 0);
  if (!parts?.length) {
    const whole = {
      effType: tx.txType,
      eventId: tx.eventId,
      recurringId: tx.recurringId,
      linkedAccountId: tx.linkedAccountId,
      transferPeerId: tx.transferPeerId,
      sliceId: undefined,
      label: undefined,
      fromParts: false,
    };
    // #211: a split-category row stays ONE transaction: each entry keeps the row's whole story, only attribution fans (#228)
    const rowCats = tx.cats?.filter((c) => c.amountCents !== 0);
    if (rowCats?.length) {
      const rowSign = tx.amountCents < 0 ? -1 : 1;
      return rowCats.map((c, index) => ({
        ...whole,
        amountCents: rowSign * Math.abs(c.amountCents),
        catId: c.catId,
        effType: c.txType ?? whole.effType,
        index,
        count: rowCats.length,
      }));
    }
    return [{ ...whole, amountCents: tx.amountCents, catId: tx.catId, index: 0, count: 1 }];
  }
  const sign = tx.amountCents < 0 ? -1 : 1;
  const views = parts.flatMap((part) => {
    const base = {
      effType: part.txType ?? tx.txType,
      // a part without its own event or recurring link inherits the row's (#126)
      eventId: part.eventId ?? tx.eventId,
      recurringId: part.recurringId ?? tx.recurringId,
      linkedAccountId: part.linkedAccountId,
      transferPeerId: part.transferPeerId,
      sliceId: part.id,
      label: part.label,
      fromParts: true,
      part,
    };
    // a part spread across categories fans one view per category, each carrying the part's type/link/event/label (#228)
    const cats = part.cats?.filter((c) => c.amountCents !== 0);
    if (cats?.length) {
      return cats.map((c) => ({
        ...base,
        amountCents: sign * Math.abs(c.amountCents),
        catId: c.catId,
        effType: c.txType ?? base.effType,
      }));
    }
    return [{ ...base, amountCents: sign * Math.abs(part.amountCents), catId: part.catId }];
  });
  return views.map((view, index) => ({ ...view, index, count: views.length }));
}

export const hasSliceOfType = (tx: SliceSource, txType: TxType): boolean =>
  txSliceViews(tx).some((view) => view.effType === txType);

// no restriction on a split beyond the amounts summing: parts repeat any kind;
// incompleteness shows as attention marks (#126)

/** floor + largest remainder: partitions `weights` onto `targetCents` summing exactly, like the pct editor */
export function largestRemainder(weights: readonly number[], weightTotal: number, targetCents: number): number[] {
  const floors = weights.map((w) => Math.floor((w * targetCents) / weightTotal));
  let rest = targetCents - floors.reduce((a, b) => a + b, 0);
  // whole-number remainders: a fraction compared as a float lets rounding noise break a tie against the earlier part
  const order = weights.map((w, i) => ({ left: (w * targetCents) % weightTotal, i })).sort((a, b) => b.left - a.left || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    floors[i] += 1;
    rest -= 1;
  }
  return floors;
}

// #141: a split resized for a sibling; ids mint fresh, transaction-specific stories (links, events, recurring, notes)
// never copy
export function scaleSplitsTo(source: readonly TxSplit[], targetAbsCents: number, mintId: () => string): TxSplit[] {
  const parts = source.filter((s) => s.catId !== REIMBURSED_ID);
  const weightTotal = parts.reduce((sum, s) => sum + Math.abs(s.amountCents), 0);
  if (parts.length < 2 || weightTotal <= 0 || targetAbsCents <= 0) return [];
  const partition = largestRemainder(parts.map((s) => Math.abs(s.amountCents)), weightTotal, targetAbsCents);
  return parts.map((s, i) => {
    const cats = s.cats?.length ? scaleCatsTo(s.cats, partition[i]) : undefined;
    return {
      id: mintId(),
      catId: s.catId,
      amountCents: partition[i],
      ...(s.label ? { label: s.label } : {}),
      // a type that leans on a linked account belongs to that transaction alone; the bare special types travel
      ...(s.txType && !s.linkedAccountId ? { txType: s.txType } : {}),
      ...(cats ? { cats } : {}),
    };
  });
}

/** The parts of a payment whose amount changed, shared out over the new amount as they stood: ids, links, events and
 *  notes stay (the generated rows of linked parts follow by their ids). What was paid back keeps its amount while the
 *  rest has room for it. Null when the parts already add up or there is nothing to share out. */
export function resizeSplits(source: readonly TxSplit[] | undefined, targetAbsCents: number): TxSplit[] | null {
  const parts = source ?? [];
  const total = parts.reduce((sum, s) => sum + Math.abs(s.amountCents), 0);
  if (parts.length === 0 || total <= 0 || targetAbsCents <= 0 || total === targetAbsCents) return null;
  const settled = parts.reduce((sum, s) => sum + (s.catId === REIMBURSED_ID ? Math.abs(s.amountCents) : 0), 0);
  const keepSettled = settled > 0 && settled < targetAbsCents && total > settled;
  const scaled = keepSettled ? parts.filter((s) => s.catId !== REIMBURSED_ID) : parts;
  const weight = keepSettled ? total - settled : total;
  const target = keepSettled ? targetAbsCents - settled : targetAbsCents;
  const partition = largestRemainder(scaled.map((s) => Math.abs(s.amountCents)), weight, target);
  const sized = new Map(scaled.map((s, i) => [s, partition[i]]));
  return parts.map((s) => {
    const amountCents = sized.get(s);
    if (amountCents === undefined) return s;
    const cats = catsAtAmount(s.cats, s.catId ?? UNCATEGORIZED_ID, amountCents);
    return { ...s, amountCents, ...(cats ? { cats } : {}) };
  });
}

/** Amounts as percentages of their total. Amounts that add up come out to the hundredth and as exactly 100 %: rounding
 *  each to a whole percent turned 33.33 / 33.33 / 33.34 into three times 33 and lost the cents on the way back.
 *  Amounts that do not add up yet are a draft, and each stays its nearest whole percent. */
export function centsAsPcts(cents: readonly number[], totalCents: number): number[] {
  if (totalCents <= 0) return cents.map(() => 0);
  if (cents.reduce((sum, c) => sum + c, 0) !== totalCents) return cents.map((c) => Math.round((c / totalCents) * 100));
  return largestRemainder(cents, totalCents, 10_000).map((hundredths) => hundredths / 100);
}

/** A decision's parts for another payment: percent parts take that payment's amounts, and a part's own spread is
 *  shared out again over what the part comes to there. What was paid back is the first payment's alone. */
export function partsForSibling(amountCents: number, parts: readonly TxSplit[]): TxSplit[] {
  return resolveSplitsFor(amountCents, parts).map((part) => {
    if (!part.cats) return part;
    const { cats: own, ...plain } = part;
    const open = own.filter((c) => c.catId !== REIMBURSED_ID);
    if (open.length === 0 || plain.amountCents <= 0) return plain;
    const fits = open.length === own.length && open.reduce((sum, c) => sum + c.amountCents, 0) === plain.amountCents;
    const cats = fits ? own : scaleCatsTo(open, plain.amountCents);
    return cats ? { ...plain, cats } : plain;
  });
}

/** Percent parts turned into amounts, like resolveSplitsFor, where a part keeps its own spread of categories: shared
 *  out again over what the part comes to, the largest side naming the part. Without this a part saved in percent
 *  fell back to one category for its whole amount. */
export function resolvePctParts(amountCents: number, parts: readonly TxSplit[]): TxSplit[] {
  return resolveSplitsFor(amountCents, parts).map((part) => {
    if (!part.cats) return part;
    const { cats: weights, ...plain } = part;
    const cats = weights.length > 1 ? scaleCatsTo(weights, plain.amountCents) : undefined;
    if (!cats || plain.amountCents <= 0) return plain;
    const main = cats.reduce((best, c) => (c.amountCents > best.amountCents ? c : best), cats[0]);
    return { ...plain, catId: main.catId, cats };
  });
}

/** A spread of categories at a corrected amount. What was paid back is the link's own bookkeeping and keeps its amount
 *  while the rest has room for it; the rest is shared out as it stood, and where everything had been paid back what is
 *  new goes to `ownCatId`. Undefined where there is no spread to keep. */
export function catsAtAmount(cats: readonly TxSplitCat[] | null | undefined, ownCatId: string, targetAbsCents: number): TxSplitCat[] | undefined {
  const all = cats ?? [];
  if (all.length === 0) return undefined;
  if (all.reduce((sum, c) => sum + c.amountCents, 0) === targetAbsCents) return [...all];
  const settled = all.reduce((sum, c) => sum + (c.catId === REIMBURSED_ID ? c.amountCents : 0), 0);
  if (settled <= 0 || settled > targetAbsCents) {
    const scaled = scaleCatsTo([...all], targetAbsCents);
    return scaled?.length ? scaled : undefined;
  }
  const rest = targetAbsCents - settled;
  const open = all.filter((c) => c.catId !== REIMBURSED_ID && c.amountCents > 0);
  const shared = open.length > 0 ? (scaleCatsTo(open, rest) ?? []) : [{ catId: ownCatId === REIMBURSED_ID ? UNCATEGORIZED_ID : ownCatId, amountCents: rest }];
  return [...shared.filter((c) => c.amountCents > 0), { catId: REIMBURSED_ID, amountCents: settled }];
}

export function scaleCatsTo(cats: NonNullable<TxSplit['cats']>, partCents: number): TxSplit['cats'] {
  const total = cats.reduce((sum, c) => sum + Math.abs(c.amountCents), 0);
  if (total <= 0) return undefined;
  const partition = largestRemainder(cats.map((c) => Math.abs(c.amountCents)), total, partCents);
  return cats.map((c, i) => ({ catId: c.catId, amountCents: partition[i] }));
}
