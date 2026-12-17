import type { SqlExecutor } from './sqlDocuments';
import type { EntityName } from './types';

// one document table per entity (id, spaceId, json) mirrors Dexie's row model, which makes parity testable

export const ENTITIES: readonly EntityName[] = [
  'space',
  'account',
  'category',
  'transaction',
  'txMeta',
  'accountLink',
  'recurring',
  'recurringDismiss',
  'budget',
  'event',
  'goal',
  'goalContribution',
  'receipt',
  'receiptLink',
  'receiptFile',
  'storeConn',
  'storeConnLink',
  'holding',
  'lot',
  'insightDismiss',
  'plan',
  'planSubject',
  'activity',
  // #296: forgotten here while Dexie had it: on native, user login crashed (`unknown entity: txSeen`)
  'txSeen',
  'eventInfo',
  'eventSpace',
  'eventTx',
  'eventFile',
  'eventSplit',
];

const ENTITY_SET: ReadonlySet<EntityName> = new Set(ENTITIES);

/** entity/table name allowlist keeps interpolated identifiers safe */
export const entityTable = (entity: EntityName): string => {
  if (!ENTITY_SET.has(entity)) throw new Error(`unknown entity: ${entity}`);
  return `e_${entity}`;
};

/** every table that holds more than a cache, and the column that names a row of it */
export const DEVICE_TABLES: readonly { table: string; key: string }[] = [
  { table: 'outbox', key: 'opId' },
  { table: 'meta', key: 'key' },
  { table: 'connector_conn', key: 'id' },
];
export const ROW_TABLES: readonly { table: string; key: string }[] = [...ENTITIES.map((entity) => ({ table: entityTable(entity), key: 'id' })), ...DEVICE_TABLES];

/** which tables note the rows they change, for the journal: `device` is what no server holds, `all` everything */
export type Followed = 'none' | 'device' | 'all';

const FOLLOWED: Record<Followed, readonly { table: string; key: string }[]> = { none: [], device: DEVICE_TABLES, all: ROW_TABLES };

// triggers, not the writing code: the note commits or rolls back with the change it is about, and no write path can
// forget it. A row rewritten by REPLACE fires the insert alone
const noteStatements = ({ table, key }: { table: string; key: string }): [string, string][] => [
  [`note_${table}_put`, `CREATE TRIGGER IF NOT EXISTS note_${table}_put AFTER INSERT ON ${table} BEGIN INSERT OR REPLACE INTO touched (kind, id) VALUES ('${table}', NEW.${key}); END`],
  [`note_${table}_gone`, `CREATE TRIGGER IF NOT EXISTS note_${table}_gone AFTER DELETE ON ${table} BEGIN INSERT OR REPLACE INTO touched (kind, id) VALUES ('${table}', OLD.${key}); END`],
];

const SCHEMA: readonly [string, string][] = [
  ...ENTITIES.flatMap((entity): [string, string][] => {
    const table = entityTable(entity);
    return [
      [table, `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, spaceId TEXT, json TEXT NOT NULL)`],
      [`idx_${table}_space`, `CREATE INDEX IF NOT EXISTS idx_${table}_space ON ${table} (spaceId)`],
    ];
  }),
  ['outbox', 'CREATE TABLE IF NOT EXISTS outbox (opId TEXT PRIMARY KEY, spaceId TEXT, hlc TEXT, json TEXT NOT NULL)'],
  ['idx_outbox_space', 'CREATE INDEX IF NOT EXISTS idx_outbox_space ON outbox (spaceId)'],
  ['meta', 'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, json TEXT NOT NULL)'],
  ['connector_conn', 'CREATE TABLE IF NOT EXISTS connector_conn (id TEXT PRIMARY KEY, json TEXT NOT NULL)'],
  ['quote_cache', 'CREATE TABLE IF NOT EXISTS quote_cache (key TEXT PRIMARY KEY, json TEXT NOT NULL)'],
  // AUTOINCREMENT: a row touched again while the journal copies it must get a place no copied one ever had
  ['touched', 'CREATE TABLE IF NOT EXISTS touched (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL, UNIQUE (kind, id))'],
];

export async function initSqlSchema(sql: SqlExecutor, followed: Followed = 'none'): Promise<void> {
  // asked once: every statement is a trip into native code, and nearly every start finds nothing missing
  const present = new Set((await sql.query('SELECT name FROM sqlite_master')).map((row) => row.name as string));
  for (const [name, statement] of [...SCHEMA, ...FOLLOWED[followed].flatMap(noteStatements)]) {
    if (!present.has(name)) await sql.run(statement);
  }
  if (present.has('store_inst')) await sql.run('DROP TABLE IF EXISTS store_inst');
}
