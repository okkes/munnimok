import type { Table } from 'dexie';
import { reportError } from '@/lib/report';
import { LAST_SYNC_KEY } from '@/sync/engine';
import { compareHlc } from '@/sync/hlc';
import type { SyncEnvelope } from '@/sync/merge';
import { isSyncState } from '@/sync/syncState';
import { DexieBackend } from './backend';
import { getClock } from './device';
import { Repo } from './repo';
import type { MunniDB } from './schema';
import type { SqlStorageBackend } from './sqlBackend';
import { faultOf } from './storeFaults';
import { ENTITY_NAMES } from './types';
import type { EntityName, OutboxRow } from './types';

// phones of earlier builds ran on the browser's database when their encrypted one would not open. Here that copy moves
// into a new encrypted database. It is the current one until the caller says otherwise, and nothing here takes from it: a
// run cut short anywhere leaves it whole, and the next run starts over

type Row = Record<string, unknown> & { id: string };

/** rows read from the fallback copy at a time */
const PAGE = 500;
/** …and of a table that holds pictures: one row is megabytes */
const PICTURE_PAGE = 1;
const PICTURES: ReadonlySet<EntityName> = new Set<EntityName>(['receipt', 'receiptFile', 'eventFile']);
const OP_PAGE = 20;

export interface ReturnOptions {
  /** the identity syncs: what the encrypted database was left with unsent is queued again in the copy that moves */
  syncs: boolean;
  /** the copy holds whole spaces: a change is laid on a row that is there. Else it only waits to be sent */
  settled: boolean;
  /** the person asked for it: what does not read or does not arrive is left out, and counted */
  legible?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface ReturnCounts {
  rows: number;
  /** what the encrypted database held that the copy took in first: unsent changes, or rows it did not have */
  rescued: number;
  /** rows left out that nothing else gives back */
  missed: number;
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

// changes made on the encrypted database before it was left, never sent: the copy takes them in as any device takes a
// change (the newest write of a field wins), and an identity that syncs queues them again. Twice is once: the merge and
// the op ids see to it
async function rescueUnsent(source: MunniDB, stranded: OutboxRow[], options: ReturnOptions): Promise<number> {
  if (stranded.length === 0) return 0;
  if (options.settled) await new Repo(new DexieBackend(source), getClock(), { trackOutbox: false }).applyRemoteOps(stranded);
  if (options.syncs) await source.outbox.bulkPut(stranded);
  return stranded.length;
}

const newestStamp = (row: Row): string =>
  Object.values((row as Partial<SyncEnvelope>).fieldVersions ?? {}).reduce((max, stamp) => (compareHlc(stamp, max) > 0 ? stamp : max), '');

// a store that never synced: a row only it holds, or holds in a newer writing, exists nowhere else
async function rescueRows(source: MunniDB, left: SqlStorageBackend): Promise<number> {
  let rescued = 0;
  for (const entity of ENTITY_NAMES) {
    const table = tableOf(source, entity);
    for (const ids of chunksOf(await left.idsOf(entity), PICTURES.has(entity) ? PICTURE_PAGE : PAGE)) {
      const theirs = (await left.getMany(entity, ids)) as unknown as Row[];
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
async function rescue(source: MunniDB, left: SqlStorageBackend, options: ReturnOptions): Promise<number> {
  const stranded = await left.outboxAll();
  const synced = options.syncs || stranded.length > 0 || (await left.metaGet(LAST_SYNC_KEY)) !== undefined;
  return synced ? rescueUnsent(source, stranded, options) : rescueRows(source, left);
}

/** one table of the copy on its way into the encrypted database */
interface Part<T = unknown> {
  what: string;
  table: Table<T, string>;
  size: number;
  put(rows: T[]): Promise<void>;
  held(): Promise<string[]>;
  /** rows a server holds too */
  entity?: true;
}

const partOf = <T>(part: Part<T>): Part => part as unknown as Part;

function partsOf(source: MunniDB, target: SqlStorageBackend): Part[] {
  return [
    ...ENTITY_NAMES.map((entity) =>
      partOf<Row>({
        what: entity,
        table: tableOf(source, entity),
        size: PICTURES.has(entity) ? PICTURE_PAGE : PAGE,
        put: async (page) => {
          await target.putMany(entity, page);
          await readBack(target, entity, page);
        },
        held: () => target.idsOf(entity),
        entity: true,
      }),
    ),
    partOf({
      what: 'outbox',
      table: source.outbox,
      size: OP_PAGE,
      put: async (ops) => {
        for (const op of ops) await target.outboxAdd(op);
      },
      held: () => target.outboxIds(),
    }),
    partOf({ what: 'connectorConn', table: source.connectorConns, size: 1, put: ([row]) => target.connectorConnPut(row), held: async () => (await target.connectorConnAll()).map((row) => row.id) }),
    // last: the cursors are in here, and a store without them asks the server for everything — should this run ever be
    // mistaken for finished, what is missing comes back by itself
    partOf({ what: 'meta', table: source.meta, size: 1, put: ([row]) => target.metaPut(row.key, row.value), held: () => target.metaKeys() }),
  ];
}

const keyOf = (part: Part) => (row: unknown) => (row as Record<string, string>)[part.table.schema.primKey.keyPath as string];

async function totalOf(parts: readonly Part[]): Promise<number> {
  let total = 0;
  for (const part of parts) total += await part.table.count();
  return total;
}

// nothing may be missing and nothing be there twice: every row, op and key of the copy stands in the new database
async function verify({ what, table, held }: Part): Promise<void> {
  const ours = await table.toCollection().primaryKeys();
  const theirs = new Set(await held());
  // counts, never an id: this text reaches the error log
  if (theirs.size !== ours.length || ours.some((id) => !theirs.has(id))) throw new Error(`the copy of ${what} holds ${theirs.size} of ${ours.length}`);
}

async function readBack(target: SqlStorageBackend, entity: EntityName, page: Row[]): Promise<void> {
  const held = new Map((await target.getMany(entity, page.map((row) => row.id))).map((row) => [row.id, JSON.stringify(row)]));
  const off = page.filter((row) => held.get(row.id) !== JSON.stringify(row)).length;
  if (off > 0) throw new Error(`${off} of ${page.length} rows of ${entity} read back differently`);
}

/** a phone without room is no fault of the row */
function missedOne(err: unknown): 1 {
  if (faultOf(err) === 'full') throw err;
  return 1;
}

/** what of a part still reads and arrives; answers how many rows do not */
async function copyLegible(part: Part, moved: Moved): Promise<number> {
  let keys: string[];
  try {
    keys = await part.table.toCollection().primaryKeys();
  } catch (err) {
    return missedOne(err);
  }
  const take = async (some: string[]) => {
    const rows = (await part.table.bulkGet(some)).filter((row) => row !== undefined);
    await part.put(rows);
    moved(rows.length);
    return 0;
  };
  let missed = 0;
  // only rows may be written a second time
  for (const some of chunksOf(keys, part.entity ? part.size : 1)) {
    try {
      await take(some);
    } catch (err) {
      missedOne(err);
      for (const key of some) missed += await take([key]).catch(missedOne);
    }
  }
  return missed;
}

type Moved = (count: number) => void;

async function copyWhole(parts: readonly Part[], moved: Moved): Promise<void> {
  for (const part of parts) {
    await eachPage(part.table, part.size, keyOf(part), async (page) => {
      await part.put(page);
      moved(page.length);
    });
  }
  for (const part of parts) await verify(part);
}

/** answers how many rows are left out that nothing else gives back */
async function copyWhatReads(parts: readonly Part[], target: SqlStorageBackend, syncs: boolean, moved: Moved): Promise<number> {
  let missed = 0;
  let onServer = 0;
  for (const part of parts) {
    const short = await copyLegible(part, moved);
    if (syncs && part.entity) onServer += short;
    else missed += short;
  }
  // what the server holds comes back from it, once nothing here says it is in already
  if (onServer > 0) for (const key of (await target.metaKeys()).filter(isSyncState)) await target.metaDelete(key);
  return missed;
}

/**
 * Moves the copy into an empty encrypted database, whole, and reads all of it back. `left`: the encrypted database this
 * phone once left, when it still opens; what stands in there alone goes into the copy first. Throws when anything is
 * short, unless the person chose to go on with what reads.
 */
export async function copyHome(source: MunniDB, left: SqlStorageBackend | null, target: SqlStorageBackend, options: ReturnOptions): Promise<ReturnCounts> {
  const { legible = false, syncs } = options;
  const counts: ReturnCounts = { rows: 0, rescued: 0, missed: 0 };
  const passOver = (err: unknown): 0 => {
    if (!legible) throw err;
    reportError('store-return', err);
    return 0;
  };
  if (left) {
    counts.rescued = await rescue(source, left, options).catch((err: unknown) => {
      counts.missed += 1;
      return passOver(err);
    });
  }

  const parts = partsOf(source, target);
  const total = await totalOf(parts).catch(passOver);
  const moved: Moved = (count) => {
    counts.rows += count;
    options.onProgress?.(counts.rows, total);
  };
  options.onProgress?.(0, total);
  if (legible) counts.missed += await copyWhatReads(parts, target, syncs, moved);
  else await copyWhole(parts, moved);
  return counts;
}
