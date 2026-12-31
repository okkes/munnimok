import { knowsOfHeld } from '@/application/heldConnections';
import type { StorageBackend } from '@/db/backend';
import { ACCESS_AS_OF_BACKUP } from './backend';
import type { ServerRestore } from './backend';
import { cursorKey, snapshotKey } from './drain';
import { heldSpaceIds, holdUnsent } from './held';
import type { SpaceRole } from './spaceAccess';

// #829: a device is in step with ONE database of the server: its cursors count that database's changes, and a change it
// no longer queues is one that database took. A database put back from a backup is another one. The server names the
// one that answers, the device keeps the name it is in step with, and a difference starts the work in sync/recovery.ts

/** the database this device's cursors belong to */
export const GENERATION_KEY = 'serverGeneration';
/** the spaces still to settle against a database that was put back */
export const RECOVERY_KEY = 'syncRecovery';
/** what the put-back server no longer lists and this device keeps until it does */
export const AWAITING_KEY = 'awaitingServer';
/** what a settled recovery did, until the person has read it */
export const RESTORED_KEY = 'serverRestored';
/** the spaces this identity deleted, with the stamp of each delete: a backup from before one brings the space back */
export const DELETED_HERE_KEY = 'spacesDeletedHere';

/** how a database that was never put back is named */
export const NO_GENERATION = '0';

const CURSOR = cursorKey('');
const SNAPSHOT = snapshotKey('');

/** recover: the devices send back what they still hold and the server lost; rollback: the newer state was put away on
 *  purpose, and the devices follow the server */
export type RestoreMode = 'recover' | 'rollback';

export interface RestoreTally {
  /** rows this device queued for the server again */
  sent: number;
  /** rows that went back to what the server holds */
  taken: number;
  /** names of what stays on this device only; '' where it has none */
  kept: string[];
  /** names of what left this device with a rollback */
  removed: string[];
  /** the person owns a shared space, and people or devices taken out of it since the backup may be back */
  checkAccess?: boolean;
}

export interface Recovery extends RestoreTally {
  generation: string;
  mode: RestoreMode;
  /** the spaces this device was in step with and has not settled yet */
  pending: string[];
  /** those of them this identity owned when the server was put back */
  owned: string[];
}

export interface RestoredNotice extends RestoreTally {
  mode: RestoreMode;
}

export interface AwaitingSpace {
  spaceId: string;
  name: string;
}

const NOTHING: RestoreTally = { sent: 0, taken: 0, kept: [], removed: [] };

const plus = (a: RestoreTally, b: Partial<RestoreTally>): RestoreTally => ({
  sent: a.sent + (b.sent ?? 0),
  taken: a.taken + (b.taken ?? 0),
  kept: [...a.kept, ...(b.kept ?? [])],
  removed: [...a.removed, ...(b.removed ?? [])],
  ...(a.checkAccess || b.checkAccess ? { checkAccess: true } : {}),
});

/** a rollback anywhere after the database this device knew decides: what it holds from before must not come back */
export const modeFor = (held: string, restores: readonly ServerRestore[]): RestoreMode =>
  restores.some((restore) => restore.id > held && restore.mode === 'rollback') ? 'rollback' : 'recover';

/** whether any restore since the database this device knew left the server with the access of the backup */
export const accessAsOfBackup = (held: string, restores: readonly ServerRestore[]): boolean =>
  restores.some((restore) => restore.id > held && restore.access === ACCESS_AS_OF_BACKUP);

/** the database this device is in step with; null for a device that is in step with none yet */
export async function heldGeneration(store: StorageBackend): Promise<string | null> {
  const stored = (await store.metaGet(GENERATION_KEY))?.value;
  if (typeof stored === 'string' && stored) return stored;
  // in step with a server from before its answers named a database: that one had never been put back
  return (await store.metaKeys()).some((key) => key.startsWith(CURSOR)) ? NO_GENERATION : null;
}

export async function readRecovery(store: StorageBackend): Promise<Recovery | null> {
  const value = (await store.metaGet(RECOVERY_KEY))?.value as Recovery | undefined;
  return value && Array.isArray(value.pending) ? value : null;
}

export async function readAwaiting(store: StorageBackend): Promise<AwaitingSpace[]> {
  const value = (await store.metaGet(AWAITING_KEY))?.value;
  return Array.isArray(value) ? (value as AwaitingSpace[]) : [];
}

export async function readRestoredNotice(store: StorageBackend): Promise<RestoredNotice | null> {
  const value = (await store.metaGet(RESTORED_KEY))?.value as RestoredNotice | undefined;
  return value && typeof value.sent === 'number' ? value : null;
}

export async function readDeletedHere(store: StorageBackend): Promise<Record<string, string>> {
  const value = (await store.metaGet(DELETED_HERE_KEY))?.value;
  return value && typeof value === 'object' ? (value as Record<string, string>) : {};
}

export async function noteDeletedHere(store: StorageBackend, spaceId: string, stamp: string): Promise<void> {
  await store.metaPut(DELETED_HERE_KEY, { ...(await readDeletedHere(store)), [spaceId]: stamp });
}

/**
 * The device moves to the database that answers: every space it was in step with waits to be settled, and its place
 * in each is given up in the same write — a cursor of the other database skips what this one holds.
 * A recovery still open keeps its spaces, and a rollback among the two decides for all of them.
 * At a rollback everything unsent is held in that same write (sync/held.ts), not as each space is settled: a cut before
 * it leaves a device the server refuses every push of, a cut after it one with nothing left in its queue to send.
 */
export async function beginRecovery(
  store: StorageBackend,
  next: { generation: string; mode: RestoreMode; roles: Readonly<Record<string, SpaceRole>>; checkAccess: boolean },
): Promise<Recovery | null> {
  const keys = await store.metaKeys();
  const stepped = [
    ...new Set(
      keys.flatMap((key) => {
        if (key.startsWith(CURSOR)) return [key.slice(CURSOR.length)];
        return key.startsWith(SNAPSHOT) ? [key.slice(SNAPSHOT.length)] : [];
      }),
    ),
  ];
  const prior = await readRecovery(store);
  let recovery: Recovery | null = null;
  await store.transact(['space', 'outbox', 'meta'], async (tx) => {
    // another tab moved the device between the caller's look and this write: a change made since is an ordinary one
    if ((await tx.metaGet(GENERATION_KEY))?.value === next.generation) {
      recovery = await readRecovery(tx);
      return;
    }
    const awaiting = new Set((await readAwaiting(tx)).map((entry) => entry.spaceId));
    const holding = next.mode === 'rollback' ? await holdUnsent(tx, { stepped: new Set(stepped), awaiting, roles: next.roles }) : [];
    const pending = [...new Set([...(prior?.pending ?? []), ...stepped, ...holding])];
    recovery = {
      ...plus({ ...NOTHING, ...(next.checkAccess ? { checkAccess: true } : {}) }, prior ?? {}),
      generation: next.generation,
      mode: prior?.mode === 'rollback' ? 'rollback' : next.mode,
      pending,
      // a space in step with the server that the server never named a role for was made here, between two rounds
      owned: [...new Set([...(prior?.owned ?? []), ...stepped.filter((id) => (next.roles[id] ?? 'owner') === 'owner')])],
    };
    if (pending.length > 0) await tx.metaPut(RECOVERY_KEY, recovery);
    else if (next.mode === 'rollback' && (await heldSpaceIds(tx)).length > 0) await tx.metaPut(RESTORED_KEY, { ...NOTHING, mode: 'rollback' } satisfies RestoredNotice);
    await tx.metaPut(GENERATION_KEY, next.generation);
    for (const id of stepped) {
      await tx.metaDelete(cursorKey(id));
      await tx.metaDelete(snapshotKey(id));
    }
    // a rollback brings back on purpose what was deleted after it
    if (recovery.mode === 'rollback') await tx.metaDelete(DELETED_HERE_KEY);
  });
  return (recovery as Recovery | null)?.pending.length ? recovery : null;
}

/** one space is settled; the last one closes the recovery and leaves what it did for the person to read — nothing when
 *  nothing of theirs was touched */
export async function spaceSettled(store: StorageBackend, spaceId: string, did: Partial<RestoreTally> = {}): Promise<void> {
  await store.transact(['meta'], async (tx) => {
    const recovery = await readRecovery(tx);
    const tally = plus(recovery ?? NOTHING, did);
    const pending = (recovery?.pending ?? []).filter((id) => id !== spaceId);
    if (recovery && pending.length > 0) {
      await tx.metaPut(RECOVERY_KEY, { ...recovery, ...tally, pending });
      return;
    }
    await tx.metaDelete(RECOVERY_KEY);
    const mode = recovery?.mode ?? 'recover';
    const holding = mode === 'rollback' && (await heldSpaceIds(tx)).length > 0;
    const changed = mode === 'rollback' ? holding || tally.taken > 0 || tally.removed.length > 0 : tally.sent > 0 || tally.kept.length > 0;
    // a restore that changed nothing here may still have put a connection of theirs on hold: the notice is where it is said
    if (!changed && !tally.checkAccess && !(await knowsOfHeld(tx))) return;
    const unread = await readRestoredNotice(tx);
    await tx.metaPut(RESTORED_KEY, { ...plus(unread ?? NOTHING, tally), mode: unread?.mode === 'rollback' ? 'rollback' : mode } satisfies RestoredNotice);
  });
}

export async function awaitServer(store: StorageBackend, entry: AwaitingSpace): Promise<void> {
  const list = (await readAwaiting(store)).filter((held) => held.spaceId !== entry.spaceId);
  await store.metaPut(AWAITING_KEY, [...list, entry]);
}

export async function leaveAwaiting(store: StorageBackend, spaceId: string): Promise<void> {
  const list = (await readAwaiting(store)).filter((held) => held.spaceId !== spaceId);
  if (list.length === 0) await store.metaDelete(AWAITING_KEY);
  else await store.metaPut(AWAITING_KEY, list);
}
