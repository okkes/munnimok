import { reportError } from '@/lib/report';
import type { SqlExecutor } from './sqlDocuments';
import { faultOf } from './storeFaults';

// the web bundle never imports native code (platform.ts rule), so the plugin comes through the injected Capacitor global.
// Its key stands in the keychain or the key store and never leaves the phone; storeGuard makes it and says how it stands

interface SqliteQueryResult {
  values?: Record<string, unknown>[];
}

interface CapacitorSqlitePlugin {
  isSecretStored(): Promise<{ result?: boolean }>;
  setEncryptionSecret(options: { passphrase: string }): Promise<void>;
  createConnection(options: {
    database: string;
    version: number;
    encrypted: boolean;
    mode: string;
    readonly: boolean;
  }): Promise<void>;
  open(options: { database: string }): Promise<void>;
  run(options: { database: string; statement: string; values: unknown[]; transaction: boolean }): Promise<unknown>;
  executeSet(options: { database: string; set: { statement: string; values: unknown[] }[]; transaction: boolean }): Promise<unknown>;
  query(options: { database: string; statement: string; values: unknown[] }): Promise<SqliteQueryResult>;
  beginTransaction(options: { database: string }): Promise<void>;
  commitTransaction(options: { database: string }): Promise<void>;
  rollbackTransaction(options: { database: string }): Promise<void>;
  closeConnection(options: { database: string; readonly: boolean }): Promise<void>;
}

const injected = (): CapacitorSqlitePlugin | undefined =>
  (globalThis as { Capacitor?: { Plugins?: { CapacitorSQLite?: CapacitorSqlitePlugin } } }).Capacitor?.Plugins
    ?.CapacitorSQLite;

export function sqlitePlugin(): CapacitorSqlitePlugin {
  const plugin = injected();
  if (!plugin) throw new Error('CapacitorSQLite plugin not available');
  return plugin;
}

export const sqliteAvailable = (): boolean => !!injected();

/** what `PRAGMA cipher_version` reported at open; plain SQLite answers empty, so null means the store is NOT SQLCipher */
let cipherVersion: string | null = null;
export const sqlCipherVersion = (): string | null => cipherVersion;

/** who holds a name's one connection: an executor left behind must not close the one that came after it */
const holders = new Map<string, symbol>();

export async function openEncryptedExecutor(database: string): Promise<SqlExecutor> {
  const plugin = sqlitePlugin();
  const mine = Symbol(database);
  holders.set(database, mine);

  // the native side outlives a reload of the page, and a connection left from before it makes createConnection throw
  await plugin.closeConnection({ database, readonly: false }).catch(() => undefined);
  await plugin.createConnection({ database, version: 1, encrypted: true, mode: 'secret', readonly: false });
  try {
    await plugin.open({ database });
  } catch (err) {
    await plugin.closeConnection({ database, readonly: false }).catch(() => undefined);
    throw err;
  }

  // a failure to answer records null (= no proof), never an open failure
  try {
    const result = await plugin.query({ database, statement: 'PRAGMA cipher_version;', values: [] });
    const rows = result.values ?? [];
    const clean = rows[0] && 'ios_columns' in rows[0] ? rows.slice(1) : rows;
    const value = Object.values(clean[0] ?? {})[0];
    cipherVersion = typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    cipherVersion = null;
  }

  let batchRefused = false;
  let inTransaction = false;
  return {
    async run(statement, params = []) {
      // transaction:false — explicit BEGIN/COMMIT drives batches instead
      await plugin.run({ database, statement, values: params, transaction: false });
    },
    async batch(statements) {
      if (statements.length === 0) return;
      if (!batchRefused) {
        try {
          // one flat value list per statement: a list of lists makes the plugin paste the values into the SQL text itself.
          // Outside a transaction it gets its own: a commit for every row takes longer than the rows
          await plugin.executeSet({ database, set: statements.map((s) => ({ statement: s.sql, values: s.params })), transaction: !inTransaction });
          return;
        } catch (err) {
          // the database's own trouble meets the statements one by one as well
          if (faultOf(err) !== 'unknown') throw err;
          // a plugin build that refuses the batch costs speed, never the sync: statements go one by one, reported once
          batchRefused = true;
          reportError('sqlite-batch', err);
        }
      }
      for (const s of statements) await plugin.run({ database, statement: s.sql, values: s.params, transaction: false });
    },
    async query(statement, params = []) {
      const result = await plugin.query({ database, statement, values: params });
      const rows = result.values ?? [];
      // raw-plugin quirk: on iOS the first row is {"ios_columns":[...]}, which the plugin's JS wrapper strips;
      // unstripped, JSON.parse(undefined) broke the whole first sync
      return rows[0] && 'ios_columns' in rows[0] ? rows.slice(1) : rows;
    },
    async transaction(fn) {
      // before the call: a batch sent right behind it already stands inside
      inTransaction = true;
      try {
        await plugin.beginTransaction({ database });
      } catch (err) {
        inTransaction = false;
        throw err;
      }
      try {
        await fn();
        await plugin.commitTransaction({ database });
      } catch (err) {
        await plugin.rollbackTransaction({ database }).catch(() => undefined);
        throw err;
      } finally {
        inTransaction = false;
      }
    },
    async close() {
      if (holders.get(database) !== mine) return;
      holders.delete(database);
      await plugin.closeConnection({ database, readonly: false }).catch(() => undefined);
    },
  };
}
