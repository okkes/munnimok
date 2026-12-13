import type { Table } from 'dexie';
import { LAST_SYNC_KEY } from '@/sync/engine';
import { compareHlc } from '@/sync/hlc';
import type { SyncEnvelope } from '@/sync/merge';
import { DexieBackend } from './backend';
import { getClock } from './device';
import { Repo } from './repo';
import type { MunniDB } from './schema';
import type { SqlStorageBackend } from './sqlBackend';
import { ENTITY_NAMES } from './types';
import type { EntityName, OutboxRow } from './types';

// a phone's way back from its fallback store. The fallback copy is the current one until the caller says otherwise, and
// nothing here takes from it: a run cut short anywhere leaves it whole, and the next run starts over on an emptied store

type Row = Record<string, unknown> & { id: string };

/** rows read from the fallback copy at a time */
const PAGE = 500;
/** …and of a table that holds pictures: one row is megabytes */
const PICTURE_PAGE = 4;
const PICTURES: ReadonlySet<EntityName> = new Set<EntityName>(['receipt', 'receiptFile', 'eventFile']);
const OP_PAGE = 20;
/** ids per DELETE … IN (the oldest SQLite builds bind at most 999 values) */
const ID_CHUNK = 500;

export interface ReturnOptions {
  /** the identity syncs: what the encrypted store left unsent is queued again in the copy that goes home */
  syncs: boolean;
  /** false: the encrypted store holds an erased identity's data — it is emptied unread */
  rescue?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface ReturnCounts {
  rows: number;
  /** what the encrypted store held that the fallback copy took in first: unsent changes, or rows it did not have */
  rescued: number;
}

const tableOf = (source: MunniDB, entity: EntityName) => source.tableFor(entity) as unknown as Table<Row, string>;

const chunksOf = <T>(items: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

// one page after another by primary key: a table is never held whole, a table of pictures least of all
async function eachPage<T>(table: Table<T, string>, size: number, keyOf: (row: T) => string, take: (page: T[]) => Promise<void>): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const page = after === undefined ? await table.orderBy(':id').limit(size).toArray() : await table.where(':id').above(after).limit(size).toArray();
    if (page.length === 0) return;
    await take(page);
    if (page.length < size) return;
    after = keyOf(page[page.length - 1]);
  }
}

// changes made on the encrypted store before it was left, never sent: the fallback copy takes them in as any device
// takes a change (the newest write of a field wins), and an identity that syncs queues them again. Twice is once: the
// merge and the op ids see to it
async function rescueUnsent(source: MunniDB, target: SqlStorageBackend, stranded: OutboxRow[], queue: boolean): Promise<number> {
  if (stranded.length === 0) return 0;
  await new Repo(new DexieBackend(source), getClock(), { trackOutbox: false }).applyRemoteOps(stranded);
  if (queue) await source.outbox.bulkPut(stranded);
  for (const chunk of chunksOf(stranded.map((op) => op.opId), ID_CHUNK)) await target.outboxDelete(chunk);
  return stranded.length;
}

const newestStamp = (row: Row): string =>
  Object.values((row as Partial<SyncEnvelope>).fieldVersions ?? {}).reduce((max, stamp) => (compareHlc(stamp, max) > 0 ? stamp : max), '');

// a store that never synced: a row only it holds, or holds in a newer writing, exists nowhere else
async function rescueRows(source: MunniDB, target: SqlStorageBackend): Promise<number> {
  let rescued = 0;
  for (const entity of ENTITY_NAMES) {
    const table = tableOf(source, entity);
    for (const ids of chunksOf(await target.idsOf(entity), PICTURES.has(entity) ? PICTURE_PAGE : PAGE)) {
      const theirs = (await target.getMany(entity, ids)) as unknown as Row[];
      const ours = new Map((await table.bulkGet(ids)).filter((row): row is Row => row !== undefined).map((row) => [row.id, row]));
      const wins = theirs.filter((row) => {
        const mine = ours.get(row.id);
        return !mine || compareHlc(newestStamp(row), newestStamp(mine)) > 0;
      });
      if (wins.length > 0) await table.bulkPut(wins);
      rescued += wins.length;
    }
  }
  return rescued;
}

// a store that synced knows nothing the server did not get except what it never sent — and a row it holds that the
// fallback copy lacks is one that left this device since (a space the person is no longer in): it must not come back.
// That holds for an offline profile made from an account too, which is why the store's own past decides, not the identity
async function rescue(source: MunniDB, target: SqlStorageBackend, syncs: boolean): Promise<number> {
  const stranded = await target.outboxAll();
  const synced = syncs || stranded.length > 0 || (await target.metaGet(LAST_SYNC_KEY)) !== undefined;
  return synced ? rescueUnsent(source, target, stranded, syncs) : rescueRows(source, target);
}

async function totalOf(source: MunniDB): Promise<number> {
  let total = (await source.outbox.count()) + (await source.meta.count()) + (await source.connectorConns.count());
  for (const entity of ENTITY_NAMES) total += await tableOf(source, entity).count();
  return total;
}

function sameIds(what: string, ours: readonly string[], theirs: readonly string[]): void {
  const held = new Set(theirs);
  if (held.size !== ours.length || ours.some((id) => !held.has(id))) {
    // counts, never an id: this text reaches the error log
    throw new Error(`the copy of ${what} holds ${held.size} of ${ours.length}`);
  }
}

// read back before anyone runs on it: every row, op and key of the fallback copy must stand in the encrypted store
async function verify(source: MunniDB, target: SqlStorageBackend): Promise<void> {
  for (const entity of ENTITY_NAMES) sameIds(entity, await tableOf(source, entity).toCollection().primaryKeys(), await target.idsOf(entity));
  sameIds('outbox', await source.outbox.toCollection().primaryKeys(), await target.outboxIds());
  sameIds('connectorConn', await source.connectorConns.toCollection().primaryKeys(), (await target.connectorConnAll()).map((row) => row.id));
  sameIds('meta', await source.meta.toCollection().primaryKeys(), await target.metaKeys());
}

/**
 * Brings the fallback copy home whole. What the encrypted store still holds that exists nowhere else goes into the
 * fallback copy first; then the store is emptied, takes every row, and is read back. Throws when anything is short.
 */
export async function copyHome(source: MunniDB, target: SqlStorageBackend, options: ReturnOptions): Promise<ReturnCounts> {
  let rescued = 0;
  if (options.rescue !== false) rescued = await rescue(source, target, options.syncs);
  await target.emptyAll();

  const total = await totalOf(source);
  let done = 0;
  const moved = (count: number) => {
    done += count;
    options.onProgress?.(done, total);
  };
  options.onProgress?.(0, total);

  for (const entity of ENTITY_NAMES) {
    await eachPage(tableOf(source, entity), PICTURES.has(entity) ? PICTURE_PAGE : PAGE, (row) => row.id, async (page) => {
      await target.putMany(entity, page);
      moved(page.length);
    });
  }
  await eachPage(source.outbox, OP_PAGE, (op) => op.opId, async (page) => {
    for (const op of page) await target.outboxAdd(op);
    moved(page.length);
  });
  for (const row of await source.connectorConns.toArray()) {
    await target.connectorConnPut(row);
    moved(1);
  }
  // last: the cursors are in here, and a store without them asks the server for everything — should this run ever be
  // mistaken for finished, what is missing comes back by itself
  for (const key of await source.meta.toCollection().primaryKeys()) {
    await target.metaPut(key, (await source.meta.get(key))?.value);
    moved(1);
  }

  await verify(source, target);
  return { rows: done, rescued };
}
