// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// harness registers RTL cleanup between tests
import '@/test/harness';

// its own file: the space row lives in a stand-in store here, so two writes can land before any re-render
const mocks = vi.hoisted(() => {
  const space: Record<string, unknown> = { id: 's1' };
  let next = 0;
  return {
    space,
    store: { get: vi.fn(async () => ({ ...space })) },
    repo: {
      newId: () => `g${++next}`,
      upsert: vi.fn(async (_table: string, _id: string, _spaceId: string, changes: Record<string, unknown>) => {
        Object.assign(space, changes);
      }),
    },
  };
});
vi.mock('@/app/data', () => ({ useData: () => ({ store: mocks.store, repo: mocks.repo, spaceId: 's1' }) }));
vi.mock('@/application/activity', () => ({ logActivity: vi.fn(() => Promise.resolve()) }));

import { useCashflowGraphOps, useRecurringGraphOps, useTrendGraphOps } from './useTrendGraphs';

describe('custom graph lists', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.space)) if (key !== 'id') delete mocks.space[key];
  });

  it('two spending graphs saved before the screen redraws are both kept', async () => {
    const { result } = renderHook(() => useTrendGraphOps());
    await result.current.save({ name: 'Food', catIds: ['food'], accountIds: null });
    await result.current.save({ name: 'Fun', catIds: ['fun'], accountIds: null });
    expect((mocks.space.trendGraphs as { name: string }[]).map((g) => g.name)).toEqual(['Food', 'Fun']);
  });

  it('a removal right after a save keeps the save', async () => {
    const { result } = renderHook(() => useCashflowGraphOps());
    const first = await result.current.save({ name: 'Main', accountIds: ['a1'] });
    await result.current.save({ name: 'Savings', accountIds: ['a2'] });
    await result.current.remove(first);
    expect((mocks.space.cashflowGraphs as { name: string }[]).map((g) => g.name)).toEqual(['Savings']);
  });

  it('two recurring graphs saved before the screen redraws are both kept', async () => {
    const { result } = renderHook(() => useRecurringGraphOps());
    await result.current.save({ name: 'Bills', kinds: null, luxury: null, catIds: null });
    await result.current.save({ name: 'Extras', kinds: null, luxury: 'only', catIds: null });
    expect((mocks.space.recurringGraphs as { name: string }[]).map((g) => g.name)).toEqual(['Bills', 'Extras']);
  });
});
