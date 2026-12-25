// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import type { StorageBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { SqlStorageBackend } from '@/db/sqlBackend';
import { initSqlSchema } from '@/db/sqlSchema';
import type { EntityName, OutboxRow } from '@/db/types';
import { minorUnitChange } from '@/domain/minorUnitFields';
import { lineMark } from '@/domain/receiptLineCats';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { sealFile } from '@/lib/sealedFile';
import { applyOp } from '@/sync/merge';
import { HlcClock } from '@/sync/hlc';
import { sqlJs, sqlJsExecutor } from '@/test/sqlJsExecutor';
import { openBackup } from './backupFile';
import { foldMinorUnits } from './minorUnitFold';

// the vectors the server's MinorUnitFoldTests read too: the server and every device must write the one identical change
interface Vector {
  name: string;
  entity: EntityName;
  id: string;
  currency: string;
  row: Record<string, unknown>;
  fieldVersions: Record<string, string>;
  fields: Record<string, unknown>;
  rounded: number;
  opId: string;
  hlc: string;
}
const VECTORS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../server/tests/fixtures/minor-units-vectors.json'), 'utf8')) as {
  spaceId: string;
  cases: Vector[];
};
const SPACE = VECTORS.spaceId;
const SEED = '0mj4k2a00-0000-seed';

const stores: DexieBackend[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of stores.splice(0)) await s.destroy();
  for (const close of closers.splice(0)) close();
});

/** the phone's store, on sql.js in place of SQLCipher */
async function phone() {
  const sql = new (await sqlJs()).Database();
  const executor = sqlJsExecutor(sql);
  await initSqlSchema(executor);
  const store = new SqlStorageBackend(executor);
  closers.push(() => store.close());
  return { store, repo: new Repo(store, new HlcClock('mu'), { trackOutbox: true }) };
}

function device() {
  const store = new DexieBackend(new MunniDB(`munni_minor_${Math.random().toString(36).slice(2)}`));
  stores.push(store);
  return { store, repo: new Repo(store, new HlcClock('mu'), { trackOutbox: true }) };
}

/** a row as the copy holds it after a round: every field at the stamp that last wrote it */
async function written(store: StorageBackend, entity: EntityName, id: string, row: Record<string, unknown>, stamps: Record<string, string>, deleted: 0 | 1 = 0): Promise<void> {
  const fields = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null && value !== undefined));
  const fieldVersions = Object.fromEntries(Object.entries(stamps).filter(([field]) => field in fields));
  await store.put(entity, { id, spaceId: SPACE, ...fields, fieldVersions, deleted });
}

const sameStamp = (row: Record<string, unknown>, stamp = SEED): Record<string, string> => Object.fromEntries(Object.keys(row).map((field) => [field, stamp]));

async function seededVectors(on: 'browser' | 'phone' = 'browser') {
  const { store, repo } = on === 'phone' ? await phone() : device();
  for (const vector of VECTORS.cases) await written(store, vector.entity, vector.id, vector.row, vector.fieldVersions);
  return { store, repo };
}

describe('minorUnitChange', () => {
  it.each(VECTORS.cases.map((vector) => [vector.name, vector] as const))('%s: the pinned change', (_name, vector) => {
    const row = { id: vector.id, spaceId: SPACE, deleted: 0, fieldVersions: vector.fieldVersions, ...structuredClone(vector.row) };

    const change = minorUnitChange(vector.entity, row, vector.currency);

    expect(change).toEqual({ opId: vector.opId, hlc: vector.hlc, fields: vector.fields, rounded: vector.rounded });
    expect(row).toEqual({ id: vector.id, spaceId: SPACE, deleted: 0, fieldVersions: vector.fieldVersions, ...vector.row });
  });

  it('leaves a row in two decimals, an unknown code, a marked row and one of a kind without amounts', () => {
    const row = (fields: Record<string, unknown>) => ({ id: 'r', spaceId: SPACE, deleted: 0, fieldVersions: {}, ...fields });
    expect(minorUnitChange('transaction', row({ amountCents: 123456 }), 'EUR')).toBeNull();
    expect(minorUnitChange('transaction', row({ amountCents: 123456 }), 'ZZZ')).toBeNull();
    expect(minorUnitChange('transaction', row({ amountCents: 1235, minorUnits: 0 }), 'JPY')).toBeNull();
    expect(minorUnitChange('budget', row({ amountCents: 123456 }), 'JPY')).toBeNull();
    expect(minorUnitChange('txMeta', row({ needsReview: 0 }), 'JPY')).toBeNull();
  });

  it('#797: a receipt’s figure that is not known stays null and its line keeps its answer; the marks are no amounts', () => {
    const items = [
      { name: 'Made-up dates', totalCents: null },
      { name: 'Made-up figs', totalCents: 1234, sure: 'est' },
    ];
    const answer = { of: lineMark({ name: 'Made-up dates', totalCents: null }), s: 'cat', k: 'groceryFruit', v: 'c1' };
    const row = { id: 'rcp-kwd', spaceId: SPACE, deleted: 0, fieldVersions: {}, totalCents: null, totalSure: 'est', items, lineCats: { '0': answer } };
    const change = minorUnitChange('receipt', row, 'KWD');
    expect(change?.fields).toEqual({
      items: [
        { name: 'Made-up dates', totalCents: null },
        { name: 'Made-up figs', totalCents: 12340, sure: 'est' },
      ],
      lineCats: { '0': answer },
      minorUnits: 3,
    });
  });

  it('stands right behind the floor where no field was ever stamped, and three decimals more go exact', () => {
    const change = minorUnitChange('lot', { id: 'lot-1', spaceId: SPACE, deleted: 0, fieldVersions: {}, priceCents: 12345, totalCents: 24690 }, 'KWD');
    expect(change?.hlc.startsWith('000000000-0000-derived~')).toBe(true);
    expect(change?.fields).toEqual({ priceCents: 123450, totalCents: 246900, minorUnits: 3 });
    expect(minorUnitChange('holding', { id: 'h', spaceId: SPACE, deleted: 0, fieldVersions: {}, manualPriceCents: 1234 }, 'CLF')?.fields).toEqual({
      manualPriceCents: 123400,
      minorUnits: 4,
    });
  });
});

describe('foldMinorUnits', () => {
  it.each(['browser', 'phone'] as const)('in the %s store: every vector row rescaled once under its pinned id and stamp; a second start writes nothing', async (on) => {
    const { store, repo } = await seededVectors(on);

    expect(await foldMinorUnits(store, repo)).toBe(VECTORS.cases.length);

    const sent = await store.outboxAll();
    for (const vector of VECTORS.cases) {
      expect(await store.get(vector.entity, vector.id)).toMatchObject(vector.fields);
      expect(sent.find((op) => op.entityId === vector.id)).toMatchObject({ opId: vector.opId, hlc: vector.hlc, fields: vector.fields });
    }
    expect((await store.get('eventTx', 'claim-fixture-jpy'))?.key).toBe('123456#1');

    expect(await foldMinorUnits(store, repo)).toBe(0);
    expect(await store.outboxAll()).toHaveLength(sent.length);
  });

  it('leaves rows in two decimals, marked, removed, without a currency of their own, or whose payment is marked', async () => {
    const { store, repo } = device();
    const rows: [EntityName, string, Record<string, unknown>][] = [
      ['transaction', 'tx-eur', { amountCents: -123456, currency: 'EUR', date: '2026-11-03', cats: [{ catId: 'cat-a', amountCents: 123456 }] }],
      ['transaction', 'tx-marked', { amountCents: -1235, currency: 'JPY', date: '2026-11-03', minorUnits: 0 }],
      ['txMeta', 'meta-marked', { txId: 'tx-marked', splits: [{ catId: 'cat-a', amountCents: 1235 }] }],
      ['receipt', 'rcp-space', { totalCents: 1550, items: [{ name: 'Made-up tea', totalCents: 1550 }] }],
      ['budget', 'budget-1', { amountCents: 50000 }],
    ];
    for (const [entity, id, row] of rows) await written(store, entity, id, row, sameStamp(row));
    await written(store, 'transaction', 'tx-removed', { amountCents: -123400, currency: 'JPY', date: '2026-11-03' }, sameStamp({ amountCents: 0, currency: 0, date: 0 }), 1);
    const before = await Promise.all(rows.map(([entity, id]) => store.get(entity, id)));

    expect(await foldMinorUnits(store, repo)).toBe(0);

    expect(await Promise.all(rows.map(([entity, id]) => store.get(entity, id)))).toEqual(before);
    expect((await store.get('transaction', 'tx-removed'))?.amountCents).toBe(-123400);
    expect(await store.outboxAll()).toEqual([]);
  });

  it('an older build’s change still waiting to be sent is outranked by the rescaled value', async () => {
    const { store, repo } = await seededVectors();
    const queued = '0mj4k2b00-0000-mu';
    // what the build before wrote and never sent: the account's balance in hundredths at a stamp newer than any fold
    await repo.upsertStamped(SPACE, [{ entity: 'account', entityId: 'acct-fixture-kwd', fields: { balanceCents: 999999 }, hlc: queued }]);

    await foldMinorUnits(store, repo);

    const ops = (await store.outboxAll()).filter((op) => op.entityId === 'acct-fixture-kwd');
    expect(ops.map((op) => op.hlc)).toEqual([queued, expect.stringMatching(/^0mj4k2b00-0000-mu~[0-9a-f]+$/)]);
    expect((await store.get('account', 'acct-fixture-kwd'))?.balanceCents).toBe(9999990);
    // the server receives both, in either order, on top of the change it wrote itself
    const server = VECTORS.cases.find((vector) => vector.id === 'acct-fixture-kwd')!;
    const serverOwn: OutboxRow = { opId: server.opId, spaceId: SPACE, entity: 'account', entityId: server.id, fields: server.fields, hlc: server.hlc };
    for (const order of [ops, [...ops].reverse()]) {
      let row = applyOp(null, { ...serverOwn, fields: { ...server.row, ...server.fields } }).row;
      for (const op of order) row = applyOp(row, op).row;
      expect(row).toMatchObject({ balanceCents: 9999990, minorUnits: 3 });
    }
  });

  it('a row the store refuses is left for the next start and the others are written', async () => {
    const { store, repo } = await seededVectors();
    // a reimbursement worth less than half a yen has no whole yen left: the store refuses a reimbursement of nothing
    const row = { accountId: 'acct-fixture-jpy', date: '2026-11-05', amountCents: -5000, currency: 'JPY', reimbursements: [{ txId: 'tx-fixture-jpy', amountCents: 30 }] };
    await written(store, 'transaction', 'tx-tiny', row, sameStamp(row));

    expect(await foldMinorUnits(store, repo)).toBe(VECTORS.cases.length);

    expect(await store.get('transaction', 'tx-tiny')).toMatchObject({ amountCents: -5000, reimbursements: [{ amountCents: 30 }] });
    expect(await store.get('transaction', 'tx-tiny')).not.toHaveProperty('minorUnits');
  });

  it('a failure half-way leaves every row as it was', async () => {
    const { store, repo } = await seededVectors();
    const before = await Promise.all(VECTORS.cases.map((vector) => store.get(vector.entity, vector.id)));
    const put = store.put.bind(store);
    let puts = 0;
    vi.spyOn(store, 'put').mockImplementation(async (entity, row) => {
      puts += 1;
      if (puts === 3) throw new Error('the disk is full');
      return put(entity, row);
    });

    await expect(foldMinorUnits(store, repo)).rejects.toThrow('the disk is full');

    vi.restoreAllMocks();
    expect(await Promise.all(VECTORS.cases.map((vector) => store.get(vector.entity, vector.id)))).toEqual(before);
    expect(await store.outboxAll()).toEqual([]);
    expect(await foldMinorUnits(store, repo)).toBe(VECTORS.cases.length);
  });

  it('a backup made before minor units is restored and rescaled at the next start', async () => {
    const vector = VECTORS.cases.find((c) => c.entity === 'account')!;
    const row = { id: vector.id, spaceId: SPACE, deleted: 0, fieldVersions: vector.fieldVersions, ...vector.row };
    const parts: BlobPart[] = [];
    async function* lines() {
      yield `${JSON.stringify({ rows: 'account', page: [row] })}\n`;
      yield `${JSON.stringify({ end: 1 })}\n`;
    }
    const head = { name: 'Sam', at: '2026-11-01T00:00:00Z', protocol: CLIENT_PROTOCOL - 1, build: 1, total: 1 };
    await sealFile(async (bytes) => void parts.push(bytes as BlobPart), 'correct horse', head, lines());
    const { store, repo } = device();

    const backup = await openBackup(new Blob(parts), 'correct horse');
    await backup.fill(store);

    expect((await store.get('account', vector.id))?.balanceCents).toBe(123456);
    expect(await foldMinorUnits(store, repo)).toBe(1);
    expect(await store.get('account', vector.id)).toMatchObject(vector.fields);
  });
});
