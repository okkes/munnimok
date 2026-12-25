import type { StorageBackend } from '@/db/backend';
import type { OutboxRow } from '@/db/types';
import { decodeHlc } from './hlc';
import { parkedKey } from './purge';

const PARKED_PREFIX = parkedKey('');

/** a change kept aside; `refusedFor`: the code of the server's limit it ran into, when it named one */
export type ParkedRow = OutboxRow & { refusedFor?: string };

/** what is offered to the server again: the change as it was queued, without what this device noted on it */
export const sendable = (row: ParkedRow): OutboxRow => {
  const op: ParkedRow = { ...row };
  delete op.refusedFor;
  return op;
};

/** a change the server refused, as the Sync page names it: its kind and when it was made, never its row */
export interface RefusedChange {
  spaceId: string;
  opId: string;
  entity: string;
  /** when the change was made on its device; 0 when its stamp is unreadable */
  at: number;
  /** the server's limit it ran into, when the server named one */
  refusedFor?: string;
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
    const ops = ((await store.metaGet(key))?.value as ParkedRow[] | undefined) ?? [];
    for (const op of ops) {
      const change: RefusedChange = { spaceId: key.slice(PARKED_PREFIX.length), opId: op.opId, entity: op.entity, at: madeAt(op.hlc) };
      changes.push(op.refusedFor ? { ...change, refusedFor: op.refusedFor } : change);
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
