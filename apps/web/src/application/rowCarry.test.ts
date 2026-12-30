// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import type { TxTransformFields } from '@/db/joined';
import { accountLinkId, mintId, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import { linkedTxIds } from '@/domain/receiptLink';
import { carry, uncarry } from './rowCarry';
import type { CarryOptions } from './rowCarry';
import { shownBalanceIn } from '@/test/balances';

const SPACE = 'space_row_carry';
const FEED = 'feed_row_carry';
const ACCOUNT = 'acct_row_carry';
let counter = 0;
let db: MunniDB;
let store: DexieBackend;
let repo: Repo;

const feedRow = (id: string, date: string, amountCents: number, merchant: string) =>
  repo.upsert('transaction', FEED, id, { accountId: ACCOUNT, date, amountCents, currency: 'EUR', merchant, needsReview: 1 });

const ownRow = (id: string, fields: Record<string, unknown>) =>
  repo.upsert('transaction', SPACE, id, { accountId: 'wallet', date: '2026-06-10', currency: 'EUR', needsReview: 0, ...fields } as never);

const opinion = (txId: string, fields: TxTransformFields, needsReview: 0 | 1 = 1) =>
  writeTxTransform(repo, { id: txId, spaceId: SPACE, feedSpaceId: FEED, needsReview }, fields);

const rowOf = async (id: string) => (await store.get('transaction', id))!;
const metaOf = (txId: string) => store.get('txMeta', txMetaId(SPACE, txId));
const balance = async () => (await shownBalanceIn(store, 'wallet'));
const partLeg = (txId: string, partId: string, accountId: string) => mintId(partMirrorSourceId(txId, partId), accountId);

const carryBetween = async (fromId: string, toId: string, options?: CarryOptions) =>
  carry(store, repo, SPACE, { from: await rowOf(fromId), to: await rowOf(toId) }, await visibleTransactions(store, SPACE), options);

// what the space shows and what points where, without the stamps a write leaves
async function picture() {
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) => (['txType', 'hlc', 'fieldVersions'].includes(key) || v === null ? undefined : v)));
  const view = (await visibleTransactions(store, SPACE)).sort((a, b) => a.id.localeCompare(b.id));
  const receipts = (await store.bySpace('receiptLink', SPACE)).map((link) => ({ id: link.id, on: linkedTxIds(link), proposedTxId: link.proposedTxId }));
  return plain({ view, receipts, wallet: await balance() });
}

describe('one carry moves a person’s work onto the row that takes its place, and puts it back', () => {
  beforeEach(async () => {
    db = new MunniDB(`munni_row_carry_${++counter}`);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('row-carry'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 } as never);
    await repo.upsert('account', FEED, ACCOUNT, { name: 'Bank · 0001', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { feedSpaceId: FEED, accountId: ACCOUNT });
    await repo.upsert('account', SPACE, 'wallet', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('event', SPACE, 'ev', { name: 'Study trip' });
    await feedRow('old', '2026-06-10', -5000, 'Bakery');
    await feedRow('new', '2026-06-11', -5000, 'BAKERY');
  });
  afterEach(() => db.close());

  const fullStory: TxTransformFields = {
    catId: 'groceries',
    cats: [{ catId: 'groceries', amountCents: 3000 }, { catId: 'restaurants', amountCents: 2000 }],
    notes: 'Birthday',
    titleOverride: 'Cake',
    eventId: 'ev',
    splitRef: { splitId: 'split-1', name: 'Weekend' },
    recurringId: 'rec-1',
    autoFill: 'cat:fingerprint',
    reimbursements: [{ txId: 'refund', amountCents: 1000 }],
    linkedAccountId: 'wallet',
  };

  it('every field of the story moves, the counterparty with its leg, and the old row lets it go', async () => {
    await opinion('old', fullStory, 0);
    expect(await balance()).toBe(5000);

    await carryBetween('old', 'new');
    expect(await metaOf('new')).toMatchObject({ ...fullStory, transferPeerId: mintId('new', 'wallet'), needsReview: 1 });
    expect(await store.get('transaction', mintId('new', 'wallet'))).toMatchObject({ accountId: 'wallet', amountCents: 5000, deleted: 0 });
    expect((await store.get('transaction', mintId('old', 'wallet')))?.deleted).toBe(1);
    expect((await metaOf('old'))?.deleted).toBe(1);
    expect(await balance()).toBe(5000);
  });

  it('a split’s parts move with their counter legs, resized to the other amount', async () => {
    await feedRow('smaller', '2026-06-11', -4500, 'BAKERY');
    await opinion('old', { splits: [{ id: 'p1', catId: 'groceries', amountCents: 3000 }, { id: 'p2', catId: 'cashWithdraw', amountCents: 2000, linkedAccountId: 'wallet' }] });
    await carryBetween('old', 'smaller');
    expect((await metaOf('smaller'))?.splits).toEqual([
      { id: 'p1', catId: 'groceries', amountCents: 2700 },
      { id: 'p2', catId: 'cashWithdraw', amountCents: 1800, linkedAccountId: 'wallet', transferPeerId: partLeg('smaller', 'p2', 'wallet') },
    ]);
    expect(await store.get('transaction', partLeg('smaller', 'p2', 'wallet'))).toMatchObject({ amountCents: 1800, deleted: 0 });
    expect((await store.get('transaction', partLeg('old', 'p2', 'wallet')))?.deleted).toBe(1);
    expect(await balance()).toBe(1800);
  });

  it('a link paid back in another currency moves onto a smaller row with both sides cut in proportion', async () => {
    await feedRow('smaller', '2026-06-11', -2500, 'BAKERY');
    const fx = { derived: 'creditCents' as const, rate: '1.1', on: '2026-06-12', source: 'ECB' as const };
    await opinion('old', { reimbursements: [{ txId: 'refund', amountCents: 5000, creditCents: 5500, creditCurrency: 'USD', fx }] });
    await carryBetween('old', 'smaller');
    expect((await metaOf('smaller'))?.reimbursements).toEqual([{ txId: 'refund', amountCents: 2500, creditCents: 2750, creditCurrency: 'USD', fx }]);
  });

  it('the review flag stays the new row’s own unless the feature says otherwise', async () => {
    await opinion('old', { catId: 'groceries' }, 0);
    await opinion('new', { catId: 'coffee' }, 0);
    await carryBetween('old', 'new');
    expect(await metaOf('new')).toMatchObject({ catId: 'groceries', needsReview: 0 });
    await feedRow('third', '2026-06-12', -5000, 'BAKERY');
    await carryBetween('new', 'third', { needsReview: 1 });
    expect(await metaOf('third')).toMatchObject({ catId: 'groceries', needsReview: 1 });
  });

  async function references() {
    await ownRow('leg', { amountCents: 5000, merchant: 'Bakery', transferPeerId: 'old' });
    await ownRow('refunder', { amountCents: 800, merchant: 'Tikkie', reimbursements: [{ txId: 'old', amountCents: 800 }] });
    await ownRow('entry', { accountId: ACCOUNT, amountCents: -5000, merchant: 'Cake', enteredAt: '2026-06-10T09:00:00.000Z', bankTxId: 'old' });
    await repo.upsert('receiptLink', SPACE, 'attached', { receiptId: 'r1', feedSpaceId: SPACE, txId: 'old' });
    await repo.upsert('receiptLink', SPACE, 'shared', { receiptId: 'r2', feedSpaceId: SPACE, txId: 'leg', 'on/old': 1 });
    await repo.upsert('receiptLink', SPACE, 'asked', { receiptId: 'r3', feedSpaceId: 'feed-shop', proposedTxId: 'old', auto: 0 });
  }

  it('what pointed at the old row points at the new one: the other leg, a refund, receipts, an entry', async () => {
    await opinion('old', { catId: 'groceries', transferPeerId: 'leg' });
    await references();
    const { moved } = await carryBetween('old', 'new');

    expect((await metaOf('new'))?.transferPeerId).toBe('leg');
    expect((await rowOf('leg')).transferPeerId).toBe('new');
    expect((await rowOf('refunder')).reimbursements).toEqual([{ txId: 'new', amountCents: 800 }]);
    expect((await rowOf('entry')).bankTxId).toBe('new');
    expect((await store.get('receiptLink', 'attached'))?.txId).toBe('new');
    expect(linkedTxIds((await store.get('receiptLink', 'shared'))!)).toEqual(['leg', 'new']);
    expect((await store.get('receiptLink', 'asked'))?.proposedTxId).toBe('new');
    expect(moved).toEqual({
      rows: [{ id: 'leg', peer: true, refunds: false }, { id: 'refunder', peer: false, refunds: true }],
      receiptLinks: [
        { id: 'attached', first: true, also: false, asked: false },
        { id: 'shared', first: false, also: true, asked: false },
        { id: 'asked', first: false, also: false, asked: true },
      ].sort((a, b) => a.id.localeCompare(b.id)),
      entries: ['entry'],
    });
  });

  it('a receipt that was on both rows is on the new one once, and on both again when the pair is taken apart', async () => {
    await repo.upsert('receiptLink', SPACE, 'both-first', { receiptId: 'r4', feedSpaceId: SPACE, txId: 'old', 'on/new': 1 });
    await repo.upsert('receiptLink', SPACE, 'both-also', { receiptId: 'r5', feedSpaceId: SPACE, txId: 'new', 'on/old': 1 });
    const on = async (id: string) => linkedTxIds((await store.get('receiptLink', id))!);
    const record = await carryBetween('old', 'new');
    expect([await on('both-first'), await on('both-also')]).toEqual([['new'], ['new']]);
    await uncarry(store, repo, record);
    expect([await on('both-first'), await on('both-also')]).toEqual([['old', 'new'], ['new', 'old']]);
  });

  it('carry then uncarry is the identity: every field, the legs, the review flags and the references', async () => {
    await opinion('old', fullStory, 0);
    await opinion('new', { catId: 'coffee', notes: 'was here first' }, 0);
    await references();
    const start = await picture();

    const record = await carryBetween('old', 'new');
    expect(await picture()).not.toEqual(start);
    await uncarry(store, repo, record);
    expect(await picture()).toEqual(start);
    expect(await store.get('transaction', mintId('old', 'wallet'))).toMatchObject({ deleted: 0, amountCents: 5000 });
    expect((await store.get('transaction', mintId('new', 'wallet')))?.deleted).toBe(1);
  });

  it('a real other leg and a split of another amount come back exactly as they were', async () => {
    await ownRow('leg', { amountCents: 5000, merchant: 'Bakery', transferPeerId: 'old' });
    await opinion('old', { catId: 'groceries', transferPeerId: 'leg' });
    await feedRow('smaller', '2026-06-11', -4500, 'BAKERY');
    await feedRow('split', '2026-06-12', -3333, 'MARKET');
    await feedRow('split-booked', '2026-06-13', -3000, 'MARKET');
    await opinion('split', { splits: [{ id: 'p1', catId: 'groceries', amountCents: 2222 }, { id: 'p2', catId: 'cashWithdraw', amountCents: 1111, linkedAccountId: 'wallet' }] });
    const start = await picture();

    const peered = await carryBetween('old', 'smaller');
    const resized = await carryBetween('split', 'split-booked');
    await uncarry(store, repo, resized);
    await uncarry(store, repo, peered);
    expect(await picture()).toEqual(start);
  });

  it('the space’s own row keeps its story but drops its counterparty while carried, and has it back after', async () => {
    await ownRow('typed', { accountId: ACCOUNT, amountCents: -5000, merchant: 'Cash out', enteredAt: '2026-06-10T09:00:00.000Z' });
    await writeTxTransform(repo, { id: 'typed', spaceId: SPACE, feedSpaceId: undefined, needsReview: 0 }, { catId: 'cashWithdraw', linkedAccountId: 'wallet' });
    const start = await picture();

    const record = await carryBetween('typed', 'new', { needsReview: 1 });
    expect(await rowOf('typed')).toMatchObject({ catId: 'cashWithdraw', linkedAccountId: null });
    expect(await metaOf('new')).toMatchObject({ catId: 'cashWithdraw', linkedAccountId: 'wallet', needsReview: 1 });
    expect((await store.get('transaction', mintId('typed', 'wallet')))?.deleted).toBe(1);
    expect(await balance()).toBe(5000);

    await uncarry(store, repo, record);
    expect(await picture()).toEqual(start);
  });

  it('work done on the new row after the carry follows the old row back; the new row is as it was', async () => {
    await opinion('old', { catId: 'groceries', notes: 'Birthday' });
    const record = await carryBetween('old', 'new');
    await opinion('new', { catId: 'restaurants', notes: 'Birthday dinner' });

    await uncarry(store, repo, record);
    expect(await metaOf('old')).toMatchObject({ catId: 'restaurants', notes: 'Birthday dinner', deleted: 0 });
    const back = await metaOf('new');
    expect(back?.catId ?? null).toBeNull();
    expect(back?.notes ?? null).toBeNull();
  });

  it('a record that knows only what the new row held puts that back and hands the story over as it stands', async () => {
    await opinion('new', { catId: 'coffee' }, 0);
    await ownRow('typed', { accountId: ACCOUNT, amountCents: -5000, merchant: 'Cake', enteredAt: '2026-06-10T09:00:00.000Z', catId: 'groceries' });
    await carryBetween('typed', 'new', { needsReview: 0 });
    await uncarry(store, repo, { spaceId: SPACE, fromId: 'typed', toId: 'new', before: { catId: 'coffee', needsReview: 0 }, wrote: ['catId', 'notes', 'needsReview'] });
    expect(await metaOf('new')).toMatchObject({ catId: 'coffee', notes: null, needsReview: 0 });
    expect((await rowOf('typed')).catId).toBe('groceries');
  });

  it.each([
    ['the counterparty’s', { linkedAccountId: 'wallet' }, mintId('old', 'wallet')],
    ['a part’s', { splits: [{ id: 'p1', catId: 'groceries', amountCents: 3000 }, { id: 'p2', catId: 'cashWithdraw', amountCents: 2000, linkedAccountId: 'wallet' }] }, partLeg('old', 'p2', 'wallet')],
  ] as const)('%s leg that cannot be taken off the old row stops the carry: in one set nothing of it stays, the payment counts once', async (_, story, leg) => {
    await opinion('old', story as TxTransformFields, 0);
    const start = await picture();
    const from = await rowOf('old');
    const to = await rowOf('new');
    const remove = Repo.prototype.remove;
    const failing = vi.spyOn(Repo.prototype, 'remove').mockImplementation(function (this: Repo, ...args: Parameters<typeof remove>) {
      return args[2] === leg ? Promise.reject(new Error('storage full')) : remove.apply(this, args);
    });
    try {
      await expect(repo.atomic(async (set) => carry(set.store, set, SPACE, { from, to }, await visibleTransactions(set.store, SPACE)))).rejects.toThrow('storage full');
    } finally {
      failing.mockRestore();
    }
    expect(await picture()).toEqual(start);
    expect((await store.get('transaction', leg))?.deleted).toBe(0);
  });
});
