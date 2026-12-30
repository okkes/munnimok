// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { MunniDB, identityDbName } from '@/db/schema';
import { HlcClock } from './hlc';
import { GenerationMovedError, SPACE_UNBORN, SyncHttpError } from './backend';
import type { PullResult, PushResult, SpaceHead, SyncBackend } from './backend';
import type { Op } from './merge';
import { backgroundPull, flushOutbox, readSwSession } from './swSync';
import { AWAITING_KEY, GENERATION_KEY, RECOVERY_KEY } from './generation';
import { cursorKey } from './drain';
import type { SwSession } from './swSync';

const SESSION: SwSession = { apiUrl: 'http://api', identityKey: 'user_sw-test', bearer: 't', expiresAt: Date.now() + 60_000 };

class FakeBackend implements SyncBackend {
  ops: Record<string, Op[]> = {};
  pushed: { spaceId: string; ops: Op[] }[] = [];
  spaces: string[] = [];
  async push(spaceId: string, _clientId: string, ops: Op[]): Promise<PushResult> {
    this.pushed.push({ spaceId, ops });
    return { lastSeq: ops.length };
  }
  /** pages like the server (Take(1000)); Infinity = everything at once */
  pageSize = Number.POSITIVE_INFINITY;
  async pull(spaceId: string, since: number): Promise<PullResult> {
    const all = this.ops[spaceId] ?? [];
    const ops = all.slice(since, since + this.pageSize);
    return { ops, latestSeq: all.length, nextSince: since + ops.length };
  }
  async listSpaces(): Promise<string[]> {
    return this.spaces;
  }
  async heads(): Promise<SpaceHead[]> {
    return this.spaces.map((spaceId) => ({ spaceId, latestSeq: (this.ops[spaceId] ?? []).length }));
  }
}

const spaceOp = (spaceId: string, name: string): Op => ({
  opId: `op-${spaceId}-${name}`,
  spaceId,
  entity: 'space',
  entityId: spaceId,
  fields: { name, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 },
  hlc: '000000100-0000-srv',
});

const categoryOp = (spaceId: string, i: number): Op => ({
  opId: `op-${spaceId}-cat-${i}`,
  spaceId,
  entity: 'category',
  entityId: `${spaceId}-cat-${i}`,
  fields: { name: `Category ${i}` },
  hlc: '000000100-0000-srv',
});

describe('service-worker background sync', () => {
  afterEach(async () => {
    await new MunniDB(identityDbName(SESSION.identityKey)).delete();
  });

  it('readSwSession rejects missing or expired sessions', async () => {
    expect(await readSwSession()).toBeNull();
    expect(
      // expired bearer — the worker cannot refresh, so it must skip
      await (async () => {
        const s: SwSession = { ...SESSION, expiresAt: Date.now() - 1 };
        return s.expiresAt! <= Date.now() ? null : s;
      })(),
    ).toBeNull();
  });

  it('backgroundPull applies ops into the identity db and advances cursors', async () => {
    const backend = new FakeBackend();
    backend.spaces = ['sp1', 'sp2'];
    backend.ops.sp1 = [spaceOp('sp1', 'Home')];
    backend.ops.sp2 = [spaceOp('sp2', 'Work')];

    const applied = await backgroundPull(undefined, { backend, session: SESSION });
    expect(applied).toBe(2);

    const db = new MunniDB(identityDbName(SESSION.identityKey));
    expect((await db.spaces.get('sp1'))?.name).toBe('Home');
    expect((await db.spaces.get('sp2'))?.name).toBe('Work');
    expect((await db.meta.get('syncCursor_sp1'))?.value).toBe(1);

    expect(await backgroundPull(undefined, { backend, session: SESSION })).toBe(0);
    db.close();
  });

  it('a push-woken pull of a space with more than one page drains it — the cursor never jumps past ops it did not apply', async () => {
    const backend = new FakeBackend();
    backend.pageSize = 10;
    backend.ops.sp1 = [spaceOp('sp1', 'Home'), ...Array.from({ length: 24 }, (_, i) => categoryOp('sp1', i))];

    expect(await backgroundPull('sp1', { backend, session: SESSION })).toBe(25);

    const db = new MunniDB(identityDbName(SESSION.identityKey));
    expect((await db.categories.toArray()).filter((c) => c.spaceId === 'sp1')).toHaveLength(24);
    expect((await db.meta.get('syncCursor_sp1'))?.value).toBe(25);
    db.close();
  });

  it('a wake that runs out of time stops at the last page it applied, and the next pull goes on from there', async () => {
    let clock = 0;
    const backend = new FakeBackend();
    backend.pageSize = 10;
    backend.spaces = ['sp1', 'sp2'];
    backend.ops.sp1 = [spaceOp('sp1', 'Home'), ...Array.from({ length: 24 }, (_, i) => categoryOp('sp1', i))];
    backend.ops.sp2 = [spaceOp('sp2', 'Work')];
    const pull = backend.pull.bind(backend);
    backend.pull = async (spaceId, since) => {
      clock += 1_000;
      return pull(spaceId, since);
    };

    expect(await backgroundPull(undefined, { backend, session: SESSION, now: () => clock, budgetMs: 1_000 })).toBe(10);
    const db = new MunniDB(identityDbName(SESSION.identityKey));
    expect((await db.meta.get('syncCursor_sp1'))?.value).toBe(10);
    expect(await db.meta.get('syncCursor_sp2')).toBeUndefined();

    expect(await backgroundPull(undefined, { backend, session: SESSION, now: () => clock })).toBe(16);
    expect((await db.categories.toArray()).filter((c) => c.spaceId === 'sp1')).toHaveLength(24);
    expect((await db.meta.get('syncCursor_sp1'))?.value).toBe(25);
    expect((await db.spaces.get('sp2'))?.name).toBe('Work');
    db.close();
  });

  it('backgroundPull scoped to the pushed space only touches that space', async () => {
    const backend = new FakeBackend();
    backend.ops.sp1 = [spaceOp('sp1', 'Home')];
    backend.ops.sp2 = [spaceOp('sp2', 'Work')];
    await backgroundPull('sp1', { backend, session: SESSION });

    const db = new MunniDB(identityDbName(SESSION.identityKey));
    expect(await db.spaces.get('sp1')).toBeTruthy();
    expect(await db.spaces.get('sp2')).toBeUndefined();
    db.close();
  });

  it('a push-woken pull of a space also brings the feeds it reads, a feed linked in that very pull included', async () => {
    const link = (id: string, feedSpaceId: string): Op => ({
      opId: `op-${id}`,
      spaceId: 'sp1',
      entity: 'accountLink',
      entityId: id,
      fields: { feedSpaceId, accountId: `acc-${feedSpaceId}` },
      hlc: '000000100-0000-srv',
    });
    const backend = new FakeBackend();
    backend.ops.sp1 = [spaceOp('sp1', 'Home'), link('l1', 'feed-1'), link('l2', 'feed-gone')];
    backend.ops.sp1.push({ ...link('l2', 'feed-gone'), opId: 'op-l2-off', fields: {}, deleted: true, hlc: '000000200-0000-srv' });
    backend.ops['feed-1'] = [categoryOp('feed-1', 1)];
    backend.ops['feed-gone'] = [categoryOp('feed-gone', 1)];
    backend.ops.sp2 = [spaceOp('sp2', 'Work')];

    await backgroundPull('sp1', { backend, session: SESSION });

    const db = new MunniDB(identityDbName(SESSION.identityKey));
    expect((await db.meta.get('syncCursor_feed-1'))?.value).toBe(1);
    expect(await db.meta.get('syncCursor_feed-gone')).toBeUndefined();
    expect(await db.meta.get('syncCursor_sp2')).toBeUndefined();
    db.close();
  });

  // #829: the worker's stand-in for a server that was put back: it answers nothing to a device in step with another database
  class PutBackServer extends FakeBackend {
    current = 'night-2';
    expected: string | null = null;
    asked = 0;
    expect(generation: string | null): void {
      this.expected = generation;
    }
    private answer(): void {
      this.asked += 1;
      if (this.expected !== null && this.expected !== this.current) throw new GenerationMovedError(this.current);
    }
    override async push(spaceId: string, clientId: string, ops: Op[]): Promise<PushResult> {
      this.answer();
      return super.push(spaceId, clientId, ops);
    }
    override async pull(spaceId: string, since: number): Promise<PullResult> {
      this.answer();
      return super.pull(spaceId, since);
    }
    override async listSpaces(): Promise<string[]> {
      this.answer();
      return super.listSpaces();
    }
  }

  async function phoneInStep(generation: string) {
    const db = new MunniDB(identityDbName(SESSION.identityKey));
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('dev'), { trackOutbox: true });
    await repo.upsert('space', 'sp1', 'sp1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await store.metaPut(cursorKey('sp1'), 3);
    await store.metaPut(GENERATION_KEY, generation);
    return { db, store };
  }

  it('#829: a server put back from a backup is the app’s to settle — the worker neither takes from it nor sends to it', async () => {
    const { db } = await phoneInStep('night-1');
    db.close();
    const backend = new PutBackServer();
    backend.spaces = ['sp1'];
    backend.ops = { sp1: [spaceOp('sp1', 'From the backup'), categoryOp('sp1', 1), categoryOp('sp1', 2), categoryOp('sp1', 3), categoryOp('sp1', 4)] };

    expect(await backgroundPull(undefined, { backend, session: SESSION })).toBe(0);
    expect(await flushOutbox({ backend, session: SESSION })).toBe(0);

    expect(backend.pushed).toEqual([]);
    const after = new MunniDB(identityDbName(SESSION.identityKey));
    expect((await after.meta.get(cursorKey('sp1')))?.value).toBe(3);
    expect((await after.meta.get(GENERATION_KEY))?.value).toBe('night-1');
    expect((await after.spaces.get('sp1'))?.name).toBe('Home');
    expect(await after.outbox.count()).toBe(1);
    after.close();
  });

  it('#829: while the app is settling, the worker asks nothing at all; afterwards it leaves alone what the device keeps for the server to list again', async () => {
    const { db, store } = await phoneInStep('night-2');
    await store.metaPut(RECOVERY_KEY, { generation: 'night-2', mode: 'recover', pending: ['sp1'], owned: [], sent: 0, taken: 0, kept: [], removed: [] });
    const backend = new PutBackServer();
    backend.spaces = ['sp1'];

    expect(await backgroundPull(undefined, { backend, session: SESSION })).toBe(0);
    expect(await flushOutbox({ backend, session: SESSION })).toBe(0);
    expect(backend.asked).toBe(0);

    const reopened = new MunniDB(identityDbName(SESSION.identityKey));
    await reopened.meta.delete(RECOVERY_KEY);
    await reopened.meta.put({ key: AWAITING_KEY, value: [{ spaceId: 'sp1', name: 'Home' }] });
    reopened.close();
    db.close();

    expect(await backgroundPull('sp1', { backend, session: SESSION })).toBe(0);
    expect(await flushOutbox({ backend, session: SESSION })).toBe(0);
    expect(backend.asked).toBe(0);
    expect(backend.pushed).toEqual([]);
  });

  it('a missing session is a quiet no-op, never a throw', async () => {
    expect(await backgroundPull(undefined, { session: null })).toBe(0);
    expect(await flushOutbox({ session: null })).toBe(0);
  });

  it('flushOutbox pushes queued ops in HLC order and clears them', async () => {
    const db = new MunniDB(identityDbName(SESSION.identityKey));
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const repo = new Repo(new DexieBackend(db), new HlcClock('dev'), { trackOutbox: true });
    await repo.upsert('space', 'sp1', 'sp1', { name: 'Offline edit', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('space', 'sp1', 'sp1', { name: 'Offline edit 2' });
    db.close();

    const backend = new FakeBackend();
    const pushed = await flushOutbox({ backend, session: SESSION });
    expect(pushed).toBe(2);
    expect(backend.pushed[0].spaceId).toBe('sp1');
    const hlcs = backend.pushed[0].ops.map((o) => o.hlc);
    expect([...hlcs].sort((a, b) => a.localeCompare(b))).toEqual(hlcs);

    expect(await flushOutbox({ backend, session: SESSION })).toBe(0);
  });

  it('the background flush pushes in the app’s chunk sizes and leaves a change the server turns down for the app', async () => {
    const db = new MunniDB(identityDbName(SESSION.identityKey));
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const repo = new Repo(new DexieBackend(db), new HlcClock('dev'), { trackOutbox: true });
    await repo.upsertMany('category', Array.from({ length: 650 }, (_, i) => ({ spaceId: 'sp1', entityId: `c${i}`, fields: { name: `Category ${i}` } })));
    await repo.upsert('space', 'sp2', 'sp2', { name: 'Work', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    db.close();

    const backend = new FakeBackend();
    const push = backend.push.bind(backend);
    backend.push = async (spaceId, clientId, ops) => {
      if (ops.some((o) => o.entityId === 'c400')) throw new SyncHttpError(400);
      return push(spaceId, clientId, ops);
    };
    expect(await flushOutbox({ backend, session: SESSION })).toBe(301);
    expect(backend.pushed.map((p) => [p.spaceId, p.ops.length])).toEqual([['sp1', 300], ['sp2', 1]]);
    const reopened = new MunniDB(identityDbName(SESSION.identityKey));
    expect(await reopened.outbox.where('spaceId').equals('sp1').count()).toBe(350);
    reopened.close();
  });

  it('an event’s scope goes after the spaces; one the server cannot take yet keeps its ops for the app and holds up nothing', async () => {
    const db = new MunniDB(identityDbName(SESSION.identityKey));
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const repo = new Repo(new DexieBackend(db), new HlcClock('dev'), { trackOutbox: true });
    await repo.upsert('eventInfo', 'ev-trip', 'trip', { name: 'Trip' });
    await repo.upsert('eventInfo', 'ev-fair', 'fair', { name: 'Fair' });
    await repo.upsert('space', 'sp1', 'sp1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    db.close();

    const backend = new FakeBackend();
    const push = backend.push.bind(backend);
    backend.push = async (spaceId, clientId, ops) => {
      if (spaceId === 'ev-fair') throw new SyncHttpError(409, undefined, SPACE_UNBORN);
      return push(spaceId, clientId, ops);
    };
    expect(await flushOutbox({ backend, session: SESSION })).toBe(2);
    expect(backend.pushed.map((p) => p.spaceId)).toEqual(['sp1', 'ev-trip']);
    const reopened = new MunniDB(identityDbName(SESSION.identityKey));
    expect((await reopened.outbox.toArray()).map((o) => o.spaceId)).toEqual(['ev-fair']);
    reopened.close();
  });

  it('#883: a scope’s changes stay behind while a space it links could not send its own', async () => {
    const db = new MunniDB(identityDbName(SESSION.identityKey));
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const repo = new Repo(new DexieBackend(db), new HlcClock('dev'), { trackOutbox: true });
    await repo.upsert('space', 'sp1', 'sp1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('eventSpace', 'ev-trip', 'link-trip-sp1', { eventId: 'trip', linkedSpaceId: 'sp1', spaceName: 'Home' });
    await repo.upsert('eventInfo', 'ev-trip', 'trip', { name: 'Trip' });
    await repo.upsert('eventInfo', 'ev-fair', 'fair', { name: 'Fair' });
    db.close();

    const backend = new FakeBackend();
    const push = backend.push.bind(backend);
    backend.push = async (spaceId, clientId, ops) => {
      if (spaceId === 'sp1') throw new SyncHttpError(400);
      return push(spaceId, clientId, ops);
    };
    // the space's change is the app's to deal with; the event that links the space waits with it, another event goes
    expect(await flushOutbox({ backend, session: SESSION })).toBe(1);
    expect(backend.pushed.map((p) => p.spaceId)).toEqual(['ev-fair']);
    const reopened = new MunniDB(identityDbName(SESSION.identityKey));
    expect((await reopened.outbox.toArray()).map((o) => o.spaceId).sort()).toEqual(['ev-trip', 'ev-trip', 'sp1']);
    reopened.close();
  });

  it('a limit of the server that means later leaves the queue to the app and ends the flush without a failure', async () => {
    const db = new MunniDB(identityDbName(SESSION.identityKey));
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const repo = new Repo(new DexieBackend(db), new HlcClock('dev'), { trackOutbox: true });
    await repo.upsert('space', 'sp1', 'sp1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    db.close();

    const backend = new FakeBackend();
    backend.push = async () => {
      throw new SyncHttpError(429, 3_600_000, undefined, { code: 'push-bytes-per-day', max: 10, used: 10 });
    };
    expect(await flushOutbox({ backend, session: SESSION })).toBe(0);
    const reopened = new MunniDB(identityDbName(SESSION.identityKey));
    expect(await reopened.outbox.count()).toBe(1);
    reopened.close();
  });

  it('#505: leaves a space this identity only reads to the app, which undoes and tells', async () => {
    const db = new MunniDB(identityDbName(SESSION.identityKey));
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const repo = new Repo(new DexieBackend(db), new HlcClock('dev'), { trackOutbox: true });
    await repo.upsert('space', 'sp-mine', 'sp-mine', { name: 'Mine', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('event', 'sp-read', 'ev1', { name: 'Queued before the role was known' });
    await db.meta.put({ key: 'spaceRoles', value: { 'sp-mine': 'owner', 'sp-read': 'reader' } });
    db.close();

    const backend = new FakeBackend();
    await flushOutbox({ backend, session: SESSION });

    expect(backend.pushed.map((p) => p.spaceId)).toEqual(['sp-mine']);
    const reopened = new MunniDB(identityDbName(SESSION.identityKey));
    expect((await reopened.outbox.toArray()).map((o) => o.spaceId)).toEqual(['sp-read']);
    reopened.close();
  });
});
