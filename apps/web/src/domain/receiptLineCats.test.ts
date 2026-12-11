import { describe, expect, it } from 'vitest';
import type { CategoryRow, LineCat, ReceiptItem } from '@/db/types';
import { buildCatalog } from './catalog';
import {
  AUTO_TRIES,
  HAND_TRIES,
  RETRY_WAITS,
  answeredItems,
  answeredLineCat,
  dueLines,
  failedLineCat,
  lineCatOf,
  lineMark,
  lineNotes,
  lineState,
  readerOffers,
  resolvedCat,
} from './receiptLineCats';
import type { DueOptions } from './receiptLineCats';

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-11-20T12:00:00Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

const ITEMS: ReceiptItem[] = [
  { name: 'KRUIMELVLAAI', totalCents: 1299 },
  { name: 'KIKKERERWTEN 400G', qty: 2, totalCents: 178 },
  { name: 'BONUS VLAAI', totalCents: -100, kind: 'discount' },
  { name: 'STATIEGELD', totalCents: 15, kind: 'deposit' },
  { name: 'POSTZEGELS', totalCents: 1100 },
];
const said = (index: number, rest: Omit<LineCat, 'of'>): LineCat => ({ of: lineMark(ITEMS[index]), ...rest });
const receipt = (lineCats: Record<string, LineCat>, source = 'ah') => ({ source, items: ITEMS, lineCats });

describe('the mark of a receipt line', () => {
  it('is the same as the server’s: FNV-1a over the name and the amount, base 36', () => {
    expect(lineMark({ name: 'KRUIMELVLAAI', totalCents: 1299 })).toBe('1n2ur4j');
    expect(lineMark({ name: 'Crème fraîche 200 ml', totalCents: 189 })).toBe('8lu99t');
    expect(lineMark({ name: 'USB-C KABEL 1M', totalCents: 999 })).toBe('1vi15kw');
  });
});

describe('what a line reads as', () => {
  const lines = receipt({
    '0': said(0, { s: 'cat', k: 'grocerySnacks', v: 'c1' }),
    '1': { of: lineMark({ name: 'KIKKERERWTEN 400G', totalCents: 89 }), s: 'cat', k: 'groceryVegetables', v: 'c1' },
    '2': said(2, { s: 'na', off: [0], v: 'c1' }),
    '3': said(3, { s: 'failed', v: 'c1', n: 1, at: ago(HOUR) }),
    '4': said(4, { s: 'none', v: 'c1' }),
  });

  it('each answer as it was given; a line without one is pending', () => {
    expect(ITEMS.map((_, index) => lineState(lines, index))).toEqual(['cat', 'pending', 'na', 'failed', 'none']);
    expect(lineCatOf(lines, 0)?.k).toBe('grocerySnacks');
    expect(lineState({ items: ITEMS }, 0)).toBe('pending');
    expect(lineState(lines, 9)).toBe('pending');
  });

  it('an answer said for the line before the shop changed it (another quantity) is no answer for the line now', () => {
    expect(lineCatOf(lines, 1)).toBeUndefined();
    expect(lineState(lines, 1)).toBe('pending');
  });
});

describe('what a reader key stands for in a space', () => {
  const custom = (over: Partial<CategoryRow> & Pick<CategoryRow, 'id'>): CategoryRow => ({
    spaceId: 's1',
    icon: 'tag-outline',
    color: '',
    txType: 'expense',
    sortOrder: 0,
    builtin: 0,
    deleted: 0,
    fieldVersions: {},
    ...over,
  });

  it('the predefined category itself, the same in every space — also where the space hid its main', () => {
    expect(resolvedCat('grocerySnacks', buildCatalog([], false))).toBe('grocerySnacks');
    expect(resolvedCat('grocerySnacks', buildCatalog([], true, ['grocery']))).toBe('grocerySnacks');
    expect(resolvedCat('electronics', buildCatalog([custom({ id: 'c-own', name: 'Own', isParent: 1 })], false))).toBe('electronics');
  });

  it('nothing for a key no catalogue knows, for another space’s own category, or for no key', () => {
    expect(resolvedCat('madeUpKey', buildCatalog([], false))).toBeUndefined();
    expect(resolvedCat('c-own', buildCatalog([], false))).toBeUndefined();
    expect(resolvedCat('uncategorized', buildCatalog([], false))).toBeUndefined();
    expect(resolvedCat(undefined, buildCatalog([], false))).toBeUndefined();
  });
});

describe('which lines are due to be asked', () => {
  const hand: DueOptions = { version: 'c1', now: NOW, auto: false };
  const auto: DueOptions = { ...hand, auto: true };
  const failed = (n: number, waited: number, v = 'c1'): Record<string, LineCat> => ({ '0': said(0, { s: 'failed', v, n, at: ago(waited) }) });
  const dueFirst = (lineCats: Record<string, LineCat>, options: DueOptions): boolean => dueLines(receipt(lineCats), options).includes(0);

  it('every line nobody answered yet, and every line that changed since its answer', () => {
    expect(dueLines({ items: ITEMS }, hand)).toEqual([0, 1, 2, 3, 4]);
    expect(dueLines({ items: ITEMS }, auto)).toEqual([0, 1, 2, 3, 4]);
    const changed = { '0': { of: lineMark({ name: 'KRUIMELVLAAI', totalCents: 1199 }), s: 'cat' as const, k: 'grocerySnacks', v: 'c1' } };
    expect(dueFirst(changed, auto)).toBe(true);
    expect(dueLines({}, hand)).toEqual([]);
  });

  it('a category stands until the catalogue stops offering its key; a line that needs none is never asked again', () => {
    const lineCats = { '0': said(0, { s: 'cat', k: 'grocerySnacks', v: 'old' }), '2': said(2, { s: 'na', v: 'old' }) };
    expect(dueLines(receipt(lineCats), hand)).toEqual([1, 3, 4]);
    expect(dueLines(receipt(lineCats), { ...hand, offered: (key) => key !== 'grocerySnacks' })).toEqual([0, 1, 3, 4]);
    expect(dueLines(receipt(lineCats), { ...hand, offered: () => true })).toEqual([1, 3, 4]);
  });

  it('"none fits" holds for the catalogue it was said against and is asked once under a new one — the migrated ones too', () => {
    expect(dueFirst({ '0': said(0, { s: 'none', v: 'c1' }) }, auto)).toBe(false);
    expect(dueFirst({ '0': said(0, { s: 'none', v: 'c0' }) }, auto)).toBe(true);
    expect(dueFirst({ '0': said(0, { s: 'none', v: '0' }) }, hand)).toBe(true);
  });

  it('a failed line waits an hour after the first try, a day after the second; an automatic pass stops after the third', () => {
    expect(RETRY_WAITS).toEqual([HOUR, 24 * HOUR, 72 * HOUR]);
    expect(dueFirst(failed(1, HOUR - 1), auto)).toBe(false);
    expect(dueFirst(failed(1, HOUR), auto)).toBe(true);
    expect(dueFirst(failed(2, 23 * HOUR), auto)).toBe(false);
    expect(dueFirst(failed(2, 24 * HOUR), auto)).toBe(true);
    expect(dueFirst(failed(AUTO_TRIES, 1000 * HOUR), auto)).toBe(false);
  });

  it('by hand a failed line is asked on, three days apart, up to the hard stop — which nothing but a new catalogue lifts', () => {
    expect(dueFirst(failed(3, 71 * HOUR), hand)).toBe(false);
    expect(dueFirst(failed(3, 72 * HOUR), hand)).toBe(true);
    expect(dueFirst(failed(5, 72 * HOUR), hand)).toBe(true);
    expect(dueFirst(failed(HAND_TRIES, 1000 * HOUR), hand)).toBe(false);
    expect(dueFirst(failed(HAND_TRIES, 0, 'c0'), hand)).toBe(true);
    expect(dueFirst(failed(HAND_TRIES, 0, 'c0'), auto)).toBe(true);
  });

  it('a failure without its count or its time counts as one try, long ago', () => {
    expect(dueFirst({ '0': said(0, { s: 'failed', v: 'c1' }) }, auto)).toBe(true);
    expect(dueFirst({ '0': said(0, { s: 'failed', v: 'c1', at: 'not a time' }) }, auto)).toBe(true);
  });

  it('a scan in an automatic pass: only its failed lines are due — what it has not asked waits for the person', () => {
    const lineCats = { '0': said(0, { s: 'failed', v: 'c1', n: 1, at: ago(2 * HOUR) }), '4': said(4, { s: 'none', v: 'c0' }) };
    expect(dueLines(receipt(lineCats, 'photo'), auto)).toEqual([0]);
    expect(dueLines(receipt(lineCats, 'photo'), hand)).toEqual([0, 1, 2, 3, 4]);
    expect(dueLines(receipt(lineCats), auto)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('what the reader said, as the receipt keeps it', () => {
  const at = ago(0);

  it('a key, "none fits" (from what is known of the product too) and a line that needs none, with what a discount takes off', () => {
    expect(answeredLineCat(ITEMS[0], { result: 'cat', key: 'grocerySnacks' }, undefined, 'c1', at)).toEqual(said(0, { s: 'cat', k: 'grocerySnacks', v: 'c1' }));
    expect(answeredLineCat(ITEMS[4], { result: 'none', cached: true }, undefined, 'c1', at)).toEqual(said(4, { s: 'none', v: 'c1', c: 1 }));
    expect(answeredLineCat(ITEMS[2], { result: 'na', offLines: [0] }, undefined, 'c1', at)).toEqual(said(2, { s: 'na', off: [0], v: 'c1' }));
    expect(answeredLineCat(ITEMS[2], { result: 'na', offLines: [0], offReceipt: true }, undefined, 'c1', at).off).toBe('r');
    expect(answeredLineCat(ITEMS[3], { result: 'na', offLines: [] }, undefined, 'c1', at)).toEqual(said(3, { s: 'na', v: 'c1' }));
  });

  it('a failure, or a category without a key, counts a try — never "none fits"', () => {
    const before = said(0, { s: 'failed', v: 'c1', n: 1, at: ago(HOUR) });
    expect(answeredLineCat(ITEMS[0], { result: 'failed' }, before, 'c1', at)).toEqual(said(0, { s: 'failed', v: 'c1', n: 2, at }));
    expect(answeredLineCat(ITEMS[0], { result: 'cat', key: null }, undefined, 'c1', at)).toEqual(said(0, { s: 'failed', v: 'c1', n: 1, at }));
  });

  it('the lines as a screen shows them: the reader’s key on a line it answered, nothing an older build kept on it, nothing written back', () => {
    const items: ReceiptItem[] = [{ ...ITEMS[0], catId: 'c-old-custom' }, { ...ITEMS[1], catId: 'groceries' }, ITEMS[4]];
    const row = { items, lineCats: { '0': said(0, { s: 'cat', k: 'grocerySnacks', v: 'c1' }), '2': said(4, { s: 'none', v: 'c1' }) } };
    expect(answeredItems(row)?.map((item) => item.catId)).toEqual(['grocerySnacks', undefined, undefined]);
    expect(items[0].catId).toBe('c-old-custom');
    // nothing to show differently: the very same lines, so a screen has nothing to redraw
    const plain = [ITEMS[0], ITEMS[4]];
    expect(answeredItems({ items: plain, lineCats: { '1': said(4, { s: 'none', v: 'c1' }) } })).toBe(plain);
    expect(answeredItems({})).toBeUndefined();
  });
});

describe('what a receipt tells under its lines', () => {
  const lineCats = {
    '0': said(0, { s: 'none', v: 'c1' }),
    '1': { of: 'not-this-line', s: 'none' as const, v: 'c1' },
    '3': said(3, { s: 'failed', v: 'c1', n: 2, at: ago(HOUR) }),
    '4': said(4, { s: 'failed', v: 'c1', n: HAND_TRIES, at: ago(HOUR) }),
  };

  it('none fits, no answer yet, and no answer at the hard stop — which only another list lifts', () => {
    expect(lineNotes(receipt(lineCats), 'c1')).toEqual({ none: 1, failed: 1, stopped: 1 });
    expect(lineNotes(receipt(lineCats), 'c2')).toEqual({ none: 1, failed: 2, stopped: 0 });
    expect(lineNotes(receipt(lineCats))).toEqual({ none: 1, failed: 1, stopped: 1 });
    expect(lineNotes({})).toEqual({ none: 0, failed: 0, stopped: 0 });
  });
});

describe('whether the reader’s list still offers a key', () => {
  it('a built-in it holds, never an operator’s tombstone, another space’s own or a made-up key', () => {
    const offers = readerOffers(buildCatalog([], false));
    expect(offers('grocerySnacks')).toBe(true);
    expect(offers('madeUpKey')).toBe(false);
    const tombstone = { id: 'grocerySnacks', names: { en: 'Snacks', nl: 'Snacks', tr: 'Atıştırmalık' }, icon: 'cookie-outline', deleted: true };
    expect(readerOffers(buildCatalog([], false, [], { version: 1, categories: [tombstone], keywords: [] }))('grocerySnacks')).toBe(false);
  });
});

describe('a line asked without a valid answer', () => {
  it('is failed with its first try and the time of it', () => {
    expect(failedLineCat(ITEMS[0], undefined, 'c1', ago(0))).toEqual({ of: lineMark(ITEMS[0]), s: 'failed', v: 'c1', n: 1, at: ago(0) });
  });

  it('counts on under the same catalogue; starts afresh under a new one, once the line changed, or after an answer', () => {
    const before = said(0, { s: 'failed', v: 'c1', n: 2, at: ago(HOUR) });
    expect(failedLineCat(ITEMS[0], before, 'c1', ago(0)).n).toBe(3);
    expect(failedLineCat(ITEMS[0], said(0, { s: 'failed', v: 'c1' }), 'c1', ago(0)).n).toBe(2);
    expect(failedLineCat(ITEMS[0], before, 'c2', ago(0)).n).toBe(1);
    expect(failedLineCat({ ...ITEMS[0], totalCents: 1199 }, before, 'c1', ago(0)).n).toBe(1);
    expect(failedLineCat(ITEMS[0], said(0, { s: 'none', v: 'c1' }), 'c1', ago(0)).n).toBe(1);
  });
});
