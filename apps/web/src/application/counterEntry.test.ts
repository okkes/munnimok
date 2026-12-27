// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { visibleAccounts, visibleTransactions } from '@/db/joined';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { TransactionRow } from '@/db/types';
import { accountLinkId, mintId, txMetaId } from '@/domain/feedIds';
import type { RateBook } from '@/domain/fx';
import { HlcClock } from '@/sync/hlc';
import { settleCounterEntry } from './counterEntry';
import type { CounterAsk } from './counterEntry';
import { linkEntries, unlinkEntry } from './entryLink';
import { NO_RATES } from './mirrorMint';
import { settleCounterEntries } from './mintUpkeep';
import { txAsStored } from './txRecord';

const SPACE = 'home';
const FEED = 'feed';
const DAY = '2026-08-01';
const HALF: RateBook = { between: () => ({ rate: 0.5, on: '2026-07-31', source: 'ECB' }) };
let counter = 0;
let db: MunniDB;
let store: DexieBackend;
let repo: Repo;

const pay = (fields: Partial<TransactionRow> = {}, id = 'pay') =>
  repo.upsert('transaction', SPACE, id, { accountId: 'cash', date: DAY, amountCents: -10_000, currency: 'EUR', merchant: 'Set aside', needsReview: 0, ...fields });

/** the payment's entry settled as a door of the app does it, `from` being what it named before */
const settle = async (ask: Partial<CounterAsk> = {}, id = 'pay') => {
  const payment = (await txAsStored(store, SPACE, id))!;
  await settleCounterEntry(repo, payment, { from: payment.linkedAccountId, make: 'asked', rates: NO_RATES, ...ask });
};
const row = async (id: string) => store.get('transaction', id);
const named = async (id = 'pay') => (await row(id))?.transferPeerId;
const liveOn = async (accountId: string) => (await db.transactions.toArray()).filter((tx) => tx.accountId === accountId && tx.deleted === 0);
const balance = async (accountId: string) => (await visibleAccounts(store, SPACE)).find((account) => account.id === accountId)?.balanceCents;

beforeEach(async () => {
  db = new MunniDB(`munni_counter_entry_${++counter}`);
  store = new DexieBackend(db);
  repo = new Repo(store, new HlcClock('ce'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  const byHand = { source: 'manual' as const, balanceCents: 0, openingCents: 0 };
  await repo.upsert('account', SPACE, 'cash', { name: 'Cash', type: 'cash', currency: 'EUR', ...byHand });
  await repo.upsert('account', SPACE, 'pot', { name: 'Pot', type: 'savings', currency: 'EUR', ...byHand });
  await repo.upsert('account', SPACE, 'usd-pot', { name: 'Dollar pot', type: 'savings', currency: 'USD', ...byHand });
  for (const [id, source, currency] of [['bank', 'connector', 'EUR'], ['usd-bank', 'connector', 'USD'], ['file', 'camt053', 'EUR']] as const) {
    await repo.upsert('account', `${FEED}-${id}`, id, { name: `The ${id}`, type: 'checking', source, currency, balanceCents: 50_000, balanceAsOf: DAY });
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, `${FEED}-${id}`), { feedSpaceId: `${FEED}-${id}`, accountId: id });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

describe('a counterparty that never got its entry', () => {
  it('gets one from the amount typed for it, and typing again changes that one', async () => {
    await pay({ linkedAccountId: 'usd-pot' });
    await settle({ cents: 11_000 });
    const entry = mintId('pay', 'usd-pot');
    expect(await named()).toBe(entry);
    expect(await row(entry)).toMatchObject({ amountCents: 11_000, currency: 'USD', linkedAccountId: 'cash', transferPeerId: 'pay' });

    await settle({ cents: 11_250 });
    await settle({ cents: 11_250 });
    expect((await liveOn('usd-pot')).map((tx) => [tx.id, tx.amountCents])).toEqual([[entry, 11_250]]);
    expect(await balance('usd-pot')).toBe(11_250);
  });

  it('gets one unasked at the next change once a rate is known', async () => {
    await pay({ linkedAccountId: 'usd-pot' });
    await settle({ make: 'linked' });
    expect(await liveOn('usd-pot')).toEqual([]);
    expect(await named()).toBeUndefined();

    await settle({ make: 'linked', rates: HALF });
    expect(await liveOn('usd-pot')).toMatchObject([{ amountCents: 5_000, currency: 'USD', fx: { rate: '0.5' } }]);
  });

  it('that a person took away comes back only when asked for', async () => {
    await pay({ linkedAccountId: 'pot' });
    await settle({ make: 'linked' });
    await repo.remove('transaction', SPACE, mintId('pay', 'pot'));

    await settle({ make: 'linked' });
    expect(await liveOn('pot')).toEqual([]);
    await settle();
    expect(await liveOn('pot')).toMatchObject([{ id: mintId('pay', 'pot'), amountCents: 10_000 }]);
  });

  it('that a person let go of as a row of its own is the payment’s again when asked for, with the amount typed', async () => {
    await pay({ linkedAccountId: 'usd-pot' });
    await settle({ cents: 11_000 });
    const entry = mintId('pay', 'usd-pot');
    await repo.upsert('transaction', SPACE, entry, { linkedAccountId: null as never, transferPeerId: null as never });
    await repo.upsert('transaction', SPACE, 'pay', { transferPeerId: null as never });

    await settle({ make: 'linked' });
    expect(await named()).toBeNull();
    await settle({ cents: 12_000 });
    expect(await named()).toBe(entry);
    expect(await liveOn('usd-pot')).toMatchObject([{ id: entry, amountCents: 12_000, linkedAccountId: 'cash', transferPeerId: 'pay' }]);
  });

  it('is paired with the row that is plainly its other side already, and no second one is made', async () => {
    await repo.upsert('transaction', SPACE, 'typed-before', { accountId: 'pot', date: '2026-08-02', amountCents: 10_000, currency: 'EUR', merchant: 'From cash', needsReview: 0 });
    await pay({ linkedAccountId: 'pot' });
    await settle();
    expect(await named()).toBe('typed-before');
    expect((await liveOn('pot')).map((tx) => [tx.id, tx.linkedAccountId, tx.transferPeerId])).toEqual([['typed-before', 'cash', 'pay']]);
  });

  it('on an account outside the space stays without one', async () => {
    await repo.upsert('account', 'elsewhere', 'far', { name: 'Far', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await pay({ linkedAccountId: 'far' });
    await settle();
    expect(await liveOn('far')).toEqual([]);
  });

  it('a write that fails leaves nothing of the set: no entry and no name for one', async () => {
    await pay({ linkedAccountId: 'pot' });
    const upsert = Repo.prototype.upsert;
    vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      return args[2] === 'pay' ? Promise.reject(new Error('the device is full')) : upsert.apply(this, args);
    } as typeof upsert);
    await expect(settle()).rejects.toThrow('the device is full');
    expect(await liveOn('pot')).toEqual([]);
    expect(await named()).toBeUndefined();
  });
});

describe('a counterparty its bank or a statement fills', () => {
  it.each(['bank', 'file'])('gets an entry when asked for one, typed in this space and counted here: %s', async (accountId) => {
    await pay({ linkedAccountId: accountId });
    await settle({ make: 'linked' });
    expect(await liveOn(accountId)).toEqual([]);

    await settle();
    expect(await liveOn(accountId)).toMatchObject([
      { id: mintId('pay', accountId), spaceId: SPACE, amountCents: 10_000, inBalance: 1, enteredAt: expect.any(String), linkedAccountId: 'cash', transferPeerId: 'pay' },
    ]);
    expect(await balance(accountId)).toBe(60_000);

    await pay({ amountCents: -12_000 });
    await settle({ make: 'linked' });
    expect(await liveOn(accountId)).toMatchObject([{ amountCents: 12_000 }]);

    await repo.upsert('transaction', SPACE, 'pay', { linkedAccountId: null as never });
    await settle({ from: accountId, make: 'linked' });
    expect(await liveOn(accountId)).toEqual([]);
    expect(await balance(accountId)).toBe(50_000);
  });

  it('in another currency gets the amount typed for it', async () => {
    await pay({ linkedAccountId: 'usd-bank' });
    await settle({ cents: 11_000 });
    expect(await liveOn('usd-bank')).toMatchObject([{ amountCents: 11_000, currency: 'USD', inBalance: 1 }]);
  });

  it('that shows its own row already is paired with that row', async () => {
    await repo.upsert('transaction', `${FEED}-bank`, 'b1', { accountId: 'bank', date: DAY, amountCents: 10_000, currency: 'EUR', merchant: 'DEPOSIT', importRef: 'ref-1', needsReview: 1 });
    await pay({ linkedAccountId: 'bank' });
    await settle();
    expect(await named()).toBe('b1');
    expect(await store.get('txMeta', txMetaId(SPACE, 'b1'))).toMatchObject({ linkedAccountId: 'cash', transferPeerId: 'pay' });
    expect((await liveOn('bank')).map((tx) => tx.id)).toEqual(['b1']);
  });

  it.each(['bank', 'file'])('the imported row merges with the entry: payment and row name each other, and it counts once: %s', async (accountId) => {
    await pay({ linkedAccountId: accountId });
    await settle();
    const entry = mintId('pay', accountId);
    await repo.upsert('transaction', `${FEED}-${accountId}`, 'b1', { accountId, date: '2026-08-02', amountCents: 10_000, currency: 'EUR', merchant: 'DEPOSIT', importRef: 'ref-1', needsReview: 1 });
    expect(await linkEntries(store, repo)).toBe(1);

    expect(await row('pay')).toMatchObject({ deleted: 0, amountCents: -10_000, linkedAccountId: accountId, transferPeerId: 'b1' });
    expect(await store.get('txMeta', txMetaId(SPACE, 'b1'))).toMatchObject({ linkedAccountId: 'cash', transferPeerId: 'pay' });
    expect(await row(entry)).toMatchObject({ deleted: 0, bankTxId: 'b1' });
    const seen = (await visibleTransactions(store, SPACE)).filter((tx) => tx.accountId === accountId);
    expect(seen.map((tx) => [tx.id, tx.entry?.id])).toEqual([['b1', entry]]);
    expect(await balance(accountId)).toBe(50_000);

    // the bank's row states its own amount: neither a later change nor the upkeep makes, moves or ends anything beside it
    await pay({ amountCents: -10_500 });
    await settle({ make: 'linked' });
    await settle({ cents: 9_000 });
    await repo.upsert('transaction', SPACE, 'pay', { transferPeerId: 'b1' });
    await settleCounterEntries(store, repo);
    expect((await liveOn(accountId)).map((tx) => [tx.id, tx.amountCents]).sort()).toEqual([['b1', 10_000], [entry, 10_000]].sort());
    expect(await named()).toBe('b1');
  });

  it('an entry taken apart from the bank’s row again is the payment’s other side as before', async () => {
    await pay({ linkedAccountId: 'bank' });
    await settle();
    const entry = mintId('pay', 'bank');
    await repo.upsert('transaction', `${FEED}-bank`, 'b1', { accountId: 'bank', date: DAY, amountCents: 10_000, currency: 'EUR', merchant: 'DEPOSIT', importRef: 'ref-1', needsReview: 1 });
    await linkEntries(store, repo);
    await unlinkEntry(repo, SPACE, (await row(entry))!, { raw: (await row('b1'))!, feedSpaceId: `${FEED}-bank` });
    expect(await row(entry)).toMatchObject({ deleted: 0, linkedAccountId: 'cash', transferPeerId: 'pay' });
    expect(await named()).toBe(entry);
  });
});
