import type { LinePreferenceRow, ReceiptItem, ReceiptPick } from '@/db/types';
import { linePreferenceId } from './feedIds';
import { merchantKey } from './merchantKey';

// what a space makes of a kind of receipt line, once a person of it filed one elsewhere than munni suggested. The
// reader's answer on the receipt (`lineCats`) is never touched by it: that one is the same for every space

/** a receipt as far as its shop goes */
export interface ShopOf {
  merchant?: string;
  source?: string;
}

/** the shop a preference holds for: the same product name is another thing in another shop */
export function shopOf(receipt: ShopOf): string {
  if (receipt.merchant?.trim()) return receipt.merchant.trim();
  return receipt.source && receipt.source !== 'photo' ? receipt.source : '';
}

/** one product under the spellings a shop prints it in: case, accents, punctuation and a count before the name differ
 *  between a photo and the shop's own list */
export function itemKey(name: string): string {
  return name
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^\d{1,3} ?x (?=\S)/, '');
}

const keyOf = (shop: string, item: string): string => `${merchantKey(shop)}\u0001${itemKey(item)}`;

export interface LinePreferences {
  /** the category this space files such a line under; undefined where nobody ever corrected one */
  of: (receipt: ShopOf, item: Pick<ReceiptItem, 'name'>) => string | undefined;
}

export const NO_LINE_PREFERENCES: LinePreferences = { of: () => undefined };

/** the keys are worked out here, never stored: a shop's name recognised better tomorrow finds the rows of today. Two rows
 *  that then mean the same line: the newer word counts */
export function linePreferences(rows: readonly LinePreferenceRow[]): LinePreferences {
  const byKey = new Map<string, { catId: string; stamp: string }>();
  for (const row of rows) {
    if (row.deleted !== 0 || !row.catId) continue;
    const key = keyOf(row.shop, row.item);
    const stamp = row.fieldVersions.catId ?? '';
    const before = byKey.get(key);
    if (!before || before.stamp < stamp) byKey.set(key, { catId: row.catId, stamp });
  }
  if (byKey.size === 0) return NO_LINE_PREFERENCES;
  return { of: (receipt, item) => byKey.get(keyOf(shopOf(receipt), item.name))?.catId };
}

/** a line a person filed elsewhere than munni suggested */
export interface LineCorrection {
  shop: string;
  item: string;
  catId: string;
}

/** `initial`: what the lines were filed under when the person began; `suggestions`: what munni suggested. A line left as
 *  it was, or put where munni suggested, teaches nothing */
export function correctionsOf(
  receipt: ShopOf & { items?: readonly ReceiptItem[] },
  picks: readonly ReceiptPick[],
  initial: readonly ReceiptPick[],
  suggestions: ReadonlyMap<number, string>,
): LineCorrection[] {
  const before = new Map(initial.map((pick) => [pick.line, pick.catId]));
  return picks.flatMap(({ line, catId }) => {
    const item = receipt.items?.[line];
    if (!item || !itemKey(item.name) || catId === before.get(line) || catId === suggestions.get(line)) return [];
    return [{ shop: shopOf(receipt), item: item.name, catId }];
  });
}

/** the same line corrected on two devices of a space is one row, and the newer word counts */
export const correctionRowId = (spaceId: string, { shop, item }: Pick<LineCorrection, 'shop' | 'item'>): string => linePreferenceId(spaceId, keyOf(shop, item));
