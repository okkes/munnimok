// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { sqlJs, sqlJsExecutor } from '@/test/sqlJsExecutor';
import { DexieBackend } from './backend';
import { Repo } from './repo';
import { MunniDB } from './schema';
import { SqlStorageBackend } from './sqlBackend';
import { initSqlSchema } from './sqlSchema';
import { copyHome } from './storeReturn';

const SPACE = 's1';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

let seq = 0;
// one wall clock for every writer: a later write is a newer one, whichever store it was made on
let wall = 1_000_000;
const clock = (device: string) => new HlcClock(device, undefined, () => ++wall);

async function database(): Promise<SqlStorageBackend> {
  const SQL = await sqlJs();
  const executor = sqlJsExecutor(new SQL.Database());
  await initSqlSchema(executor);
  const store = new SqlStorageBackend(executor);
  cleanups.push(() => store.close());
  return store;
}

// the copy the app ran on, the encrypted database the phone once left, and the new one everything goes into
async function phone() {
  const source = new MunniDB(`munni_return_${++seq}`);
  const fallback = new DexieBackend(source);
  const [left, target] = [await database(), await database()];
  cleanups.push(() => void fallback.destroy());
  return {
    source,
    fallback,
    left,
    target,
    onFallback: new Repo(fallback, clock('fallback'), { trackOutbox: true }),
    onEncrypted: new Repo(left, clock('encrypted'), { trackOutbox: true }),
    // an identity that never syncs keeps no outbox
    offline: { onFallback: new Repo(fallback, clock('fallback'), { trackOutbox: false }), onEncrypted: new Repo(left, clock('encrypted'), { trackOutbox: false }) },
  };
}

const ACCOUNT = { syncs: true, settled: true };
const PROFILE = { syncs: false, settled: true };

const picture = (n: number) => ({ id: `pic-${n}`, spaceId: SPACE, receiptId: 'r1', dataUrl: `data:image/jpeg;base64,${'A'.repeat(40)}${n}`, fieldVersions: {}, deleted: 0 });

describe('#739: the copy a phone fell back on moves into an encrypted database', () => {
  it('whole: every row, what waits to be sent, the device\'s own notes and its kept sign-ins', async () => {
    const { source, fallback, target, onFallback } = await phone();
    await onFallback.upsert('account', SPACE, 'a1', { name: 'Checking', type: 'checking', balanceCents: 1000 });
    await onFallback.upsert('account', SPACE, 'a2', { name: 'Savings', type: 'savings', balanceCents: 9000 });
    await onFallback.remove('account', SPACE, 'a2');
    await fallback.metaPut('activeSpaceId', SPACE);
    await fallback.metaPut(`syncCursor_${SPACE}`, 41);
    await fallback.connectorConnPut({ id: 'conn-1', provider: 'shop', state: 'active', refreshedAt: '2026-01-01T00:00:00Z' });

    const steps: [number, number][] = [];
    const counts = await copyHome(source, null, target, { ...ACCOUNT, onProgress: (done, total) => steps.push([done, total]) });

    expect(counts).toEqual({ rows: 8, rescued: 0, missed: 0 });
    expect(steps[0]).toEqual([0, 8]);
    expect(steps.at(-1)).toEqual([8, 8]);
    expect(await target.get('account', 'a1')).toEqual(await fallback.get('account', 'a1'));
    expect((await target.get('account', 'a2'))?.deleted).toBe(1);
    expect(await target.outboxAll()).toEqual(await fallback.outboxAll());
    expect((await target.metaGet('activeSpaceId'))?.value).toBe(SPACE);
    expect((await target.metaGet(`syncCursor_${SPACE}`))?.value).toBe(41);
    expect(await target.connectorConnAll()).toEqual(await fallback.connectorConnAll());
  });

  it('pictures travel one at a time: a table of them is never held whole', async () => {
    const { source, fallback, target } = await phone();
    await fallback.putMany('receiptFile', Array.from({ length: 3 }, (_, n) => picture(n)));
    const put = vi.spyOn(target, 'putMany');

    await copyHome(source, null, target, ACCOUNT);

    const pages = put.mock.calls.filter(([entity]) => entity === 'receiptFile').map(([, rows]) => rows.length);
    expect(pages).toEqual([1, 1, 1]);
    expect((await target.idsOf('receiptFile')).sort()).toEqual(Array.from({ length: 3 }, (_, n) => `pic-${n}`));
  });

  it('what the encrypted store still had unsent goes into the fallback copy first, and stays queued', async () => {
    const { source, fallback, left, target, onFallback, onEncrypted } = await phone();
    await onEncrypted.upsert('account', SPACE, 'a1', { name: 'Checking', type: 'checking', balanceCents: 1000 });
    const stranded = await left.outboxAll();
    await onFallback.upsert('account', SPACE, 'a2', { name: 'Savings', type: 'savings', balanceCents: 9000 });

    const counts = await copyHome(source, left, target, ACCOUNT);

    expect(counts.rescued).toBe(1);
    expect(await fallback.get('account', 'a1')).toMatchObject({ name: 'Checking', balanceCents: 1000 });
    expect(await target.get('account', 'a1')).toMatchObject({ name: 'Checking', balanceCents: 1000 });
    expect(await target.get('account', 'a2')).toMatchObject({ name: 'Savings' });
    const queued = (await target.outboxAll()).map((op) => op.opId);
    expect(queued).toHaveLength(2);
    expect(queued).toContain(stranded[0].opId);
    expect((await fallback.outboxAll()).map((op) => op.opId).sort()).toEqual([...queued].sort());
  });

  it('an identity that never syncs keeps the rows only the encrypted store held, and the newer writing of a row both hold', async () => {
    const { source, fallback, left, target, offline } = await phone();
    const { onFallback, onEncrypted } = offline;
    await onEncrypted.upsert('account', SPACE, 'only-there', { name: 'Old phone', type: 'checking', balanceCents: 1 });
    await onFallback.upsert('account', SPACE, 'newer-there', { name: 'Before', type: 'checking', balanceCents: 2 });
    await onEncrypted.upsert('account', SPACE, 'newer-here', { name: 'Before', type: 'checking', balanceCents: 3 });
    await onEncrypted.upsert('account', SPACE, 'newer-there', { name: 'After', type: 'checking', balanceCents: 2 });
    await onFallback.upsert('account', SPACE, 'newer-here', { name: 'After', type: 'checking', balanceCents: 3 });

    const counts = await copyHome(source, left, target, PROFILE);

    expect(counts.rescued).toBe(2);
    for (const store of [fallback, target]) {
      expect((await store.get('account', 'only-there'))?.name).toBe('Old phone');
      expect((await store.get('account', 'newer-there'))?.name).toBe('After');
      expect((await store.get('account', 'newer-here'))?.name).toBe('After');
    }
  });

  it('an offline profile that was an account takes only what its old store never sent: a space that left this device does not come back', async () => {
    const { source, fallback, left, target, offline, onEncrypted } = await phone();
    await offline.onEncrypted.upsert('account', 'left', 'gone', { name: 'Of a space the person left', type: 'checking', balanceCents: 1 });
    await offline.onEncrypted.upsert('account', SPACE, 'a1', { name: 'Before', type: 'checking', balanceCents: 2 });
    await left.metaPut('lastSyncAt', 1);
    await offline.onFallback.upsert('account', SPACE, 'a1', { name: 'Before', type: 'checking', balanceCents: 2 });
    await onEncrypted.upsert('account', SPACE, 'a1', { balanceCents: 7 });

    const counts = await copyHome(source, left, target, PROFILE);

    expect(counts.rescued).toBe(1);
    expect(await target.get('account', 'gone')).toBeUndefined();
    expect(await target.get('account', 'a1')).toMatchObject({ name: 'Before', balanceCents: 7 });
    expect(await fallback.outboxAll()).toEqual([]);
    expect(await target.outboxIds()).toEqual([]);
  });

  it('a copy no round has ended on only queues what was left unsent: there may be no row to lay it on', async () => {
    const { source, fallback, left, target, onEncrypted } = await phone();
    await onEncrypted.upsert('account', SPACE, 'a1', { balanceCents: 7 });

    expect((await copyHome(source, left, target, { syncs: true, settled: false })).rescued).toBe(1);
    expect(await fallback.get('account', 'a1')).toBeUndefined();
    expect(await target.outboxIds()).toHaveLength(1);
  });

  it('a copy that comes up short is refused, in counts', async () => {
    const { source, target, onFallback } = await phone();
    await onFallback.upsert('account', SPACE, 'a1', { name: 'Checking', type: 'checking', balanceCents: 1000 });
    vi.spyOn(target, 'putMany').mockResolvedValue(undefined);

    await expect(copyHome(source, null, target, ACCOUNT)).rejects.toThrow('1 of 1 rows of account read back differently');

    vi.restoreAllMocks();
    vi.spyOn(target, 'idsOf').mockResolvedValue([]);
    await expect(copyHome(source, null, target, ACCOUNT)).rejects.toThrow('the copy of account holds 0 of 1');
  });

  it('asked to go on with what reads: an account fetches the rest again, a profile is told what is missing', async () => {
    for (const [identity, missed] of [[ACCOUNT, 1], [PROFILE, 3]] as const) {
      const { source, fallback, target, onFallback } = await phone();
      for (const id of ['a1', 'a2']) await onFallback.upsert('account', SPACE, id, { name: id, type: 'checking', balanceCents: 1000 });
      await onFallback.upsert('category', SPACE, 'c1', { name: 'Food' });
      await fallback.metaPut(`syncCursor_${SPACE}`, 41);
      await fallback.metaPut('activeSpaceId', SPACE);
      const [put, add] = [target.putMany.bind(target), target.outboxAdd.bind(target)];
      vi.spyOn(target, 'putMany').mockImplementation(async (entity, rows) => (rows.some((row) => row.id === 'a2') ? Promise.reject(new Error('too deep')) : put(entity, rows)));
      vi.spyOn(target, 'outboxAdd').mockImplementation(async (op) => (op.entityId === 'c1' ? Promise.reject(new Error('too deep')) : add(op)));
      vi.spyOn(source.categories.toCollection().constructor.prototype as { primaryKeys: () => Promise<unknown> }, 'primaryKeys').mockImplementationOnce(() => Promise.reject(new Error('the table does not read')));

      const counts = await copyHome(source, null, target, { ...identity, legible: true });
      vi.restoreAllMocks();

      expect(counts.missed).toBe(missed);
      expect((await target.idsOf('account')).sort()).toContain('a1');
      expect(await target.outboxIds()).toHaveLength(2);
      expect((await target.metaGet('activeSpaceId'))?.value).toBe(SPACE);
      expect((await target.metaGet(`syncCursor_${SPACE}`))?.value).toBe(identity.syncs ? undefined : 41);
    }
  });

  it('a phone without room ends that too', async () => {
    const { source, target, onFallback } = await phone();
    await onFallback.upsert('account', SPACE, 'a1', { name: 'Checking', type: 'checking', balanceCents: 1000 });
    vi.spyOn(target, 'putMany').mockRejectedValue(new Error('database or disk is full'));
    await expect(copyHome(source, null, target, { ...PROFILE, legible: true })).rejects.toThrow('disk is full');
  });

  it('a run cut short takes nothing from the fallback copy and leaves no cursor behind, and the next one is whole', async () => {
    const { source, fallback, target, onFallback } = await phone();
    await onFallback.upsert('account', SPACE, 'a1', { name: 'Checking', type: 'checking', balanceCents: 1000 });
    await onFallback.upsert('category', SPACE, 'c1', { name: 'Food' });
    await fallback.metaPut(`syncCursor_${SPACE}`, 41);
    const real = target.putMany.bind(target);
    vi.spyOn(target, 'putMany').mockImplementation(async (entity, rows) => {
      if (entity === 'category') throw new Error('the app was closed');
      await real(entity, rows);
    });

    await expect(copyHome(source, null, target, ACCOUNT)).rejects.toThrow('the app was closed');
    expect(await target.idsOf('account')).toEqual(['a1']);
    expect(await target.metaKeys()).toEqual([]);
    expect(await fallback.get('account', 'a1')).toBeDefined();
    expect(await fallback.outboxAll()).toHaveLength(2);

    const next = await database();
    await copyHome(source, null, next, ACCOUNT);
    expect(await next.idsOf('category')).toEqual(['c1']);
    expect(await next.outboxIds()).toHaveLength(2);
    expect((await next.metaGet(`syncCursor_${SPACE}`))?.value).toBe(41);
  });
});
