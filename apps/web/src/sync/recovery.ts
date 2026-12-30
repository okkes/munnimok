import { v5 as uuidv5 } from 'uuid';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { ENTITY_NAMES } from '@/db/types';
import type { EntityName, OutboxRow } from '@/db/types';
import type { SyncBackend } from './backend';
import { cursorKey, layDown, snapshotKey } from './drain';
import type { RestoreMode } from './generation';
import { compareHlc, decodeHlc } from './hlc';
import { DELETED_FIELD, deriveDeleted, snapshotOps } from './merge';
import type { SnapshotRow, SyncEnvelope } from './merge';
import { addHeld, heldRowKey, readHeld } from './held';
import { parkedKey } from './purge';
import type { ParkedRow } from './refused';

// #829: the server was put back from a backup. A device that was in step with the database before it holds what the
// backup never saw, and what the server took from it since is no longer queued anywhere. Each space is settled once,
// row by row and field by field against the rows the server holds now, by the merge's own rule:
// - a field a device wrote, newer than the server's or unknown to it, is queued for the server again — a delete too,
//   so what was deleted stays deleted;
// - a field the SERVER wrote (a bank's payment, a shop's receipt) goes back to what the server holds: it writes those
//   again from where it had them, and a copy sent up from here could stand beside the one it makes;
// - a change that still waits in the queue is left to the queue.
// After a rollback nothing is sent again: every field follows the server. What had not been sent is held (sync/held.ts):
// its fields stay as the person left them, and so does a whole row the server no longer has.

export type Row = Record<string, unknown> & SyncEnvelope & { id: string };

const KNOWN: ReadonlySet<string> = new Set(ENTITY_NAMES);
const RESENT_NS = 'c2a4f7d1-58b3-4e9a-8d06-71f3b9e4a5c2';
/** rows of a kind read at once where the server holds none of them: a kind of pictures is the size of its pictures */
const LACKING_PAGE = 20;

const rowKey = heldRowKey;
/** what a space or an event is known by on the screen: with changes held in it, it stays for them */
const CONTAINERS: ReadonlySet<EntityName> = new Set<EntityName>(['space', 'eventInfo', 'eventSpace']);

// the same order on every device whatever its language: the names are part of an id every device derives alike
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

/** the op a field set of one write is sent again as: the same from every device that still holds exactly that much of
 *  the write, so the server keeps one; a device that holds more of it sends another op, and the merge joins them */
export const resentOpId = (spaceId: string, entity: string, entityId: string, hlc: string, fields: readonly string[]): string =>
  uuidv5(`${spaceId}|${entity}|${entityId}|${hlc}|${[...fields].sort(byCodeUnit).join(',')}`, RESENT_NS);

/** the server's own writes, and what a device worked out right behind one of them */
const byServer = (stamp: string): boolean => {
  const { deviceId } = decodeHlc(stamp);
  return deviceId === 'server' || deviceId.startsWith('server~');
};

export interface Verdict {
  /** the row as it stands on after taking fields back from the server */
  put?: Row;
  /** the row leaves the device */
  remove?: boolean;
  /** what is queued for the server again */
  ops: OutboxRow[];
  /** the row stays for the person to decide, with what waits of it: sent by itself it would arrive as a row of those
   *  fields alone */
  hold?: boolean;
}

const takes = (verdict: Verdict): boolean => verdict.put !== undefined || verdict.remove === true;

const KEEP: Verdict = { ops: [] };

export interface SettleOptions {
  spaceId: string;
  mode: RestoreMode;
  /** false: this identity only reads the space, so nothing is queued for it */
  writable: boolean;
  /** stamps of this row's changes that still wait in the queue, were kept aside or are held */
  waiting?: ReadonlySet<string>;
  /** some of those changes are held: with no row on the server, all of it is */
  held?: boolean;
  /** an earlier rollback took this row back and it stands here for its held changes alone */
  lacking?: boolean;
  /** the row stays even where nothing of it waits: what is held is found under it */
  carries?: boolean;
}

/** fields of a row as changes for the server, each with the stamp it was written with */
export function opsFor(entity: EntityName, local: Row, fields: readonly string[], spaceId: string): OutboxRow[] {
  const byStamp = new Map<string, string[]>();
  for (const field of fields) {
    const stamp = local.fieldVersions[field];
    byStamp.set(stamp, [...(byStamp.get(stamp) ?? []), field]);
  }
  return [...byStamp].map(([hlc, names]) => ({
    opId: resentOpId(spaceId, entity, local.id, hlc, names),
    spaceId,
    entity,
    entityId: local.id,
    fields: Object.fromEntries(names.filter((name) => name !== DELETED_FIELD).map((name) => [name, local[name] ?? null])),
    hlc,
    ...(names.includes(DELETED_FIELD) ? { deleted: true } : {}),
  }));
}

function takeBack(local: Row, server: SnapshotRow, fields: readonly string[]): Row {
  const row: Row = { ...local };
  const fieldVersions = { ...local.fieldVersions };
  for (const field of fields) {
    const kept = server.fieldVersions[field];
    if (kept === undefined) delete fieldVersions[field];
    else fieldVersions[field] = kept;
    if (field === DELETED_FIELD) continue;
    if (kept === undefined) delete row[field];
    else row[field] = server.data[field];
  }
  return { ...row, fieldVersions, deleted: deriveDeleted(fieldVersions) };
}

/** a row with changes the set-back server does not have: the server's word stands */
function setBack(local: Row, server: SnapshotRow | null, free: readonly string[], options: SettleOptions): Verdict {
  if (server) return { put: takeBack(local, server, free), ops: [] };
  // part of it was in step with the server, and the server no longer has it: the rollback took the row back
  return options.waiting || options.carries ? { hold: true, ops: [] } : { remove: true, ops: [] };
}

/** what becomes of one row; `server` null: the server holds no such row. The server's fields are already merged in */
export function settleRow(entity: EntityName, local: Row, server: SnapshotRow | null, options: SettleOptions): Verdict {
  const stamps = local.fieldVersions ?? {};
  const ahead = Object.keys(stamps).filter((field) => {
    const kept = server?.fieldVersions[field];
    return !!stamps[field] && (kept === undefined || compareHlc(stamps[field], kept) > 0);
  });
  const free = ahead.filter((field) => !options.waiting?.has(stamps[field]));
  // a row the server never had: marked, so that a later change to it is held as well
  if (options.mode === 'rollback' && !server && options.held) return { hold: true, ops: [] };
  if (free.length === 0) return KEEP;

  if (options.mode === 'rollback') return setBack(local, server, free, options);
  // sent now, what the rollback took back would return without the person's word
  if (options.lacking) return KEEP;
  if (!server) {
    // only the server ever wrote it: it is the server's to make again
    if (ahead.every((field) => byServer(stamps[field]))) return { remove: true, ops: [] };
    // sent whole, the server's fields with it: a row of this device's fields alone would be no row
    return options.writable ? { ops: opsFor(entity, local, free, options.spaceId) } : KEEP;
  }
  const servers = free.filter((field) => byServer(stamps[field]));
  const own = free.filter((field) => !byServer(stamps[field]));
  return {
    ...(servers.length > 0 ? { put: takeBack(local, server, servers) } : {}),
    ops: options.writable ? opsFor(entity, local, own, options.spaceId) : [],
  };
}

export interface Reconciled {
  /** rows of which something was queued for the server again */
  sent: number;
  /** rows that went back to what the server holds, or left with it */
  taken: number;
}

interface Walk {
  store: StorageBackend;
  spaceId: string;
  mode: RestoreMode;
  writable: boolean;
  /** row → stamps of its changes that wait */
  waiting: Map<string, Set<string>>;
  /** row → its queued ops */
  queuedOf: Map<string, OutboxRow[]>;
  /** ids of every op that waits, was kept aside or is held: one is never queued twice */
  held: Set<string>;
  /** rows with held changes */
  heldRows: ReadonlySet<string>;
  /** rows an earlier rollback took back, kept for their held changes */
  lacking: ReadonlySet<string>;
  /** the set-back server does not have the space, and changes of it are held */
  carries: boolean;
  done: Reconciled;
}

async function applyVerdicts(walk: Walk, entity: EntityName, verdicts: readonly { id: string; verdict: Verdict }[]): Promise<void> {
  const acting = verdicts.filter(({ verdict }) => takes(verdict) || verdict.hold || verdict.ops.length > 0);
  if (acting.length === 0) return;
  const lacking = acting.filter(({ verdict }) => verdict.hold).map(({ id }) => rowKey(entity, id));
  await walk.store.transact([entity, 'outbox', 'meta'], async (tx) => {
    const puts = acting.flatMap(({ verdict }) => (verdict.put ? [verdict.put] : []));
    if (puts.length > 0) await tx.putMany(entity, puts);
    for (const { id, verdict } of acting) if (verdict.remove) await tx.deleteRow(entity, id);
    for (const { verdict } of acting) {
      for (const op of verdict.ops) {
        if (walk.held.has(op.opId)) continue;
        await tx.outboxAdd(op);
        walk.held.add(op.opId);
      }
    }
    if (lacking.length === 0) return;
    const ops = lacking.flatMap((key) => walk.queuedOf.get(key) ?? []);
    // the space is one the server lists, or it holds changes already: only then does `mine` matter
    await addHeld(tx, walk.spaceId, { ops, lacking, mine: false });
    await tx.outboxDelete(ops.map((op) => op.opId));
  });
  walk.done.sent += acting.filter(({ verdict }) => verdict.ops.length > 0).length;
  walk.done.taken += acting.filter(({ verdict }) => takes(verdict)).length;
}

async function settleAgainst(walk: Walk, entity: EntityName, ids: readonly string[], serverRows: ReadonlyMap<string, SnapshotRow>): Promise<void> {
  const locals = (await walk.store.getMany(entity, [...ids])) as unknown as Row[];
  const verdicts = locals.map((local) => ({
    id: local.id,
    verdict: settleRow(entity, local, serverRows.get(local.id) ?? null, {
      spaceId: walk.spaceId,
      mode: walk.mode,
      writable: walk.writable,
      waiting: walk.waiting.get(rowKey(entity, local.id)),
      held: walk.heldRows.has(rowKey(entity, local.id)),
      lacking: walk.lacking.has(rowKey(entity, local.id)),
      carries: walk.carries && CONTAINERS.has(entity),
    }),
  }));
  await applyVerdicts(walk, entity, verdicts);
}

async function idsHeld(walk: Walk, entity: EntityName): Promise<string[]> {
  if (entity !== 'space') return walk.store.idsBySpace(entity, walk.spaceId);
  return (await walk.store.get('space', walk.spaceId)) ? [walk.spaceId] : [];
}

/** every row of the space the server did not name: all of it is ahead of a server that has none of it */
async function settleLacking(walk: Walk, onServer: ReadonlySet<string>): Promise<void> {
  for (const entity of ENTITY_NAMES) {
    const lacking = (await idsHeld(walk, entity)).filter((id) => !onServer.has(rowKey(entity, id)));
    for (let at = 0; at < lacking.length; at += LACKING_PAGE) await settleAgainst(walk, entity, lacking.slice(at, at + LACKING_PAGE), new Map());
  }
}

/** what waits for the server already: its stamps per row, so a field of them is not queued twice, and its op ids */
async function walkOf(store: StorageBackend, spaceId: string, options: { mode: RestoreMode; listed: boolean; writable: boolean }): Promise<Walk> {
  const queued = await store.outboxBySpace(spaceId);
  const parked = ((await store.metaGet(parkedKey(spaceId)))?.value as ParkedRow[] | undefined) ?? [];
  const record = await readHeld(store, spaceId);
  const walk: Walk = {
    store,
    spaceId,
    mode: options.mode,
    writable: options.writable,
    waiting: new Map(),
    queuedOf: new Map(),
    held: new Set(),
    heldRows: new Set((record?.ops ?? []).map((op) => rowKey(op.entity, op.entityId))),
    lacking: new Set(record?.lacking),
    carries: !options.listed && record !== null,
    done: { sent: 0, taken: 0 },
  };
  for (const op of [...queued, ...parked, ...(record?.ops ?? [])]) {
    const key = rowKey(op.entity, op.entityId);
    walk.waiting.set(key, (walk.waiting.get(key) ?? new Set()).add(op.hlc));
    walk.held.add(op.opId);
  }
  for (const op of queued) {
    const key = rowKey(op.entity, op.entityId);
    walk.queuedOf.set(key, [...(walk.queuedOf.get(key) ?? []), op]);
  }
  return walk;
}

interface Listed {
  /** the rows the server named */
  onServer: Set<string>;
  /** false: rows before a date are held back from this reader, so a row's absence says nothing */
  whole: boolean;
  /** the head the rows were read at */
  head: number | undefined;
}

/** the rows the server holds of a space it lists, each settled as it is read; null: it gives no rows to hold this
 *  device's against, and the pull from the start lays its history down as for a new device */
async function settleListed(ctx: { repo: Repo; backend: SyncBackend }, walk: Walk): Promise<Listed | null> {
  const { repo, backend } = ctx;
  if (!backend.snapshot) return null;
  const listed: Listed = { onServer: new Set(), whole: true, head: undefined };
  let after: string | undefined;
  for (;;) {
    const page = await backend.snapshot(walk.spaceId, after);
    if (page === null) return null;
    listed.head ??= page.latestSeq;
    if (page.readableFrom) listed.whole = false;
    await layDown(walk.store, repo, walk.spaceId, page.rows.flatMap((row) => snapshotOps(walk.spaceId, row)));
    for (const entity of new Set(page.rows.map((row) => row.entity))) {
      if (!KNOWN.has(entity)) continue;
      const ofKind = new Map(page.rows.filter((row) => row.entity === entity).map((row) => [row.entityId, row]));
      await settleAgainst(walk, entity as EntityName, [...ofKind.keys()], ofKind);
    }
    for (const row of page.rows) listed.onServer.add(rowKey(row.entity, row.entityId));
    if (!page.next) return listed;
    after = page.next;
  }
}

/**
 * One space against the server that was put back. `listed` false: the server does not know the space at all, and every
 * row is settled against nothing (a space this identity owned: its first push makes it again; after a rollback, a space
 * with held changes: what they belong to stays).
 * Safe to run again after a cut: what was queued has ids of its own, what the server took meanwhile is no longer ahead.
 * Leaves the space's place at the head the rows were read at, so the pull that follows brings only what came after.
 */
export async function reconcileSpace(
  ctx: { store: StorageBackend; repo: Repo; backend: SyncBackend },
  spaceId: string,
  options: { mode: RestoreMode; listed: boolean; writable: boolean },
): Promise<Reconciled> {
  const { store } = ctx;
  const walk = await walkOf(store, spaceId, options);
  const listed = options.listed ? await settleListed(ctx, walk) : { onServer: new Set<string>(), whole: true, head: undefined };
  if (listed === null) return walk.done;
  if (listed.whole) await settleLacking(walk, listed.onServer);
  const { head } = listed;
  if (head !== undefined) {
    await store.transact(['meta'], async (tx) => {
      await tx.metaPut(cursorKey(spaceId), head);
      await tx.metaDelete(snapshotKey(spaceId));
    });
  }
  return walk.done;
}

/** how a space is named to the person: its own name, or — a feed or an event's rows have none — the account or the event
 *  kept in it */
export async function nameOf(store: StorageBackend, spaceId: string): Promise<string> {
  const space = await store.get('space', spaceId);
  if (space?.name) return space.name;
  const account = (await store.bySpace('account', spaceId)).find((row) => row.deleted === 0);
  return account?.name ?? (await store.bySpace('eventInfo', spaceId)).find((row) => row.deleted === 0)?.name ?? '';
}

/** whether anything of a space is on this device */
export async function holdsRows(store: StorageBackend, spaceId: string): Promise<boolean> {
  if (await store.get('space', spaceId)) return true;
  for (const entity of ENTITY_NAMES) {
    if (entity !== 'space' && (await store.countBySpace(entity, spaceId)) > 0) return true;
  }
  return false;
}
