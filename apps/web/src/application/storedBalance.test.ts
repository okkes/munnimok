// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { moveStoredBalance } from './storedBalance';

describe('moving a hand-kept account’s stored balance', () => {
  const DB = 'munni_stored_balance';
  let store: DexieBackend;
  let repo: Repo;

  const account = (spaceId: string, id: string, balanceCents?: number) =>
    repo.upsert('account', spaceId, id, { name: id, type: 'checking', source: 'manual', currency: 'EUR', ...(balanceCents === undefined ? {} : { balanceCents }) });

  beforeEach(async () => {
    indexedDB.deleteDatabase(DB);
    store = new DexieBackend(new MunniDB(DB));
    repo = new Repo(store, new HlcClock('sb'), { trackOutbox: true });
  });

  it('adds to the balance as it stands now, also below zero and for very large amounts', async () => {
    await account('home', 'cash', 1_000);
    await moveStoredBalance(store, repo, 'cash', -2_500);
    expect((await store.get('account', 'cash'))?.balanceCents).toBe(-1_500);
    await moveStoredBalance(store, repo, 'cash', 9_999_999_999_99);
    expect((await store.get('account', 'cash'))?.balanceCents).toBe(9_999_999_984_99);
  });

  it('writes under the account’s own space, so an account of a feed stays where it is', async () => {
    await account('feed-1', 'bank', 5_000);
    const queued = (await store.outboxAll()).length;

    await moveStoredBalance(store, repo, 'bank', -2_000);

    expect(await store.get('account', 'bank')).toMatchObject({ spaceId: 'feed-1', balanceCents: 3_000 });
    const ops = (await store.outboxAll()).slice(queued);
    expect(ops.map((op) => [op.spaceId, op.entityId])).toEqual([['feed-1', 'bank']]);
  });

  it('writes nothing for no change, for a removed account and for one that is not there', async () => {
    await account('home', 'cash', 1_000);
    await account('home', 'gone', 1_000);
    await repo.remove('account', 'home', 'gone');
    const queued = (await store.outboxAll()).length;

    await moveStoredBalance(store, repo, 'cash', 0);
    await moveStoredBalance(store, repo, 'gone', 500);
    await moveStoredBalance(store, repo, 'never', 500);

    expect((await store.outboxAll()).length).toBe(queued);
  });

  it('starts from nothing where the account has no balance yet', async () => {
    await account('home', 'new');
    await moveStoredBalance(store, repo, 'new', 750);
    expect((await store.get('account', 'new'))?.balanceCents).toBe(750);
  });
});
