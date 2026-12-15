import type { StorageBackend } from '@/db/backend';
import type { SyncEngine } from '@/sync/engine';

type Rounds = Pick<SyncEngine, 'getStatus' | 'onStatus' | 'lastRoundOk'>;

/** the transactions an opinion may be written into: all of them, or these alone */
export type Reach = 'all' | ReadonlySet<string>;

export interface WholeRounds {
  /** resolves once no round is running */
  ended: () => Promise<void>;
  /** every transaction once the last round reached its end; before that only what no other device holds, and the spaces
   *  are asked for again after the next whole round */
  reach: (spaceIds: readonly string[]) => Promise<Reach>;
  dispose: () => void;
}

/** the transactions that exist on this device alone: every field was written by a change still waiting to be sent */
async function onlyHere(store: StorageBackend): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const spaceId of await store.outboxSpaceIds()) {
    const unsent = (await store.outboxBySpace(spaceId)).filter((op) => op.entity === 'transaction');
    if (unsent.length === 0) continue;
    const own = new Set(unsent.map((op) => op.hlc));
    for (const tx of await store.bySpace('transaction', spaceId)) {
      if (Object.values(tx.fieldVersions).every((version) => own.has(version))) ids.add(tx.id);
    }
  }
  return ids;
}

// a round takes one space after the other: a bank's transaction can land before the space that says another device
// reviewed it. Whoever writes an opinion in between puts a reviewed transaction back in the review, on every device
export function wholeRounds(store: StorageBackend, engine: Rounds | null, again: (spaceId: string) => void): WholeRounds {
  const early = new Set<string>();
  const waiting = new Set<() => void>();
  let disposed = false;
  const release = () => {
    for (const resolve of waiting) resolve();
    waiting.clear();
  };
  const stop = engine?.onStatus((status) => {
    if (status === 'syncing') return;
    release();
    if (status !== 'idle' || !engine.lastRoundOk()) return;
    const asked = [...early];
    early.clear();
    for (const spaceId of asked) again(spaceId);
  });
  return {
    ended: async () => {
      if (disposed || engine?.getStatus() !== 'syncing') return;
      await new Promise<void>((resolve) => {
        waiting.add(resolve);
      });
    },
    reach: async (spaceIds) => {
      if (disposed) return new Set();
      if (!engine || engine.lastRoundOk()) return 'all';
      for (const spaceId of spaceIds) early.add(spaceId);
      return onlyHere(store);
    },
    dispose: () => {
      disposed = true;
      stop?.();
      release();
    },
  };
}
