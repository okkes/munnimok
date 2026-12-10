import type { AccountRow, TransactionRow } from '@/db/types';
import { cleanBankText } from '@/lib/text';

// the one rule for "these two rows are one payment", whichever feature asks: the same amount only, the dates a few
// days apart at most, the words only to break a tie; a tie the words cannot break pairs nothing, and a row pairs once

/** how many days apart two sources may date one payment */
export const MATCH_DAYS = 3;
/** ING's card export dates a payment when it was made, its feed when the card settled it */
export const CARD_MATCH_DAYS = 14;

const ING_CONNECTOR = 'ing-nl';
const ING_FILE_REF = 'ing:';
const DAY_MS = 86_400_000;

export type MatchRow = Pick<TransactionRow, 'id' | 'date' | 'amountCents' | 'merchant'> & Partial<Pick<TransactionRow, 'description' | 'titleOverride'>>;

/** a row of an ING credit card: fed by munni's ING connector, or from ING's card export (the only file that makes a credit account) */
export function isIngCardRow(row: Pick<TransactionRow, 'importRef'>, account: Pick<AccountRow, 'type' | 'partyType' | 'provider'> | undefined): boolean {
  if ((account?.partyType ?? account?.type) !== 'credit') return false;
  return account?.provider === ING_CONNECTOR || !!row.importRef?.startsWith(ING_FILE_REF);
}

export const daysApart = (a: string, b: string): number => Math.abs(Math.round((Date.parse(a) - Date.parse(b)) / DAY_MS));

const wordsOf = (text: string | undefined): string[] =>
  (text ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);

function likenessOf(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

export const titleLikeness = (a: string | undefined, b: string | undefined): number => likenessOf(new Set(wordsOf(a)), new Set(wordsOf(b)));

const textOf = (row: MatchRow): string => `${row.titleOverride || row.merchant} ${row.description ?? ''}`;

/** one payment as far as the rule can tell, before any tie is weighed */
export const fitsMatch = (a: MatchRow, b: MatchRow, wide = false): boolean =>
  a.amountCents === b.amountCents && daysApart(a.date, b.date) <= (wide ? CARD_MATCH_DAYS : MATCH_DAYS);

export type DifferingField = 'date' | 'description' | 'counterparty';

export interface RowDifference {
  field: DifferingField;
  left: string | undefined;
  right: string | undefined;
}

export interface RowPair<L, R> {
  left: L;
  right: R;
  /** 0–1: the same day and the same words make 1 — what a merge shows as the overlap */
  confidence: number;
  /** what the two sources say differently about the one payment */
  differences: RowDifference[];
}

export interface RowMatch<L, R> {
  pairs: RowPair<L, R>[];
  leftOnly: L[];
  rightOnly: R[];
}

export interface MatchOptions<L, R> {
  /** a row dated by a card's settlement may lie further from its twin */
  wide?: (row: L | R) => boolean;
  /** a pair the feature never makes: another account, a pair a person took apart */
  allowed?: (left: L, right: R) => boolean;
}

interface Edge {
  left: number;
  right: number;
  days: number;
  likeness: number;
  window: number;
}

const closer = (a: Edge, b: Edge): number => a.days - b.days || b.likeness - a.likeness;

function edgesOf<L extends MatchRow, R extends MatchRow>(left: readonly L[], right: readonly R[], options: MatchOptions<L, R>): Edge[] {
  const byAmount = new Map<number, number[]>();
  for (const [j, row] of right.entries()) {
    const bucket = byAmount.get(row.amountCents);
    if (bucket) bucket.push(j);
    else byAmount.set(row.amountCents, [j]);
  }
  const rightWords = right.map((row) => new Set(wordsOf(textOf(row))));
  const edges: Edge[] = [];
  for (const [i, l] of left.entries()) {
    const words = new Set(wordsOf(textOf(l)));
    for (const j of byAmount.get(l.amountCents) ?? []) {
      const r = right[j];
      const window = options.wide?.(l) || options.wide?.(r) ? CARD_MATCH_DAYS : MATCH_DAYS;
      const days = daysApart(l.date, r.date);
      // an unreadable date gives NaN, which fits no window
      const near = days <= window;
      if (!near || (options.allowed && !options.allowed(l, r))) continue;
      edges.push({ left: i, right: j, days, likeness: likenessOf(words, rightWords[j]), window });
    }
  }
  return edges;
}

/** each row's nearest edges: every one as near as the nearest */
function nearest(edges: readonly Edge[], side: 'left' | 'right'): Map<number, Edge[]> {
  const out = new Map<number, Edge[]>();
  for (const edge of edges) {
    const held = out.get(edge[side]);
    const order = held ? closer(edge, held[0]) : -1;
    if (order < 0) out.set(edge[side], [edge]);
    else if (order === 0) held!.push(edge);
  }
  return out;
}

const sorted = (ids: readonly number[]): number[] => [...ids].sort((a, b) => a - b);
const sameIds = (ids: readonly number[], sortedIds: readonly number[]): boolean =>
  ids.length === sortedIds.length && sorted(ids).every((id, k) => id === sortedIds[k]);
const oneKind = (keys: readonly string[]): boolean => keys.every((key) => key === keys[0]);

/** what tells one side's rows apart: rows with the same key are interchangeable, and the id orders them */
interface Side {
  keys: readonly string[];
  ids: readonly string[];
}

interface Sides {
  ofLeft: ReadonlyMap<number, Edge[]>;
  ofRight: ReadonlyMap<number, Edge[]>;
  left: Side;
  right: Side;
}

const byId = (rows: readonly number[], side: Side): number[] => [...rows].sort((a, b) => side.ids[a].localeCompare(side.ids[b]));

// rows that pick each other and nothing else pair. Rows nothing tells apart are interchangeable: while every row of the
// other side gets one of them, any assignment is as right as another, so they pair by id, the same on every device. Rows
// that differ yet score the same are a guess: nothing pairs
function blockOf(best: readonly Edge[], { ofLeft, ofRight, left, right }: Sides): Edge[] | null {
  const rights = sorted(best.map((edge) => edge.right));
  const lefts = sorted((ofRight.get(rights[0]) ?? []).map((edge) => edge.left));
  if (!rights.every((j) => sameIds((ofRight.get(j) ?? []).map((edge) => edge.left), lefts))) return null;
  if (!lefts.every((i) => sameIds((ofLeft.get(i) ?? []).map((edge) => edge.right), rights))) return null;
  const rightsAlike = oneKind(rights.map((j) => right.keys[j])) && rights.length >= lefts.length;
  const leftsAlike = oneKind(lefts.map((i) => left.keys[i])) && lefts.length >= rights.length;
  if (!rightsAlike && !leftsAlike) return null;
  const orderedRights = byId(rights, right);
  return byId(lefts, left)
    .slice(0, orderedRights.length)
    .map((i, k) => ofLeft.get(i)!.find((edge) => edge.right === orderedRights[k])!);
}

function settle(edges: readonly Edge[], left: Side, right: Side): Edge[] {
  const takenLeft = new Set<number>();
  const takenRight = new Set<number>();
  const pairs: Edge[] = [];
  let live = edges;
  // a pair taken can end another row's tie: what is left is weighed again
  while (live.length > 0) {
    const sides: Sides = { ofLeft: nearest(live, 'left'), ofRight: nearest(live, 'right'), left, right };
    let made = 0;
    for (const best of sides.ofLeft.values()) {
      const block = blockOf(best, sides);
      if (!block || block.some((edge) => takenLeft.has(edge.left) || takenRight.has(edge.right))) continue;
      for (const edge of block) {
        takenLeft.add(edge.left);
        takenRight.add(edge.right);
        pairs.push(edge);
      }
      made += block.length;
    }
    if (made === 0) break;
    live = live.filter((edge) => !takenLeft.has(edge.left) && !takenRight.has(edge.right));
  }
  return pairs.sort((a, b) => a.left - b.left);
}

const said = (text: string | undefined): string => cleanBankText(text).toLowerCase();

function differencesOf(left: MatchRow, right: MatchRow): RowDifference[] {
  const out: RowDifference[] = [];
  if (left.date !== right.date) out.push({ field: 'date', left: left.date, right: right.date });
  if (said(left.description) !== said(right.description)) out.push({ field: 'description', left: left.description, right: right.description });
  if (said(left.merchant) !== said(right.merchant)) out.push({ field: 'counterparty', left: left.merchant, right: right.merchant });
  return out;
}

const confidenceOf = ({ days, window, likeness }: Edge): number => Math.round(((1 - days / (window + 1) + likeness) / 2) * 100) / 100;

const keyOf = (row: MatchRow): string => `${row.date}|${row.amountCents}|${wordsOf(textOf(row)).join(' ')}`;

/** pairs the rows of two sources that are one payment; what pairs with nothing is left on its side */
export function matchRows<L extends MatchRow, R extends MatchRow>(left: readonly L[], right: readonly R[], options: MatchOptions<L, R> = {}): RowMatch<L, R> {
  const sideOf = (rows: readonly MatchRow[]): Side => ({ keys: rows.map(keyOf), ids: rows.map((row) => row.id) });
  const edges = settle(edgesOf(left, right, options), sideOf(left), sideOf(right));
  const pairedLeft = new Set(edges.map((edge) => edge.left));
  const pairedRight = new Set(edges.map((edge) => edge.right));
  return {
    pairs: edges.map((edge) => ({
      left: left[edge.left],
      right: right[edge.right],
      confidence: confidenceOf(edge),
      differences: differencesOf(left[edge.left], right[edge.right]),
    })),
    leftOnly: left.filter((_, i) => !pairedLeft.has(i)),
    rightOnly: right.filter((_, j) => !pairedRight.has(j)),
  };
}
