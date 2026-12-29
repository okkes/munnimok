import { describe, expect, it } from 'vitest';
import type { LinePreferenceRow } from '@/db/types';
import { correctionRowId, correctionsOf, itemKey, linePreferences } from './linePreferences';

const row = (item: string, catId: string, over: Partial<LinePreferenceRow> & { stamp?: string } = {}): LinePreferenceRow => {
  const { stamp = '1', ...rest } = over;
  return { id: `${item}-${stamp}`, spaceId: 's1', shop: 'Corner Shop', item, catId, deleted: 0, fieldVersions: { catId: stamp }, ...rest };
};

describe('which receipt lines a space’s preference holds for', () => {
  it.each([
    ['Test Tea', 'TEST  TEA'],
    ['Crème-Brûlée', 'creme brulee'],
    ['2x Test Tea', 'test tea'],
    ['3 X Test Tea', 'Test Tea.'],
  ])('“%s” and “%s” are one product', (a, b) => {
    expect(itemKey(a)).toBe(itemKey(b));
  });

  it.each([
    ['Test Tea', 'Test Tea Green'],
    ['Oil 5W30', 'Oil 5W40'],
    ['Milk 1L', 'Milk 2L'],
    ['7 Spices', 'Spices'],
  ])('“%s” and “%s” are two', (a, b) => {
    expect(itemKey(a)).not.toBe(itemKey(b));
  });

  it('it holds in its own shop, however that shop is spelled, and in no other', () => {
    const preferences = linePreferences([row('Pizza', 'groceryReadyMeals')]);
    expect(preferences.of({ merchant: 'CORNER SHOP 1234 UTRECHT' }, { name: 'PIZZA' })).toBe('groceryReadyMeals');
    expect(preferences.of({ merchant: 'Trattoria' }, { name: 'Pizza' })).toBeUndefined();
    expect(preferences.of({ source: 'photo' }, { name: 'Pizza' })).toBeUndefined();
    // a receipt that names no shop has lines of its own kind
    expect(linePreferences([row('Pizza', 'tips', { shop: '' })]).of({ source: 'photo' }, { name: 'Pizza' })).toBe('tips');
  });

  it('the newer word counts where two rows came to mean one line; a removed row says nothing', () => {
    const rows = [row('Test Tea', 'new', { stamp: '3' }), row('TEST TEA', 'old', { stamp: '2' }), row('Soap', 'gone', { deleted: 1 })];
    for (const given of [rows, [...rows].reverse()]) {
      const preferences = linePreferences(given);
      expect(preferences.of({ merchant: 'Corner Shop' }, { name: 'Test Tea' })).toBe('new');
      expect(preferences.of({ merchant: 'Corner Shop' }, { name: 'Soap' })).toBeUndefined();
    }
  });
});

describe('what a person corrected on a receipt', () => {
  const receipt = { merchant: 'Corner Shop', source: 'photo', items: ['Tea', 'Soap', 'Bread', 'Stamps'].map((name) => ({ name, totalCents: 100 })) };
  const pick = (line: number, catId: string) => ({ line, catId, amountCents: 100 });

  it('is a line filed elsewhere than suggested, or filed where nothing was; a suggestion taken over is not', () => {
    const suggestions = new Map([[0, 'drinks'], [1, 'household'], [2, 'bread']]);
    const picks = [pick(0, 'coffee'), pick(1, 'household'), pick(3, 'post')];
    expect(correctionsOf(receipt, picks, [], suggestions)).toEqual([
      { shop: 'Corner Shop', item: 'Tea', catId: 'coffee' },
      { shop: 'Corner Shop', item: 'Stamps', catId: 'post' },
    ]);
  });

  it('opened again, only what the person changes now counts, whatever is suggested by then', () => {
    const suggestions = new Map([[0, 'drinks'], [1, 'household']]);
    const initial = [pick(0, 'coffee'), pick(1, 'tools')];
    expect(correctionsOf(receipt, [pick(0, 'coffee'), pick(1, 'garden')], initial, suggestions)).toEqual([{ shop: 'Corner Shop', item: 'Soap', catId: 'garden' }]);
  });

  it('the same line in one space is one row; another space, shop or product is another', () => {
    const id = correctionRowId('s1', { shop: 'Corner Shop', item: 'Tea' });
    expect(correctionRowId('s1', { shop: 'CORNER SHOP 1234', item: '2x TEA' })).toBe(id);
    const others = [correctionRowId('s2', { shop: 'Corner Shop', item: 'Tea' }), correctionRowId('s1', { shop: 'Other', item: 'Tea' }), correctionRowId('s1', { shop: 'Corner Shop', item: 'Soap' })];
    expect(new Set([id, ...others]).size).toBe(4);
  });
});
