// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MunniDB } from './schema';
import { DexieBackend, LIVE_QUERY_QUIET_MS } from './backend';
import { Repo } from './repo';
import { HlcClock } from '@/sync/hlc';

// live queries coalesce a burst of commits into one re-run and keep tracking after it (the wait must not cost Dexie's zone)
describe('DexieBackend.subscribe', () => {
  const dbs: MunniDB[] = [];
  afterEach(async () => {
    for (const db of dbs.splice(0)) await db.delete();
  });

  const fresh = () => {
    const db = new MunniDB(`munni_backend_${Math.random().toString(36).slice(2)}`);
    dbs.push(db);
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('be'), { trackOutbox: false });
    return { store, repo };
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const row = (i: number) => ({ accountId: 'a', date: '2026-10-09', amountCents: -100 * i, currency: 'EUR', merchant: `M${i}`, needsReview: 1 as const });
  // a loaded machine (the coverage run) stretches every step: wait for the value, not a fixed time
  const untilSeen = async (seen: number[], value: number) => {
    const until = Date.now() + 3000;
    while (seen.at(-1) !== value && Date.now() < until) await sleep(10);
  };

  it('runs at once the first time, then once per burst of commits — with the final state', async () => {
    const { store, repo } = fresh();
    const seen: number[] = [];
    const off = store.subscribe(
      async () => (await store.bySpace('transaction', 's')).length,
      (n) => seen.push(n),
    );
    await untilSeen(seen, 0);
    expect(seen).toEqual([0]);

    // a burst yields a leading and a trailing run, never one per write; commits spaced wider than the window are separate bursts
    let wideGaps = 0;
    let last = performance.now();
    for (let i = 1; i <= 12; i++) {
      await repo.upsert('transaction', 's', `t${i}`, row(i));
      const now = performance.now();
      if (i > 1 && now - last >= LIVE_QUERY_QUIET_MS) wideGaps += 1;
      last = now;
    }
    await untilSeen(seen, 12);
    await sleep(LIVE_QUERY_QUIET_MS * 2);
    expect(seen.at(-1)).toBe(12);
    expect(seen.length).toBeLessThanOrEqual(3 + wideGaps);
    off();
  });

  it('keeps tracking after a coalesced run: spaced writes each re-run once', async () => {
    const { store, repo } = fresh();
    const seen: number[] = [];
    const off = store.subscribe(
      async () => (await store.bySpace('transaction', 's')).length,
      (n) => seen.push(n),
    );
    await untilSeen(seen, 0);
    // each write waits until its count arrives: a loaded machine merged two writes into one re-run and failed the shape below
    const arrived = async (count: number) => {
      await untilSeen(seen, count);
      await sleep(LIVE_QUERY_QUIET_MS * 2);
    };
    for (let i = 1; i <= 3; i++) {
      await repo.upsert('transaction', 's', `t${i}`, row(i));
      await arrived(i);
    }
    expect(seen).toEqual([0, 1, 2, 3]);
    await repo.upsert('space', 's', 's', { name: 'S' });
    await sleep(LIVE_QUERY_QUIET_MS * 4);
    expect(seen).toEqual([0, 1, 2, 3]);
    off();
  });

  it('a declared burst holds every re-run until it ends, however slowly its writes come', async () => {
    const { store, repo } = fresh();
    const seen: number[] = [];
    const off = store.subscribe(
      async () => (await store.bySpace('transaction', 's')).length,
      (n) => seen.push(n),
    );
    await untilSeen(seen, 0);
    // the review's confirm: writes spaced wider than the quiet window (a render in between) are still one burst
    await store.burst(async () => {
      for (let i = 1; i <= 4; i++) {
        await repo.upsert('transaction', 's', `t${i}`, row(i));
        await sleep(LIVE_QUERY_QUIET_MS * 2);
      }
    });
    await untilSeen(seen, 4);
    await sleep(LIVE_QUERY_QUIET_MS * 2);
    expect(seen).toEqual([0, 4]);
    off();
  });

  it('a subscription closed while it waits never emits again', async () => {
    const { store, repo } = fresh();
    const seen: number[] = [];
    const off = store.subscribe(
      async () => (await store.bySpace('transaction', 's')).length,
      (n) => seen.push(n),
    );
    await untilSeen(seen, 0);
    await repo.upsert('transaction', 's', 't1', row(1));
    off(); // inside the quiet window
    await sleep(LIVE_QUERY_QUIET_MS * 4);
    expect(seen).toEqual([0]);
  });
});

describe('DexieBackend.spaceIdsOf', () => {
  const dbs: MunniDB[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const db of dbs.splice(0)) await db.delete();
  });

  // WebKit's 18 line (every iPhone before iOS 26) fails to open a unique cursor over an index that holds no rows
  const likeWebKit18 = () => {
    const refused = (direction?: IDBCursorDirection) => {
      if (direction === 'nextunique' || direction === 'prevunique') throw new DOMException('Unable to open cursor', 'UnknownError');
    };
    const withValues = IDBIndex.prototype.openCursor;
    vi.spyOn(IDBIndex.prototype, 'openCursor').mockImplementation(function (this: IDBIndex, range, direction) {
      refused(direction);
      return withValues.call(this, range, direction);
    });
    const keysOnly = IDBIndex.prototype.openKeyCursor;
    vi.spyOn(IDBIndex.prototype, 'openKeyCursor').mockImplementation(function (this: IDBIndex, range, direction) {
      refused(direction);
      return keysOnly.call(this, range, direction);
    });
  };

  const fresh = () => {
    const db = new MunniDB(`munni_backend_${Math.random().toString(36).slice(2)}`);
    dbs.push(db);
    const store = new DexieBackend(db);
    return { store, repo: new Repo(store, new HlcClock('be'), { trackOutbox: false }) };
  };

  it('names each space once, in order, and none for a store without rows — also where a unique cursor does not open', async () => {
    likeWebKit18();
    const { store, repo } = fresh();
    expect(await store.spaceIdsOf('eventTx')).toEqual([]);
    await repo.upsert('eventInfo', 'ev-trip', 'trip', { name: 'Trip' });
    await repo.upsert('eventInfo', 'ev-fair', 'fair', { name: 'Fair' });
    await repo.upsert('eventSpace', 'ev-trip', 'link-1', { eventId: 'trip', linkedSpaceId: 's1' });
    await repo.upsert('eventSpace', 'ev-trip', 'link-2', { eventId: 'trip', linkedSpaceId: 's2' });
    expect(await store.spaceIdsOf('eventInfo')).toEqual(['ev-fair', 'ev-trip']);
    expect(await store.spaceIdsOf('eventSpace')).toEqual(['ev-trip']);
  });
});
