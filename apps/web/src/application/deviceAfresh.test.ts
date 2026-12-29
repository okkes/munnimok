// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { AWAITING_KEY, RECOVERY_KEY } from '@/sync/generation';
import { HlcClock } from '@/sync/hlc';
import { isSyncState } from '@/sync/syncState';
import { checkAfresh, startAfresh } from './deviceAfresh';

const SPACE = 's1';

describe('#739: start this device afresh', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  let seq = 0;
  async function device() {
    const store = new DexieBackend(new MunniDB(`munni_afresh_${++seq}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('afresh'), { trackOutbox: true });
    await repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR' });
    await repo.upsert('account', SPACE, 'main', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    return { store, repo };
  }

  const sent = async (store: DexieBackend) => store.outboxDelete((await store.outboxAll()).map((op) => op.opId));
  const engine = (whole: boolean, onDevice = false) => ({ catchUp: vi.fn(async () => whole), failedOnDevice: () => onDevice });

  it('what the server gives back goes; what only this device knows stays, and so does a key nobody listed', () => {
    for (const key of ['lastSyncAt', `syncCursor_${SPACE}`, `syncSnapshot_${SPACE}`, `undoPending_${SPACE}`, `evictedSpace_${SPACE}`, 'spaceRoles', 'catalog', 'fxRates']) {
      expect(isSyncState(key), key).toBe(true);
    }
    for (const key of ['activeSpaceId', 'boundUserId', 'profile', 'notifSeenAt', `parkedOps_${SPACE}`, 'whatsNewSeenVersion', 'a key of a later build']) {
      expect(isSyncState(key), key).toBe(false);
    }
  });

  it('is safe once a whole round has ended and nothing made here waits', async () => {
    const { store } = await device();
    await sent(store);
    const sync = engine(true);
    expect(await checkAfresh(store, sync)).toEqual({ state: 'ready' });
    expect(sync.catchUp).toHaveBeenCalledTimes(1);
  });

  it('counts what exists on this device alone: what still waits, and what the server refused', async () => {
    const { store, repo } = await device();
    await sent(store);
    // the device's own clock: a second one starts over, and within one millisecond its change is the older one
    await repo.upsert('account', SPACE, 'main', { name: 'Renamed' });
    await store.metaPut(`parkedOps_${SPACE}`, [{ opId: 'p1' }, { opId: 'p2' }]);
    expect(await checkAfresh(store, engine(true))).toEqual({ state: 'unsent', count: 3 });
  });

  it('counts every row of a space the device keeps until the server lists it again: nobody else has them', async () => {
    const { store } = await device();
    await sent(store);
    await store.metaPut(AWAITING_KEY, [{ spaceId: SPACE, name: 'Home' }]);
    expect(await checkAfresh(store, engine(true))).toEqual({ state: 'unsent', count: 2 });
  });

  it('counts the changes held since the server was set back, and lets them go with the rows they belong to', async () => {
    const { store } = await device();
    await sent(store);
    await store.metaPut(`heldOps_${SPACE}`, { ops: [{ opId: 'h1' }, { opId: 'h2' }], lacking: [], mine: true });
    expect(await checkAfresh(store, engine(true))).toEqual({ state: 'unsent', count: 2 });
    await startAfresh(store, { halt: async () => undefined, resume: vi.fn() });
    expect(await store.metaGet(`heldOps_${SPACE}`)).toBeUndefined();
  });

  it('waits while a space is not settled against a put-back server, unless the device itself is what fails', async () => {
    const { store } = await device();
    await sent(store);
    await store.metaPut(RECOVERY_KEY, { generation: 'restore:1', mode: 'recover', pending: [SPACE], owned: [SPACE], sent: 0, taken: 0, kept: [], removed: [] });
    expect(await checkAfresh(store, engine(true))).toEqual({ state: 'unreachable', count: 1 });
    expect(await checkAfresh(store, engine(false, true))).toEqual({ state: 'unsent', count: 1 });
  });

  it('waits for the server when no round ends and the fault is not on this device: an emptied copy could not fill itself', async () => {
    const { store } = await device();
    expect(await checkAfresh(store, engine(false))).toEqual({ state: 'unreachable', count: 2 });
  });

  it('does not wait for a sync that fails on this device itself: that is what a fresh start is for', async () => {
    const { store } = await device();
    expect(await checkAfresh(store, engine(false, true))).toEqual({ state: 'unsent', count: 2 });
    await sent(store);
    expect(await checkAfresh(store, engine(false, true))).toEqual({ state: 'ready' });
  });

  it('empties the copy with the sync stopped, and keeps the device\'s own', async () => {
    const { store } = await device();
    await store.metaPut(`syncCursor_${SPACE}`, 41);
    await store.metaPut('lastSyncAt', 1);
    await store.metaPut('activeSpaceId', SPACE);
    await store.metaPut(`parkedOps_${SPACE}`, [{ opId: 'p1' }]);
    await store.connectorConnPut({ id: 'conn-1', provider: 'shop', state: 'active', refreshedAt: '2026-01-01T00:00:00Z' });
    const order: string[] = [];
    const empty = store.emptySynced.bind(store);
    vi.spyOn(store, 'emptySynced').mockImplementation(async (drops) => {
      order.push('empty');
      await empty(drops);
    });

    await startAfresh(store, { halt: async () => void order.push('halt'), resume: vi.fn() });

    expect(order).toEqual(['halt', 'empty']);
    expect(await store.allRows('space')).toEqual([]);
    expect(await store.allRows('account')).toEqual([]);
    expect(await store.outboxAll()).toEqual([]);
    expect(await store.metaGet(`syncCursor_${SPACE}`)).toBeUndefined();
    expect(await store.metaGet('lastSyncAt')).toBeUndefined();
    expect((await store.metaGet('activeSpaceId'))?.value).toBe(SPACE);
    expect((await store.metaGet(`parkedOps_${SPACE}`))?.value).toHaveLength(1);
    expect(await store.connectorConnAll()).toHaveLength(1);
  });

  it('a copy that could not be emptied is as it was, and goes on syncing', async () => {
    const { store } = await device();
    vi.spyOn(store, 'emptySynced').mockRejectedValue(new Error('disk full'));
    const resume = vi.fn();

    await expect(startAfresh(store, { halt: async () => undefined, resume })).rejects.toThrow('disk full');

    expect(resume).toHaveBeenCalledTimes(1);
    expect(await store.allRows('account')).toHaveLength(1);
  });
});
