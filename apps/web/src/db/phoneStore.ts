import Dexie from 'dexie';
import { reportError } from '@/lib/report';
import { LAST_SYNC_KEY } from '@/sync/engine';
import type { StorageBackend } from './backend';
import { openEncryptedExecutor } from './capacitorSql';
import { MunniDB } from './schema';
import { SqlStorageBackend } from './sqlBackend';
import { WriteBatch } from './sqlDocuments';
import type { SqlExecutor } from './sqlDocuments';
import { DEVICE_TABLES, ROW_TABLES, initSqlSchema } from './sqlSchema';
import type { Followed } from './sqlSchema';
import { StoreTrouble, faultOf, faultText } from './storeFaults';
import type { Fault, TroubleReason } from './storeFaults';
import { allFiles, copyName, currentEpoch, databaseName, identitiesOf, storeSet, unfinished } from './storeFiles';
import type { StoreSet } from './storeFiles';
import { copyFile, dropKey, engineAnswer, keyState, mintKey, moveFile, removeFile, storeFiles } from './storeGuard';
import { copyLastNotes, journalFloor, layOver, onlyOnDevice, putRow } from './storeJournal';
import { adoptLegacyFlag, clearAway, markMoved, readAway, wipedNames } from './storeLegacy';
import type { Away } from './storeLegacy';
import { clearNote, halfErased, noteRepair, readNote, writeNote } from './storeNote';
import type { StoreRepair } from './storeNote';
import { copyHome } from './storeReturn';
import type { ReturnCounts } from './storeReturn';
import { StoreTender, damageIn, findDamage } from './storeTender';
import { inTurn } from './storeTurn';

// one encrypted database per identity on a phone, and one way back for everybody: a base with the changes since laid
// over it. The base is the server, or for a profile that never leaves the phone a copy on it. A lost or damaged database
// is built anew beside the old one and takes its place by its name; the old file stays until the new one has proven itself

/** synced: a server holds it too; own: this phone has the only one; demo: made up again at every start */
export type StoreUse = 'synced' | 'own' | 'demo';

export interface StoreWork {
  work: 'move' | 'repair';
  done: number;
  total: number;
}

export interface OpenOptions {
  use?: StoreUse;
  build?: number;
  /** told while a start takes longer than it should, and why */
  onWork?: (work: StoreWork) => void;
  /** the open database turned out to be damaged: opened again, it is put right */
  onDamage?: () => void;
  /** a write of the open database found no room on the phone */
  onFull?: () => void;
  now?: () => number;
}

interface Task {
  name: string;
  use: StoreUse;
  build: number;
  now: () => number;
  options: OpenOptions;
}

const FOLLOWED: Record<StoreUse, Followed> = { synced: 'device', own: 'all', demo: 'none' };

const DAY_MS = 20 * 3_600_000;
const HOUR_MS = 3_600_000;
/** a phone that damages what it is given is not put right by doing it again */
const REPAIRS_AN_HOUR = 3;
/** nor a phone that ends the app over the work */
const CUT_SHORT = 3;
/** left free beside what is written: a phone without room fails in every app, not only here */
const SPARE_BYTES = 60_000_000;

const taskOf = (name: string, options: OpenOptions): Task => ({
  name,
  use: options.use ?? 'own',
  build: options.build ?? 0,
  now: options.now ?? Date.now,
  options,
});

// work a start cannot do without, and that may be what ends the app: after a few times the person is asked, not the phone
async function counted<T>(task: Task, what: string, work: () => Promise<T>): Promise<T> {
  const { cutShort = 0 } = readNote(task.name);
  if (cutShort >= CUT_SHORT) {
    writeNote(task.name, { cutShort: undefined });
    throw new StoreTrouble('unknown', `${what} was cut short ${cutShort} times`);
  }
  writeNote(task.name, { cutShort: cutShort + 1 });
  try {
    return await work();
  } finally {
    writeNote(task.name, { cutShort: undefined });
  }
}

interface Looked {
  set: StoreSet;
  /** there are databases of munni on this phone at all: one key opens every one of them */
  any: boolean;
  /** whose they are */
  identities: string[];
  /** another identity waits for the key that made them; one that runs on an earlier build's copy does not */
  others: boolean;
  free: number;
}

const look = async (name: string): Promise<Looked> => {
  const { files, free } = await storeFiles();
  const identities = identitiesOf(files);
  return { set: storeSet(name, files), any: files.length > 0, identities, others: identities.some((other) => other !== name && readAway(other)?.moved !== false), free };
};

// ---- the key

// a key is never made in silence beside databases it cannot open: those are then rebuilt one by one, each from its base
async function settleKey(task: Task, { any, identities, others }: Looked, mayDrop: boolean, copy: Away | null): Promise<{ gone: boolean }> {
  let key = await keyState();
  if (key.state === 'unreadable') key = await keyState();
  if (key.state === 'present') return { gone: readNote(task.name).keyGone === true };
  if (key.state === 'locked') throw new StoreTrouble('locked', key.detail);
  // a phone on an earlier build's copy has nothing to lose by a new key, unless another identity waits for the old one
  if (key.state === 'unreadable' && !mayDrop && (!copy || others)) throw new StoreTrouble('key', key.detail, copy !== null);
  if (key.state === 'unreadable' || key.remains) await dropKey();
  if (any) reportError('store', new Error(`a new key for the phone's database, the old one is gone: ${key.detail ?? 'absent'}`));
  await mintKey();
  // also for the other identities: each is told at its own start why its files do not open
  for (const name of identities) writeNote(name, { suspect: undefined, keyGone: true });
  return { gone: any };
}

// ---- opening

interface Opened {
  database: string;
  executor: SqlExecutor;
}

interface Found {
  fault: Fault;
  text: string;
}

async function whatIsWrong(database: string, err: unknown): Promise<Found> {
  const fault = faultOf(err);
  if (fault === 'full' || fault === 'damaged') return { fault, text: faultText(err) };
  const answer = await engineAnswer(database);
  return answer === null ? { fault, text: faultText(err) } : { fault: faultOf(new Error(answer)), text: answer };
}

async function openDatabase(database: string, followed: Followed, suspect?: { again?: true }): Promise<Opened> {
  const executor = await openEncryptedExecutor(database);
  try {
    await initSqlSchema(executor, followed);
    if (suspect) {
      const damage = suspect.again ? 'found whole a moment ago, and malformed in use' : await findDamage(executor);
      if (damage) throw new Error(`malformed: ${damage}`);
    }
  } catch (err) {
    await executor.close();
    throw err;
  }
  return { database, executor };
}

async function openCurrent(task: Task, set: StoreSet, keyGone: boolean): Promise<Opened> {
  const database = set.main?.name ?? databaseName(task.name, 0);
  const { suspect } = readNote(task.name);
  const attempt = () =>
    openDatabase(database, FOLLOWED[task.use], suspect).then(
      (opened): Opened | Found => opened,
      (err: unknown) => whatIsWrong(database, err),
    );
  let outcome = await attempt();
  // once more, for whatever was only the moment's
  if ('fault' in outcome && outcome.fault !== 'full' && outcome.fault !== 'damaged') outcome = await attempt();
  if (!('fault' in outcome)) {
    if (suspect) writeNote(task.name, { suspect: undefined, checkedAt: task.now() });
    if (keyGone) writeNote(task.name, { keyGone: undefined });
    return outcome;
  }
  if (outcome.fault === 'full') throw new StoreTrouble('full', outcome.text);
  if (outcome.fault !== 'damaged') throw new StoreTrouble('unknown', outcome.text);
  await repair(task, set, keyGone ? 'key' : 'damaged', outcome.text);
  return openRebuilt(task);
}

async function openRebuilt(task: Task): Promise<Opened> {
  let { set, free } = await look(task.name);
  set = await copyWhenDue(task, set, free);
  const database = set.main?.name;
  if (!database) throw new StoreTrouble('unknown', 'the rebuilt database is not there');
  return openDatabase(database, FOLLOWED[task.use]).catch(async (err: unknown) => {
    const { fault, text } = await whatIsWrong(database, err);
    throw new StoreTrouble(fault === 'full' ? 'full' : 'unknown', text);
  });
}

// ---- building a database anew

type Filled = Pick<StoreRepair, 'from' | 'changes' | 'copyAt' | 'gaps'>;

async function openDraft(draft: string): Promise<SqlExecutor> {
  await removeFile(draft);
  const executor = await openEncryptedExecutor(draft);
  await initSqlSchema(executor);
  return executor;
}

/** a full phone ends the whole attempt; anything else only this way of filling */
function unlessFull(err: unknown): null {
  if (faultOf(err) === 'full') throw new StoreTrouble('full', faultText(err));
  return null;
}

/** null: the file is not a journal that can be read */
async function withJournal<T>(file: string, read: (journal: SqlExecutor, floor: number) => Promise<T>): Promise<T | null> {
  let journal: SqlExecutor | undefined;
  try {
    journal = await openEncryptedExecutor(file);
    const floor = await journalFloor(journal);
    return floor === null ? null : await read(journal, floor);
  } catch (err) {
    return unlessFull(err);
  } finally {
    await journal?.close();
  }
}

/** what the damaged database still held for its journal. False: some of it is lost */
async function takeLastNotes(set: StoreSet, use: StoreUse): Promise<boolean> {
  const { main } = set;
  const file = use === 'own' ? set.changes : set.unsent;
  if (!main || !file) return true;
  const rules = use === 'own' ? { epoch: currentEpoch(set), removals: true } : { epoch: 0, removals: false, keeps: onlyOnDevice };
  let opened = false;
  const open = async () => {
    const sql = await openEncryptedExecutor(main.name);
    opened = true;
    return sql;
  };
  // a journal that does not read is told apart where it is laid over the base, and so is a database that opens no more:
  // it had at most the last moment
  const taken = await withJournal(file.name, (journal) =>
    copyLastNotes(open, journal, rules).catch((err: unknown) => {
      unlessFull(err);
      return !opened;
    }),
  );
  return taken !== false;
}

type Table = (typeof ROW_TABLES)[number];

const SALVAGE_PAGE = 100;
/** …and of a table that holds pictures: one row is megabytes */
const SALVAGE_PICTURES = 1;
const PICTURE_TABLES: ReadonlySet<string> = new Set(['receipt', 'receiptFile', 'eventFile'].map((entity) => `e_${entity}`));

/** one table from one side, page after page; throws where a page refuses */
async function readFrom(file: string, { table, key }: Table, order: 'ASC' | 'DESC', take: (rows: Record<string, unknown>[]) => Promise<void>): Promise<void> {
  const size = PICTURE_TABLES.has(table) ? SALVAGE_PICTURES : SALVAGE_PAGE;
  const [beyond, start] = order === 'ASC' ? ['>', 0] : ['<', Number.MAX_SAFE_INTEGER];
  // made anew for every try: after a refusal the engine answers nothing more on that connection
  const source = await openEncryptedExecutor(file);
  try {
    let after = start;
    let rows: Record<string, unknown>[];
    do {
      rows = await source.query(`SELECT rowid AS place, ${key} AS id, json FROM ${table} WHERE rowid ${beyond} ? ORDER BY rowid ${order} LIMIT ${size}`, [after]);
      await take(rows);
      after = Number(rows.at(-1)?.place);
    } while (rows.length === size);
  } finally {
    await source.close();
  }
}

// what a damaged file still gives, table by table: forward until a page refuses, then from the end back to it
async function salvage(from: string, tables: readonly Table[], base: SqlExecutor, keeps: (table: string, id: string) => boolean): Promise<number> {
  const opens = await openEncryptedExecutor(from).catch(unlessFull);
  if (!opens) return 0;
  await opens.close();
  let saved = 0;
  for (const one of tables) {
    const take = async (rows: Record<string, unknown>[]) => {
      const batch = new WriteBatch(base);
      for (const row of rows) {
        if (!keeps(one.table, String(row.id))) continue;
        await putRow(batch, one.table, String(row.id), row.json as string);
        saved += 1;
      }
      await batch.flush();
    };
    const whole = await readFrom(from, one, 'ASC', take).then(() => true, unlessFull);
    if (!whole) await readFrom(from, one, 'DESC', take).catch(unlessFull);
  }
  return saved;
}

async function fillSynced(set: StoreSet, draft: string): Promise<Filled> {
  const base = await openDraft(draft);
  try {
    const laid = set.unsent ? await withJournal(set.unsent.name, (journal) => layOver(journal, base, 0)) : null;
    // no journal to be had: whatever the old file itself still gives of it
    if (laid === null && set.main) await salvage(set.main.name, DEVICE_TABLES, base, onlyOnDevice);
    const waiting = await base.query('SELECT count(*) AS n FROM outbox');
    // what waited for the server may have been more than the old file still gives
    return { from: 'server', changes: Number(waiting[0]?.n ?? 0), ...(laid === null && set.main ? { gaps: true as const } : {}) };
  } finally {
    await base.close();
  }
}

async function fillFromCopy(set: StoreSet, copy: StoreSet['copies'][number], draft: string): Promise<Filled | null> {
  let base: SqlExecutor | undefined;
  try {
    await copyFile(copy.file.name, draft);
    base = await openEncryptedExecutor(draft);
    await initSqlSchema(base);
    // an index that says something else than its table was copied with the rest, and is no reason to pass over a whole copy
    await base.run('REINDEX');
    if (await findDamage(base)) return null;
    const onto = base;
    const laid = set.changes ? await withJournal(set.changes.name, async (journal, floor) => ({ changes: await layOver(journal, onto, copy.epoch), whole: floor <= copy.epoch })) : null;
    return { from: 'copy', copyAt: copy.file.at, changes: laid?.changes ?? 0, ...(laid?.whole ? {} : { gaps: true as const }) };
  } catch (err) {
    return unlessFull(err);
  } finally {
    await base?.close();
  }
}

/** a profile that was never copied: its journal began with it and knows everything */
async function fillFromChanges(set: StoreSet, draft: string): Promise<Filled | null> {
  if (!set.changes) return null;
  const base = await openDraft(draft);
  try {
    return await withJournal(set.changes.name, async (journal, floor) => (floor === 0 ? { from: 'changes' as const, changes: await layOver(journal, base, 0) } : null));
  } finally {
    await base.close();
  }
}

async function fillOwn(set: StoreSet, draft: string): Promise<Filled | null> {
  for (const copy of [...set.unchecked, ...set.copies].sort((a, b) => b.epoch - a.epoch)) {
    const filled = await fillFromCopy(set, copy, draft);
    if (filled) return filled;
  }
  return fillFromChanges(set, draft);
}

/** a way back with gaps: whatever row the damaged file still gives is as new as any */
async function fillGaps(wreck: string, draft: string): Promise<void> {
  const base = await openEncryptedExecutor(draft);
  try {
    await salvage(wreck, ROW_TABLES, base, () => true);
  } finally {
    await base.close();
  }
}

async function fillFromWreck(set: StoreSet, draft: string): Promise<Filled | null> {
  for (const file of [set.main, ...set.older]) {
    if (!file) continue;
    const base = await openDraft(draft);
    try {
      const changes = await salvage(file.name, ROW_TABLES, base, () => true);
      if (changes > 0) return { from: 'salvage', changes };
    } finally {
      await base.close();
    }
  }
  return null;
}

const fillNothing = async (draft: string): Promise<Filled> => {
  await (await openDraft(draft)).close();
  return { from: 'nothing', changes: 0 };
};

/** null: there is no way back munni may take by itself */
async function fillDraft(set: StoreSet, use: StoreUse, draft: string, chosen: boolean): Promise<Filled | null> {
  if (use === 'demo') return fillNothing(draft);
  const whole = await takeLastNotes(set, use);
  const filled = use === 'synced' ? await fillSynced(set, draft) : await fillOwn(set, draft);
  if (!filled) return chosen ? fillFromWreck(set, draft) : null;
  if (!whole) filled.gaps = true;
  if (use === 'own' && filled.gaps && set.main) await fillGaps(set.main.name, draft);
  return filled;
}

async function takePlace(task: Task, draft: string, target: string, reason: TroubleReason, filled: Filled): Promise<void> {
  await moveFile(draft, target);
  noteRepair(task.name, { at: task.now(), reason, ...filled });
  // the ways back start from the database as it is now
  writeNote(task.name, { copyDue: true });
}

const repair = (task: Task, set: StoreSet, reason: TroubleReason, detail: string): Promise<void> => counted(task, 'the repair', () => rebuild(task, set, reason, detail));

/** `chosen`: the person asked for it, and takes what can still be read where there is no other way back */
async function rebuild(task: Task, set: StoreSet, reason: TroubleReason, detail: string, chosen = false): Promise<void> {
  const { name, use, now } = task;
  const lately = (readNote(name).repairs ?? []).filter((done) => now() - done.at < HOUR_MS).length;
  if (!chosen && lately >= REPAIRS_AN_HOUR) throw new StoreTrouble('damaged', `put right ${lately} times within the hour; ${detail}`);
  task.options.onWork?.({ work: 'repair', done: 0, total: 0 });
  const target = databaseName(name, set.generation + 1);
  const draft = unfinished(target);
  let filled: Filled | null;
  try {
    filled = await fillDraft(set, use, draft, chosen);
  } catch (err) {
    if (err instanceof StoreTrouble) throw err;
    const { fault, text } = await whatIsWrong(draft, err);
    throw new StoreTrouble(fault === 'full' ? 'full' : reason, text);
  }
  if (!filled) {
    await removeFile(draft).catch(() => undefined);
    throw new StoreTrouble(reason, detail);
  }
  await takePlace(task, draft, target, reason, filled);
  reportError('store-repair', new Error(`the phone's database was rebuilt (${reason}): from ${filled.from}, ${filled.changes} changes${filled.gaps ? ', with gaps' : ''}; ${detail}`));
}

// ---- the daily copy of a profile that has no server

// taken while the database is closed, so a file copy is a whole one; whether it is sound is found out later, when the
// app is up (StoreTender)
async function copyWhenDue(task: Task, set: StoreSet, free: number): Promise<StoreSet> {
  const { name, use, build, now } = task;
  const note = readNote(name);
  if (use !== 'own' || !set.main || note.suspect) return set;
  const due = note.copyDue || !set.changes || note.base?.build !== build || now() - note.base.at >= DAY_MS;
  if (!due) return set;
  if (free < set.main.bytes * 2 + SPARE_BYTES) {
    writeNote(name, { tight: true });
    return set;
  }
  const epoch = currentEpoch(set) + 1;
  const file = unfinished(copyName(name, epoch));
  try {
    await copyFile(set.main.name, file);
  } catch (err) {
    // without this copy the day before it still stands, and the changes since
    reportError('store', err);
    await removeFile(file).catch(() => undefined);
    return set;
  }
  writeNote(name, { base: { at: now(), build }, copyDue: undefined, tight: undefined });
  return { ...set, unchecked: [{ file: { name: file, bytes: set.main.bytes, at: now() }, epoch }, ...set.unchecked] };
}

// ---- phones of earlier builds that ran on the browser's database

const fallbackNames = async (): Promise<string[]> => (await Dexie.getDatabaseNames()).filter((name) => name.startsWith('munni_'));

/** one the browser no longer opens is there as well */
const copyThere = (name: string): Promise<boolean> => Promise.resolve(Dexie.exists(name)).catch(() => true);

/** the copy an earlier build ran on, as long as it has not moved */
async function waitingCopy(name: string): Promise<Away | null> {
  const away = readAway(name);
  if (!away || away.moved) return null;
  if (await copyThere(name)) return away;
  clearAway(name);
  return null;
}

async function dropCopy(name: string): Promise<void> {
  await new MunniDB(name).delete();
  // #363: a wipe that silently left the copy behind is worse than a loud one. The mark stays with it
  if (await Dexie.exists(name)) throw new Error(`local database ${name} survived the wipe`);
  clearAway(name);
}

/** the encrypted database a phone once left, if it opens at all: whole, or what its damaged pages still give */
async function leftBehind(file: string, spare: string): Promise<SqlExecutor | null> {
  const left = await openEncryptedExecutor(file).catch(unlessFull);
  if (!left) return null;
  const damage = await damageIn(left).catch(faultText);
  if (damage === null && (await initSqlSchema(left).then(() => true, () => false))) return left;
  await left.close();
  const legible = await openDraft(spare);
  try {
    await salvage(file, ROW_TABLES, legible, () => true);
  } catch (err) {
    await legible.close();
    throw err;
  }
  return legible;
}

/** `chosen`: the person asked for it, and what does not arrive is left out. False: nothing of the copy reads */
async function moveHome(task: Task, set: StoreSet, away: Away, chosen = false): Promise<boolean> {
  const { name, use, options } = task;
  const target = databaseName(name, set.generation + 1);
  const draft = unfinished(target);
  const spare = unfinished(databaseName(name, set.generation + 2));
  const source = new MunniDB(name);
  let left: SqlExecutor | null = null;
  try {
    // what was never sent from it is taken along
    if (set.main && !away.wiped) left = await leftBehind(set.main.name, spare);
    const lastRound = await source.meta.get(LAST_SYNC_KEY).catch((err: unknown) => {
      if (!chosen) throw err;
    });
    const base = await openDraft(draft);
    let counts: ReturnCounts;
    try {
      counts = await copyHome(source, left ? new SqlStorageBackend(left) : null, new SqlStorageBackend(base), {
        syncs: use === 'synced',
        // a copy no round has ended on may hold half of a space
        settled: use !== 'synced' || lastRound?.value !== undefined,
        legible: chosen,
        onProgress: (done, total) => options.onWork?.({ work: 'move', done, total }),
      });
    } finally {
      await base.close();
    }
    if (chosen && counts.rows === 0 && counts.missed > 0) return false;
    await moveFile(draft, target);
    // from this write on the encrypted database is the current one
    markMoved(name);
    writeNote(name, { copyDue: true });
    if (counts.missed > 0) noteRepair(name, { at: task.now(), reason: 'unknown', from: use === 'synced' ? 'server' : 'salvage', changes: counts.rows, gaps: true });
    return true;
  } catch (err) {
    reportError('store-return', err);
    if (err instanceof StoreTrouble) throw err;
    const { fault, text } = await whatIsWrong(draft, err);
    throw new StoreTrouble(fault === 'full' ? 'full' : 'unknown', `moving the copy: ${text}`);
  } finally {
    source.close();
    await left?.close();
    await removeFile(spare).catch(() => undefined);
  }
}

// ---- what the app calls

async function tidy(name: string, set: StoreSet, use: StoreUse): Promise<void> {
  for (const draft of set.drafts) await removeFile(draft.name);
  // "Go offline" hands a synced database to a profile: what waited for the server waits for nobody now
  if (use === 'own' && set.unsent) await removeFile(set.unsent.name);
  if (set.main && readNote(name).startedOver === set.main.name) {
    for (const copy of [...set.copies, ...set.unchecked]) await removeFile(copy.file.name);
    if (set.changes) await removeFile(set.changes.name);
    writeNote(name, { startedOver: undefined });
  }
}

/** something of this identity was on this phone before */
const hasPast = (name: string, set: StoreSet): boolean => readNote(name).known === true || set.copies.length > 0 || set.unchecked.length > 0 || set.changes !== null || set.unsent !== null;

async function eraseFiles(name: string): Promise<void> {
  for (const file of allFiles((await look(name)).set)) await removeFile(file.name);
  const left = allFiles((await look(name)).set).length;
  if (left > 0) throw new Error(`${left} files of the encrypted database survived its erase`);
}

// an erase the phone cut short, or one an earlier build could not end for want of the key. Every identity's, at every
// start: one that was erased is often never opened again
async function endErases(opening: string): Promise<void> {
  const begun = halfErased();
  for (const name of new Set([...begun, ...wipedNames()])) {
    // used again since: that copy moves, and what stands beside it is not read
    if (!begun.includes(name) && (await copyThere(name))) continue;
    try {
      await eraseFiles(name);
      await dropCopy(name);
      clearNote(name);
    } catch (err) {
      if (name === opening) throw err;
      reportError('store', err);
    }
  }
}

async function openNow(name: string, options: OpenOptions): Promise<StorageBackend> {
  const task = taskOf(name, options);
  await adoptLegacyFlag(fallbackNames);
  await endErases(name);
  const found = await look(name);
  let { set, free } = found;
  const away = await waitingCopy(name);
  const key = await settleKey(task, found, false, away);
  await tidy(name, set, task.use);
  if (away) {
    const before = set;
    await counted(task, 'moving the copy', () => moveHome(task, before, away));
    ({ set, free } = await look(name));
  }
  const fresh = !set.main && !hasPast(name, set);
  let opened: Opened;
  if (!set.main && !fresh) {
    await repair(task, set, key.gone ? 'key' : 'missing', 'there is no database');
    opened = await openRebuilt(task);
  } else {
    if (fresh) writeNote(name, { base: { at: task.now(), build: task.build } });
    set = await copyWhenDue(task, set, free);
    opened = await openCurrent(task, set, key.gone);
  }
  writeNote(name, { known: true });
  ({ set } = await look(name));
  const tender = new StoreTender({ name, use: task.use, set, database: opened.database, executor: opened.executor, fresh, now: task.now, onDamage: options.onDamage, onFull: options.onFull });
  return tender.backend;
}

const asTrouble = (err: unknown): StoreTrouble => {
  if (err instanceof StoreTrouble) return err;
  return new StoreTrouble(faultOf(err) === 'full' ? 'full' : 'unknown', faultText(err));
};

export const openPhoneStore = (name: string, options: OpenOptions = {}): Promise<StorageBackend> =>
  inTurn(() =>
    openNow(name, options).catch((err: unknown) => {
      const trouble = asTrouble(err);
      if (trouble.reason !== 'locked') reportError('store', trouble);
      throw trouble;
    }),
  );

/**
 * The person's own "rebuild" on a database munni would not put right by itself. The next open runs on the result.
 * `newKey`: also where the phone holds a key it does not give — whatever that key opens is lost.
 */
export const rebuildPhoneStore = (name: string, options: OpenOptions & { newKey?: boolean } = {}): Promise<void> =>
  inTurn(async () => {
    const task = taskOf(name, options);
    const found = await look(name);
    const away = await waitingCopy(name);
    await settleKey(task, found, options.newKey === true, away);
    // the copy an earlier build ran on is where this identity stands: nothing else is a base while it still reads
    if (away && (await moveHome(task, found.set, away, true))) return;
    await rebuild(task, found.set, 'damaged', 'asked for', true);
    clearAway(name);
  });

/** a database filled by the caller takes the place of whatever stood under the name: a backup file, or nothing at all */
export const replacePhoneStore = (name: string, options: OpenOptions & { newKey?: boolean }, fill: ((store: StorageBackend) => Promise<void>) | null): Promise<void> =>
  inTurn(async () => {
    const task = taskOf(name, options);
    const found = await look(name);
    const { set } = found;
    await settleKey(task, found, options.newKey === true, null);
    const target = databaseName(name, set.generation + 1);
    const draft = unfinished(target);
    const base = await openDraft(draft);
    try {
      await fill?.(new SqlStorageBackend(base));
    } catch (err) {
      await base.close();
      await removeFile(draft).catch(() => undefined);
      throw err;
    }
    await base.close();
    writeNote(name, { startedOver: target });
    await takePlace(task, draft, target, set.main ? 'damaged' : 'missing', { from: fill ? 'file' : 'nothing', changes: 0 });
    if (readAway(name)) await dropCopy(name);
  });

/** everything of one identity leaves the phone */
export const destroyPhoneStore = (name: string): Promise<void> =>
  inTurn(async () => {
    writeNote(name, { erasing: true });
    await eraseFiles(name);
    await dropCopy(name);
    clearNote(name);
  });

/**
 * A whole sync round ended on this database: the one it replaced, and the copy an earlier build ran on, are no longer
 * needed. A profile without a server has its own proof, a copy of the new database that was found whole (StoreTender).
 */
export const dropReplaced = (name: string, use: StoreUse): Promise<void> =>
  inTurn(async () => {
    if (use === 'synced') for (const file of (await look(name)).set.older) await removeFile(file.name);
    if (readAway(name)?.moved) await dropCopy(name);
  });
