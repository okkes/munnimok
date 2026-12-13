import type { StorageBackend } from '@/db/backend';
import { tryHomeAtNextStart } from '@/db/storeHome';
import type { SyncEngine } from '@/sync/engine';
import { parkedKey } from '@/sync/purge';

// "Start this device afresh": the device's copy of what the server holds is emptied in one step and fetched again by
// the ordinary first sync. Nothing of the account or of another device is touched

// what the server gives back, or the app works out again from what the server gives back. Every other key is the
// device's own — its lock, the chosen space, what was seen or dismissed here, changes the server refused — and stays:
// a key this list does not know is kept
const SYNC_STATE = new Set([
  'lastSyncAt',
  'spaceRoles',
  'feedReadableFrom',
  'feedAttention',
  'catalog',
  'catalogEtag',
  'connectorCatalogue',
  'receiptMatchFingerprint',
  'reservedCarryFingerprint',
  'reviewSuggest:fingerprint',
  'eventFollowPulled',
  'replacedRowsPulled',
  'eventFilesStripped',
  'fxRates',
]);
const SYNC_STATE_PREFIXES = ['syncCursor_', 'syncSnapshot_', 'undoPending_', 'evictedSpace_'];

export const isSyncState = (key: string): boolean => SYNC_STATE.has(key) || SYNC_STATE_PREFIXES.some((prefix) => key.startsWith(prefix));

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
export async function startAfresh(store: StorageBackend, engine: Pick<SyncEngine, 'halt' | 'resume'>, dbName: string): Promise<void> {
  // no round may lay rows into a copy that is being emptied
  await engine.halt();
  try {
    await store.emptySynced(isSyncState);
  } catch (err) {
    engine.resume();
    throw err;
  }
  try {
    // a phone on its fallback store goes back as soon as its fresh copy is confirmed, whatever its schedule said
    tryHomeAtNextStart(dbName);
  } catch {
    // the copy is emptied: a schedule that could not be written only means the way back keeps its own time
  }
}
