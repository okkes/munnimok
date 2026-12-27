// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DexieBackend, StorageBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { SqlStorageBackend } from '@/db/sqlBackend';
import { initSqlSchema } from '@/db/sqlSchema';
import type { SpaceRow } from '@/db/types';
import { foldWrites } from '@/domain/graphFold';
import type { FoldWrite } from '@/domain/graphFold';
import { HlcClock } from '@/sync/hlc';
import type { Op } from '@/sync/merge';
import { graphsOf, putGraphs } from '@/test/graphs';
import { sqlJs, sqlJsExecutor } from '@/test/sqlJsExecutor';
import { OpLog, newDevice } from '@/test/twoDevices';
import type { Device } from '@/test/twoDevices';
import { foldGraphRows } from './graphRowsFold';

// the vectors the server's GraphRowsFoldTests read too: the server and every device must write the identical changes
interface Vector {
  name: string;
  row: Record<string, unknown>;
  fieldVersions: Record<string, string>;
  ops: FoldWrite[];
}
const VECTORS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../server/tests/fixtures/graph-rows-vectors.json'), 'utf8')) as { spaceId: string; cases: Vector[] };
const SPACE = VECTORS.spaceId;
const CASES = VECTORS.cases.map((vector) => [vector.name, vector] as const);

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

function browser(name = 'fold'): Device {
  const device = newDevice(name);
  closers.push(() => (device.store as DexieBackend).destroy());
  return device;
}

/** the phone's store, on sql.js in place of SQLCipher */
async function phone(): Promise<Device> {
  const executor = sqlJsExecutor(new (await sqlJs()).Database());
  await initSqlSchema(executor);
  const store = new SqlStorageBackend(executor);
  closers.push(() => store.close());
  return newDevice('fold', store);
}

const oldRow = (vector: Pick<Vector, 'row' | 'fieldVersions'>) => ({ id: SPACE, spaceId: SPACE, deleted: 0, name: 'Home', ...structuredClone(vector.row), fieldVersions: { name: '0mj4k2a00-0000-devA', ...vector.fieldVersions } }) as unknown as SpaceRow & Record<string, unknown>;

/** the whole of what is stored of the space and its graphs */
async function stored(store: StorageBackend) {
  const graphs = await store.bySpace('graph', SPACE);
  return { space: await store.get('space', SPACE), graphs: new Map(graphs.map((graph) => [graph.id, graph])) };
}

const serverOps = (writes: readonly FoldWrite[]): Op[] => writes.map((write) => ({ ...write, spaceId: SPACE, opId: write.opId as string }));

/** a list as a build before kept it, whatever type the row has now */
const oldLists = (fields: Record<string, unknown>) => fields as Partial<SpaceRow>;

describe('foldGraphRows', () => {
  it.each(CASES)('%s: the pinned changes', (_name, vector) => {
    expect(foldWrites(oldRow(vector))).toEqual(vector.ops);
  });

  it.each(CASES.flatMap(([name, vector]) => (['browser', 'phone'] as const).map((on) => [name, on, vector] as const)))(
    '%s, in the %s store: moved once under the pinned ids; a second start changes nothing',
    async (_name, on, vector) => {
      const { store, repo } = on === 'phone' ? await phone() : browser();
      await store.put('space', oldRow(vector));

      expect(await foldGraphRows(store, repo, { confirmed: false })).toBe(vector.ops.length);

      const queued = await store.outboxAll();
      expect(new Set(queued.map((op) => op.opId))).toEqual(new Set(vector.ops.map((op) => op.opId)));
      const once = await stored(store);
      expect(await foldGraphRows(store, repo, { confirmed: false })).toBe(0);
      expect(await foldGraphRows(store, repo, { confirmed: true })).toBe(0);
      expect(await stored(store)).toEqual(once);
      expect(await store.outboxAll()).toHaveLength(queued.length);
    },
  );

  it.each(CASES)('%s: a device that moved itself and one that got the server’s changes hold the same', async (_name, vector) => {
    const own = browser('own');
    const fresh = browser('fresh');
    for (const { store } of [own, fresh]) await store.put('space', oldRow(vector));
    await foldGraphRows(own.store, own.repo, { confirmed: false });
    const log = new OpLog();
    log.take(serverOps(vector.ops));

    await log.sync(own, fresh);

    // the server had every one of them already
    expect(log.ops).toHaveLength(vector.ops.length);
    expect(await stored(own.store)).toEqual(await stored(fresh.store));
    expect(await foldGraphRows(own.store, own.repo, { confirmed: true })).toBe(0);
  });

  it('what Trends shows is what the lists said, "every account" and the order of the graphs included', async () => {
    const { store, repo } = browser();
    const lists = Object.assign({}, ...VECTORS.cases.slice(0, 4).map((vector) => vector.row)) as Record<string, unknown>;
    await repo.upsert('space', SPACE, SPACE, oldLists(lists));

    await foldGraphRows(store, repo, { confirmed: false });

    const seen = await graphsOf(store, SPACE);
    expect(seen.spending).toEqual([
      { id: expect.any(String), name: 'Food', catIds: ['coffee', 'transport'], accountIds: ['acc-main', 'acc-save'], skipGoalSpending: true },
      { id: expect.any(String), name: 'Everything', catIds: ['consumption'] },
    ]);
    expect(seen.cashflow).toEqual([{ id: expect.any(String), name: 'Pocket', accountIds: ['acc-cash'] }]);
    expect(seen.recurring).toEqual([
      { id: expect.any(String), name: 'All' },
      { id: expect.any(String), name: 'Subs', kinds: ['subscription'], luxury: 'without', catIds: ['', 'subs'] },
    ]);
    expect(seen.allExpenses).toEqual(['acc-gone', 'acc-main']);
  });

  it('a list that still waits in the queue leaves with its rows, and the server ends in the new shape', async () => {
    const a = browser('devA');
    const b = browser('devB');
    const log = new OpLog();
    await a.repo.upsert('space', SPACE, SPACE, oldLists({ name: 'Home', trendGraphs: [{ id: 'g1', name: 'Food', catIds: ['coffee'] }], allExpensesAccountIds: ['main'] }));
    expect(await a.store.outboxAll()).toHaveLength(1);

    await foldGraphRows(a.store, a.repo, { confirmed: false });
    await log.sync(a, b);

    expect((await b.store.get('space', SPACE)) as unknown).toMatchObject({ name: 'Home', trendGraphs: null, allExpensesAccountIds: null });
    expect(await graphsOf(b.store, SPACE)).toMatchObject({ spending: [{ id: 'g1', name: 'Food', catIds: ['coffee'] }], allExpenses: ['main'] });
    expect(await foldGraphRows(b.store, b.repo, { confirmed: true })).toBe(0);
  });

  it('a device that held an older list brings nothing back for good: what the newest list no longer had goes again, what was ticked since stays', async () => {
    const older = { trendGraphs: [{ id: 'g1', name: 'Food', catIds: ['coffee', 'health'] }, { id: 'g2', name: 'Gone', catIds: ['subs'] }], allExpensesAccountIds: ['main', 'save'] };
    const newer = { trendGraphs: [{ id: 'g1', name: 'Food', catIds: ['coffee'] }], allExpensesAccountIds: null };
    const behind = browser('devA');
    const other = browser('devB');
    await behind.store.put('space', oldRow({ row: older, fieldVersions: { trendGraphs: '0mj4k2a00-0000-devB', allExpensesAccountIds: '0mj4k2a00-0000-devB' } }));
    const row = oldRow({ row: newer, fieldVersions: { trendGraphs: '0mj4k2b00-0000-devB', allExpensesAccountIds: '0mj4k2b00-0000-devB' } });
    await other.store.put('space', row);
    const log = new OpLog();
    log.take(serverOps(foldWrites(row)));

    // it starts without a connection, on what it holds, and the person ticks one more there
    await foldGraphRows(behind.store, behind.repo, { confirmed: false });
    expect((await graphsOf(behind.store, SPACE)).spending.map((graph) => graph.id)).toEqual(['g1', 'g2']);
    behind.at(Date.parse('2027-01-01'));
    await putGraphs(behind.repo, SPACE, { spending: [{ id: 'g1', name: 'Food', catIds: ['coffee', 'health', 'transport'] }] });
    await log.sync(behind, other);
    await foldGraphRows(behind.store, behind.repo, { confirmed: true });
    await log.sync(behind, other);

    for (const { store } of [behind, other]) {
      expect(await graphsOf(store, SPACE)).toMatchObject({ spending: [{ id: 'g1', catIds: ['coffee', 'transport'] }], allExpenses: null });
    }
    expect(await stored(behind.store)).toEqual(await stored(other.store));
    expect(await foldGraphRows(other.store, other.repo, { confirmed: true })).toBe(0);
  });

  it('settling never ends a graph whose own changes are still on their way', async () => {
    const newest = VECTORS.cases[0];
    const { store, repo } = browser();
    // of a newer list this copy has the space row's word already, of the graph itself only an older one
    const old = oldRow({ row: newest.row, fieldVersions: { ...newest.fieldVersions, trendGraphs: '0mj4k2a50-0000-devB' } });
    await store.put('space', old);
    await foldGraphRows(store, repo, { confirmed: false });
    const [spaceOp, ...graphOps] = [...serverOps(newest.ops)].reverse();
    await repo.applyRemoteOps([spaceOp]);
    await foldGraphRows(store, repo, { confirmed: true });
    expect((await graphsOf(store, SPACE)).spending).toEqual([]);

    await repo.applyRemoteOps(graphOps);

    expect((await graphsOf(store, SPACE)).spending.map((graph) => graph.name)).toEqual(['Food', 'Everything']);
  });

  it('a space row the store would refuse waits for the server, and the other spaces move', async () => {
    const { store, repo } = browser();
    await store.put('space', { ...oldRow(VECTORS.cases[0]), name: '' });
    await repo.upsert('space', 'space-2', 'space-2', oldLists({ name: 'Trip', cashflowGraphs: [{ id: 'f9', name: 'Pot', accountIds: ['main'] }] }));

    await foldGraphRows(store, repo, { confirmed: false });

    expect((await store.get('space', SPACE)) as unknown).toMatchObject({ trendGraphs: VECTORS.cases[0].row.trendGraphs });
    expect((await graphsOf(store, 'space-2')).cashflow.map((graph) => graph.name)).toEqual(['Pot']);
  });

  it('a space this person only reads moves on this device alone: nothing is queued', async () => {
    const { store } = browser();
    const reader = new Repo(store, new HlcClock('reader'), { trackOutbox: true, readOnly: () => true });
    await store.put('space', oldRow(VECTORS.cases[0]));

    await foldGraphRows(store, reader.upkeep(), { confirmed: false });

    expect((await graphsOf(store, SPACE)).spending.map((graph) => graph.name)).toEqual(['Food', 'Everything']);
    expect(await store.outboxAll()).toEqual([]);
  });
});
