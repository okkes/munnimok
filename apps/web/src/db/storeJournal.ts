import { WriteBatch, eachDocumentPage } from './sqlDocuments';
import type { DocumentRow, SqlExecutor } from './sqlDocuments';
import { ROW_TABLES } from './sqlSchema';
import { isSyncState } from '@/sync/syncState';

// the changes since the base, in a small encrypted file beside the database: a database that is lost is its base (the
// server, or a copy on the phone) with these laid over it. An entry is a row as it stands last, so laying them over a
// base that has some of them already changes nothing

/** notes copied in one go: one read of the database, one write of the journal */
const COPIED_AT_ONCE = 200;

const KEY_OF = new Map(ROW_TABLES.map(({ table, key }) => [table, key]));

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS entry (kind TEXT NOT NULL, id TEXT NOT NULL, epoch INTEGER NOT NULL, json TEXT, PRIMARY KEY (kind, id))',
  'CREATE TABLE IF NOT EXISTS about (key TEXT PRIMARY KEY, value INTEGER NOT NULL)',
];

/** of what a synced database holds: no server has it, so no server gives it back */
export const onlyOnDevice = (table: string, id: string): boolean => table !== 'meta' || !isSyncState(id);

export interface JournalRules {
  /** the epoch entries are written under */
  epoch: number;
  /** false: a row that went is forgotten, not noted (its base is the server, which holds nothing of it) */
  removals: boolean;
  /** what of a followed table belongs in here */
  keeps?: (kind: string, id: string) => boolean;
}

/** readies a journal; `floor`: the first epoch it knows everything of, set when it is new. Answers the one that stands */
export async function initJournal(sql: SqlExecutor, floor: number): Promise<{ floor: number; fresh: boolean }> {
  const stands = await journalFloor(sql);
  if (stands !== null) return { floor: stands, fresh: false };
  for (const statement of SCHEMA) await sql.run(statement);
  await setFloor(sql, floor);
  return { floor, fresh: true };
}

/** null: not a journal yet */
export async function journalFloor(sql: SqlExecutor): Promise<number | null> {
  const tables = await sql.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'about'");
  if (tables.length === 0) return null;
  const rows = await sql.query("SELECT value FROM about WHERE key = 'floor'");
  return rows.length === 0 ? null : Number(rows[0].value);
}

const setFloor = (sql: SqlExecutor, floor: number) => sql.run("INSERT OR REPLACE INTO about (key, value) VALUES ('floor', ?)", [floor]);

/** the copies that are kept start at `floor`: what is older stands in every one of them */
export async function pruneJournal(sql: SqlExecutor, floor: number): Promise<void> {
  if (floor <= ((await journalFloor(sql)) ?? 0)) return;
  // the floor first: entries that stay behind after a cut are harmless, a floor that promises missing ones is not
  await setFloor(sql, floor);
  await sql.run('DELETE FROM entry WHERE epoch < ?', [floor]);
}

export interface FollowedStore {
  sql: SqlExecutor;
  /** in a transaction of the store's own queue: nothing another one might still take back is read */
  transact(fn: () => Promise<void>): Promise<void>;
}

interface Note {
  seq: number;
  kind: string;
  id: string;
}

async function rowsOf(sql: SqlExecutor, notes: readonly Note[]): Promise<Map<string, DocumentRow>> {
  const rows = new Map<string, DocumentRow>();
  for (const kind of new Set(notes.map((note) => note.kind))) {
    const key = KEY_OF.get(kind);
    if (!key) continue;
    const ids = notes.filter((note) => note.kind === kind).map((note) => note.id);
    const condition = ` AND ${key} IN (${ids.map(() => '?').join(',')})`;
    await eachDocumentPage(sql, { table: kind, columns: [`${key} AS id`], condition, params: ids }, (page) => {
      for (const row of page) rows.set(`${kind}|${String(row.id)}`, row);
    });
  }
  return rows;
}

async function enter(journal: SqlExecutor, notes: readonly Note[], rows: Map<string, DocumentRow>, rules: JournalRules): Promise<number> {
  const batch = new WriteBatch(journal);
  let entered = 0;
  let removed = false;
  for (const { kind, id } of notes) {
    if (rules.keeps && !rules.keeps(kind, id)) continue;
    const json = rows.get(`${kind}|${id}`)?.json ?? null;
    removed ||= json === null;
    await batch.add('INSERT OR REPLACE INTO entry (kind, id, epoch, json) VALUES (?, ?, ?, ?)', [kind, id, rules.epoch, json]);
    entered += 1;
  }
  await batch.flush();
  if (removed && !rules.removals) await journal.run('DELETE FROM entry WHERE json IS NULL');
  return entered;
}

/** takes over what changed since the last time; safe to cut short anywhere: a note goes only after its row arrived */
export async function copyTouched(store: FollowedStore, journal: SqlExecutor, rules: JournalRules): Promise<number> {
  let copied = 0;
  for (;;) {
    let notes: Note[] = [];
    let rows = new Map<string, DocumentRow>();
    await store.transact(async () => {
      notes = (await store.sql.query(`SELECT seq, kind, id FROM touched ORDER BY seq LIMIT ${COPIED_AT_ONCE}`)) as unknown as Note[];
      rows = await rowsOf(store.sql, notes);
    });
    if (notes.length === 0) return copied;
    copied += await enter(journal, notes, rows, rules);
    await store.sql.run(`DELETE FROM touched WHERE seq IN (${notes.map(() => '?').join(',')})`, notes.map((note) => note.seq));
  }
}

/** a connection is made anew after each: a file damaged all over must not hold up the start */
const REFUSALS_TAKEN = 20;

/**
 * Of a damaged database, what it noted and the journal never got: what was changed in its last moments. Around rows that
 * no longer read, the others still come. False: some did not.
 */
export async function copyLastNotes(open: () => Promise<SqlExecutor>, journal: SqlExecutor, rules: JournalRules): Promise<boolean> {
  let sql = await open();
  try {
    const all = (await sql.query('SELECT seq, kind, id FROM touched ORDER BY seq')) as unknown as Note[];
    const waiting: Note[][] = [];
    for (let at = 0; at < all.length; at += COPIED_AT_ONCE) waiting.push(all.slice(at, at + COPIED_AT_ONCE));
    let whole = true;
    let refusals = 0;
    for (let notes = waiting.shift(); notes; notes = waiting.shift()) {
      let rows: Map<string, DocumentRow>;
      try {
        rows = await rowsOf(sql, notes);
      } catch {
        refusals += 1;
        if (refusals > REFUSALS_TAKEN) return false;
        // the engine answers nothing more on a connection that met damage
        await sql.close();
        sql = await open();
        const half = Math.ceil(notes.length / 2);
        if (notes.length === 1) whole = false;
        else waiting.unshift(notes.slice(0, half), notes.slice(half));
        continue;
      }
      await enter(journal, notes, rows, rules);
    }
    return whole;
  } finally {
    await sql.close();
  }
}

/** lays the changes of an epoch and everything after it over a base; answers how many */
export async function layOver(journal: SqlExecutor, base: SqlExecutor, epoch: number): Promise<number> {
  let laid = 0;
  await eachDocumentPage(journal, { table: 'entry', columns: ['kind', 'id'], condition: ' AND epoch >= ?', params: [epoch] }, async (page) => {
    const batch = new WriteBatch(base);
    for (const row of page) {
      const kind = row.kind as string;
      const id = row.id as string;
      if (!KEY_OF.has(kind)) continue;
      if (row.json === null) {
        await batch.flush();
        await base.run(`DELETE FROM ${kind} WHERE ${KEY_OF.get(kind) as string} = ?`, [id]);
      } else {
        await putRow(batch, kind, id, row.json);
      }
      laid += 1;
    }
    await batch.flush();
  });
  return laid;
}

/** one row into its table, as the store itself writes it */
export async function putRow(batch: WriteBatch, table: string, id: string, json: string): Promise<void> {
  if (table === 'outbox') {
    const op = JSON.parse(json) as { spaceId: string; hlc: string };
    await batch.add('INSERT OR REPLACE INTO outbox (opId, spaceId, hlc, json) VALUES (?, ?, ?, ?)', [id, op.spaceId, op.hlc, json]);
  } else if (table === 'meta' || table === 'connector_conn') {
    await batch.add(`INSERT OR REPLACE INTO ${table} (${KEY_OF.get(table) as string}, json) VALUES (?, ?)`, [id, json]);
  } else {
    const { spaceId } = JSON.parse(json) as { spaceId?: string };
    await batch.add(`INSERT OR REPLACE INTO ${table} (id, spaceId, json) VALUES (?, ?, ?)`, [id, spaceId ?? null, json]);
  }
}
