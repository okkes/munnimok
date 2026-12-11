import { describe, expect, it } from 'vitest';
import type { MatchRow } from './rowMatch';
import { CARD_MATCH_DAYS, MATCH_DAYS, fitsMatch, isIngCardRow, matchRows, titleLikeness } from './rowMatch';

const row = (id: string, date: string, amountCents: number, merchant: string, more: Partial<MatchRow> = {}): MatchRow => ({ id, date, amountCents, merchant, ...more });
const ids = <L extends MatchRow, R extends MatchRow>(result: ReturnType<typeof matchRows<L, R>>) => result.pairs.map((pair) => [pair.left.id, pair.right.id]);

describe('one payment told by two sources', () => {
  it('the same amount only: a cent off, or the other direction, is another payment', () => {
    const left = [row('a', '2026-06-10', -1250, 'Bakery')];
    expect(ids(matchRows(left, [row('x', '2026-06-10', -1250, 'BAKERY')]))).toEqual([['a', 'x']]);
    expect(matchRows(left, [row('x', '2026-06-10', -1251, 'BAKERY')]).pairs).toEqual([]);
    expect(matchRows(left, [row('x', '2026-06-10', 1250, 'BAKERY')]).pairs).toEqual([]);
  });

  it('dated up to three days apart, either way', () => {
    const left = [row('a', '2026-06-10', -1250, 'Bakery')];
    expect(MATCH_DAYS).toBe(3);
    expect(ids(matchRows(left, [row('x', '2026-06-13', -1250, 'BAKERY')]))).toEqual([['a', 'x']]);
    expect(ids(matchRows(left, [row('x', '2026-06-07', -1250, 'BAKERY')]))).toEqual([['a', 'x']]);
    expect(matchRows(left, [row('x', '2026-06-14', -1250, 'BAKERY')]).pairs).toEqual([]);
    expect(matchRows(left, [row('x', 'not a date', -1250, 'BAKERY')]).pairs).toEqual([]);
    expect(fitsMatch(left[0], row('x', '2026-06-13', -1250, ''))).toBe(true);
    expect(fitsMatch(left[0], row('x', '2026-06-14', -1250, ''))).toBe(false);
  });

  it('a card row may lie two weeks from its twin, whichever side it is on', () => {
    const left = [row('a', '2026-06-01', -4999, 'Webshop')];
    const right = [row('x', '2026-06-15', -4999, 'WEBSHOP')];
    expect(CARD_MATCH_DAYS).toBe(14);
    expect(matchRows(left, right).pairs).toEqual([]);
    expect(ids(matchRows(left, right, { wide: (r) => r.id === 'x' }))).toEqual([['a', 'x']]);
    expect(ids(matchRows(left, right, { wide: (r) => r.id === 'a' }))).toEqual([['a', 'x']]);
    expect(matchRows(left, [row('x', '2026-06-16', -4999, 'WEBSHOP')], { wide: () => true }).pairs).toEqual([]);
    expect(fitsMatch(left[0], right[0], true)).toBe(true);
  });

  it('knows an ING card by munni’s ING connector or by ING’s card export', () => {
    expect(isIngCardRow({}, { type: 'credit', partyType: 'credit', provider: 'ing-nl' })).toBe(true);
    expect(isIngCardRow({ importRef: 'ing:2026-06-01:-4999:abc:1' }, { type: 'credit' })).toBe(true);
    // ING's current-account export, another bank's card, a card the party calls a loan
    expect(isIngCardRow({ importRef: 'ing:2026-06-01:-4999:abc:1' }, { type: 'checking' })).toBe(false);
    expect(isIngCardRow({ importRef: 'BANKREF' }, { type: 'credit', provider: 'other-bank' })).toBe(false);
    expect(isIngCardRow({}, { type: 'credit', partyType: 'loan', provider: 'ing-nl' })).toBe(false);
    expect(isIngCardRow({}, undefined)).toBe(false);
  });

  it('the nearer day wins; the words only decide between rows as near', () => {
    const left = [row('a', '2026-06-10', -1250, 'Bagels and Beans')];
    // a word-for-word twin a day further loses to a stranger nearer by
    expect(ids(matchRows(left, [row('far', '2026-06-12', -1250, 'BAGELS AND BEANS'), row('near', '2026-06-11', -1250, 'PARKING')]))).toEqual([['a', 'near']]);
    expect(ids(matchRows(left, [row('other', '2026-06-11', -1250, 'PARKING'), row('bagels', '2026-06-11', -1250, 'BAGELS & BEANS')]))).toEqual([['a', 'bagels']]);
    // the description counts as words too
    expect(ids(matchRows(left, [row('p', '2026-06-11', -1250, 'CCV', { description: 'parking' }), row('b', '2026-06-11', -1250, 'CCV', { description: 'bagels' })]))).toEqual([['a', 'b']]);
  });

  it('candidates that differ yet score the same pair nothing — never a guess', () => {
    const left = [row('a', '2026-06-10', -1250, 'Shop')];
    const result = matchRows(left, [row('x', '2026-06-11', -1250, 'SHOP NORTH'), row('y', '2026-06-11', -1250, 'SHOP SOUTH')]);
    expect(result.pairs).toEqual([]);
    expect(result.leftOnly.map((r) => r.id)).toEqual(['a']);
    expect(result.rightOnly.map((r) => r.id)).toEqual(['x', 'y']);
    // two rows of one side that differ, after one row of the other: which one it is would be a guess
    expect(matchRows([row('a', '2026-06-10', -1250, 'Shop'), row('b', '2026-06-10', -1250, 'Shop', { description: 'Rotterdam' })], [row('x', '2026-06-10', -1250, 'SHOP')]).pairs).toEqual([]);
  });

  it('rows nothing tells apart are interchangeable: as many as the smaller side has pair, by id, whatever the order', () => {
    const left = [row('a2', '2026-06-10', -250, 'Coffee Bar'), row('a1', '2026-06-10', -250, 'Coffee Bar')];
    const right = [row('x3', '2026-06-10', -250, 'COFFEE BAR'), row('x1', '2026-06-10', -250, 'COFFEE BAR'), row('x2', '2026-06-10', -250, 'COFFEE BAR')];
    const twoOfThree = matchRows(left, right);
    expect(ids(twoOfThree)).toEqual([['a2', 'x2'], ['a1', 'x1']]);
    expect(twoOfThree.rightOnly.map((r) => r.id)).toEqual(['x3']);
    expect(ids(matchRows([...left].reverse(), [...right].reverse()))).toEqual([['a1', 'x1'], ['a2', 'x2']]);
    // one against two alike, and two alike against one
    expect(ids(matchRows([row('a', '2026-06-10', -1250, 'Shop')], [row('y', '2026-06-10', -1250, 'SHOP'), row('x', '2026-06-10', -1250, 'SHOP')]))).toEqual([['a', 'x']]);
    expect(ids(matchRows([row('b', '2026-06-10', -1250, 'Shop'), row('a', '2026-06-10', -1250, 'Shop')], [row('x', '2026-06-10', -1250, 'SHOP')]))).toEqual([['a', 'x']]);
    // rows that differ, each taking one of rows alike: every way round is as right
    const unlike = [row('x1', '2026-06-10', -250, 'COFFEE BAR NORTH'), row('x2', '2026-06-10', -250, 'COFFEE BAR SOUTH')];
    expect(ids(matchRows(left, unlike))).toEqual([['a2', 'x2'], ['a1', 'x1']]);
  });

  it('each row pairs once: the nearer claim wins, and the other row looks again among what is left', () => {
    const left = [row('a', '2026-06-10', -999, 'Gym'), row('b', '2026-06-11', -999, 'Gym')];
    const right = [row('x', '2026-06-11', -999, 'GYM'), row('y', '2026-06-13', -999, 'GYM')];
    // both want x; b is nearer to it, so a takes y once x is gone
    expect(ids(matchRows(left, right))).toEqual([['a', 'y'], ['b', 'x']]);
    // a lone claimant who loses keeps nothing
    const lone = matchRows([row('a', '2026-06-10', -999, 'Gym'), row('b', '2026-06-11', -999, 'Gym')], [row('x', '2026-06-11', -999, 'GYM')]);
    expect(ids(lone)).toEqual([['b', 'x']]);
    expect(lone.leftOnly.map((r) => r.id)).toEqual(['a']);
  });

  it('a pair the feature rules out is never made', () => {
    const left = [row('a', '2026-06-10', -1250, 'Bakery')];
    const right = [row('x', '2026-06-10', -1250, 'BAKERY'), row('y', '2026-06-11', -1250, 'BAKERY')];
    expect(ids(matchRows(left, right, { allowed: (_, r) => r.id !== 'x' }))).toEqual([['a', 'y']]);
  });

  it('says how sure each pair is and what the two sources tell differently', () => {
    const [same] = matchRows([row('a', '2026-06-10', -1250, 'Bakery', { description: 'Card payment' })], [row('x', '2026-06-10', -1250, 'BAKERY', { description: 'card  payment' })]).pairs;
    expect(same.confidence).toBe(1);
    expect(same.differences).toEqual([]);

    const [apart] = matchRows([row('a', '2026-06-10', -1250, 'Bakery', { description: 'Card payment' })], [row('x', '2026-06-13', -1250, 'Coffee')]).pairs;
    expect(apart.confidence).toBe(0.13);
    expect(apart.differences).toEqual([
      { field: 'date', left: '2026-06-10', right: '2026-06-13' },
      { field: 'description', left: 'Card payment', right: undefined },
      { field: 'counterparty', left: 'Bakery', right: 'Coffee' },
    ]);
  });

  it('titles are alike by the words they share', () => {
    expect(titleLikeness('Lunch at Bagels', 'BAGELS & BEANS AMSTERDAM')).toBeCloseTo(1 / 3, 5);
    expect(titleLikeness('Albert Heijn', 'ALBERT HEIJN 1234 UTRECHT')).toBe(1);
    expect(titleLikeness('', 'anything')).toBe(0);
  });
});
