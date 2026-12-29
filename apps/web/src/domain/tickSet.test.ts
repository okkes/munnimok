import { describe, expect, it } from 'vitest';
import { FLOOR_STAMP, STAMP_ROOM } from '@/sync/hlc';
import { movedTicks, newTicks, pickIn, tickWrites, tickedIn } from './tickSet';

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
