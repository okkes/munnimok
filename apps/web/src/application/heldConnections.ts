import type { StorageBackend } from '@/db/backend';

// A connection on hold after a restore is something only the server knows. The device keeps the word from whichever
// answer last carried it, so that Home can tell the person without a request of its own. No React and no page context
// in here: a sync round reads it too

/** ids of this identity's connections the server last said are on hold; the store is one person's, and so is this */
export const HELD_CONNECTIONS_KEY = 'heldConnections';

type Meta = Pick<StorageBackend, 'metaGet'>;

export interface HeldWord {
  connectionId: string;
  held?: boolean;
}

export interface HeldHead {
  /** on one head of a round's answer: which of the person's connections are on hold; absent on every other head */
  heldConnections?: readonly string[] | null;
}

async function remembered(store: Meta): Promise<string[]> {
  const value = (await store.metaGet(HELD_CONNECTIONS_KEY))?.value;
  return Array.isArray(value) ? (value as string[]) : [];
}

/** whether the server last named any connection as waiting, standing or not: enough to leave a restore's notice */
export const knowsOfHeld = async (store: Meta): Promise<boolean> => (await remembered(store)).length > 0;

/** the connections on hold that still stand: one removed or ended on any device is gone with its row, whatever was remembered */
export async function heldConnections(store: Meta & Pick<StorageBackend, 'allRows'>): Promise<ReadonlySet<string>> {
  const held = new Set(await remembered(store));
  if (held.size === 0) return held;
  const standing = (await store.allRows('storeConn')).filter((row) => row.deleted === 0 && row.status !== 'ended');
  return new Set(standing.map((row) => row.id).filter((id) => held.has(id)));
}

// every screen that reads it redraws on a write: only a change is written
async function change(store: StorageBackend, next: (now: readonly string[]) => Iterable<string>): Promise<void> {
  await store.transact(['meta'], async (tx) => {
    const now = await remembered(tx);
    const ids = [...new Set(next(now))].sort((a, b) => a.localeCompare(b));
    if (ids.join(' ') === now.join(' ')) return;
    if (ids.length === 0) await tx.metaDelete(HELD_CONNECTIONS_KEY);
    else await tx.metaPut(HELD_CONNECTIONS_KEY, ids);
  });
}

let words = 0;
const spokenAt = new Map<string, number>();

/** one connection's word: a fetch refused for its hold, the owner's "keep", a sign-in or a sync that went through */
export async function noteHeld(store: StorageBackend, connectionId: string, held: boolean): Promise<void> {
  words += 1;
  spokenAt.set(connectionId, words);
  await change(store, (now) => (held ? [...now, connectionId] : now.filter((id) => id !== connectionId)));
}

/** called before the list is asked for. What was said of a connection while the answer was on its way is newer than it */
export function listenForHeld(): (store: StorageBackend, rows: readonly HeldWord[]) => Promise<void> {
  const from = words;
  const newer = (id: string) => (spokenAt.get(id) ?? 0) > from;
  return (store, rows) =>
    change(store, (now) => [
      ...now.filter(newer),
      ...rows.filter((row) => row.held === true && !newer(row.connectionId)).map((row) => row.connectionId),
    ]);
}

/**
 * the same word from an ordinary sync round's heads; heads that say nothing of it leave what is remembered alone.
 * `heard` is taken before the heads are asked for, like before any list
 */
export async function followHeldConnections(store: StorageBackend, heads: readonly HeldHead[], heard = listenForHeld()): Promise<void> {
  const told = heads.flatMap((head) => (Array.isArray(head.heldConnections) ? [head.heldConnections as readonly string[]] : []));
  if (told.length > 0)
    await heard(
      store,
      told.flat().map((connectionId) => ({ connectionId, held: true })),
    );
}
