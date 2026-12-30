import type { StorageBackend } from '@/db/backend';
import { ENTITY_NAMES } from '@/db/types';
import type { SyncEngine } from '@/sync/engine';
import { readAwaiting, readRecovery } from '@/sync/generation';
import { heldSpaceIds, isHeldKey, readHeld } from '@/sync/held';
import { parkedKey } from '@/sync/purge';
import { isSyncState } from '@/sync/syncState';

// "Start this device afresh": the device's copy of what the server holds is emptied in one step and fetched again by
// the ordinary first sync. Nothing of the account or of another device is touched

const PARKED_PREFIX = parkedKey('');

export type AfreshCheck =
  /** everything made here is on the server */
  | { state: 'ready' }
  /** `count` changes exist on this device alone, and syncing cannot send them: a fresh start loses them */
  | { state: 'unsent'; count: number }
  /** no round with the server ends right now: an emptied device would have nothing to fill itself from */
  | { state: 'unreachable'; count: number };

/** changes the server does not hold: what waits to be sent, what it refused and the device kept, and what is held for
 *  the person's word since the server was set back */
async function onlyHere(store: StorageBackend): Promise<number> {
  let count = (await store.outboxSpaceIds()).length;
  for (const key of await store.metaKeys()) {
    if (!key.startsWith(PARKED_PREFIX)) continue;
    const parked = (await store.metaGet(key))?.value;
    if (Array.isArray(parked)) count += parked.length;
  }
  for (const spaceId of await heldSpaceIds(store)) count += (await readHeld(store, spaceId))?.ops.length ?? 0;
  // a space kept until the server lists it again exists nowhere else: every row of it is this device's alone
  for (const { spaceId } of await readAwaiting(store)) {
    if (await store.get('space', spaceId)) count += 1;
    for (const entity of ENTITY_NAMES) {
      if (entity !== 'space') count += await store.countBySpace(entity, spaceId);
    }
  }
  return count;
}

/** sends what waits first — a whole round, so the answer is about now — and says whether a fresh start is safe */
export async function checkAfresh(store: StorageBackend, engine: Pick<SyncEngine, 'catchUp' | 'failedOnDevice'>): Promise<AfreshCheck> {
  const whole = await engine.catchUp();
  // spaces not yet settled against a put-back server may hold what it lost: how much is known only once they are
  const unsettled = (await readRecovery(store))?.pending.length ?? 0;
  const count = (await onlyHere(store)) + unsettled;
  // a round that fails on this device itself is what a fresh start is for: waiting for it to work would wait for ever
  if ((!whole || unsettled > 0) && !engine.failedOnDevice()) return { state: 'unreachable', count };
  return count === 0 ? { state: 'ready' } : { state: 'unsent', count };
}

/**
 * Empties this device's copy; the caller starts the app again, and its first sync fills the copy. All or nothing:
 * when this throws, the copy is as it was.
 */
export async function startAfresh(store: StorageBackend, engine: Pick<SyncEngine, 'halt' | 'resume'>): Promise<void> {
  // no round may lay rows into a copy that is being emptied
  await engine.halt();
  try {
    // held changes go with the rows they belong to: without them, sending one later would make a row of a field or two
    await store.emptySynced((key) => isSyncState(key) || isHeldKey(key));
  } catch (err) {
    engine.resume();
    throw err;
  }
}
