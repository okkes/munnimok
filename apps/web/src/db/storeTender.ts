import { reportError } from '@/lib/report';
import { openEncryptedExecutor } from './capacitorSql';
import type { StoreUse } from './phoneStore';
import { SqlStorageBackend } from './sqlBackend';
import type { SqlExecutor } from './sqlDocuments';
import { DEVICE_TABLES } from './sqlSchema';
import { faultOf, faultText } from './storeFaults';
import { changesName, copyName, currentEpoch, storeSet, unsentName } from './storeFiles';
import type { StoreCopy, StoreSet } from './storeFiles';
import { moveFile, removeFile, storeFiles } from './storeGuard';
import { copyTouched, initJournal, onlyOnDevice, pruneJournal } from './storeJournal';
import { readNote, writeNote } from './storeNote';
import { inTurn } from './storeTurn';

// looks after an open database while the app runs: keeps the journal of changes beside it, checks the day's copy, and
// notices damage. Nothing here may hold up or fail the app's own reads and writes

/** waits, changed by tests */
export const tenderTuning = {
  /** after the open: the first screen's reads go first */
  beginMs: 4_000,
  /** after a write, for the ones that come with it */
  followMs: 600,
  /** the daily look at a synced database: it holds the connection for a moment, so well after the start */
  lookMs: 45_000,
};

const DAY_MS = 20 * 3_600_000;
const COPIES_KEPT = 2;
/** a database just found whole: what a tired connection answers in this time is no news */
const SOUND_MS = 10 * 60_000;

/** null: whole. The engine checks the seal of every page first, then what the pages say */
export async function findDamage(sql: SqlExecutor): Promise<string | null> {
  const broken = await sql.query('PRAGMA cipher_integrity_check');
  if (broken.length > 0) return `${broken.length} broken pages`;
  const said = Object.values((await sql.query('PRAGMA quick_check(1)'))[0] ?? {})[0];
  return said === undefined || said === 'ok' ? null : `quick_check: ${JSON.stringify(said).slice(0, 120)}`;
}

export const damageIn = (sql: SqlExecutor): Promise<string | null> =>
  findDamage(sql).catch((err: unknown) => {
    if (faultOf(err) === 'damaged' || faultOf(err) === 'suspect') return faultText(err);
    throw err;
  });

export interface Tended {
  name: string;
  use: StoreUse;
  set: StoreSet;
  database: string;
  executor: SqlExecutor;
  /** the database was made by this start, and is empty */
  fresh: boolean;
  now: () => number;
  onDamage?: () => void;
  onFull?: () => void;
}

export class StoreTender {
  readonly backend: SqlStorageBackend;
  private journal: SqlExecutor | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private followTimer: ReturnType<typeof setTimeout> | null = null;
  private work: Promise<void> = Promise.resolve();
  private stopped = false;
  private damageTold = false;
  private readonly epoch: number;

  constructor(private readonly store: Tended) {
    this.epoch = store.use === 'own' ? currentEpoch(store.set) : 0;
    this.backend = new SqlStorageBackend(this.watched(store.executor), { onWrite: () => this.poke(), onClose: () => this.stop() });
    if (store.use === 'demo') return;
    this.later(tenderTuning.beginMs, () => inTurn(() => this.begin()));
    if (store.use === 'synced') this.later(tenderTuning.lookMs, () => this.dailyLook());
    globalThis.document?.addEventListener('visibilitychange', this.onHidden);
  }

  private later(ms: number, fn: () => Promise<void>): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.inTurn(fn);
    }, ms);
    this.timers.add(timer);
  }

  private inTurn(fn: () => Promise<void>): void {
    this.work = this.work.then(async () => {
      if (this.stopped) return;
      await fn().catch((err: unknown) => {
        // the app closing the database under this work is no finding
        if (!this.stopped) reportError('store-tender', err);
      });
    });
  }

  private readonly onHidden = (): void => {
    // the phone may end the app any moment from here: what changed goes over now
    if (globalThis.document.visibilityState === 'hidden' && this.journal) this.inTurn(() => this.follow());
  };

  private stop(): void {
    this.stopped = true;
    globalThis.document?.removeEventListener('visibilitychange', this.onHidden);
    for (const timer of this.timers) clearTimeout(timer);
    if (this.followTimer) clearTimeout(this.followTimer);
    void this.work.then(() => this.journal?.close());
  }

  private poke(): void {
    // before the journal is open the notes wait in the database itself
    if (this.stopped || !this.journal || this.followTimer) return;
    this.followTimer = setTimeout(() => {
      this.followTimer = null;
      this.inTurn(() => this.follow());
    }, tenderTuning.followMs);
  }

  // ---- damage

  private watched(sql: SqlExecutor): SqlExecutor {
    const watch = async <T>(work: Promise<T>): Promise<T> => {
      try {
        return await work;
      } catch (err) {
        this.heard(err);
        throw err;
      }
    };
    return {
      run: (statement, params) => watch(sql.run(statement, params)),
      batch: (statements) => watch(sql.batch(statements)),
      query: (statement, params) => watch(sql.query(statement, params)),
      transaction: (fn) => watch(sql.transaction(fn)),
      close: () => sql.close(),
    };
  }

  private heard(err: unknown): void {
    const fault = faultOf(err);
    if (this.stopped) return;
    if (fault === 'full') this.store.onFull?.();
    if (fault !== 'damaged' && fault !== 'suspect') return;
    const justSound = this.store.now() - (readNote(this.store.name).checkedAt ?? 0) < SOUND_MS;
    if (fault === 'suspect' && justSound) return;
    this.damaged(faultText(err), justSound);
  }

  private damaged(text: string, again = false): void {
    if (this.damageTold || this.stopped) return;
    this.damageTold = true;
    writeNote(this.store.name, { suspect: again ? { again: true } : {} });
    reportError('store', new Error(`the phone's database is damaged: ${text}`));
    this.store.onDamage?.();
  }

  private async dailyLook(): Promise<void> {
    const { name, executor, now } = this.store;
    if (now() - (readNote(name).checkedAt ?? 0) < DAY_MS) return;
    const damage = await damageIn(executor);
    if (damage) this.damaged(damage);
    else writeNote(name, { checkedAt: now() });
  }

  // ---- the journal

  private async begin(): Promise<void> {
    // closed while it waited for its turn: these files are the next start's now
    if (this.stopped) return;
    const { name, use, set, fresh } = this.store;
    const file = use === 'own' ? changesName(name) : unsentName(name);
    // complete from the copy this start made, or from the empty start; without either, from the next copy on
    const copied = set.unchecked.some((copy) => copy.epoch === this.epoch) && !set.changes;
    const next = copied ? this.epoch : this.epoch + 1;
    const floor = fresh || use !== 'own' ? 0 : next;
    let journal: SqlExecutor;
    try {
      journal = await this.openJournal(file, floor);
    } catch (err) {
      if (this.stopped || faultOf(err) === 'full') throw err;
      // a journal that does not open is started over; the database it was about is fine
      reportError('store-tender', err);
      await removeFile(file);
      if (use === 'own') writeNote(name, { copyDue: true });
      journal = await this.openJournal(file, use === 'own' ? this.epoch + 1 : 0);
    }
    this.journal = journal;
    await this.follow();
    if (use === 'own') await this.checkCopies(journal);
  }

  private async openJournal(file: string, floor: number): Promise<SqlExecutor> {
    const journal = await openEncryptedExecutor(file);
    try {
      const { fresh } = await initJournal(journal, floor);
      // what waited for the server before there was a journal was never noted
      if (fresh && this.store.use === 'synced') {
        for (const { table, key } of DEVICE_TABLES) await this.store.executor.run(`INSERT OR REPLACE INTO touched (kind, id) SELECT '${table}', ${key} FROM ${table}`);
      }
      return journal;
    } catch (err) {
      await journal.close();
      throw err;
    }
  }

  private async follow(): Promise<void> {
    const { journal } = this;
    if (!journal) return;
    const own = this.store.use === 'own';
    await copyTouched(
      { sql: this.store.executor, transact: (fn) => this.backend.transact([], fn) },
      journal,
      { epoch: this.epoch, removals: own, keeps: own ? undefined : onlyOnDevice },
    );
  }

  // ---- the copies of a profile without a server

  private async checkCopies(journal: SqlExecutor): Promise<void> {
    const { name, executor, now } = this.store;
    const set = storeSet(name, (await storeFiles()).files);
    const [newest, ...behind] = set.unchecked;
    if (!newest) return;
    const damage = await this.damageInFile(newest.file.name);
    if (damage) {
      await removeFile(newest.file.name);
      writeNote(name, { copyDue: true });
      const own = await damageIn(executor);
      if (own) this.damaged(own);
      else reportError('store-tender', new Error(`a copy of the phone's database was not whole: ${damage}`));
      return;
    }
    const checked: StoreCopy = { epoch: newest.epoch, file: { ...newest.file, name: copyName(name, newest.epoch) } };
    await moveFile(newest.file.name, checked.file.name);
    writeNote(name, { copyAt: newest.file.at, checkedAt: now() });
    const copies = [checked, ...set.copies.filter((copy) => copy.epoch !== checked.epoch)];
    for (const copy of [...behind, ...copies.slice(COPIES_KEPT)]) await removeFile(copy.file.name);
    // the first copy alone: the journal still reaches back to the empty start, a second way to everything
    if (copies.length >= COPIES_KEPT) await pruneJournal(journal, copies[COPIES_KEPT - 1].epoch);
    // the database this one took the place of: a whole copy of the new one is the proof it waited for
    for (const file of set.older) await removeFile(file.name);
  }

  private async damageInFile(file: string): Promise<string | null> {
    let copy: SqlExecutor | undefined;
    try {
      copy = await openEncryptedExecutor(file);
      return await damageIn(copy);
    } catch (err) {
      return faultText(err);
    } finally {
      await copy?.close();
    }
  }
}
