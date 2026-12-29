// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { TransactionRow } from '@/db/types';
import { accountLinkId, mintId, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import type { RateBook } from '@/domain/fx';
import { HlcClock } from '@/sync/hlc';
import { shownBalance } from '@/test/balances';
import { settleCounterEntry } from './counterEntry';
import { NO_RATES } from './mirrorMint';
import { amountOnOtherSide, editMovementAmount, otherSideOf } from './movementAmount';
import { txAsStored } from './txRecord';

const SPACE = 'home';
const DAY = '2026-08-01';
const TENTH: RateBook = { between: () => ({ rate: 0.8, on: '2026-07-31', source: 'ECB' }) };

describe('the amount of a movement is changed from either side', () => {
  let db: MunniDB;
  let store: DexieBackend;
  let repo: Repo;
  beforeEach(async () => {
    db = new MunniDB(`movement_${Math.random().toString(36).slice(2)}`);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('m'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const byHand = { source: 'manual' as const, balanceCents: 0, openingCents: 0 };
    await repo.upsert('account', SPACE, 'cash', { name: 'Cash', type: 'cash', currency: 'EUR', ...byHand });
    await repo.upsert('account', SPACE, 'pot', { name: 'Pot', type: 'savings', currency: 'EUR', ...byHand });
    await repo.upsert('account', SPACE, 'usd-pot', { name: 'Dollar pot', type: 'savings', currency: 'USD', ...byHand });
    await repo.upsert('account', 'feed', 'bank', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 50_000 });
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, 'feed'), { feedSpaceId: 'feed', accountId: 'bank', type: 'checking' });
  });
  afterEach(() => store.destroy());

  const row = async (id: string) => (await store.get('transaction', id))!;
  const pay = async (fields: Partial<TransactionRow>, rates = NO_RATES, cents?: number) => {
    await repo.upsert('transaction', SPACE, 'pay', { accountId: 'cash', date: DAY, amountCents: -10_000, currency: 'EUR', merchant: 'Moved', catId: 'savingDeposit', needsReview: 0, ...fields });
    await settleCounterEntry(repo, (await txAsStored(store, SPACE, 'pay'))!, { from: undefined, make: 'asked', rates, cents });
    return mintId('pay', fields.linkedAccountId!);
  };
  const edit = (id: string, amountCents: number, rates = NO_RATES) => editMovementAmount(repo, SPACE, id, amountCents, rates);
  const amounts = async (...ids: string[]) => Promise.all(ids.map(async (id) => (await row(id)).amountCents));
  const refusal = async (id: string, amountCents: number) => {
    const seen = (await txAsStored(store, SPACE, id))!;
    const other = await otherSideOf(repo, seen);
    const outcome = other && amountOnOtherSide(seen, amountCents, other);
    return outcome && 'refused' in outcome ? outcome.refused : null;
  };

  it('two hand-kept accounts in one currency: both sides take the new amount, whichever was changed', async () => {
    const entry = await pay({ linkedAccountId: 'pot' });
    await edit(entry, 12_500);
    expect(await amounts('pay', entry)).toEqual([-12_500, 12_500]);
    await edit('pay', -9_000);
    expect(await amounts('pay', entry)).toEqual([-9_000, 9_000]);
    expect([await shownBalance(db, 'cash'), await shownBalance(db, 'pot')]).toEqual([-9_000, 9_000]);
  });

  it('two rows typed by hand and paired: the other one follows while the two agreed, and only then', async () => {
    const base = { date: DAY, currency: 'EUR', merchant: 'Moved', needsReview: 0 as const };
    await repo.upsert('transaction', SPACE, 'a', { ...base, accountId: 'cash', amountCents: -5_000, catId: 'savingDeposit', linkedAccountId: 'pot', transferPeerId: 'b' });
    await repo.upsert('transaction', SPACE, 'b', { ...base, accountId: 'pot', amountCents: 5_000, catId: 'savingDeposit', linkedAccountId: 'cash', transferPeerId: 'a' });
    await edit('b', 6_000);
    expect(await amounts('a', 'b')).toEqual([-6_000, 6_000]);
    await repo.upsert('transaction', SPACE, 'b', { amountCents: 5_950 });
    await edit('a', -7_000);
    expect(await amounts('a', 'b')).toEqual([-7_000, 5_950]);
  });

  it('two currencies: the other side keeps its amount, and the rate of the pair is what the two amounts say', async () => {
    const entry = await pay({ linkedAccountId: 'usd-pot' }, TENTH);
    expect(await row(entry)).toMatchObject({ amountCents: 8_000, fx: { rate: '0.8' } });
    await edit(entry, 9_000, TENTH);
    expect(await amounts('pay', entry)).toEqual([-10_000, 9_000]);
    // no estimate any more: 90 dollars for 100 euros is what the person said
    expect((await row(entry)).fx ?? null).toBeNull();
    await edit('pay', -12_000, TENTH);
    expect(await amounts('pay', entry)).toEqual([-12_000, 9_000]);
  });

  it('two currencies, an estimate: it keeps its amount as well when the payment is changed, and is no estimate any more', async () => {
    const entry = await pay({ linkedAccountId: 'usd-pot' }, TENTH);
    await edit('pay', -20_000, TENTH);
    expect(await amounts('pay', entry)).toEqual([-20_000, 8_000]);
    expect((await row(entry)).fx ?? null).toBeNull();
  });

  it('a payment the bank stated keeps its amount: the entry munni keeps for it says so instead of changing', async () => {
    await repo.upsert('transaction', 'feed', 'imported', { accountId: 'bank', date: DAY, amountCents: -10_000, currency: 'EUR', merchant: 'To the pot', importRef: 'r1', needsReview: 1 });
    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'imported'), { txId: 'imported', catId: 'savingDeposit', needsReview: 0 });
    const seen = (await visibleTransactions(store, SPACE)).find((tx) => tx.id === 'imported')!;
    await writeTxTransform(repo, seen, { linkedAccountId: 'pot' });
    const entry = mintId('imported', 'pot');
    expect(await refusal(entry, 12_000)).toBe('bankStated');
    await expect(edit(entry, 12_000)).rejects.toThrow('bankStated');
    expect(await amounts('imported', entry)).toEqual([-10_000, 10_000]);
  });

  it('an entry beside the bank’s in another currency is changed alone: the bank’s amount stays and the rate moves', async () => {
    await repo.upsert('transaction', 'feed', 'imported', { accountId: 'bank', date: DAY, amountCents: -10_000, currency: 'EUR', merchant: 'To the pot', importRef: 'r1', needsReview: 1 });
    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'imported'), { txId: 'imported', catId: 'savingDeposit', linkedAccountId: 'usd-pot', needsReview: 0 });
    await settleCounterEntry(repo, (await txAsStored(store, SPACE, 'imported'))!, { from: undefined, make: 'asked', rates: TENTH });
    const entry = mintId('imported', 'usd-pot');
    await edit(entry, 8_800);
    expect(await amounts('imported', entry)).toEqual([-10_000, 8_800]);
  });

  it('a hand-typed payment paired with the bank’s own row keeps the amount the bank stated', async () => {
    await repo.upsert('transaction', SPACE, 'hand', { accountId: 'cash', date: DAY, amountCents: -4_000, currency: 'EUR', merchant: 'Deposit', catId: 'transferOut', linkedAccountId: 'bank', transferPeerId: 'b1', needsReview: 0 });
    await repo.upsert('transaction', 'feed', 'b1', { accountId: 'bank', date: DAY, amountCents: 4_000, currency: 'EUR', merchant: 'DEPOSIT', importRef: 'r2', needsReview: 1 });
    expect(await refusal('hand', -4_500)).toBe('bankStated');
    // one that does not agree with the bank yet can be put right
    await repo.upsert('transaction', SPACE, 'hand', { amountCents: -3_900 });
    expect(await refusal('hand', -4_000)).toBeNull();
  });

  describe('one part of a split payment', () => {
    const PART = partMirrorSourceId('split', 'p1');
    const split = async (accountId = 'pot') => {
      await repo.upsert('transaction', SPACE, 'split', { accountId: 'cash', date: DAY, amountCents: -10_000, currency: 'EUR', merchant: 'Two stories', catId: 'savingDeposit', needsReview: 0 });
      const seen = (await visibleTransactions(store, SPACE)).find((tx) => tx.id === 'split')!;
      await writeTxTransform(repo, seen, { splits: [{ id: 'p1', catId: 'savingDeposit', amountCents: 6_000, linkedAccountId: accountId }, { id: 'p2', catId: 'groceries', amountCents: 4_000 }] });
      return mintId(PART, accountId);
    };

    it('changed from its entry it would no longer add up with the others: refused, nothing moves', async () => {
      const entry = await split();
      expect(await refusal(entry, 7_000)).toBe('partOfSplit');
      await expect(edit(entry, 7_000)).rejects.toThrow('partOfSplit');
      expect(await amounts('split', entry)).toEqual([-10_000, 6_000]);
    });

    it('changed on the payment, the entry follows the part, also when the whole amount is shared out again', async () => {
      const entry = await split();
      const seen = (await txAsStored(store, SPACE, 'split'))!;
      await writeTxTransform(repo, seen, { splits: seen.splits!.map((part) => ({ ...part, amountCents: 5_000 })) });
      expect(await amounts(entry)).toEqual([5_000]);
      await edit('split', -12_000);
      expect((await row('split')).splits?.map((part) => part.amountCents)).toEqual([6_000, 6_000]);
      expect(await amounts('split', entry)).toEqual([-12_000, 6_000]);
    });
  });

  it('a payment that was paid back is not lowered under that from its entry', async () => {
    const entry = await pay({ linkedAccountId: 'pot', reimbursements: [{ txId: 'x', amountCents: 8_000 }] });
    expect(await refusal(entry, 7_000)).toBe('paidBack');
    await edit(entry, 9_000);
    expect(await amounts('pay', entry)).toEqual([-9_000, 9_000]);
  });

  it('a payment in a space this person only reads is not changed from its entry', async () => {
    const entry = await pay({ linkedAccountId: 'pot' });
    const reader = new Repo(store, new HlcClock('r'), { trackOutbox: false, readOnly: () => true });
    const seen = (await txAsStored(store, SPACE, entry))!;
    expect(amountOnOtherSide(seen, 7_000, (await otherSideOf(reader, seen))!)).toEqual({ refused: 'readOnly' });
  });

  it('the spread of the payment on the other side is shared out over its new amount', async () => {
    const entry = await pay({ linkedAccountId: 'pot', cats: [{ catId: 'savingDeposit', amountCents: 7_500 }, { catId: 'reimbursed', amountCents: 2_500 }], reimbursements: [{ txId: 'x', amountCents: 2_500 }] });
    await edit(entry, 12_000);
    expect((await row('pay')).cats?.reduce((sum, cat) => sum + cat.amountCents, 0)).toBe(12_000);
  });

  it('a write that fails half-way leaves both sides as they were', async () => {
    const entry = await pay({ linkedAccountId: 'pot' });
    const failing = new Repo(store, new HlcClock('f'), { trackOutbox: false });
    await expect(
      failing.atomic(async (set) => {
        await editMovementAmount(set, SPACE, entry, 12_500, NO_RATES);
        throw new Error('the device is full');
      }),
    ).rejects.toThrow('the device is full');
    expect(await amounts('pay', entry)).toEqual([-10_000, 10_000]);
  });
});
