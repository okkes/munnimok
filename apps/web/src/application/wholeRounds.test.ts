// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { visibleTransactions } from '@/db/joined';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { txMetaId } from '@/domain/feedIds';
import type { SyncStatus } from '@/sync/engine';
import { HlcClock } from '@/sync/hlc';
import { autoFillSpaces } from './autoFill';
import { createSuggestPasses } from './reviewSuggestions';
import { wholeRounds } from './wholeRounds';

const SPACE = 'home';
const FEED = 'feed';

/** the engine as far as a round is told by it */
function rounds() {
  const listeners = new Set<(status: SyncStatus) => void>();
  let status: SyncStatus = 'idle';
  let ok = true;
  const set = (next: SyncStatus, reachedEnd: boolean) => {
    status = next;
    ok = reachedEnd;
    for (const listener of listeners) listener(next);
  };
  return {
    engine: {
      getStatus: () => status,
      lastRoundOk: () => ok,
      onStatus: (listener: (status: SyncStatus) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    start: () => set('syncing', false),
    end: () => set('idle', true),
    cutOff: () => set('offline', false),
  };
}

describe('a fill waits for the round that brought the row', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const store of stores.splice(0)) await store.destroy();
  });

  async function fixture() {
    const store = new DexieBackend(new MunniDB(`munni_rounds_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const seed = new Repo(store, new HlcClock('seed'), { trackOutbox: false });
    await seed.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await seed.upsert('account', FEED, 'bank', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await seed.upsert('accountLink', SPACE, 'link', { feedSpaceId: FEED, accountId: 'bank' });
    const bought = { accountId: 'bank', currency: 'EUR', merchant: 'Corner Market' };
    const today = new Date().toISOString().slice(0, 10);
    const land = (id: string) => seed.upsert('transaction', FEED, id, { ...bought, date: today, amountCents: -2300 } as never);
    // the review was written on the other device an hour ago, and only reaches this one now
    const elsewhere = new Repo(store, new HlcClock('other', undefined, () => Date.now() - 3_600_000), { trackOutbox: false });
    const decide = (id: string, catId: string) => elsewhere.upsert('txMeta', SPACE, txMetaId(SPACE, id), { txId: id, catId, needsReview: 0 });
    await land('past');
    await decide('past', 'groceries');

    const sync = rounds();
    const gate = wholeRounds(store, sync.engine, (spaceId) => passes.request(spaceId));
    const passes = createSuggestPasses(store, async () => undefined, {
      delayMs: 1,
      idle: (callback) => callback(),
      ready: gate.ended,
      apply: async (spaceIds, views) => {
        await autoFillSpaces(store, new Repo(store, new HlcClock('dev'), { trackOutbox: false }).upkeep(), spaceIds, views, await gate.reach(spaceIds));
      },
    });
    const pass = async () => {
      passes.request(SPACE);
      await passes.settled();
    };
    // the device's first look: what lands from here on arrived
    await pass();
    const row = async (id: string) => (await visibleTransactions(store, SPACE)).find((tx) => tx.id === id)!;
    const close = () => {
      gate.dispose();
      passes.dispose();
    };
    // typed or imported on this very device: the change waits in the outbox, and nobody else has the transaction yet
    const typeIn = (id: string) => new Repo(store, new HlcClock('dev'), { trackOutbox: true }).upsert('transaction', FEED, id, { ...bought, date: today, amountCents: -2300 } as never);
    return { store, sync, passes, land, typeIn, decide, pass, row, close };
  }

  it('a transaction another device reviewed keeps that review, though the bank’s row lands first', async () => {
    const { sync, passes, land, decide, row, close } = await fixture();
    sync.start();
    await land('bought');
    passes.request(SPACE);
    // long enough for a pass that does not wait to have written
    await new Promise((resolve) => setTimeout(resolve, 150));
    await decide('bought', 'restaurants');
    sync.end();
    await passes.settled();
    expect(await row('bought')).toMatchObject({ catId: 'restaurants', needsReview: 0 });
    close();
  });

  it('a round that was cut off fills nothing; the next whole one does, unasked', async () => {
    const { sync, passes, land, pass, row, close } = await fixture();
    sync.start();
    await land('bought');
    sync.cutOff();
    await pass();
    expect((await row('bought')).catId ?? null).toBeNull();

    sync.start();
    sync.end();
    await passes.settled();
    expect(await row('bought')).toMatchObject({ catId: 'groceries', needsReview: 1 });
    close();
  });

  it('without a connection, what this device typed in is filled at once; what the server also has waits', async () => {
    const { sync, land, typeIn, pass, row, close } = await fixture();
    sync.cutOff();
    await land('from-the-bank');
    await typeIn('from-here');
    await pass();
    expect(await row('from-here')).toMatchObject({ catId: 'groceries', needsReview: 1 });
    expect((await row('from-the-bank')).catId ?? null).toBeNull();
    close();
  });

  it('without an engine nothing is waited for; a closed one lets a waiting pass go and fills nothing more', async () => {
    const { store } = await fixture();
    const alone = wholeRounds(store, null, () => undefined);
    await alone.ended();
    expect(await alone.reach([SPACE])).toBe('all');

    const sync = rounds();
    sync.start();
    const gate = wholeRounds(store, sync.engine, () => undefined);
    const waiting = gate.ended();
    gate.dispose();
    await waiting;
    expect(await gate.reach([SPACE])).toEqual(new Set());
  });
});
