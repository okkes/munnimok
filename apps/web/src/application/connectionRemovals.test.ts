// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { HlcClock } from '@/sync/hlc';
import { dropRemoval, pendingRemovals, queueRemoval, sendRemovals } from './connectionRemovals';
import type { RemovalCalls } from './connectionRemovals';

const FEED = 'feed-shop-1';
let counter = 0;
let backend: DexieBackend;

beforeEach(() => {
  backend = new DexieBackend(new MunniDB(`connection_removals_${++counter}`));
});

const offline = () => Promise.reject(new TypeError('Failed to fetch'));

function calls(overrides: Partial<RemovalCalls> = {}): RemovalCalls {
  return {
    disconnect: vi.fn(() => Promise.resolve()),
    sessions: vi.fn(() => Promise.resolve([])),
    deleteFeed: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

describe('a removed shop connection is ended on the server until the server confirms it', () => {
  it('a request that fails stays stored and is sent again on the next round', async () => {
    await queueRemoval(backend, { connectionId: 'conn-1', relay: { provider: 'shop', sessionId: 'sess-1' }, feedId: FEED });

    const away = calls({ disconnect: vi.fn(offline), deleteFeed: vi.fn(offline) });
    await sendRemovals(backend, away);
    expect(away.disconnect).toHaveBeenCalledWith('shop', 'sess-1', undefined, 'conn-1');
    expect(await pendingRemovals(backend)).toEqual([{ connectionId: 'conn-1', relay: { provider: 'shop', sessionId: 'sess-1' }, feedId: FEED }]);

    const back = calls();
    await sendRemovals(backend, back);
    expect(back.disconnect).toHaveBeenCalledWith('shop', 'sess-1', undefined, 'conn-1');
    expect(back.deleteFeed).toHaveBeenCalledWith(FEED);
    expect(await pendingRemovals(backend)).toEqual([]);
  });

  it('what was confirmed is not asked again: only the part still open is sent', async () => {
    await queueRemoval(backend, { connectionId: 'conn-1', relay: { provider: 'shop', sessionId: 'sess-1' }, feedId: FEED });

    await sendRemovals(backend, calls({ deleteFeed: vi.fn(offline) }));
    expect(await pendingRemovals(backend)).toEqual([{ connectionId: 'conn-1', feedId: FEED }]);

    const next = calls();
    await sendRemovals(backend, next);
    expect(next.disconnect).not.toHaveBeenCalled();
    expect(await pendingRemovals(backend)).toEqual([]);
  });

  it('the feed is erased only once the removals queued for it have reached the server', async () => {
    const repo = new Repo(backend, new HlcClock('dev'), { trackOutbox: true });
    await repo.upsert('receipt', FEED, 'rcpt-1', { source: 'shop', date: '2026-05-29', totalCents: 1200 });
    await repo.remove('receipt', FEED, 'rcpt-1');
    await queueRemoval(backend, { connectionId: 'conn-1', feedId: FEED });

    const early = calls();
    await sendRemovals(backend, early);
    expect(early.deleteFeed).not.toHaveBeenCalled();
    expect(await pendingRemovals(backend)).toHaveLength(1);

    await backend.outboxDeleteBySpace(FEED);
    const later = calls();
    await sendRemovals(backend, later);
    expect(later.deleteFeed).toHaveBeenCalledWith(FEED);
    expect(await pendingRemovals(backend)).toEqual([]);
  });

  it('a connection made on another device is ended by the binding the relay names for it', async () => {
    await queueRemoval(backend, { connectionId: 'conn-2', relay: 'lookup' });
    const relay = calls({ sessions: vi.fn(() => Promise.resolve([{ provider: 'shop', sessionId: 'sess-9', connectionId: 'conn-2' }])) });

    await sendRemovals(backend, relay);

    expect(relay.disconnect).toHaveBeenCalledWith('shop', 'sess-9', undefined, 'conn-2');
    expect(await pendingRemovals(backend)).toEqual([]);
  });

  it('a connection signed in again is no longer ended: what was still owed for it is not sent', async () => {
    await queueRemoval(backend, { connectionId: 'conn-1', relay: { provider: 'shop', sessionId: 'sess-1' } });
    await queueRemoval(backend, { connectionId: 'conn-2', relay: 'lookup' });

    await dropRemoval(backend, 'conn-1');

    const relay = calls({ disconnect: vi.fn(offline), sessions: vi.fn(offline) });
    await sendRemovals(backend, relay);
    expect(relay.disconnect).not.toHaveBeenCalledWith('shop', 'sess-1', undefined, 'conn-1');
    expect((await pendingRemovals(backend)).map((removal) => removal.connectionId)).toEqual(['conn-2']);
  });
});
