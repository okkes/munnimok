import type { StorageBackend } from '@/db/backend';
import type { SyncEngine } from '@/sync/engine';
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

/** changes the server does not hold: what waits to be sent, and what it refused and the device kept */
async function onlyHere(store: StorageBackend): Promise<number> {
  let count = (await store.outboxSpaceIds()).length;
  for (const key of await store.metaKeys()) {
    if (!key.startsWith(PARKED_PREFIX)) continue;
    const parked = (await store.metaGet(key))?.value;
    if (Array.isArray(parked)) count += parked.length;
  }
  return count;
}

/** sends what waits first — a whole round, so the answer is about now — and says whether a fresh start is safe */
export async function checkAfresh(store: StorageBackend, engine: Pick<SyncEngine, 'catchUp' | 'failedOnDevice'>): Promise<AfreshCheck> {
  const whole = await engine.catchUp();
  const count = await onlyHere(store);
  // a round that fails on this device itself is what a fresh start is for: waiting for it to work would wait for ever
  if (!whole && !engine.failedOnDevice()) return { state: 'unreachable', count };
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
    await store.emptySynced(isSyncState);
  } catch (err) {
    engine.resume();
    throw err;
  }
}
