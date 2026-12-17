// document tables over a SQL engine: an id, a JSON text. What is read and written here goes through native code on a
// phone, and one message may only carry so much

export type SqlParam = string | number | null;

export interface SqlStatement {
  sql: string;
  params: SqlParam[];
}

export interface SqlExecutor {
  run(sql: string, params?: SqlParam[]): Promise<void>;
  // many `run`s in ONE call: each call crosses into native code on a phone. Only statements that may run twice
  // (INSERT OR REPLACE): an engine that refuses the batch replays them one by one
  batch(statements: SqlStatement[]): Promise<void>;
  query(sql: string, params?: SqlParam[]): Promise<Record<string, unknown>[]>;
  transaction(fn: () => Promise<void>): Promise<void>;
  close(): Promise<void>;
}

/** ids per SELECT … IN (the oldest SQLite builds bind at most 999 values) and rows per batched write (one message to native code) */
export const READ_CHUNK = 500;
const WRITE_CHUNK = 200;
// rows per read (#594): native code returns a read as ONE object, held in an Android heap
export const READ_PAGE = 2000;
// characters one message to or from native code may carry (#594): rows are no measure, a receipt holds its invoice.
// Android builds a read as one string, several times its size while it grows: 75 million characters ended the app
export const NATIVE_CHARS = 4_000_000;
/** a row up to this size travels with its page, so a full page of them is one message's worth */
const INLINE_CHARS = NATIVE_CHARS / READ_PAGE;

export interface DocumentQuery {
  table: string;
  /** read beside the JSON; names of this code's own, never input */
  columns?: readonly string[];
  /** ` AND …`, with its values in `params` */
  condition?: string;
  params?: SqlParam[];
  page?: number;
}

export interface DocumentRow {
  place: number;
  /** null: the row is kept without a document (a journal's removal) */
  json: string | null;
  [column: string]: unknown;
}

// what a table holds, in write order: a page carries its small rows, the large ones follow by size.
// A row rewritten mid-read moves to the end (REPLACE gives it a new place) and may come by twice
export async function eachDocumentPage(sql: SqlExecutor, query: DocumentQuery, take: (rows: DocumentRow[]) => Promise<void> | void): Promise<void> {
  const { table, columns = [], condition = '', params = [], page: limit = READ_PAGE } = query;
  const beside = columns.map((column) => `, ${column}`).join('');
  let after = 0;
  for (;;) {
    const page = await sql.query(
      `SELECT rowid AS place, length(json) AS size, CASE WHEN length(json) <= ${INLINE_CHARS} THEN json END AS json${beside} FROM ${table} WHERE rowid > ?${condition} ORDER BY rowid LIMIT ${limit}`,
      [after, ...params],
    );
    const large = page.filter((r) => r.json == null && r.size != null).map((r) => ({ place: Number(r.place), size: Number(r.size) }));
    const fetched = await largeJson(sql, table, large, condition, params);
    const rows: DocumentRow[] = [];
    for (const r of page) {
      const place = Number(r.place);
      const json = r.size == null ? null : ((r.json as string | null) ?? fetched.get(place));
      if (json !== undefined) rows.push({ ...r, place, json });
    }
    if (rows.length > 0) await take(rows);
    // a large row that left its place meanwhile stands behind this page now, also behind a last one
    const moved = fetched.size < large.length;
    if (page.length < limit && !moved) return;
    after = Number(page.at(-1)?.place);
  }
}

async function largeJson(sql: SqlExecutor, table: string, rows: { place: number; size: number }[], condition: string, params: SqlParam[]) {
  const found = new Map<number, string>();
  let places: number[] = [];
  let chars = 0;
  const fetch = async () => {
    if (places.length === 0) return;
    const got = await sql.query(
      `SELECT rowid AS place, json FROM ${table} WHERE rowid IN (${places.map(() => '?').join(',')})${condition}`,
      [...places, ...params],
    );
    for (const r of got) found.set(Number(r.place), r.json as string);
    places = [];
    chars = 0;
  };
  for (const { place, size } of rows) {
    if (size > NATIVE_CHARS) {
      const json = await slicedJson(sql, table, place, condition, params);
      if (json !== undefined) found.set(place, json);
    } else {
      if (chars + size > NATIVE_CHARS || places.length === READ_CHUNK) await fetch();
      places.push(place);
      chars += size;
    }
  }
  await fetch();
  return found;
}

/** a row larger than one message: SQLite cuts it, the pieces are joined here */
async function slicedJson(sql: SqlExecutor, table: string, place: number, condition: string, params: SqlParam[]): Promise<string | undefined> {
  let json = '';
  let size = Number.POSITIVE_INFINITY;
  for (let from = 1; from <= size; from += NATIVE_CHARS) {
    const rows = await sql.query(
      `SELECT length(json) AS size, substr(json, ?, ${NATIVE_CHARS}) AS part FROM ${table} WHERE rowid = ?${condition}`,
      [from, place, ...params],
    );
    if (rows.length === 0) return undefined;
    const now = Number(rows[0].size);
    // another row took this place between two slices: the pieces are of two rows
    if (from > 1 && now !== size) return slicedJson(sql, table, place, condition, params);
    size = now;
    json += rows[0].part as string;
  }
  return json;
}

/** writes that may run twice, sent in messages native code can take */
export class WriteBatch {
  private statements: SqlStatement[] = [];
  private chars = 0;

  constructor(private readonly sql: SqlExecutor) {}

  async add(sql: string, params: SqlParam[]): Promise<void> {
    const size = params.reduce<number>((sum, value) => sum + (typeof value === 'string' ? value.length : 0), 0);
    // a row larger than a message cannot be cut on the way in: it goes alone
    if (this.statements.length === WRITE_CHUNK || (this.statements.length > 0 && this.chars + size > NATIVE_CHARS)) await this.flush();
    this.statements.push({ sql, params });
    this.chars += size;
  }

  async flush(): Promise<void> {
    const statements = this.statements;
    this.statements = [];
    this.chars = 0;
    if (statements.length > 0) await this.sql.batch(statements);
  }
}
