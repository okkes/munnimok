import { compareHlc } from '@/sync/hlc';
import { LIVE_QUERY_QUIET_MS } from './backend';
import type { StorageBackend, TableScope } from './backend';
import { READ_CHUNK, WriteBatch, eachDocumentPage } from './sqlDocuments';
import type { SqlExecutor, SqlParam } from './sqlDocuments';
import { ENTITIES, entityTable } from './sqlSchema';
import type {
  EntityName,
  EntityRowMap,
  MetaRow,
  OutboxRow,
  QuoteCacheRow,
  ConnectorConnRow,
} from './types';

// StorageBackend over a SQL engine (SQLCipher on native shells, sql.js in the parity suite); what the tables hold stands in
// sqlSchema, and filters other than the space run in JS

/** ids per read: at some forty characters each, well inside one message */
const ID_PAGE = 20_000;

/** rows as they stand last: one rewritten while it was read came by twice */
const lastOf = <T>(rows: T[], key: (row: T) => string): T[] => [...new Map(rows.map((row) => [key(row), row])).values()];

const entityDep = (entity: EntityName): string => `e:${entity}`;
const metaDep = (key: string): string => `m:${key}`;
const OUTBOX_DEP = 'outbox';
const CONN_DEP = 'connectorConn';
const QUOTE_DEP = 'quoteCache';

/** a re-run still going after this lets the next one start — a hung query must never stall the rest */
const RERUN_WATCHDOG_MS = 5_000;

const intersects = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const dep of small) if (large.has(dep)) return true;
  return false;
};

export interface SqlBackendHooks {
  /** after a write that stands: outside a transaction at once, inside one after its commit */
  onWrite?: () => void;
  onClose?: () => void;
}

interface LiveSub {
  queued: boolean;
  touched(written: ReadonlySet<string>): void;
  run(): Promise<void>;
}

// #554: a write wakes only the live queries that read what it touched (like Dexie's liveQuery); reads carry no
// async context, so re-runs go one at a time to record their reads (a read by anyone meanwhile counts: spare, never missed)
export class SqlStorageBackend implements StorageBackend {
  private readonly subs = new Set<LiveSub>();
  private inTransaction = false;
  /** what the open transaction wrote (and anyone meanwhile — BEGIN is connection-wide): announced after the commit */
  private txDeps = new Set<string>();
  private readonly recorders = new Set<Set<string>>();
  private burstDepth = 0;
  private lastWriteAt = Number.NEGATIVE_INFINITY;
  private readonly rerunQueue: LiveSub[] = [];
  private pumping = false;
  private closed = false;

  constructor(
    private readonly sql: SqlExecutor,
    private readonly hooks: SqlBackendHooks = {},
  ) {}

  async burst<T>(fn: () => Promise<T>): Promise<T> {
    this.burstDepth += 1;
    try {
      return await fn();
    } finally {
      this.burstDepth -= 1;
      // the burst's end counts as a write: the quiet window starts here
      this.lastWriteAt = performance.now();
    }
  }

  private read(dep: string): void {
    for (const recorder of this.recorders) recorder.add(dep);
  }

  /** inside `transact` the announcement waits for the commit: a live query must never see a half-applied batch */
  private emit(dep: string): void {
    if (this.inTransaction) {
      this.txDeps.add(dep);
      return;
    }
    this.announce(new Set([dep]));
  }

  private announce(written: ReadonlySet<string>): void {
    this.hooks.onWrite?.();
    this.lastWriteAt = performance.now();
    for (const sub of this.subs) sub.touched(written);
  }

  private quiet(): boolean {
    return this.burstDepth === 0 && !this.inTransaction && performance.now() - this.lastWriteAt >= LIVE_QUERY_QUIET_MS;
  }

  private enqueue(sub: LiveSub): void {
    // a re-run a timer held must not reach a closed database (sign-out mid-burst)
    if (this.closed) return;
    if (!sub.queued) {
      sub.queued = true;
      this.rerunQueue.push(sub);
    }
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let sub = this.rerunQueue.shift(); sub; sub = this.rerunQueue.shift()) {
        sub.queued = false;
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        const released = new Promise<void>((resolve) => {
          watchdog = setTimeout(resolve, RERUN_WATCHDOG_MS);
        });
        await Promise.race([sub.run(), released]);
        clearTimeout(watchdog);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async documents<T>(table: string, condition = '', params: SqlParam[] = []): Promise<T[]> {
    const out: T[] = [];
    await eachDocumentPage(this.sql, { table, condition, params }, (rows) => {
      for (const { json } of rows) if (json !== null) out.push(JSON.parse(json) as T);
    });
    return out;
  }

  private async rowsOf<E extends EntityName>(entity: E, condition = '', params: SqlParam[] = []) {
    this.read(entityDep(entity));
    return lastOf(await this.documents<EntityRowMap[E]>(entityTable(entity), condition, params), (row) => row.id);
  }

  async get<E extends EntityName>(entity: E, id: string) {
    const rows = await this.rowsOf(entity, ' AND id = ?', [id]);
    return rows[0];
  }

  bySpace<E extends Exclude<EntityName, 'space'>>(entity: E, spaceId: string) {
    return this.rowsOf(entity, ' AND spaceId = ?', [spaceId]);
  }

  allRows<E extends EntityName>(entity: E) {
    return this.rowsOf(entity);
  }

  async countBySpace(entity: Exclude<EntityName, 'space'>, spaceId: string) {
    this.read(entityDep(entity));
    const rows = await this.sql.query(`SELECT COUNT(*) AS n FROM ${entityTable(entity)} WHERE spaceId = ?`, [spaceId]);
    return Number(rows[0]?.n ?? 0);
  }

  async spaceIdsOf(entity: Exclude<EntityName, 'space'>) {
    this.read(entityDep(entity));
    const rows = await this.sql.query(`SELECT DISTINCT spaceId FROM ${entityTable(entity)} WHERE spaceId IS NOT NULL`);
    return rows.map((row) => row.spaceId as string);
  }

  async put(entity: EntityName, row: Record<string, unknown> & { id: string }) {
    await this.sql.run(`INSERT OR REPLACE INTO ${entityTable(entity)} (id, spaceId, json) VALUES (?, ?, ?)`, [
      row.id,
      (row.spaceId as string) ?? null,
      JSON.stringify(row),
    ]);
    this.emit(entityDep(entity));
  }

  async getMany<E extends EntityName>(entity: E, ids: string[]) {
    const rows: EntityRowMap[E][] = [];
    for (let i = 0; i < ids.length; i += READ_CHUNK) {
      const chunk = ids.slice(i, i + READ_CHUNK);
      rows.push(...(await this.rowsOf(entity, ` AND id IN (${chunk.map(() => '?').join(',')})`, chunk)));
    }
    return rows;
  }

  async putMany(entity: EntityName, rows: (Record<string, unknown> & { id: string })[]) {
    if (rows.length === 0) return;
    const sql = `INSERT OR REPLACE INTO ${entityTable(entity)} (id, spaceId, json) VALUES (?, ?, ?)`;
    const batch = new WriteBatch(this.sql);
    for (const row of rows) await batch.add(sql, [row.id, (row.spaceId as string) ?? null, JSON.stringify(row)]);
    await batch.flush();
    this.emit(entityDep(entity));
  }

  async deleteBySpace(entity: Exclude<EntityName, 'space'>, spaceId: string) {
    await this.sql.run(`DELETE FROM ${entityTable(entity)} WHERE spaceId = ?`, [spaceId]);
    this.emit(entityDep(entity));
  }

  async deleteRow(entity: EntityName, id: string) {
    await this.sql.run(`DELETE FROM ${entityTable(entity)} WHERE id = ?`, [id]);
    this.emit(entityDep(entity));
  }

  async outboxAdd(op: OutboxRow) {
    // INSERT (not REPLACE): op ids are unique, a duplicate is a bug
    await this.sql.run('INSERT INTO outbox (opId, spaceId, hlc, json) VALUES (?, ?, ?, ?)', [
      op.opId,
      op.spaceId,
      op.hlc,
      JSON.stringify(op),
    ]);
    this.emit(OUTBOX_DEP);
  }

  outboxAll() {
    this.read(OUTBOX_DEP);
    return this.documents<OutboxRow>('outbox');
  }

  async outboxSpaceIds() {
    this.read(OUTBOX_DEP);
    return (await this.sql.query('SELECT spaceId FROM outbox')).map((r) => r.spaceId as string);
  }

  async outboxBySpace(spaceId: string) {
    this.read(OUTBOX_DEP);
    const rows = await this.documents<OutboxRow>('outbox', ' AND spaceId = ?', [spaceId]);
    return rows.sort((a, b) => compareHlc(a.hlc, b.hlc));
  }

  async outboxDelete(opIds: string[]) {
    if (opIds.length === 0) return;
    await this.sql.run(`DELETE FROM outbox WHERE opId IN (${opIds.map(() => '?').join(',')})`, opIds);
    this.emit(OUTBOX_DEP);
  }

  async outboxDeleteBySpace(spaceId: string) {
    await this.sql.run('DELETE FROM outbox WHERE spaceId = ?', [spaceId]);
    this.emit(OUTBOX_DEP);
  }

  async metaGet(key: string): Promise<MetaRow | undefined> {
    this.read(metaDep(key));
    const values = await this.documents<unknown>('meta', ' AND key = ?', [key]);
    return values.length > 0 ? { key, value: values.at(-1) } : undefined;
  }

  async metaPut(key: string, value: unknown) {
    await this.sql.run('INSERT OR REPLACE INTO meta (key, json) VALUES (?, ?)', [key, JSON.stringify(value ?? null)]);
    this.emit(metaDep(key));
  }

  async metaDelete(key: string) {
    await this.sql.run('DELETE FROM meta WHERE key = ?', [key]);
    this.emit(metaDep(key));
  }

  async connectorConnAll() {
    this.read(CONN_DEP);
    return lastOf(await this.documents<ConnectorConnRow>('connector_conn'), (row) => row.id);
  }

  async connectorConnGet(id: string) {
    this.read(CONN_DEP);
    return (await this.documents<ConnectorConnRow>('connector_conn', ' AND id = ?', [id])).at(-1);
  }

  async connectorConnPut(row: ConnectorConnRow) {
    await this.sql.run('INSERT OR REPLACE INTO connector_conn (id, json) VALUES (?, ?)', [row.id, JSON.stringify(row)]);
    this.emit(CONN_DEP);
  }

  async connectorConnDelete(id: string) {
    await this.sql.run('DELETE FROM connector_conn WHERE id = ?', [id]);
    this.emit(CONN_DEP);
  }

  async quoteCacheAll() {
    this.read(QUOTE_DEP);
    return lastOf(await this.documents<QuoteCacheRow>('quote_cache'), (row) => row.key);
  }

  async quoteCachePutAll(rows: QuoteCacheRow[]) {
    for (const row of rows) {
      await this.sql.run('INSERT OR REPLACE INTO quote_cache (key, json) VALUES (?, ?)', [row.key, JSON.stringify(row)]);
    }
    this.emit(QUOTE_DEP);
  }

  // SQL BEGIN is connection-wide: concurrent un-awaited Repo writes raced into a nested BEGIN on SQLCipher,
  // so transactions queue (Dexie schedules its own)
  private txQueue: Promise<void> = Promise.resolve();

  async transact(_tables: TableScope[], fn: () => Promise<void>) {
    // the table list is a Dexie requirement the SQL engine doesn't share
    const run = async () => {
      this.inTransaction = true;
      let committed = false;
      try {
        await this.sql.transaction(fn);
        committed = true;
      } finally {
        this.inTransaction = false;
        const written = this.txDeps;
        this.txDeps = new Set();
        // a rollback took every write of the window with it
        if (committed && written.size > 0) this.announce(written);
      }
    };
    const next = this.txQueue.then(run, run);
    // keep the chain alive when a transaction rejects
    this.txQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async emptySynced(drops: (key: string) => boolean) {
    await this.transact([], async () => {
      for (const entity of ENTITIES) {
        await this.sql.run(`DELETE FROM ${entityTable(entity)}`);
        this.emit(entityDep(entity));
      }
      await this.sql.run('DELETE FROM outbox');
      this.emit(OUTBOX_DEP);
      await this.sql.run('DELETE FROM quote_cache');
      this.emit(QUOTE_DEP);
      for (const key of (await this.metaKeys()).filter(drops)) {
        await this.sql.run('DELETE FROM meta WHERE key = ?', [key]);
        this.emit(metaDep(key));
      }
    });
  }

  // one column of a table, paged like every read: a hundred thousand ids are more than one message from native code. A
  // row written while this runs takes a new place at the end, and would be listed twice
  private async column(table: string, name: string): Promise<string[]> {
    const out = new Set<string>();
    let after = 0;
    for (;;) {
      const page = await this.sql.query(`SELECT rowid AS place, ${name} AS value FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ${ID_PAGE}`, [after]);
      for (const row of page) out.add(row.value as string);
      if (page.length < ID_PAGE) return [...out];
      after = Number(page.at(-1)?.place);
    }
  }

  /** the ids a table holds and nothing of its rows: a copy is checked against them */
  idsOf(entity: EntityName): Promise<string[]> {
    return this.column(entityTable(entity), 'id');
  }

  outboxIds(): Promise<string[]> {
    return this.column('outbox', 'opId');
  }

  metaKeys(): Promise<string[]> {
    return this.column('meta', 'key');
  }

  subscribe<T>(query: () => Promise<T>, onNext: (value: T) => void, onError?: (err: unknown) => void) {
    let cancelled = false;
    let reading: Set<string> | null = null;
    /** what the last run read — null until one settled: then anything wakes it */
    let deps: Set<string> | null = null;
    let dirty = false;
    let waiting = false;
    let lastRunEndedAt = Number.NEGATIVE_INFINITY;
    const fail = onError ?? ((err: unknown) => console.error('live query failed', err));

    const run = (): Promise<void> => {
      if (cancelled) return Promise.resolve();
      const reads = new Set<string>();
      reading = reads;
      this.recorders.add(reads);
      let failed = false;
      return query()
        .then(
          (value) => {
            if (!cancelled) onNext(value);
          },
          (err: unknown) => {
            failed = true;
            if (!cancelled) fail(err);
          },
        )
        .finally(() => {
          this.recorders.delete(reads);
          reading = null;
          // a failed run may not have reached its reads: anything wakes it again
          deps = failed ? null : reads;
          lastRunEndedAt = performance.now();
          if (dirty) {
            dirty = false;
            hold();
          }
        });
    };
    const hold = () => {
      if (cancelled || waiting) return;
      waiting = true;
      const check = () => {
        if (cancelled) return;
        if (!this.quiet()) {
          setTimeout(check, LIVE_QUERY_QUIET_MS);
          return;
        }
        waiting = false;
        this.enqueue(sub);
      };
      setTimeout(check, LIVE_QUERY_QUIET_MS);
    };
    const sub: LiveSub = {
      queued: false,
      run,
      touched: (written) => {
        if (cancelled || waiting || sub.queued) return;
        if (reading) {
          // a write under a run that already read it: once more afterwards
          if (intersects(reading, written)) dirty = true;
          return;
        }
        if (deps && !intersects(deps, written)) return;
        if (this.burstDepth === 0 && performance.now() - lastRunEndedAt >= LIVE_QUERY_QUIET_MS) this.enqueue(sub);
        else hold();
      },
    };
    this.subs.add(sub);
    void run();
    return () => {
      cancelled = true;
      this.subs.delete(sub);
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.hooks.onClose?.();
    void this.sql.close();
  }
}
