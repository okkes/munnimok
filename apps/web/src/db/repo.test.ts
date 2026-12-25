import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HlcClock, compareHlc, encodeHlc } from '@/sync/hlc';
import { SpaceReadOnlyError } from '@/sync/spaceAccess';
import { MunniDB } from './schema';
import { Repo, derivedStamp } from './repo';
import { DexieBackend } from './backend';
import { rowProblems } from './invariants';
import type { AccountRow } from './types';

let dbCounter = 0;

function makeRepo(deviceId: string, db: MunniDB, wall: () => number, trackOutbox = true) {
  return new Repo(new DexieBackend(db), new HlcClock(deviceId, undefined, wall), { trackOutbox });
}

describe('Repo', () => {
  let db: MunniDB;
  let wallMs: number;

  beforeEach(() => {
    db = new MunniDB(`test_${++dbCounter}`);
    wallMs = 1_000_000;
  });

  afterEach(async () => {
    await db.delete();
  });

  it('upsert creates a row and queues an outbox op', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    await repo.upsert('account', 's1', 'a1', {
      name: 'Checking',
      type: 'checking',
      source: 'manual',
      currency: 'EUR',
      balanceCents: 12345,
    });

    const row = (await db.accounts.get('a1'))!;
    expect(row).toMatchObject({ id: 'a1', spaceId: 's1', name: 'Checking', balanceCents: 12345, deleted: 0 });
    expect(row.fieldVersions.name).toBeTruthy();

    const ops = await db.outbox.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ entity: 'account', entityId: 'a1', spaceId: 's1' });
  });

  it('partial update only bumps versions of the changed fields', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    await repo.upsert('account', 's1', 'a1', { name: 'Checking', balanceCents: 100 });
    const before = (await db.accounts.get('a1'))!;
    await repo.upsert('account', 's1', 'a1', { balanceCents: 200 });
    const after = (await db.accounts.get('a1'))!;

    expect(after.balanceCents).toBe(200);
    expect(after.fieldVersions.name).toBe(before.fieldVersions.name);
    expect(after.fieldVersions.balanceCents).not.toBe(before.fieldVersions.balanceCents);
  });

  it('remove tombstones instead of deleting', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    await repo.upsert('category', 's1', 'c1', { name: 'Food', icon: 'food', color: '#fff', txType: 'expense', sortOrder: 1, builtin: 0 });
    await repo.remove('category', 's1', 'c1');
    const row = (await db.categories.get('c1'))!;
    expect(row.deleted).toBe(1);
  });

  it('the derived view: the same write from the same row is the same op, right behind what it replaces and behind any later edit', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    const account = { name: 'Wallet', type: 'cash' as const, source: 'manual' as const, currency: 'EUR', balanceCents: 0 };
    await repo.upsert('account', 's1', 'a1', account);
    const seen = (await db.accounts.get('a1'))!.fieldVersions.balanceCents;
    await db.outbox.clear();

    await repo.derived().upsert('account', 's1', 'a1', { balanceCents: 500 });
    const [op] = await db.outbox.toArray();
    expect(op.hlc.startsWith(`${seen}~`)).toBe(true);
    expect(op.hlc).toBe(derivedStamp({ balanceCents: seen }, { balanceCents: 500 }, false));
    // the op a second device wrote from the same row is this very op: arriving here, it changes nothing
    const before = await db.accounts.get('a1');
    await repo.applyRemoteOps([{ ...op }]);
    expect(await db.accounts.get('a1')).toEqual(before);
    expect(await db.outbox.count()).toBe(1);

    // a person's later edit outranks it; a derived removal replaces every field, a derived write on a removed row revives it
    await repo.upsert('account', 's1', 'a1', { balanceCents: 700 });
    expect(compareHlc((await db.accounts.get('a1'))!.fieldVersions.balanceCents, op.hlc)).toBeGreaterThan(0);
    await repo.derived().remove('account', 's1', 'a1');
    expect((await db.accounts.get('a1'))!.deleted).toBe(1);
    await repo.derived().upsert('account', 's1', 'a1', { name: 'Wallet again' });
    expect(await db.accounts.get('a1')).toMatchObject({ deleted: 0, name: 'Wallet again', balanceCents: 700 });
  });

  it('the derived view: many rows in one write are each stamped right behind their own row, as a single one is', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    const account = { name: 'Wallet', type: 'cash' as const, source: 'manual' as const, currency: 'EUR', balanceCents: 0 };
    await repo.upsert('account', 's1', 'a1', account);
    await repo.upsert('account', 's1', 'a2', account);
    const seen = async (id: string) => (await db.accounts.get(id))!.fieldVersions.balanceCents;
    const [first, second] = [await seen('a1'), await seen('a2')];
    await db.outbox.clear();

    await repo.derived().upsertMany('account', [
      { spaceId: 's1', entityId: 'a1', fields: { balanceCents: 500 } },
      { spaceId: 's1', entityId: 'a2', fields: { balanceCents: 500 } },
    ]);

    const ops = await db.outbox.toArray();
    expect(ops.find((op) => op.entityId === 'a1')?.hlc).toBe(derivedStamp({ balanceCents: first }, { balanceCents: 500 }, false));
    expect(ops.find((op) => op.entityId === 'a2')?.hlc).toBe(derivedStamp({ balanceCents: second }, { balanceCents: 500 }, false));
    // the ops a second device wrote from the same rows are these very ops: arriving here, they change nothing
    const before = await db.accounts.toArray();
    await repo.applyRemoteOps(ops.map((op) => ({ ...op })));
    expect(await db.accounts.toArray()).toEqual(before);
    expect(await db.outbox.count()).toBe(2);
  });

  it('the derived view: a row derived again and again keeps a short stamp, each ahead of the last, and with no room left it is an ordinary edit', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    await repo.upsert('account', 's1', 'a1', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
    const first = (await db.accounts.get('a1'))!.fieldVersions.balanceCents;
    let last = first;
    for (let round = 1; round <= 12; round++) {
      await repo.derived().upsert('account', 's1', 'a1', { balanceCents: round });
      const now = (await db.accounts.get('a1'))!.fieldVersions.balanceCents;
      expect(now > last).toBe(true);
      expect(now).toHaveLength(first.length + round + 7);
      last = now;
    }
    expect((await db.accounts.get('a1'))!.balanceCents).toBe(12);

    const [op] = await db.outbox.toArray();
    const crowded = `${first}${'~'.repeat(64 - first.length - 4)}`;
    await repo.applyRemoteOps([{ ...op, opId: 'crowded', fields: { balanceCents: 99 }, hlc: crowded }]);
    await repo.derived().upsert('account', 's1', 'a1', { balanceCents: 100 });
    const row = (await db.accounts.get('a1'))!;
    expect(row.balanceCents).toBe(100);
    expect(row.fieldVersions.balanceCents).not.toContain('~');
    expect((await db.outbox.toArray()).every((queued) => queued.hlc.length <= 64)).toBe(true);
  });

  it('trackOutbox=false (demo/offline) writes rows but never queues ops', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs, false);
    await repo.upsert('account', 's1', 'a1', { name: 'Cash' });
    expect(await db.accounts.count()).toBe(1);
    expect(await db.outbox.count()).toBe(0);
  });

  it('atomic: screens hear of the set once, after it landed, and never of one that failed', async () => {
    const heard: string[][] = [];
    const repo = new Repo(new DexieBackend(db), new HlcClock('devA', undefined, () => ++wallMs), {
      trackOutbox: true,
      onWrite: (entities) => heard.push([...entities].sort((a, b) => a.localeCompare(b))),
    });
    await repo.atomic(async (tx) => {
      await tx.upsert('account', 's1', 'a1', { name: 'Cash' });
      await tx.upsert('category', 's1', 'c1', { name: 'Padel', icon: 'tennis', color: '#123', txType: 'expense', sortOrder: 1, builtin: 0 });
      await tx.upsert('account', 's1', 'a2', { name: 'Savings' });
      expect(heard).toEqual([]);
    });
    expect(heard).toEqual([['account', 'category']]);
    expect(await db.outbox.count()).toBe(3);

    await expect(
      repo.atomic(async (tx) => {
        await tx.remove('account', 's1', 'a1');
        throw new Error('cut short');
      }),
    ).rejects.toThrow('cut short');
    expect(heard).toHaveLength(1);
    expect((await db.accounts.get('a1'))?.deleted).toBe(0);
    expect(await db.outbox.count()).toBe(3);
  });

  it('upsertMany lands many rows in one transaction, each merged and queued like an upsert', async () => {
    const store = new DexieBackend(db);
    let transactions = 0;
    const transact = store.transact.bind(store);
    store.transact = (tables, fn) => {
      transactions += 1;
      return transact(tables, fn);
    };
    let writes = 0;
    const repo = new Repo(store, new HlcClock('devA', undefined, () => ++wallMs), { trackOutbox: true, onWrite: () => (writes += 1) });
    await repo.upsert('account', 's1', 'a1', { name: 'Checking', balanceCents: 100 });
    transactions = 0;
    writes = 0;

    await repo.upsertMany('account', [
      { spaceId: 's1', entityId: 'a1', fields: { balanceCents: 200 } },
      { spaceId: 's1', entityId: 'a2', fields: { name: 'Savings', balanceCents: 900 } },
      { spaceId: 's2', entityId: 'a3', fields: { name: 'Shared' } },
    ]);
    expect(transactions).toBe(1);
    expect(writes).toBe(1);
    expect(await db.accounts.get('a1')).toMatchObject({ name: 'Checking', balanceCents: 200 });
    expect(await db.accounts.get('a3')).toMatchObject({ spaceId: 's2', name: 'Shared', deleted: 0 });
    const ops = await db.outbox.toArray();
    expect(ops.map((o) => o.entityId)).toEqual(['a1', 'a1', 'a2', 'a3']);
    expect(new Set(ops.map((o) => o.hlc)).size).toBe(4);

    await expect(
      repo.upsertMany('transaction', [
        { spaceId: 's1', entityId: 't1', fields: { accountId: 'a', date: '2026-07-01', amountCents: -100, currency: 'EUR', merchant: 'X', needsReview: 0 } },
        { spaceId: 's1', entityId: 't2', fields: { accountId: 'a', date: '2026-07-01', amountCents: 10.5, currency: 'EUR', merchant: 'X', needsReview: 0 } },
      ]),
    ).rejects.toMatchObject({ name: 'InvariantViolation' });
    expect(await db.transactions.count()).toBe(0);
    expect(await db.outbox.count()).toBe(4);
    await repo.upsertMany('account', []);
    expect(transactions).toBe(2);
  });

  it('applyRemoteOps merges remote edits; local newer fields win', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    await repo.upsert('account', 's1', 'a1', { name: 'Mine', balanceCents: 100 });

    const remoteHlc = new HlcClock('devB', undefined, () => 500_000);
    await repo.applyRemoteOps([
      {
        opId: 'op-remote-1',
        spaceId: 's1',
        entity: 'account',
        entityId: 'a1',
        fields: { name: 'Theirs', color: '#123456' },
        hlc: remoteHlc.now(),
      },
    ]);

    const row = (await db.accounts.get('a1')) as AccountRow;
    expect(row.name).toBe('Mine');
    expect(row.color).toBe('#123456');
  });

  it('a local edit outranks what the device holds, even a stamp this clock never saw', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    // another tab or the service worker merged these through a clock of its own
    const elsewhere = makeRepo('sw', db, () => wallMs, false);
    const ahead = new HlcClock('devB', undefined, () => 9_000_000);
    const planted = ['a1', 'a2', 'a3'].map((entityId) => ({ opId: `op-${entityId}`, spaceId: 's1', entity: 'account', entityId, fields: { name: 'Theirs', balanceCents: 5 }, hlc: ahead.now() }));
    await elsewhere.applyRemoteOps(planted);

    await repo.upsert('account', 's1', 'a1', { name: 'Mine' });
    await repo.upsertMany('account', [{ spaceId: 's1', entityId: 'a2', fields: { name: 'Mine too' } }]);
    await repo.remove('account', 's1', 'a3');

    expect(await db.accounts.get('a1')).toMatchObject({ name: 'Mine', balanceCents: 5 });
    expect(await db.accounts.get('a2')).toMatchObject({ name: 'Mine too' });
    expect(await db.accounts.get('a3')).toMatchObject({ deleted: 1 });
    const ops = await db.outbox.toArray();
    expect(ops.map((o) => o.entityId)).toEqual(['a1', 'a2', 'a3']);
    ops.forEach((op, i) => expect(compareHlc(op.hlc, planted[i].hlc)).toBe(1));
  });

  it('a change this device made with its clock days ahead takes the time the server kept, so a later change elsewhere wins here too', async () => {
    const day = 86_400_000;
    const repo = makeRepo('devA', db, () => 10 * day);
    await repo.upsert('account', 's1', 'a1', { name: 'Mine', balanceCents: 100 });
    await repo.upsert('account', 's1', 'a2', { name: 'Newer' });
    const [mine] = await db.outbox.toArray();
    const keptAt = (wallMs: number, stamp: string) => encodeHlc({ wallMs, counter: 0, deviceId: 'x' }).slice(0, 9) + stamp.slice(9);
    const partner = encodeHlc({ wallMs: 7 * day + 3_600_000, counter: 0, deviceId: 'devB' });
    const a2 = (await db.accounts.get('a2')) as AccountRow;

    await repo.applyRemoteOps([
      { ...mine, hlc: keptAt(7 * day, mine.hlc) },
      { opId: 'op-b', spaceId: 's1', entity: 'account', entityId: 'a1', fields: { name: 'Theirs' }, hlc: partner },
      // an older change of this device with another value stays behind the newer one
      { opId: 'op-old', spaceId: 's1', entity: 'account', entityId: 'a2', fields: { name: 'Older' }, hlc: keptAt(day, a2.fieldVersions.name) },
    ]);

    expect(await db.accounts.get('a1')).toMatchObject({ name: 'Theirs', balanceCents: 100, fieldVersions: { name: partner, balanceCents: keptAt(7 * day, mine.hlc) } });
    expect(await db.accounts.get('a2')).toMatchObject({ name: 'Newer', fieldVersions: { name: a2.fieldVersions.name } });
  });

  it('two repos (devices) converge through exchanged ops regardless of order', async () => {
    const dbA = new MunniDB(`test_conv_a_${dbCounter}`);
    const dbB = new MunniDB(`test_conv_b_${dbCounter}`);
    let wa = 1_000_000;
    let wb = 2_000_000; // device B's clock runs 1000s ahead
    const repoA = makeRepo('devA', dbA, () => ++wa);
    const repoB = makeRepo('devB', dbB, () => ++wb);

    await repoA.upsert('account', 's1', 'a1', { name: 'From A', balanceCents: 100 });
    await repoB.upsert('account', 's1', 'a1', { name: 'From B', color: '#abc' });

    const opsA = await dbA.outbox.toArray();
    const opsB = await dbB.outbox.toArray();
    await repoA.applyRemoteOps(opsB);
    await repoB.applyRemoteOps(opsA);

    const rowA = (await dbA.accounts.get('a1')) as AccountRow;
    const rowB = (await dbB.accounts.get('a1')) as AccountRow;
    expect(rowA.name).toBe(rowB.name);
    expect(rowA.balanceCents).toBe(rowB.balanceCents);
    expect(rowA.color).toBe(rowB.color);
    expect(rowA.fieldVersions).toEqual(rowB.fieldVersions);
    expect(rowA.name).toBe('From B');
    expect(rowA.balanceCents).toBe(100);

    await dbA.delete();
    await dbB.delete();
  });

  it('a recurring cost names its own currency by its code, or none and is in the space’s', () => {
    const cost = (over: Record<string, unknown>) => ({ id: 'r', name: 'Gym', amountCents: 2_500, every: 'month', dueDay: 1, active: 1, deleted: 0, ...over });
    expect(rowProblems('recurring', cost({}))).toEqual([]);
    expect(rowProblems('recurring', cost({ currency: 'USD' }))).toEqual([]);
    expect(rowProblems('recurring', cost({ currency: 'usd' }))).toHaveLength(1);
    expect(rowProblems('recurring', cost({ currency: '' }))).toHaveLength(1);
  });

  it('a link with an amount on each side names the credit\'s currency with it, and a rate only beside it', () => {
    const tx = (reimbursements: unknown[]) => ({
      id: 't', accountId: 'a', date: '2026-07-01', amountCents: -1_000, currency: 'EUR', merchant: 'X', needsReview: 0, reimbursements,
    });
    const fx = { derived: 'creditCents', rate: '1.08', on: '2026-07-01', source: 'ECB' };
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500 }]))).toEqual([]);
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500, creditCents: 540, creditCurrency: 'USD', fx }]))).toEqual([]);
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500, creditCents: 540 }]))).toHaveLength(1);
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500, creditCurrency: 'USD' }]))).toHaveLength(1);
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500, creditCents: 0, creditCurrency: 'USD' }]))).toHaveLength(1);
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500, creditCents: 5.5, creditCurrency: 'USD' }]))).toHaveLength(1);
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500, fx }]))).toHaveLength(1);
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500, creditCents: 540, creditCurrency: 'USD', fx: { ...fx, rate: 'x' } }]))).toHaveLength(1);
    expect(rowProblems('transaction', tx([{ txId: 'c', amountCents: 500, creditCents: 540, creditCurrency: 'USD', fx: { ...fx, source: 'guess' } }]))).toHaveLength(1);
  });

  it('a leg whose amount a rate worked out says which rate, day and source', () => {
    const leg = (fx: unknown) => ({ id: 'l', accountId: 'loan', date: '2026-07-01', amountCents: 8_000, currency: 'EUR', merchant: 'X', needsReview: 0, fx });
    const fx = { derived: 'amountCents', rate: '0.8', on: '2026-06-30', source: 'ECB' };
    expect(rowProblems('transaction', leg(fx))).toEqual([]);
    expect(rowProblems('transaction', leg(null))).toEqual([]);
    expect(rowProblems('transaction', leg({ ...fx, derived: 'creditCents' }))).toHaveLength(1);
    expect(rowProblems('transaction', leg({ ...fx, rate: '' }))).toHaveLength(1);
    expect(rowProblems('transaction', leg({ ...fx, source: 'guess' }))).toHaveLength(1);
  });

  it('model invariants block a malformed local write, whole and clean', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    await expect(
      repo.upsert('transaction', 's1', 't1', {
        accountId: 'a',
        date: '2026-07-01',
        amountCents: 10.5,
        currency: 'EUR',
        merchant: 'X',
        needsReview: 0,
      }),
    ).rejects.toMatchObject({ name: 'InvariantViolation' });
    expect(await db.transactions.get('t1')).toBeUndefined();
    expect(await db.outbox.toArray()).toHaveLength(0);

    await expect(
      repo.upsert('transaction', 's1', 't2', {
        accountId: 'a',
        date: '2026-07-01',
        amountCents: -1_000,
        currency: 'EUR',
        merchant: 'X',
        needsReview: 0,
        splits: [{ catId: '', amountCents: 500 }],
      }),
    ).rejects.toMatchObject({ name: 'InvariantViolation' });

    await expect(
      repo.upsert('transaction', 's1', 't3', {
        accountId: 'a',
        date: '2026-07-01',
        amountCents: -1_000,
        currency: 'EUR',
        merchant: 'X',
        needsReview: 0,
        splits: [
          { catId: 'g', amountCents: 1_000, cats: [{ catId: 'g', amountCents: 700 }, { catId: 'h', amountCents: 200 }] },
        ],
      }),
    ).rejects.toMatchObject({ name: 'InvariantViolation' });

    await expect(
      repo.upsert('transaction', 's1', 't4', {
        accountId: 'a',
        date: '2026-07-01',
        amountCents: -1_000,
        currency: 'EUR',
        merchant: 'X',
        needsReview: 0,
        cats: [{ catId: 'g', amountCents: 700 }, { catId: 'h', amountCents: 200 }],
      }),
    ).rejects.toMatchObject({ name: 'InvariantViolation' });
    await repo.upsert('transaction', 's1', 't5', {
      accountId: 'a',
      date: '2026-07-01',
      amountCents: -1_000,
      currency: 'EUR',
      merchant: 'X',
      needsReview: 0,
      cats: [{ catId: 'g', amountCents: 700 }, { catId: 'h', amountCents: 300 }],
    });
    expect((await db.transactions.get('t5'))?.cats).toHaveLength(2);
  });

  it('remote ops are never refused — convergence beats validation', async () => {
    const repo = makeRepo('devA', db, () => ++wallMs);
    // another device (or an older build) owns this contradictory row
    await repo.applyRemoteOps([
      {
        opId: 'op-remote',
        spaceId: 's1',
        entity: 'transaction',
        entityId: 'remote1',
        fields: { accountId: 'a', date: '2026-07-01', amountCents: 1_000, currency: 'EUR', merchant: 'X', txType: 'expense', needsReview: 0 },
        hlc: '2026-07-01T00:00:00.000Z-0000-devB',
      },
    ]);
    expect((await db.transactions.get('remote1'))?.merchant).toBe('X');
  });

  describe('#505: a space this identity only reads', () => {
    const readerRepo = () =>
      new Repo(new DexieBackend(db), new HlcClock('devR', undefined, () => ++wallMs), {
        trackOutbox: true,
        readOnly: (spaceId) => spaceId === 'shared',
      });

    it('refuses every write there before anything changes', async () => {
      const repo = readerRepo();
      await expect(repo.upsert('event', 'shared', 'ev1', { name: 'Trip' })).rejects.toBeInstanceOf(SpaceReadOnlyError);
      await expect(repo.remove('event', 'shared', 'ev1')).rejects.toBeInstanceOf(SpaceReadOnlyError);
      expect(await db.events.get('ev1')).toBeUndefined();
      expect(await db.outbox.count()).toBe(0);
      expect(repo.canWrite('shared')).toBe(false);
    });

    it('refuses a batch that touches it as a whole', async () => {
      const repo = readerRepo();
      await expect(
        repo.upsertMany('event', [
          { spaceId: 'mine', entityId: 'ev-mine', fields: { name: 'Mine' } },
          { spaceId: 'shared', entityId: 'ev-shared', fields: { name: 'Theirs' } },
        ]),
      ).rejects.toBeInstanceOf(SpaceReadOnlyError);
      expect(await db.events.count()).toBe(0);
    });

    it('leaves every other space as writable as ever', async () => {
      const repo = readerRepo();
      await repo.upsert('event', 'mine', 'ev1', { name: 'Trip' });
      expect((await db.events.get('ev1'))?.name).toBe('Trip');
      expect(await db.outbox.count()).toBe(1);
    });

    it('the upkeep view skips its rows and writes the rest', async () => {
      const upkeep = readerRepo().upkeep();
      await upkeep.upsert('event', 'shared', 'ev-shared', { name: 'Theirs' });
      await upkeep.upsertMany('event', [
        { spaceId: 'mine', entityId: 'ev-mine', fields: { name: 'Mine' } },
        { spaceId: 'shared', entityId: 'ev-shared2', fields: { name: 'Theirs' } },
      ]);
      expect((await db.events.toArray()).map((e) => e.id)).toEqual(['ev-mine']);
      expect(upkeep.upkeep()).toBe(upkeep);
    });

    it('pulled ops still land there — the server’s rows are the reader’s view', async () => {
      await readerRepo().applyRemoteOps([
        { opId: 'op1', spaceId: 'shared', entity: 'event', entityId: 'ev1', fields: { name: 'Theirs' }, hlc: '000000100-0000-owner' },
      ]);
      expect((await db.events.get('ev1'))?.name).toBe('Theirs');
    });
  });

  describe('the minor-unit marker', () => {
    const markerOf = async (repo: Repo, entity: 'transaction' | 'txMeta' | 'receipt' | 'account', id: string) =>
      ((await repo.store.get(entity, id)) as Record<string, unknown> | undefined)?.minorUnits;
    const payment = (currency: string) => ({ accountId: 'a1', date: '2026-03-02', amountCents: -1234, currency, merchant: 'Test Shop' });

    it('a new row in a currency without two decimals says so in the same change; a two-decimal row never does', async () => {
      const repo = makeRepo('devA', db, () => ++wallMs);
      await repo.upsert('transaction', 's1', 'jpy', payment('JPY'));
      await repo.upsert('transaction', 's1', 'eur', payment('EUR'));
      await repo.upsert('transaction', 's1', 'kwd', payment('KWD'));

      expect(await markerOf(repo, 'transaction', 'jpy')).toBe(0);
      expect(await markerOf(repo, 'transaction', 'eur')).toBeUndefined();
      expect(await markerOf(repo, 'transaction', 'kwd')).toBe(3);
      const ops = await db.outbox.toArray();
      expect(ops.find((op) => op.entityId === 'jpy')?.fields).toMatchObject({ amountCents: -1234, currency: 'JPY', minorUnits: 0 });
      expect(ops.find((op) => op.entityId === 'eur')?.fields).not.toHaveProperty('minorUnits');
    });

    it('a write that sets the currency marks the row; one that leaves it alone writes no marker', async () => {
      const repo = makeRepo('devA', db, () => ++wallMs);
      await repo.upsert('account', 's1', 'a1', { name: 'Test Wallet', currency: 'EUR', balanceCents: 100 });
      await repo.upsert('account', 's1', 'a1', { balanceCents: 200 });
      expect(await markerOf(repo, 'account', 'a1')).toBeUndefined();
      await repo.upsert('account', 's1', 'a1', { currency: 'KWD' });
      expect(await markerOf(repo, 'account', 'a1')).toBe(3);
    });

    it('a row kept beside a payment takes the payment’s currency, in every way a write lands', async () => {
      const repo = makeRepo('devA', db, () => ++wallMs);
      await repo.upsert('transaction', 's1', 'jpy', payment('JPY'));
      await repo.upsert('transaction', 's1', 'eur', payment('EUR'));
      await repo.upsert('txMeta', 's2', 'm-jpy', { txId: 'jpy', cats: [{ catId: 'food', amountCents: -1234 }] });
      await repo.upsert('txMeta', 's2', 'm-eur', { txId: 'eur', cats: [{ catId: 'food', amountCents: -1234 }] });
      await repo.upsertMany('txMeta', [{ spaceId: 's3', entityId: 'm-many', fields: { txId: 'jpy' } }]);
      await repo.atomic(async (tx) => tx.upsert('txMeta', 's4', 'm-set', { txId: 'jpy' }));

      expect(await markerOf(repo, 'txMeta', 'm-jpy')).toBe(0);
      expect(await markerOf(repo, 'txMeta', 'm-eur')).toBeUndefined();
      expect(await markerOf(repo, 'txMeta', 'm-many')).toBe(0);
      expect(await markerOf(repo, 'txMeta', 'm-set')).toBe(0);
    });

    it('stamped and derived writes are marked as well, and a marker the writer sets itself is kept', async () => {
      const repo = makeRepo('devA', db, () => ++wallMs);
      await repo.upsertStamped('s1', [{ entity: 'receipt', entityId: 'r1', fields: { source: 'photo', totalCents: 1234, currency: 'KWD' }, hlc: '000000100-0000-devA' }]);
      await repo.derived().upsert('transaction', 's1', 'd1', payment('JPY'));
      await repo.upsertStamped('s1', [{ entity: 'transaction', entityId: 'f1', fields: { ...payment('JPY'), minorUnits: 0 }, hlc: '000000100-0000-devA' }]);

      expect(await markerOf(repo, 'receipt', 'r1')).toBe(3);
      expect(await markerOf(repo, 'transaction', 'd1')).toBe(0);
      expect(await markerOf(repo, 'transaction', 'f1')).toBe(0);
    });

    it('only a row that keeps amounts in its own or its payment’s currency is marked', async () => {
      const repo = makeRepo('devA', db, () => ++wallMs);
      await repo.upsert('space', 's9', 's9', { name: 'Test Trip', kind: 'personal', currency: 'JPY', periodType: 'month', periodDay: 1 });
      expect(await repo.store.get('space', 's9')).not.toHaveProperty('minorUnits');
      expect((await db.outbox.toArray()).find((op) => op.entityId === 's9')?.fields).not.toHaveProperty('minorUnits');
    });

    it('a change another writer makes under the same id is laid down word for word', async () => {
      const repo = makeRepo('devA', db, () => ++wallMs);
      const fields = { source: 'photo', totalCents: 1234, currency: 'KWD' };
      await repo.upsertStamped('s1', [{ entity: 'receipt', entityId: 'r2', fields, hlc: '000000100-0000-devA', opId: 'move-1', asWritten: true }]);
      expect(await markerOf(repo, 'receipt', 'r2')).toBeUndefined();
      expect((await db.outbox.toArray()).find((op) => op.opId === 'move-1')?.fields).toEqual(fields);
    });
  });
});

describe('derived stamps', () => {
  it('a derived stamp sits right behind the newest one it replaces, with a fingerprint of what it writes', () => {
    expect(derivedStamp({ note: '000000123-0000-devA' }, { note: 'x', n: 1 }, false)).toBe('000000123-0000-devA~1c3xji1');
    expect(derivedStamp({ name: '000000123-0000-devA~1c3xji1' }, { name: 'Caf\u00e9 \u20ac' }, true)).toBe('000000123-0000-devA~~07its79');
  });
});
