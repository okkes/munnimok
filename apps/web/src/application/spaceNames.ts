import type { StorageBackend } from '@/db/backend';
import type { EventSpaceRow } from '@/db/types';

/** another space's name as a screen shows it: the read that would tell has not answered, the name, or the read answered
 *  with no name this person may see */
export type SpaceName = { state: 'loading' } | { state: 'named'; name: string } | { state: 'unavailable' };

export interface EventSpaceName {
  spaceId: string;
  /** the space's own name where this device holds it, else the name the link was written with */
  name?: string;
}

const LOADING: SpaceName = { state: 'loading' };
const UNAVAILABLE: SpaceName = { state: 'unavailable' };

/** what an answered read says of one space */
export const nameState = (name: string | undefined): SpaceName => (name === undefined ? UNAVAILABLE : { state: 'named', name });

// what this session's reads answered per space, so a later screen names it at once; per store, as a profile or sign-in
// opens a store of its own, and only in memory. Each read overwrites it, so a space left reads as the link names it
const SEEN = new WeakMap<StorageBackend, Map<string, string | undefined>>();

function seenOf(store: StorageBackend): Map<string, string | undefined> {
  let seen = SEEN.get(store);
  if (!seen) {
    seen = new Map();
    SEEN.set(store, seen);
  }
  return seen;
}

/** the names of an event's spaces: the space's own where this device holds it, else the name the link was written with */
export async function readSpaceNames(store: StorageBackend, links: readonly EventSpaceRow[]): Promise<EventSpaceName[]> {
  const seen = seenOf(store);
  const out: EventSpaceName[] = [];
  for (const link of links) {
    const held = await store.get('space', link.linkedSpaceId);
    const name = held?.deleted === 0 ? held.name : link.spaceName;
    seen.set(link.linkedSpaceId, name);
    out.push({ spaceId: link.linkedSpaceId, name });
  }
  return out;
}

/** one space's name from a read of names; until that read answers, what an earlier read this session said of it */
export function spaceNameIn(store: StorageBackend, read: readonly EventSpaceName[] | undefined, spaceId: string): SpaceName {
  if (read) return nameState(read.find((one) => one.spaceId === spaceId)?.name);
  const seen = SEEN.get(store);
  return seen?.has(spaceId) ? nameState(seen.get(spaceId)) : LOADING;
}
