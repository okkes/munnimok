import { describe, expect, it } from 'vitest';
import { FLOOR_STAMP, STAMP_ROOM } from '@/sync/hlc';
import { copiedWords, countsIn, movedTicks, movedWords, newTicks, onlyTicks, onlyValues, pickIn, ruledWrites, tickFields, tickWrites, tickedIn, valuesIn } from './tickSet';

const T1 = '000000100-0000-devA';
const T2 = '000000200-0000-devB';
/** a row whose every field was written at one stamp, but for those named */
const rowOf = (fields: Record<string, unknown>, stamps: Record<string, string> = {}) => ({
  ...fields,
  fieldVersions: { ...Object.fromEntries(Object.keys(fields).map((field) => [field, T1])), ...stamps },
});

describe('a set kept member by member', () => {
  it('reads as everything, or as the ticked members alone; a cleared one is no member, and one without a word neither', () => {
    expect(pickIn({}, 'cats')).toBeNull();
    expect(pickIn(newTicks('cats', null), 'cats')).toBeNull();
    expect(pickIn({ ...newTicks('cats', ['b', 'a', '']), 'cats/c': 0, 'cats/d': null, 'catsup/e': 1 }, 'cats')).toEqual(['', 'a', 'b']);
    expect(pickIn(newTicks('cats', []), 'cats')).toEqual([]);
    // cleared on another device while this one chose everything
    expect(pickIn({ cats: 'all', 'cats/a': 1, 'cats/b': 0 }, 'cats')).toEqual(['a']);
  });

  it('writes the changed members only', () => {
    const row = rowOf(newTicks('cats', ['a', 'b']));
    expect(tickWrites(row, 'cats', { base: ['a', 'b'], draft: ['b', 'c'], offered: [] })).toEqual({ now: { 'cats/a': 0, 'cats/c': 1 }, held: new Map() });
    expect(tickWrites(row, 'cats', { base: ['a', 'b'], draft: ['b', 'a'], offered: [] })).toEqual({ now: {}, held: new Map() });
    expect(tickWrites(row, 'cats', { base: null, draft: null, offered: ['a'] })).toEqual({ now: {}, held: new Map() });
  });

  it('out of everything: the cleared one now, the others right behind the word that held them', () => {
    const row = rowOf(newTicks('cats', null));
    expect(tickWrites(row, 'cats', { base: null, draft: ['a', 'b'], offered: ['a', 'b', 'c'] })).toEqual({
      now: { cats: 'some', 'cats/c': 0 },
      held: new Map([[`${T1}~w`, { 'cats/a': 1, 'cats/b': 1 }]]),
    });
    // a set nobody ever wrote is everything too
    const [stamp] = [...tickWrites({}, 'cats', { base: null, draft: ['a'], offered: ['a', 'b'] }).held.keys()];
    expect(stamp).toBe(`${FLOOR_STAMP}~w`);
  });

  it('a list whose members are all gone reads as everything on screen: what is ticked then is written as ticked now', () => {
    const row = rowOf({ ...newTicks('cats', ['gone']), 'cats/a': 0 }, { 'cats/a': T2 });
    expect(tickWrites(row, 'cats', { base: null, draft: ['a'], offered: ['a', 'b'] })).toEqual({ now: { cats: 'some', 'cats/a': 1, 'cats/b': 0 }, held: new Map() });
  });

  it('everything again: the missing ones ticked, and a cleared one that is no longer offered loses its word', () => {
    const row = rowOf({ ...newTicks('cats', ['a']), 'cats/b': 0, 'cats/gone': 0 });
    expect(tickWrites(row, 'cats', { base: ['a'], draft: null, offered: ['a', 'b'] }).now).toEqual({ cats: 'all', 'cats/b': 1, 'cats/gone': null });
  });

  it('a stamp without room behind it is not made longer', () => {
    const full = `${T1}${'~'.repeat(STAMP_ROOM - T1.length)}`;
    const row = rowOf(newTicks('cats', null), { cats: full });
    expect(tickWrites(row, 'cats', { base: null, draft: ['a'], offered: ['a'] })).toEqual({ now: { cats: 'some', 'cats/a': 1 }, held: new Map() });
  });

  it('members that became others take their ticks along, in a chain too; nothing else is written', () => {
    const row = { ...newTicks('cats', ['a', 'b', 'x']), 'cats/c': 0 };
    const moves = new Map([['a', 'b'], ['b', 'c'], ['c', 'd']]);
    expect(movedTicks(row, 'cats', moves)).toEqual({ 'cats/a': null, 'cats/b': 1, 'cats/c': 1 });
    expect(tickedIn({ ...row, ...movedTicks(row, 'cats', moves) }, 'cats')).toEqual(['b', 'c', 'x']);
    expect(movedTicks(row, 'cats', new Map([['c', 'd']]))).toEqual({});
  });
});

describe('a set that follows a rule until a person picks', () => {
  const RULE = ['a', 'b'];
  const counted = (row: object) => ['a', 'b', 'c', 'd'].filter((member) => countsIn(row, 'pool', member, RULE.includes(member)));
  /** the row after one write of this moment, by the rule that every field keeps its newest word */
  const after = (row: ReturnType<typeof rowOf>, { now, held }: ReturnType<typeof ruledWrites>, stamp: string) => {
    const next = { ...row, fieldVersions: { ...row.fieldVersions } } as Record<string, unknown> & { fieldVersions: Record<string, string> };
    for (const [at, fields] of [...held, [stamp, now] as const]) {
      for (const [field, value] of Object.entries(fields)) {
        if (at <= (next.fieldVersions[field] ?? '')) continue;
        next[field] = value;
        next.fieldVersions[field] = at;
      }
    }
    return next;
  };

  const T3 = '000000300-0000-devA';
  const pick = (row: object, base: string[], draft: string[], ruled = false) => ruledWrites(row, 'pool', { base, draft, ruled });

  it('reads what the rule takes, or the ticked members alone; a word on one member counts beside the rule', () => {
    expect(counted({})).toEqual(['a', 'b']);
    expect(countsIn(undefined, 'pool', 'a', true)).toBe(true);
    expect(counted(newTicks('pool', null))).toEqual(['a', 'b']);
    expect(counted(newTicks('pool', []))).toEqual([]);
    expect(counted(newTicks('pool', ['b', 'c']))).toEqual(['b', 'c']);
    expect(counted({ pool: 'all', 'pool/c': 1, 'pool/a': 0 })).toEqual(['b', 'c']);
    // a word taken back: as the rule has it
    expect(counted({ pool: 'some', 'pool/a': null, 'pool/c': null, 'pool/d': 1 })).toEqual(['a', 'd']);
  });

  it('out of the rule: the changes now, what the rule held right behind it, and no word on what was not touched', () => {
    const row = rowOf(newTicks('pool', null));
    const writes = pick(row, ['a', 'b'], ['b', 'c']);
    expect(writes).toEqual({ now: { pool: 'some', 'pool/a': 0, 'pool/c': 1 }, held: new Map([[`${T1}~w`, { 'pool/b': 1 }]]) });
    expect(counted(after(row, writes, T2))).toEqual(['b', 'c']);
    expect(pick(row, ['a', 'b'], ['b', 'a'])).toEqual({ now: {}, held: new Map() });
  });

  it('between two picks only the members that changed are written', () => {
    expect(pick(rowOf(newTicks('pool', ['a', 'b'])), ['a', 'b'], ['b', 'c'])).toEqual({ now: { 'pool/a': 0, 'pool/c': 1 }, held: new Map() });
  });

  it('back to the rule: what the person changed now, every other word right behind itself, and a pick after that holds what was picked alone', () => {
    const row = rowOf({ ...newTicks('pool', ['a', 'c']), 'pool/b': 0, 'pool/d': 0 });
    const back = pick(row, ['a', 'c'], ['a', 'b'], true);
    expect(back).toEqual({ now: { pool: 'all', 'pool/b': null, 'pool/c': null }, held: new Map([[`${T1}~w`, { 'pool/a': null, 'pool/d': null }]]) });
    const ruled = after(row, back, T2);
    expect(counted(ruled)).toEqual(['a', 'b']);
    expect(counted(after(ruled as never, pick(ruled, ['a', 'b'], ['b', 'd']), T3))).toEqual(['b', 'd']);
    // the rule already, and nobody's word in the way: nothing to write
    expect(pick(rowOf({}), ['a', 'b'], ['a', 'b'], true).now).toEqual({});
  });

  it('a change of another device stands beside a return to the rule, whichever came first', () => {
    const row = rowOf(newTicks('pool', ['a', 'b', 'c']));
    const back = pick(row, ['a', 'b', 'c'], ['a', 'b'], true);
    const other = pick(row, ['a', 'b', 'c'], ['b', 'c', 'd']);
    expect(counted(after(after(row, back, T2) as never, other, T3))).toEqual(['b', 'd']);
    expect(counted(after(after(row, other, T2) as never, back, T3))).toEqual(['b', 'd']);
  });

  it('a set taken out of the rule and back does not empty the list another device made of it meanwhile', () => {
    const row = rowOf(newTicks('pool', null));
    const out = after(row, pick(row, ['a', 'b'], ['a', 'b', 'c']), T2);
    const back = pick(out, ['a', 'b', 'c'], ['a', 'b'], true);
    const here = after(out as never, back, '000000201-0000-devB');
    expect(counted(after(here as never, pick(row, ['a', 'b'], ['b']), T3))).toEqual(['b']);
  });

  it('members that became others take their word along, a cleared one too, and never over the other’s own', () => {
    const moves = new Map([['a', 'c']]);
    expect(movedWords(newTicks('pool', ['a', 'b']), 'pool', moves)).toEqual({ 'pool/a': null, 'pool/c': 1 });
    expect(movedWords({ pool: 'all', 'pool/a': 0 }, 'pool', moves)).toEqual({ 'pool/a': null, 'pool/c': 0 });
    expect(movedWords({ pool: 'some', 'pool/a': 0, 'pool/c': 1 }, 'pool', moves)).toEqual({ 'pool/a': null });
    expect(movedWords(newTicks('pool', null), 'pool', moves)).toEqual({});
  });
});

describe('a set replaced as a whole, on the row as it stands', () => {
  it('ticks: a member that is gone is cleared, one nobody ticked is not named', () => {
    expect(tickFields('paid', ['a', 'b'])).toEqual({ 'paid/a': 1, 'paid/b': 1 });
    expect(onlyTicks({ 'paid/a': 1, 'paid/b': 1, 'paid/c': 0, 'paid/d': null }, 'paid', ['b', 'e'])).toEqual({ 'paid/a': 0, 'paid/b': 1, 'paid/e': 1 });
    expect(onlyTicks(undefined, 'paid', [])).toEqual({});
  });
});

it('another row’s words are copied as they stand, and nothing the row said besides is left', () => {
  const from = { 'off/a': 1, 'off/b': 0, 'off/c': null };
  expect(copiedWords(from, { 'off/b': 1, 'off/d': 1, 'off/e': null }, 'off')).toEqual({ 'off/a': 1, 'off/b': 0, 'off/d': null });
  expect(copiedWords(from, undefined, 'off')).toEqual({ 'off/a': 1, 'off/b': 0 });
  expect(copiedWords(undefined, { 'off/d': 1 }, 'off')).toEqual({ 'off/d': null });
});

describe('a set whose members carry a value', () => {
  const row = { 'given/b': 200, 'given/a': 100, 'given/c': null, 'given/d': undefined, 'givenup/e': 5 };

  it('reads the members that are there, in one order on every device', () => {
    expect([...valuesIn<number>(row, 'given')]).toEqual([['a', 100], ['b', 200]]);
    expect(valuesIn(null, 'given').size).toBe(0);
  });

  it('replaced: what is no longer there is null, never left out', () => {
    expect(onlyValues(row, 'given', new Map([['b', 300], ['f', 1]]))).toEqual({ 'given/a': null, 'given/b': 300, 'given/f': 1 });
    expect(onlyValues(row, 'given', new Map())).toEqual({ 'given/a': null, 'given/b': null });
    expect(onlyValues(undefined, 'given', new Map())).toEqual({});
  });
});
