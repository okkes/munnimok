import type { StorageBackend } from '@/db/backend';
import type { OutboxRow } from '@/db/types';
import { isScopeShaped } from '@/domain/eventIds';
import { heldKey, parkedKey } from './purge';
import { sendable } from './refused';
import type { ParkedRow } from './refused';
import type { SpaceRole } from './spaceAccess';

// a server set back on purpose: what this device had not sent yet could bring back exactly what was put away. Such a
// change leaves the queue and waits here, with its row untouched, until the person sends or discards it on the Sync page.
// Nothing else ends a hold: no round, no other restore

const HELD_PREFIX = heldKey('');
const PARKED_PREFIX = parkedKey('');

export interface HeldRecord {
  ops: ParkedRow[];
  /** rows ("entity:id") the set-back server no longer had: they stay for their held changes, and are sent whole or not at all */
  lacking: string[];
  /** the set-back server does not have the space itself: nothing is asked about it and nothing of it erased */
  absent?: boolean;
  /** a push from here may make that space again: it was this person's own */
  mine: boolean;
}

export const heldRowKey = (entity: string, entityId: string): string => `${entity}:${entityId}`;

export const isHeldKey = (key: string): boolean => key.startsWith(HELD_PREFIX);

export async function readHeld(store: StorageBackend, spaceId: string): Promise<HeldRecord | null> {
  const value = (await store.metaGet(heldKey(spaceId)))?.value as HeldRecord | undefined;
  return value && Array.isArray(value.ops) ? value : null;
}

export async function heldSpaceIds(store: StorageBackend): Promise<string[]> {
  return (await store.metaKeys()).filter(isHeldKey).map((key) => key.slice(HELD_PREFIX.length));
}

/** the spaces a set-back server does not have and this device keeps for their held changes */
export async function absentHeldIds(store: StorageBackend): Promise<string[]> {
  const ids: string[] = [];
  for (const id of await heldSpaceIds(store)) if ((await readHeld(store, id))?.absent) ids.push(id);
  return ids;
}

const joined = (prior: readonly ParkedRow[], more: readonly ParkedRow[]): ParkedRow[] => {
  const known = new Set(prior.map((op) => op.opId));
  return [...prior, ...more.filter((op) => !known.has(op.opId))];
};

/** adds to what a space holds, inside the caller's set; `mine` counts for a space that held nothing yet */
export async function addHeld(tx: StorageBackend, spaceId: string, more: { ops?: readonly ParkedRow[]; lacking?: readonly string[]; mine: boolean }): Promise<void> {
  const prior = await readHeld(tx, spaceId);
  await tx.metaPut(heldKey(spaceId), {
    ...prior,
    ops: joined(prior?.ops ?? [], more.ops ?? []),
    lacking: [...new Set([...(prior?.lacking ?? []), ...(more.lacking ?? [])])],
    mine: prior?.mine ?? more.mine,
  } satisfies HeldRecord);
}

async function setAbsent(tx: StorageBackend, spaceId: string, absent: boolean): Promise<void> {
  const record = await readHeld(tx, spaceId);
  if (record && (record.absent ?? false) !== absent) await tx.metaPut(heldKey(spaceId), { ...record, absent } satisfies HeldRecord);
}

/** whether the space is on the server, as the last round found it */
export async function markHeldAbsent(store: StorageBackend, spaceId: string, absent: boolean): Promise<void> {
  await store.transact(['meta'], async (tx) => setAbsent(tx, spaceId, absent));
}

async function unsentSpaces(tx: StorageBackend): Promise<string[]> {
  const parked = (await tx.metaKeys()).filter((key) => key.startsWith(PARKED_PREFIX)).map((key) => key.slice(PARKED_PREFIX.length));
  return [...new Set([...(await tx.outboxSpaceIds()), ...parked])];
}

/** everything this device has not sent leaves the queue and the refused changes: runs inside the set in which the
 *  device gives up the server it was in step with, so there is no moment at which any of it could still be sent.
 *  `stepped`: the spaces the server had taken something of; `awaiting`: those it lost before and the device keeps.
 *  The answer: the spaces that hold changes from here on and are still to be settled */
export async function holdUnsent(
  tx: StorageBackend,
  known: { stepped: ReadonlySet<string>; awaiting: ReadonlySet<string>; roles: Readonly<Record<string, SpaceRole>> },
): Promise<string[]> {
  const { awaiting } = known;
  for (const spaceId of await unsentSpaces(tx)) {
    const parked = ((await tx.metaGet(parkedKey(spaceId)))?.value as ParkedRow[] | undefined) ?? [];
    const ops = [...parked, ...(await tx.outboxBySpace(spaceId))];
    await tx.outboxDeleteBySpace(spaceId);
    await tx.metaDelete(parkedKey(spaceId));
    if (ops.length === 0) continue;
    // an account's or an event's rows once shared by the server are its to make again, as is another person's space
    const makable = !!(await tx.get('space', spaceId)) || (!known.stepped.has(spaceId) && isScopeShaped(spaceId));
    const mine = !awaiting.has(spaceId) && makable && (known.roles[spaceId] ?? 'owner') === 'owner';
    await addHeld(tx, spaceId, { ops, mine });
    if (awaiting.has(spaceId)) await setAbsent(tx, spaceId, true);
  }
  return (await heldSpaceIds(tx)).filter((id) => !awaiting.has(id));
}

/** what was queued for a space since the server was set back is held as well: the space itself went with the older state */
export async function holdQueued(store: StorageBackend, spaceId: string, mine: boolean): Promise<void> {
  await store.transact(['outbox', 'meta'], async (tx) => {
    const ops: OutboxRow[] = await tx.outboxBySpace(spaceId);
    if (ops.length === 0) return;
    await addHeld(tx, spaceId, { ops, mine });
    await tx.outboxDeleteBySpace(spaceId);
  });
}

/** back into the queue as they were: for a space that turns out to be read-only, whose queue is undone and said */
export async function releaseHeld(store: StorageBackend, spaceId: string): Promise<void> {
  await store.transact(['outbox', 'meta'], async (tx) => {
    const record = await readHeld(tx, spaceId);
    if (!record) return;
    for (const op of record.ops) await tx.outboxAdd(sendable(op));
    await tx.metaDelete(heldKey(spaceId));
  });
}
