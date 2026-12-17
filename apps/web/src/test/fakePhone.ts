import type { Database, SqlJsStatic } from 'sql.js';
import { sqlJs } from './sqlJsExecutor';

// a phone as the app meets it: the SQLite plugin and munni's own one beside it, over files that outlive a start. Each
// file is sealed with the key it was made under, and a copy or a move of an open one is refused, as a mistake would be

interface PhoneFile {
  key: string;
  bytes: Uint8Array;
  at: number;
}

type SqlValue = string | number | null;

const PAGE = 4096;

export class FakePhone {
  readonly files = new Map<string, PhoneFile>();
  platform: 'ios' | 'android' = 'ios';
  secret: string | null = null;
  /** what the key store answers instead of a key */
  keyFault: 'locked' | 'unreadable' | null = null;
  free = 10_000_000_000;
  now = 1_800_000_000_000;
  /** thrown at the next opens, one each */
  readonly refusals: string[] = [];
  /** every file made by a copy, in order */
  readonly copied: string[] = [];
  private readonly open = new Map<string, Database>();
  private readonly connections = new Set<string>();

  private constructor(private readonly SQL: SqlJsStatic) {}

  static async make(): Promise<FakePhone> {
    return new FakePhone(await sqlJs());
  }

  /** the globals the app reads: the shell, and its plugins */
  install(): void {
    (globalThis as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => this.platform,
      Plugins: { CapacitorSQLite: this.sqlite, StoreGuard: this.guard },
    };
  }

  static remove(): void {
    (globalThis as { Capacitor?: unknown }).Capacitor = undefined;
  }

  /** the app ends without closing anything: what was committed is in the files, an open transaction is not */
  kill(): void {
    for (const [name, db] of this.open) {
      try {
        db.run('ROLLBACK');
      } catch {
        // no transaction was open
      }
      this.keep(name, db);
      db.close();
    }
    this.open.clear();
    this.connections.clear();
  }

  names(of = ''): string[] {
    return [...this.files.keys()].filter((name) => name.startsWith(of)).sort((a, b) => a.localeCompare(b));
  }

  /** what a file holds, read beside the app */
  async read(name: string, sql: string): Promise<Record<string, unknown>[]> {
    const live = this.open.get(name);
    const db = live ?? new this.SQL.Database((this.files.get(name) as PhoneFile).bytes);
    const stmt = db.prepare(sql);
    const rows: Record<string, unknown>[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    if (!live) db.close();
    return rows;
  }

  /** no engine opens it any more */
  breakHeader(name: string): void {
    const file = this.files.get(name) as PhoneFile;
    file.bytes = file.bytes.slice();
    file.bytes.fill(0x5a, 0, 100);
  }

  /** it opens and counts, and the pages of one table are gone */
  async breakTable(name: string, table: string): Promise<void> {
    const file = this.files.get(name) as PhoneFile;
    const [{ rootpage }] = (await this.read(name, `SELECT rootpage FROM sqlite_master WHERE name = '${table}'`)) as { rootpage: number }[];
    file.bytes = file.bytes.slice();
    file.bytes.fill(0xff, (rootpage - 1) * PAGE, rootpage * PAGE);
  }

  /** an index that misses a row its table has */
  async misindex(name: string, index: string, write: string): Promise<void> {
    const file = this.files.get(name) as PhoneFile;
    const [entry] = (await this.read(name, `SELECT tbl_name, rootpage, sql FROM sqlite_master WHERE name = '${index}'`)) as { tbl_name: string; rootpage: number; sql: string }[];
    const changed = (bytes: Uint8Array, work: (db: Database) => void): Uint8Array => {
      const db = new this.SQL.Database(bytes);
      work(db);
      const out = db.export();
      db.close();
      return out;
    };
    const without = changed(file.bytes, (db) => {
      db.run('PRAGMA writable_schema = ON');
      db.run('DELETE FROM sqlite_master WHERE name = ?', [index]);
    });
    const written = changed(without, (db) => void db.run(write));
    file.bytes = changed(written, (db) => {
      db.run('PRAGMA writable_schema = ON');
      db.run("INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('index', ?, ?, ?, ?)", [index, entry.tbl_name, entry.rootpage, entry.sql]);
    });
  }

  private keep(name: string, db: Database): void {
    const held = this.files.get(name);
    if (held) this.files.set(name, { ...held, bytes: db.export(), at: this.now });
  }

  private closed(name: string): PhoneFile {
    if (this.open.has(name)) throw new Error(`${name} is open`);
    const file = this.files.get(name);
    if (!file) throw new Error(`${name} is not there`);
    return file;
  }

  private connection(name: string): Database {
    const db = this.open.get(name);
    // the plugin's own words: the crash reports leave them out by these (main.tsx)
    if (!db) throw new Error(`No available connection for database ${name}`);
    return db;
  }

  readonly sqlite = {
    isSecretStored: async () => {
      if (this.keyFault && this.platform === 'android') throw new Error('the preferences do not open');
      return { result: this.secret !== null && this.keyFault === null };
    },
    setEncryptionSecret: async ({ passphrase }: { passphrase: string }) => {
      if (this.secret !== null) throw new Error('passphrase already stored in keychain');
      this.secret = passphrase;
      if ([...this.files.values()].some((file) => file.key !== passphrase)) throw new Error('State for a file not correct');
    },
    createConnection: async ({ database }: { database: string }) => {
      if (this.connections.has(database)) throw new Error(`Connection ${database} already exists`);
      this.connections.add(database);
    },
    open: async ({ database }: { database: string }) => {
      const refusal = this.refusals.shift();
      if (refusal) throw new Error(refusal);
      if (this.secret === null) throw new Error('No Passphrase stored');
      const file = this.files.get(database);
      const db = new this.SQL.Database(file?.bytes);
      try {
        if (file && file.key !== this.secret) throw new Error('file is not a database');
        db.exec('SELECT count(*) FROM sqlite_master');
      } catch (err) {
        db.close();
        // iOS keeps the engine's words to itself
        throw new Error(this.platform === 'ios' ? 'Open: Cannot open the DB' : `${(err as Error).message} (code 26)`);
      }
      if (!file) this.files.set(database, { key: this.secret, bytes: db.export(), at: this.now });
      this.open.set(database, db);
    },
    run: async ({ database, statement, values }: { database: string; statement: string; values: SqlValue[] }) => {
      this.connection(database).run(statement, values);
    },
    executeSet: async ({ database, set, transaction }: { database: string; set: { statement: string; values: SqlValue[] }[]; transaction: boolean }) => {
      const db = this.connection(database);
      if (transaction) db.run('BEGIN');
      try {
        for (const one of set) db.run(one.statement, one.values);
        if (transaction) db.run('COMMIT');
      } catch (err) {
        if (transaction) db.run('ROLLBACK');
        throw err;
      }
    },
    query: async ({ database, statement, values }: { database: string; statement: string; values: SqlValue[] }) => {
      const stmt = this.connection(database).prepare(statement);
      try {
        stmt.bind(values);
        const rows: Record<string, unknown>[] = [];
        while (stmt.step()) rows.push(stmt.getAsObject());
        return { values: rows };
      } finally {
        stmt.free();
      }
    },
    beginTransaction: async ({ database }: { database: string }) => {
      this.connection(database).run('BEGIN');
    },
    commitTransaction: async ({ database }: { database: string }) => {
      this.connection(database).run('COMMIT');
    },
    rollbackTransaction: async ({ database }: { database: string }) => {
      this.connection(database).run('ROLLBACK');
    },
    closeConnection: async ({ database }: { database: string }) => {
      const db = this.open.get(database);
      if (db) {
        this.keep(database, db);
        db.close();
        this.open.delete(database);
      }
      this.connections.delete(database);
    },
  };

  readonly guard = {
    key: async () => {
      if (this.keyFault) return { state: this.keyFault, detail: 'keychain -25308' };
      return { state: this.secret === null ? 'absent' : 'present' };
    },
    dropKey: async () => {
      this.secret = null;
      this.keyFault = null;
      return { restarts: false };
    },
    files: async () => ({ files: [...this.files].map(([name, file]) => ({ name, bytes: file.bytes.length, at: file.at })), free: this.free }),
    copy: async ({ from, to }: { from: string; to: string }) => {
      this.files.set(to, { ...this.closed(from), at: this.now });
      this.copied.push(to);
    },
    move: async ({ from, to }: { from: string; to: string }) => {
      const file = this.closed(from);
      this.files.delete(from);
      this.files.set(to, file);
    },
    remove: async ({ name }: { name: string }) => {
      if (this.open.has(name)) throw new Error(`${name} is open`);
      this.files.delete(name);
    },
    diagnose: async ({ name }: { name: string }) => {
      const file = this.files.get(name);
      if (this.keyFault) return { code: -1, message: 'no key to open it with' };
      if (!file) return { code: 14, message: 'unable to open database file' };
      if (file.key !== this.secret) return { code: 26, message: 'file is not a database' };
      const db = new this.SQL.Database(file.bytes);
      try {
        db.exec('SELECT count(*) FROM sqlite_master');
        return { code: 0, message: 'not an error' };
      } catch (err) {
        return { code: 26, message: (err as Error).message };
      } finally {
        db.close();
      }
    },
  };
}
