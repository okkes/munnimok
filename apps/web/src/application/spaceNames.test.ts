import { describe, expect, it } from 'vitest';
import type { StorageBackend } from '@/db/backend';
import type { EventSpaceRow, SpaceRow } from '@/db/types';
import { readSpaceNames, spaceNameIn } from './spaceNames';

/** a store that holds only the given space rows */
const storeWith = (spaces: Record<string, Pick<SpaceRow, 'name' | 'deleted'>>): StorageBackend =>
  ({ get: async (_table: string, id: string) => spaces[id] }) as unknown as StorageBackend;

const link = (linkedSpaceId: string, spaceName?: string): EventSpaceRow =>
  ({ id: `link-${linkedSpaceId}`, spaceId: 'scope', eventId: 'ev-lake', linkedSpaceId, spaceName, deleted: 0 }) as EventSpaceRow;

describe('another space’s name', () => {
  it('is loading until the read answers, then the name or, without one this person may see, unavailable', async () => {
    const store = storeWith({ family: { name: 'Family', deleted: 0 } });
    expect(spaceNameIn(store, undefined, 'family')).toEqual({ state: 'loading' });
    const read = await readSpaceNames(store, [link('family'), link('flat')]);
    expect(spaceNameIn(store, read, 'family')).toEqual({ state: 'named', name: 'Family' });
    expect(spaceNameIn(store, read, 'flat')).toEqual({ state: 'unavailable' });
    expect(spaceNameIn(store, read, 'not-in-the-event')).toEqual({ state: 'unavailable' });
  });

  it('read once, is known at once to the next screen of the same store, and to no other store', async () => {
    const store = storeWith({ family: { name: 'Family', deleted: 0 } });
    await readSpaceNames(store, [link('family'), link('flat')]);
    expect(spaceNameIn(store, undefined, 'family')).toEqual({ state: 'named', name: 'Family' });
    expect(spaceNameIn(store, undefined, 'flat')).toEqual({ state: 'unavailable' });
    expect(spaceNameIn(storeWith({}), undefined, 'family')).toEqual({ state: 'loading' });
  });

  it('a space this device no longer holds is named as its link names it, by every later read and by what is remembered', async () => {
    const held: Record<string, Pick<SpaceRow, 'name' | 'deleted'>> = { family: { name: 'Family', deleted: 0 } };
    const store = storeWith(held);
    await readSpaceNames(store, [link('family', 'Family at the lake')]);
    expect(spaceNameIn(store, undefined, 'family')).toEqual({ state: 'named', name: 'Family' });
    held.family = { name: 'Family', deleted: 1 };
    const read = await readSpaceNames(store, [link('family', 'Family at the lake')]);
    expect(spaceNameIn(store, read, 'family')).toEqual({ state: 'named', name: 'Family at the lake' });
    expect(spaceNameIn(store, undefined, 'family')).toEqual({ state: 'named', name: 'Family at the lake' });
  });
});
