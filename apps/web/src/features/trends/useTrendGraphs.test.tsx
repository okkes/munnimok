// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { HlcClock } from '@/sync/hlc';
import { graphsOf } from '@/test/graphs';
// harness registers RTL cleanup between tests
import '@/test/harness';

// its own file: the hooks run on a store of their own, so two writes can land before any re-render
const data = vi.hoisted(() => ({ store: undefined as unknown, repo: undefined as unknown, spaceId: 's1' }));
vi.mock('@/app/data', () => ({ useData: () => data }));
vi.mock('@/application/activity', () => ({ logActivity: vi.fn(() => Promise.resolve()) }));

import { useCashflowGraphOps, useRecurringGraphOps, useTrendGraphOps } from './useTrendGraphs';

describe('custom graphs', () => {
  let store: DexieBackend;
  beforeEach(() => {
    store = new DexieBackend(new MunniDB(`munni_graph_ops_${Math.random().toString(36).slice(2)}`));
    data.store = store;
    data.repo = new Repo(store, new HlcClock('ops'), { trackOutbox: true });
  });
  afterEach(() => store.destroy());

  it('two spending graphs saved before the screen redraws are both kept, in the order they were made', async () => {
    const { result } = renderHook(() => useTrendGraphOps());
    await result.current.save({ draft: { name: 'Food', catIds: ['food'], accountIds: null }, base: null, offered: {} });
    await result.current.save({ draft: { name: 'Fun', catIds: ['fun'], accountIds: null }, base: null, offered: {} });
    expect((await graphsOf(store, 's1')).spending.map((g) => g.name)).toEqual(['Food', 'Fun']);
  });

  it('a removal right after a save keeps the save', async () => {
    const { result } = renderHook(() => useCashflowGraphOps());
    const first = await result.current.save({ draft: { name: 'Main', catIds: [], accountIds: ['a1'] }, base: null, offered: {} });
    await result.current.save({ draft: { name: 'Savings', catIds: [], accountIds: ['a2'] }, base: null, offered: {} });
    await result.current.remove(first);
    expect((await graphsOf(store, 's1')).cashflow.map((g) => g.name)).toEqual(['Savings']);
  });

  it('two recurring graphs saved before the screen redraws are both kept', async () => {
    const { result } = renderHook(() => useRecurringGraphOps());
    await result.current.save({ draft: { name: 'Bills', kinds: null, luxury: null, catIds: null }, base: null, offered: {} });
    await result.current.save({ draft: { name: 'Extras', kinds: null, luxury: 'only', catIds: null }, base: null, offered: {} });
    expect((await graphsOf(store, 's1')).recurring.map((g) => g.name)).toEqual(['Bills', 'Extras']);
  });

  it('a save writes the one tick that changed, and nothing of the others', async () => {
    const { result } = renderHook(() => useTrendGraphOps());
    const base = { name: 'Food', catIds: ['food', 'fun'], accountIds: ['a1', 'a2'] };
    const id = await result.current.save({ draft: base, base: null, offered: {} });
    await store.outboxDelete((await store.outboxAll()).map((op) => op.opId));

    await result.current.save({ draft: { ...base, id, accountIds: ['a1'] }, base: { ...base, id }, offered: { accounts: ['a1', 'a2', 'a3'] } });

    expect((await store.outboxAll()).map((op) => op.fields)).toEqual([{ 'accounts/a2': 0 }]);
  });
});
