import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';

const mocks = vi.hoisted(() => ({
  counter: vi.fn(() => Promise.resolve(0)),
  paypal: vi.fn(() => Promise.resolve(0)),
  titles: vi.fn(() => Promise.resolve(0)),
  transfers: vi.fn(() => Promise.resolve(0)),
  reportError: vi.fn(),
}));
vi.mock('./counterLink', () => ({ linkAllCounterparties: mocks.counter }));
vi.mock('./paypalLink', () => ({ linkPaypalFunding: mocks.paypal }));
vi.mock('./titleMemory', () => ({ applyTitleMemory: mocks.titles }));
vi.mock('./transferMatch', () => ({ linkTransferPairs: mocks.transfers }));
vi.mock('@/lib/report', () => ({ reportError: mocks.reportError }));

import { relinkSpace } from './linkPasses';

const store = {} as StorageBackend;
const repo = {} as Repo;

describe('relinkSpace', () => {
  beforeEach(() => vi.clearAllMocks());

  it('runs every pass, transfer pairs only when asked', async () => {
    await relinkSpace(store, repo, 's1');
    expect(mocks.counter).toHaveBeenCalledWith(store, repo, 's1');
    expect(mocks.paypal).toHaveBeenCalledWith(store, repo, 's1');
    expect(mocks.titles).toHaveBeenCalledWith(store, repo, 's1');
    expect(mocks.transfers).not.toHaveBeenCalled();

    await relinkSpace(store, repo, 's1', { transferPairs: repo });
    expect(mocks.transfers).toHaveBeenCalledWith(store, repo);
  });

  it('a pass that fails is reported and the passes after it still run', async () => {
    const failure = new Error('pass failed');
    mocks.counter.mockRejectedValueOnce(failure);
    await relinkSpace(store, repo, 's1', { transferPairs: repo });
    expect(mocks.reportError).toHaveBeenCalledWith('relink', failure);
    expect(mocks.paypal).toHaveBeenCalled();
    expect(mocks.transfers).toHaveBeenCalled();
    expect(mocks.titles).toHaveBeenCalled();
  });
});
