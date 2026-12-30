// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { visibleAccounts, visibleTransactions, writeTxTransform } from '@/db/joined';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { TransactionRow } from '@/db/types';
import { accountLinkId, mintId, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import { HlcClock } from '@/sync/hlc';
import { applyAccountMerge, takePairApart } from './accountMerge';
import { settleCounterEntry } from './counterEntry';
import { linkEntries } from './entryLink';
import { NO_RATES } from './mirrorMint';
import { settleCounterEntries } from './mintUpkeep';
import { editMovementAmount } from './movementAmount';
import { removeTxRecord, txAsStored } from './txRecord';

const HOME = 'home';
const FEED = 'feed';
const BANK_DAY = '2026-06-20';

describe('a hand-kept account merged into the bank’s takes every row without a twin along', () => {
  const opened: DexieBackend[] = [];
  let store: DexieBackend;
  let repo: Repo;
  const device = () => {
    const made = new DexieBackend(new MunniDB(`merged_rows_${Math.random().toString(36).slice(2)}`));
    opened.push(made);
    return { store: made, repo: new Repo(made, new HlcClock(`d${opened.length}`), { trackOutbox: false }) };
  };
  beforeEach(async () => {
    ({ store, repo } = device());
    await seed(repo);
  });
  afterEach(async () => {
    for (const one of opened.splice(0)) await one.destroy();
  });

  const hand = { date: '2026-06-10', currency: 'EUR', needsReview: 0 as const };
  const imported = (id: string, date: string, amountCents: number, merchant: string, to = repo) =>
    to.upsert('transaction', FEED, id, { accountId: 'bank', date, amountCents, currency: 'EUR', merchant, importRef: `ref-${id}`, needsReview: 1 });
  /** a hand-kept "pot" beside the bank's record of the same account, and a wallet that pays into it */
  async function seed(to: Repo) {
    await to.upsert('space', HOME, HOME, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await to.upsert('account', HOME, 'pot', { name: 'Pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await to.upsert('account', HOME, 'cash', { name: 'Cash', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await to.upsert('account', FEED, 'bank', { name: 'Bank', type: 'savings', source: 'connector', currency: 'EUR', balanceCents: 80_000, balanceAsOf: BANK_DAY });
    await to.upsert('accountLink', HOME, accountLinkId(HOME, FEED), { feedSpaceId: FEED, accountId: 'bank', type: 'savings' });
    await imported('b1', '2026-06-01', 1_000, 'Matched', to);
    // its twin by hand, one the bank lacks, and one with its whole story
    await to.upsert('transaction', HOME, 'twin', { ...hand, date: '2026-06-01', accountId: 'pot', amountCents: 1_000, merchant: 'Matched', catId: 'savingDeposit' });
    await to.upsert('transaction', HOME, 'plain', { ...hand, accountId: 'pot', amountCents: -2_500, merchant: 'Garden centre', catId: 'groceries', notes: 'mine', eventId: 'trip' });
    await to.upsert('transaction', HOME, 'late', { ...hand, date: '2026-06-25', accountId: 'pot', amountCents: -700, merchant: 'After the bank’s day', catId: 'groceries', reimbursements: [{ txId: 'refund', amountCents: 200 }] });
    await to.upsert('transaction', HOME, 'correction', { ...hand, accountId: 'pot', amountCents: 300, merchant: 'Correction', catId: 'balanceAdjustment', adjustment: 1 });
    await to.upsert('receiptLink', HOME, 'rcpt', { receiptId: 'photo', feedSpaceId: HOME, txId: 'plain' });
    // money set aside from the wallet: munni keeps its entry on the pot, for a whole payment and for one part
    await to.upsert('transaction', HOME, 'pay', { ...hand, accountId: 'cash', amountCents: -5_000, merchant: 'Set aside', catId: 'savingDeposit' });
    const payment = (await txAsStored(to.store, HOME, 'pay'))!;
    await writeTxTransform(to, payment, { linkedAccountId: 'pot' });
    await to.upsert('transaction', HOME, 'split', { ...hand, accountId: 'cash', amountCents: -3_000, merchant: 'Two stories', catId: 'savingDeposit' });
    const split = (await txAsStored(to.store, HOME, 'split'))!;
    await writeTxTransform(to, split, { splits: [{ id: 'p1', catId: 'savingDeposit', amountCents: 2_000, linkedAccountId: 'pot' }, { id: 'p2', catId: 'groceries', amountCents: 1_000 }] });
  }
  const ENTRY = mintId('pay', 'pot');
  const PART = mintId(partMirrorSourceId('split', 'p1'), 'pot');
  const merge = (on = { store, repo }) => applyAccountMerge(on.store, on.repo, { oldAccountId: 'pot', stayAccountId: 'bank' });
  const row = async (id: string, from = store) => (await from.get('transaction', id))!;
  const bankShown = async () => (await visibleAccounts(store, HOME)).find((account) => account.id === 'bank');
  const live = async (from = store) => (await from.allRows('transaction')).filter((one) => one.deleted === 0).map((one) => one.id).sort((a, b) => a.localeCompare(b));

  it('as rows of the person’s own that wait for the bank’s, with their relationships; a matched one and a balance correction stay', async () => {
    const before = await live();
    await merge();
    expect(await live()).toEqual(before);
    for (const id of ['plain', 'late', ENTRY, PART]) expect(await row(id)).toMatchObject({ accountId: 'bank', spaceId: HOME, enteredAt: expect.any(String) });
    expect(await row('twin')).toMatchObject({ accountId: 'pot', replacedBy: 'b1' });
    expect((await row('correction')).accountId).toBe('pot');

    expect(await row('plain')).toMatchObject({ amountCents: -2_500, catId: 'groceries', notes: 'mine', eventId: 'trip', needsReview: 0 });
    expect((await row('late')).reimbursements).toEqual([{ txId: 'refund', amountCents: 200 }]);
    expect((await store.get('receiptLink', 'rcpt'))?.txId).toBe('plain');
    expect(await row('pay')).toMatchObject({ linkedAccountId: 'bank', transferPeerId: ENTRY });
    expect((await row('split')).splits?.[0]).toMatchObject({ linkedAccountId: 'bank', transferPeerId: PART });
    expect(await row(ENTRY)).toMatchObject({ transferPeerId: 'pay', linkedAccountId: 'cash', amountCents: 5_000 });
    expect((await visibleTransactions(store, HOME)).filter((tx) => tx.accountId === 'bank').map((tx) => tx.id).sort()).toEqual(['b1', 'late', 'plain', ENTRY, PART].sort());
  });

  it('the balance the bank states stays the balance: a moved row waits, it does not count', async () => {
    await merge();
    expect(await bankShown()).toMatchObject({ balanceCents: 80_000 });
    expect((await bankShown())?.entriesCents ?? 0).toBe(0);
    for (const id of ['plain', 'late', ENTRY]) expect((await row(id)).inBalance).toBe(0);
  });

  it('a payment changed afterwards still moves its entry, from either side, and its end ends it', async () => {
    await merge();
    await editMovementAmount(repo, HOME, 'pay', -6_000, NO_RATES);
    expect((await row(ENTRY)).amountCents).toBe(6_000);
    await editMovementAmount(repo, HOME, ENTRY, 6_500, NO_RATES);
    expect((await row('pay')).amountCents).toBe(-6_500);
    const split = (await txAsStored(store, HOME, 'split'))!;
    await writeTxTransform(repo, split, { splits: split.splits!.map((part) => ({ ...part, amountCents: 1_500 })) });
    expect((await row(PART)).amountCents).toBe(1_500);
    expect((await row('split')).splits?.[0].transferPeerId).toBe(PART);

    await removeTxRecord(repo, HOME, 'pay');
    expect((await row(ENTRY)).deleted).toBe(1);
  });

  it('a counterparty taken off the payment afterwards takes the entry along, and named again it gets one, not two', async () => {
    await merge();
    const pay = (await txAsStored(store, HOME, 'pay'))!;
    await writeTxTransform(repo, pay, { linkedAccountId: null as never });
    expect((await row(ENTRY)).deleted).toBe(1);
    await writeTxTransform(repo, (await txAsStored(store, HOME, 'pay'))!, { linkedAccountId: 'bank' });
    await settleCounterEntry(repo, (await txAsStored(store, HOME, 'pay'))!, { from: 'bank', make: 'asked', rates: NO_RATES });
    const onBank = (await visibleTransactions(store, HOME)).filter((tx) => tx.accountId === 'bank' && tx.transferPeerId === 'pay');
    expect(onBank).toHaveLength(1);
  });

  it('asking for the entry again finds the one that moved along', async () => {
    await merge();
    await settleCounterEntry(repo, (await txAsStored(store, HOME, 'pay'))!, { from: 'bank', make: 'asked', rates: NO_RATES });
    await repo.upsert('transaction', HOME, 'pay', { transferPeerId: null as never });
    await settleCounterEntry(repo, (await txAsStored(store, HOME, 'pay'))!, { from: 'bank', make: 'asked', rates: NO_RATES });
    expect((await row('pay')).transferPeerId).toBe(ENTRY);
    expect(await store.get('transaction', mintId('pay', 'bank'))).toBeUndefined();
  });

  it('the bank’s next rows meet the moved ones as they meet any row typed by hand', async () => {
    await merge();
    await imported('b2', '2026-06-11', -2_500, 'GARDEN CENTRE 12');
    await imported('b3', '2026-06-10', 5_000, 'Set aside');
    expect(await linkEntries(store, repo)).toBe(2);
    expect((await row('plain')).bankTxId).toBe('b2');
    expect(await store.get('txMeta', txMetaId(HOME, 'b2'))).toMatchObject({ catId: 'groceries', notes: 'mine' });
    expect((await row('pay')).transferPeerId).toBe('b3');
    expect((await store.get('receiptLink', 'rcpt'))?.txId).toBe('b2');
    expect((await bankShown())?.balanceCents).toBe(80_000);
  });

  it('made twice, or on two devices at once, it moves nothing twice and the two agree', async () => {
    const other = device();
    await seed(other.repo);
    await merge();
    await merge(other);
    const once = await store.allRows('transaction');
    await merge();
    const facts = (rows: TransactionRow[]) => rows.map(({ fieldVersions: _stamps, ...fields }) => fields).sort((a, b) => a.id.localeCompare(b.id));
    expect(facts(await store.allRows('transaction'))).toEqual(facts(once));
    expect(facts(await other.store.allRows('transaction'))).toEqual(facts(once));
  });

  it('a write that fails half-way leaves every row where it was', async () => {
    const before = await store.allRows('transaction');
    await expect(
      repo.atomic(async (set) => {
        await applyAccountMerge(set.store, set, { oldAccountId: 'pot', stayAccountId: 'bank' });
        throw new Error('the device is full');
      }),
    ).rejects.toThrow('the device is full');
    expect(await store.allRows('transaction')).toEqual(before);
  });

  it('a pair taken apart later sends its row after the others, and the two are not joined again by themselves', async () => {
    await merge();
    await takePairApart(store, repo, 'twin');
    expect(await row('twin')).toMatchObject({ accountId: 'bank', replacedBy: null, noBankTxIds: ['b1'], enteredAt: expect.any(String) });
    expect(await linkEntries(store, repo)).toBe(0);
  });

  it('a merge from before moves the rows it left behind at the next start, the same on every device', async () => {
    // as an older build left it: the account folded, the payment repointed, the rows still on the old account
    const asLeft = async (to: Repo) => {
      await to.upsert('account', HOME, 'pot', { mergedInto: 'bank' });
      await to.upsert('transaction', HOME, 'twin', { replacedBy: 'b1' });
      await to.upsert('transaction', HOME, 'pay', { linkedAccountId: 'bank' });
    };
    await asLeft(repo);
    expect(await settleCounterEntries(store, repo)).toBeGreaterThan(0);
    for (const id of ['plain', 'late', ENTRY]) expect(await row(id)).toMatchObject({ accountId: 'bank', inBalance: 0 });
    expect((await row('correction')).accountId).toBe('pot');
    await editMovementAmount(repo, HOME, 'pay', -6_000, NO_RATES);
    expect((await row(ENTRY)).amountCents).toBe(6_000);
    expect(await settleCounterEntries(store, repo)).toBe(0);
  });

  it('two hand-kept accounts merged: the rows stay, since each balance is its own rows, and an entry still follows its payment', async () => {
    await repo.upsert('account', HOME, 'other-pot', { name: 'Other pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 4_000 });
    await applyAccountMerge(store, repo, { oldAccountId: 'pot', stayAccountId: 'other-pot' });
    expect((await row(ENTRY)).accountId).toBe('pot');
    await editMovementAmount(repo, HOME, 'pay', -6_000, NO_RATES);
    expect((await row(ENTRY)).amountCents).toBe(6_000);
    expect((await visibleAccounts(store, HOME)).find((account) => account.id === 'other-pot')?.balanceCents).toBe(4_000);
  });
});
