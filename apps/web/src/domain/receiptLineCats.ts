import type { LineCat, ReceiptItem, ShownItem } from '@/db/types';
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
  // a price not known is the word a null prints as, absent or null alike: the server's twin writes the same
  const text = `${item.name}\u0001${item.totalCents ?? 'null'}`;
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
  // a person who asks is not made to wait: the hard stop alone bounds what asking by hand can cost
  if (!auto) return true;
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

/** a version no reader list ever has: an answer kept under it is asked again once */
export const NO_CATALOG = '0';

/** what the reader said of one line, in the API's words */
export interface LineSaid {
  result: LineCat['s'];
  key?: string | null;
  offLines?: readonly number[] | null;
  offReceipt?: boolean;
  /** answered from what is known of the product, not read now */
  cached?: boolean;
}

function offOf(said: LineSaid): Pick<LineCat, 'off'> {
  if (said.offReceipt) return { off: 'r' };
  return said.offLines?.length ? { off: [...said.offLines] } : {};
}

// a category without a key is no answer either
export function answeredLineCat(item: ReceiptItem, said: LineSaid, before: LineCat | undefined, version: string, at: string): LineCat {
  const of = lineMark(item);
  const known = said.cached ? { c: 1 as const } : {};
  if (said.result === 'cat' && said.key) return { of, s: 'cat', k: said.key, v: version, ...known };
  if (said.result === 'none') return { of, s: 'none', v: version, ...known };
  if (said.result === 'na') return { of, s: 'na', v: version, ...offOf(said) };
  return failedLineCat(item, before, version, at);
}

export interface LineNotes {
  /** recognised, and nothing in the list fits */
  none: number;
  /** no answer yet: asked again */
  failed: number;
  /** no answer at the hard stop: only another list asks them again */
  stopped: number;
}

/** what a receipt tells under its lines; without the list's version a line at the hard stop counts as stopped */
export function lineNotes(receipt: LineCatsOf, version?: string): LineNotes {
  const notes: LineNotes = { none: 0, failed: 0, stopped: 0 };
  for (let index = 0; index < (receipt.items?.length ?? 0); index++) {
    const said = lineCatOf(receipt, index);
    if (said?.s === 'none') notes.none += 1;
    if (said?.s !== 'failed') continue;
    const given = (said.n ?? 1) >= HAND_TRIES && (version === undefined || said.v === version);
    notes[given ? 'stopped' : 'failed'] += 1;
  }
  return notes;
}

/** whether the reader's list still offers a key: one the operator hid or took away is asked again */
export const readerOffers =
  (cats: Pick<Catalog, 'byId'>) =>
  (key: string): boolean => {
    const cat = cats.byId(key);
    return cat.id === key && !cat.hidden;
  };

/** the lines as a screen shows them: each with the reader's key where it gave one. Shown only, never written back; the
 *  same lines where nothing is answered, so a screen redraws nothing */
export function answeredItems(receipt: LineCatsOf): readonly ShownItem[] | undefined {
  const items = receipt.items;
  const shown = items?.map((item, index): ShownItem => {
    const said = lineCatOf(receipt, index);
    return said?.s === 'cat' && said.k ? { ...item, catId: said.k } : item;
  });
  return shown?.every((line, index) => line === items?.[index]) ? items : shown;
}
