import type { StorageBackend } from '@/db/backend';
import type { OutboxRow } from '@/db/types';
import { decodeHlc } from './hlc';
import { parkedKey } from './purge';

const PARKED_PREFIX = parkedKey('');

/** a change the server refused, as the Sync page names it: its kind and when it was made, never its row */
export interface RefusedChange {
  spaceId: string;
  opId: string;
  entity: string;
  /** when the change was made on its device; 0 when its stamp is unreadable */
  at: number;
}

const madeAt = (hlc: string): number => {
  const wallMs = decodeHlc(hlc).wallMs;
  return Number.isFinite(wallMs) ? wallMs : 0;
};

/** every refused change of every space, newest first */
export async function readRefusedChanges(store: StorageBackend): Promise<RefusedChange[]> {
  const keys = (await store.metaKeys()).filter((key) => key.startsWith(PARKED_PREFIX));
  const changes: RefusedChange[] = [];
  for (const key of keys) {
    const ops = ((await store.metaGet(key))?.value as OutboxRow[] | undefined) ?? [];
    for (const op of ops) {
      changes.push({ spaceId: key.slice(PARKED_PREFIX.length), opId: op.opId, entity: op.entity, at: madeAt(op.hlc) });
    }
  }
  return changes.sort((a, b) => b.at - a.at);
}

/** the person let a refused change go: it stays on this device only and is never offered to the server again */
export async function dismissRefusedChange(store: StorageBackend, spaceId: string, opId: string): Promise<void> {
  await store.transact(['meta'], async (tx) => {
    const ops = ((await tx.metaGet(parkedKey(spaceId)))?.value as OutboxRow[] | undefined) ?? [];
    const kept = ops.filter((op) => op.opId !== opId);
    if (kept.length === 0) await tx.metaDelete(parkedKey(spaceId));
    else await tx.metaPut(parkedKey(spaceId), kept);
  });
}
