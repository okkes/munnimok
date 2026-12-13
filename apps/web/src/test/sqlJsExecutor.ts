import initSqlJs from 'sql.js';
import type { Database } from 'sql.js';
import type { SqlExecutor } from '@/db/sqlBackend';

// the encrypted store's SQL, run by sql.js: on a phone the executor is SQLCipher

let loading: ReturnType<typeof initSqlJs> | undefined;

export function sqlJs(): ReturnType<typeof initSqlJs> {
  loading ??= initSqlJs();
  return loading;
}

export function sqlJsExecutor(db: Database): SqlExecutor {
  return {
    async run(sql, params = []) {
      db.run(sql, params);
    },
    async batch(statements) {
      for (const statement of statements) db.run(statement.sql, statement.params);
    },
    async query(sql, params = []) {
      const stmt = db.prepare(sql);
      stmt.bind(params);
      const rows: Record<string, unknown>[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      stmt.free();
      return rows;
    },
    async transaction(fn) {
      db.run('BEGIN');
      try {
        await fn();
        db.run('COMMIT');
      } catch (err) {
        db.run('ROLLBACK');
        throw err;
      }
    },
    async close() {
      db.close();
    },
    async destroy() {
      db.close();
    },
  };
}
