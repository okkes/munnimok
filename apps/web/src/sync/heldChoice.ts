import type { StorageBackend } from '@/db/backend';
import { ENTITY_NAMES } from '@/db/types';
import type { EntityName, OutboxRow } from '@/db/types';
import { cursorKey, snapshotKey } from './drain';
import { readAwaiting, readRecovery } from './generation';
import { heldRowKey, heldSpaceIds, holdLater, readHeld } from './held';
import type { HeldRecord } from './held';
import { decodeHlc } from './hlc';
import { unstampWrites } from './merge';
import { heldKey, purgeSpaceData, undoKey } from './purge';
import { nameOf, opsFor } from './recovery';
import type { Row } from './recovery';
import { sendable } from './refused';

// what the person decides about the changes held since the server was set back (sync/held.ts), one space at a time.
// Each answer is one set: a cut in the middle leaves the hold as it was

/** a held change as the Sync page names it: its kind and when it was made, never its row; one per row, as one change of
 *  the person is several ops */
export interface HeldChange {
  key: string;
  entity: string;
  /** 0 when its stamp is unreadable */
  at: number;
}

export interface HeldSpace {
  spaceId: string;
  /** '' where nothing names it */
  name: string;
  /** false: the server has no such space for this person, and a push from here would not make it theirs again */
  sendable: boolean;
  /** the server does not have the space: discarding takes it off this device */
  leaves: boolean;
  /** newest first */
  changes: HeldChange[];
}

const KNOWN: ReadonlySet<string> = new Set(ENTITY_NAMES);

const madeAt = (hlc: string): number => {
  const { wallMs } = decodeHlc(hlc);
  return Number.isFinite(wallMs) ? wallMs : 0;
};

function changesOf(record: HeldRecord): HeldChange[] {
  const byRow = new Map<string, HeldChange>();
  const lacking = new Set(record.lacking);
  for (const op of record.ops) {
    const key = heldRowKey(op.entity, op.entityId);
    const at = madeAt(op.hlc);
    const known = byRow.get(key)?.at ?? at;
    // a row the server lacks may hold later changes too: listed as from before, it is told by its first
    byRow.set(key, { key, entity: op.entity, at: lacking.has(key) ? Math.min(known, at) : Math.max(known, at) });
  }
  const changes = [...byRow.values()];
  changes.sort((a, b) => b.at - a.at);
  return changes;
}

/** the spaces with something to decide: until one is settled against the server, what its rows come to is not known */
async function decidable(store: StorageBackend): Promise<string[]> {
  const ids = await heldSpaceIds(store);
  if (ids.length === 0) return [];
  const pending = new Set((await readRecovery(store))?.pending);
  return ids.filter((id) => !pending.has(id));
}

export async function readHeldSpaces(store: StorageBackend): Promise<HeldSpace[]> {
  const spaces: HeldSpace[] = [];
  const awaited = new Set((await readAwaiting(store)).map((entry) => entry.spaceId));
  for (const spaceId of await decidable(store)) {
    const record = await readHeld(store, spaceId);
    if (!record) continue;
    const absent = record.absent ?? false;
    spaces.push({ spaceId, name: await nameOf(store, spaceId), sendable: !absent || record.mine, leaves: absent && !awaited.has(spaceId), changes: changesOf(record) });
  }
  return spaces;
}

/** how many changes wait for the person's word, over every space */
export async function countHeld(store: StorageBackend): Promise<number> {
  let count = 0;
  for (const spaceId of await decidable(store)) {
    const record = await readHeld(store, spaceId);
    if (record) count += changesOf(record).length;
  }
  return count;
}

interface RowRef {
  entity: EntityName;
  entityId: string;
}

/** the rows a hold is about: those with held changes, and those the server had no longer */
function rowsOf(record: HeldRecord): Map<string, RowRef> {
  const rows = new Map<string, RowRef>();
  for (const { entity, entityId } of record.ops) if (KNOWN.has(entity)) rows.set(heldRowKey(entity, entityId), { entity: entity as EntityName, entityId });
  for (const key of record.lacking) {
    const at = key.indexOf(':');
    rows.set(key, { entity: key.slice(0, at) as EntityName, entityId: key.slice(at + 1) });
  }
  return rows;
}

/** the stamps of what was written after the server was set back and still waits on its own: it is sent as it is */
const waitingStamps = async (tx: StorageBackend, spaceId: string): Promise<Set<string>> => new Set((await tx.outboxBySpace(spaceId)).map((op) => op.hlc));

/** a row the server lacks goes whole, as a recovery sends one: the changed fields alone would be no row */
async function wholeRow(tx: StorageBackend, spaceId: string, { entity, entityId }: RowRef, waiting: ReadonlySet<string>): Promise<OutboxRow[] | null> {
  const row = (await tx.get(entity, entityId)) as unknown as Row | undefined;
  if (!row) return null;
  const fields = Object.keys(row.fieldVersions).filter((field) => row.fieldVersions[field] && !waiting.has(row.fieldVersions[field]));
  return opsFor(entity, row, fields, spaceId);
}

/** queued again with the stamps they were made with, so what was written on the server after them still wins; false:
 *  nothing is held, or the server would not take the space from here */
export async function sendHeld(store: StorageBackend, spaceId: string): Promise<boolean> {
  let queued = false;
  await store.transact([...ENTITY_NAMES, 'outbox', 'meta'], async (tx) => {
    await holdLater(tx, spaceId);
    const record = await readHeld(tx, spaceId);
    if (!record || (record.absent && !record.mine)) return;
    const rows = rowsOf(record);
    const waiting = await waitingStamps(tx, spaceId);
    const whole = new Set<string>();
    for (const key of record.lacking) {
      const ops = await wholeRow(tx, spaceId, rows.get(key) as RowRef, waiting);
      if (!ops) continue;
      whole.add(key);
      for (const op of ops) await tx.outboxAdd(op);
    }
    for (const op of record.ops) if (!whole.has(heldRowKey(op.entity, op.entityId))) await tx.outboxAdd(sendable(op));
    await tx.metaDelete(heldKey(spaceId));
    queued = true;
  });
  return queued;
}

async function letGo(tx: StorageBackend, spaceId: string, record: HeldRecord): Promise<void> {
  const own = new Set(record.ops.map((op) => op.hlc));
  const lacking = new Set(record.lacking);
  const rows = rowsOf(record);
  for (const [key, { entity, entityId }] of rows) {
    // gone at once: edited before the next pull, it would go up as part of a row. Should the server have it by now,
    // that pull brings it
    if (lacking.has(key)) {
      await tx.deleteRow(entity, entityId);
      rows.delete(key);
      continue;
    }
    const row = (await tx.get(entity, entityId)) as unknown as Row | undefined;
    if (!row) continue;
    await tx.put(entity, unstampWrites(row, own));
  }
  const pending = ((await tx.metaGet(undoKey(spaceId)))?.value as string[] | undefined) ?? [];
  await tx.metaPut(undoKey(spaceId), [...new Set([...pending, ...rows.keys()])]);
  await tx.metaDelete(cursorKey(spaceId));
  // a snapshot cut short would go on at the page it stopped: the rows before it would keep their unstamped fields
  await tx.metaDelete(snapshotKey(spaceId));
  await tx.metaDelete(heldKey(spaceId));
}

/** the held changes are gone and their rows follow the server: its values are laid back by the next round's pull from
 *  the start, the way an undone change goes (engine settleUndo). A space the server does not have leaves the device */
export async function discardHeld(store: StorageBackend, spaceId: string): Promise<void> {
  await store.transact([...ENTITY_NAMES, 'outbox', 'meta'], async (tx) => {
    await holdLater(tx, spaceId);
    const record = await readHeld(tx, spaceId);
    if (!record) return;
    // a space an earlier restore lost is the only copy there is: it is kept, and just the held changes go
    const awaited = (await readAwaiting(tx)).some((entry) => entry.spaceId === spaceId);
    if (record.absent && !awaited) await purgeSpaceData(tx, spaceId);
    else await letGo(tx, spaceId, record);
  });
}
