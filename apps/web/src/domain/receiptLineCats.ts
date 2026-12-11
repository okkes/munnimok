import type { LineCat, ReceiptItem } from '@/db/types';
import { hasCategory } from './catalog';
import type { Catalog } from './catalog';

/** a receipt as far as the reader's answers for its lines go */
export interface LineCatsOf {
  items?: readonly ReceiptItem[];
  lineCats?: Readonly<Record<string, LineCat>>;
}

/** what a line reads as now: no answer, or one said for a line the shop has rewritten since, is pending */
export type LineState = 'pending' | LineCat['s'];

const HOUR_MS = 60 * 60 * 1000;

/** how long a line waits after its n-th failed try (the last wait holds for every try after) */
export const RETRY_WAITS: readonly number[] = [HOUR_MS, 24 * HOUR_MS, 72 * HOUR_MS];
/** an automatic pass gives up on a line here; asking by hand goes on to the hard stop */
export const AUTO_TRIES = 3;
export const HAND_TRIES = 6;

// the server computes the same mark over C# chars: UTF-16 code units, or the two sides part on the first emoji
export function lineMark(item: Pick<ReceiptItem, 'name' | 'totalCents'>): string {
  const text = `${item.name}\u0001${item.totalCents}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i); // NOSONAR(S7758) code units on purpose: a code point would not match the server's twin
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** the line's answer, only while the line is still the one it was said for */
export function lineCatOf(receipt: LineCatsOf, index: number): LineCat | undefined {
  const item = receipt.items?.[index];
  const said = receipt.lineCats?.[String(index)];
  return item && said?.of === lineMark(item) ? said : undefined;
}

export const lineState = (receipt: LineCatsOf, index: number): LineState => lineCatOf(receipt, index)?.s ?? 'pending';

/** what a reader key stands for in a space: the predefined category itself, while the space's catalogue holds it */
export const resolvedCat = (key: string | undefined, cats: Pick<Catalog, 'byId'>): string | undefined =>
  key && hasCategory(cats, key) ? key : undefined;

export interface DueOptions {
  /** the reader catalogue now: "none fits" said against another is asked again, and failures start afresh */
  version: string;
  /** epoch ms */
  now: number;
  /** an automatic pass: fewer tries, and a scan's unasked lines wait for the person's button */
  auto: boolean;
  /** whether the catalogue still offers a key; absent = every key stands */
  offered?: (key: string) => boolean;
}

function failedDue(said: LineCat, { version, now, auto }: DueOptions): boolean {
  if (said.v !== version) return true;
  const tries = Math.max(1, said.n ?? 1);
  if (tries >= (auto ? AUTO_TRIES : HAND_TRIES)) return false;
  const last = said.at ? Date.parse(said.at) : Number.NaN;
  return Number.isNaN(last) || now >= last + RETRY_WAITS[Math.min(tries, RETRY_WAITS.length) - 1];
}

function isDue(said: LineCat | undefined, options: DueOptions): boolean {
  switch (said?.s) {
    case undefined:
      return true;
    case 'cat':
      return !said.k || options.offered?.(said.k) === false;
    case 'none':
      return said.v !== options.version;
    case 'failed':
      return failedDue(said, options);
    case 'na':
      return false;
  }
}

// a scan was read on purpose: an automatic pass only mends its failures, anything else is the person's to ask
export function dueLines(receipt: LineCatsOf & { source?: string }, options: DueOptions): number[] {
  const scan = options.auto && receipt.source === 'photo';
  const due: number[] = [];
  const count = receipt.items?.length ?? 0;
  for (let index = 0; index < count; index++) {
    const said = lineCatOf(receipt, index);
    if ((!scan || said?.s === 'failed') && isDue(said, options)) due.push(index);
  }
  return due;
}

/** a line asked once more without a valid answer: its tries count on under the same catalogue, afresh under another
 *  or once the line itself changed */
export function failedLineCat(item: ReceiptItem, before: LineCat | undefined, version: string, at: string): LineCat {
  const of = lineMark(item);
  const again = before?.s === 'failed' && before.of === of && before.v === version;
  return { of, s: 'failed', v: version, n: again ? (before.n ?? 1) + 1 : 1, at };
}
