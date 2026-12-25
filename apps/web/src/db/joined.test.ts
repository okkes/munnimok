// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { accountLinkId, feedSpaceId, txMetaId } from '@/domain/feedIds';
import { MunniDB } from './schema';
import { Repo } from './repo';
import { DexieBackend } from './backend';
import { asSpaceAccount, foldTargets, historyTransactions, isShownRow, visibleAccounts, visibleTransactions, writeTxTransform } from './joined';

let counter = 0;
let db: MunniDB;
let repo: Repo;

const FEED = feedSpaceId('NL69INGB0123456789');
const SPACE = 'space_a';
const OTHER_SPACE = 'space_b';

async function seedFeed() {
  await repo.upsert('account', FEED, 'acct1', {
    name: 'Bank · 6789',
    type: 'checking',
    source: 'connector',
    currency: 'EUR',
    balanceCents: 10_000,
    iban: 'NL69INGB0123456789',
  });
  await repo.upsert('transaction', FEED, 'raw1', {
    accountId: 'acct1',
    date: '2026-07-01',
    amountCents: -4210,
    currency: 'EUR',
    merchant: 'Albert Heijn',
  });
  await repo.upsert('transaction', FEED, 'raw2', {
    accountId: 'acct1',
    date: '2026-06-01',
    amountCents: 220_000,
    currency: 'EUR',
    merchant: 'Werkgever BV',
  });
  // attach to SPACE from 2026-06-15 (raw2 predates it)
  await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), {
    feedSpaceId: FEED,
    accountId: 'acct1',
    historyFrom: '2026-06-15',
  });
}

describe('feature B join layer', () => {
  beforeEach(() => {
    db = new MunniDB(`joined_test_${++counter}`);
    repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
  });

  it('a space sees feed transactions from its history-from date, with defaults', async () => {
    await seedFeed();
    const txs = await visibleTransactions(new DexieBackend(db), SPACE);
    expect(txs.map((t) => t.id)).toEqual(['raw1']);
    const [tx] = txs;
    expect(tx.spaceId).toBe(SPACE);
    expect(tx.feedSpaceId).toBe(FEED);
    expect(tx.merchant).toBe('Albert Heijn');
    expect(tx.txType).toBe('expense');
    expect(tx.needsReview).toBe(1);
  });

  it('a replaced row is hidden from every view, its space’s own rows and the full history alike, until the mark is cleared', async () => {
    await seedFeed();
    const store = new DexieBackend(db);
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { feedSpaceId: FEED, accountId: 'acct1', historyFrom: '2026-01-01' });
    await repo.upsert('transaction', SPACE, 'own1', { accountId: 'cash', date: '2026-07-02', amountCents: -500, currency: 'EUR', merchant: 'Kiosk', needsReview: 0 });
    await repo.upsert('transaction', SPACE, 'own2', { accountId: 'cash', date: '2026-07-02', amountCents: -500, currency: 'EUR', merchant: 'KIOSK', needsReview: 0 });
    await repo.upsert('transaction', FEED, 'raw1', { replacedBy: 'raw2' });
    await repo.upsert('transaction', SPACE, 'own1', { replacedBy: 'own2' });

    const ids = async () => (await visibleTransactions(store, SPACE)).map((t) => t.id).sort((a, b) => a.localeCompare(b));
    expect(await ids()).toEqual(['own2', 'raw2']);
    expect((await historyTransactions(store, SPACE)).map((t) => t.id).sort((a, b) => a.localeCompare(b))).toEqual(['own2', 'raw2']);
    expect(isShownRow({ deleted: 0, replacedBy: null })).toBe(true);

    await repo.upsert('transaction', FEED, 'raw1', { replacedBy: null });
    expect(await ids()).toEqual(['own2', 'raw1', 'raw2']);
  });

  it('a pending (reserved) feed transaction is visible but never review material', async () => {
    await seedFeed();
    await repo.upsert('transaction', FEED, 'raw-pending', {
      accountId: 'acct1',
      date: '2026-07-02',
      amountCents: -1500,
      currency: 'EUR',
      merchant: 'Tikkie',
      pending: 1,
    });
    const txs = await visibleTransactions(new DexieBackend(db), SPACE);
    const pending = txs.find((t) => t.id === 'raw-pending')!;
    expect(pending.pending).toBe(1);
    expect(pending.needsReview).toBe(0); // the booked twin replaces it later
  });

  it('transformation is per space: an edit in one space never leaks to another', async () => {
    await seedFeed();
    await repo.upsert('accountLink', OTHER_SPACE, accountLinkId(OTHER_SPACE, FEED), {
      feedSpaceId: FEED,
      accountId: 'acct1',
    });

    const [txInA] = await visibleTransactions(new DexieBackend(db), SPACE);
    await writeTxTransform(repo, txInA, { catId: 'groceries', needsReview: 0 });

    const [againInA] = await visibleTransactions(new DexieBackend(db), SPACE);
    expect(againInA.catId).toBe('groceries');
    expect(againInA.needsReview).toBe(0);

    const inB = (await visibleTransactions(new DexieBackend(db), OTHER_SPACE)).find((t) => t.id === 'raw1');
    expect(inB?.catId).toBeUndefined();
    expect(inB?.needsReview).toBe(1);
  });

  it('an edit from a row read before the review keeps the review: only the first write brings the row’s flag along', async () => {
    await seedFeed();
    const [stale] = await visibleTransactions(new DexieBackend(db), SPACE);
    expect(stale.needsReview).toBe(1);
    await writeTxTransform(repo, stale, { catId: 'groceries', needsReview: 0 });
    // the caller still holds the row as it read it, with the flag it had then
    await writeTxTransform(repo, stale, { notes: 'weekly shop' });
    const [now] = await visibleTransactions(new DexieBackend(db), SPACE);
    expect(now).toMatchObject({ notes: 'weekly shop', catId: 'groceries', needsReview: 0 });

    // a retired overlay is a first write again: the flag the caller names comes along
    await repo.remove('txMeta', SPACE, txMetaId(SPACE, 'raw1'));
    await writeTxTransform(repo, { ...stale, needsReview: 0 }, { notes: 'again' });
    expect((await visibleTransactions(new DexieBackend(db), SPACE))[0]).toMatchObject({ notes: 'again', needsReview: 0 });
  });

  it('overlay ids are deterministic — concurrent edits converge on one row', async () => {
    await seedFeed();
    const [tx] = await visibleTransactions(new DexieBackend(db), SPACE);
    await writeTxTransform(repo, tx, { catId: 'groceries' });
    await writeTxTransform(repo, tx, { notes: 'weekly shop' });
    const metas = await db.txMeta.where('spaceId').equals(SPACE).toArray();
    expect(metas).toHaveLength(1);
    expect(metas[0].id).toBe(txMetaId(SPACE, 'raw1'));
    expect(metas[0].catId).toBe('groceries');
    expect(metas[0].notes).toBe('weekly shop');
  });

  it('#305: the CONSUMER view — a link SOMEONE ELSE attached joins the feed rows, and an archived link keeps serving history', async () => {
    await seedFeed();
    // the attachment is foreign: the viewing user never wrote it, and visibleTransactions must not care who attached
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), {
      attachedBy: 'someone-else',
      attachedByName: 'Marie',
    });
    const store = new DexieBackend(db);
    const txs = await visibleTransactions(store, SPACE);
    expect(txs).toHaveLength(1);
    expect(txs[0].id).toBe('raw1');
    expect(txs[0].feedSpaceId).toBe(FEED);

    // the sharer left: the link archives but stored history keeps serving; the freeze stops new data, not old
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { archived: 1 });
    const after = await visibleTransactions(store, SPACE);
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe('raw1');
  });

  it('#211: the category spread is a space opinion — cats overlay onto feed rows and stay per space', async () => {
    await seedFeed();
    const [tx] = await visibleTransactions(new DexieBackend(db), SPACE);
    const spread = [
      { catId: 'groceries', amountCents: Math.abs(tx.amountCents) - 100 },
      { catId: 'householdSupplies', amountCents: 100 },
    ];
    await writeTxTransform(repo, tx, { catId: 'groceries', cats: spread, needsReview: 0 });

    const [again] = await visibleTransactions(new DexieBackend(db), SPACE);
    // the view enriches each entry with its derived type (#133 r4); the stored overlay stays untouched
    expect(again.cats).toEqual(spread.map((c) => ({ ...c, txType: 'expense' })));
    const metas = await db.txMeta.where('spaceId').equals(SPACE).toArray();
    expect(metas[0].cats).toEqual(spread);
    expect((await db.transactions.get('raw1'))?.cats).toBeUndefined();
  });

  it('#133 removal: the VIEW derives every type at the join — stored values are never read', async () => {
    await repo.upsert('account', SPACE, 'chk', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', SPACE, 'pot', { name: 'Holiday pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('transaction', SPACE, 'derive1', {
      accountId: 'chk', date: '2026-07-03', amountCents: -1200, currency: 'EUR',
      // the STORED type lies on purpose (sign-legal) — the view ignores it
      merchant: 'Shop', catId: 'savingDeposit', needsReview: 0,
    });
    const store = new DexieBackend(db);
    const view = async () => (await visibleTransactions(store, SPACE)).find((t) => t.id === 'derive1');

    expect((await view())?.txType).toBe('saving');
    const tx = { id: 'derive1', spaceId: SPACE, feedSpaceId: undefined, txType: 'expense', needsReview: 0, amountCents: -1200 } as never;
    await writeTxTransform(repo, tx, { linkedAccountId: 'pot' });
    expect((await view())?.txType).toBe('transfer');
    await writeTxTransform(repo, tx, { linkedAccountId: null as never, catId: 'coffee' });
    expect((await view())?.txType).toBe('expense');
    await writeTxTransform(repo, tx, {
      splits: [
        { id: 'p1', catId: 'groceries', amountCents: 700 },
        { id: 'p2', catId: 'savingDeposit', amountCents: 500 },
        { id: 'p3', catId: 'savingDeposit', amountCents: 0, linkedAccountId: 'pot' },
      ],
    });
    const parts = (await view())?.splits ?? [];
    expect(parts.map((s) => s.txType)).toEqual(['expense', 'saving', 'transfer']);

    await repo.upsert('transaction', SPACE, 'adj1', {
      accountId: 'chk', date: '2026-07-04', amountCents: -50, currency: 'EUR',
      merchant: 'Fix', catId: 'groceries', needsReview: 0, adjustment: 1,
    });
    const store2 = new DexieBackend(db);
    const adj = (await visibleTransactions(store2, SPACE)).find((t) => t.id === 'adj1');
    expect(adj?.txType).toBe('adjustment');
  });

  it('#664: money paid into a savings account under an income category is income, a person’s own income sub included', async () => {
    await repo.upsert('account', SPACE, 'pot', { name: 'Holiday pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('category', SPACE, 'c_bonus', { name: 'Bank bonus', parentId: 'income', icon: 'gift', color: '#27AE60' });
    const row = { accountId: 'pot', currency: 'EUR', merchant: 'Bank', needsReview: 0 as const };
    await repo.upsert('transaction', SPACE, 'gift', { ...row, date: '2026-10-15', amountCents: 2500, catId: 'giftReceived' });
    await repo.upsert('transaction', SPACE, 'bonus', { ...row, date: '2026-10-16', amountCents: 1000, catId: 'c_bonus' });
    await repo.upsert('transaction', SPACE, 'interest', { ...row, date: '2026-10-17', amountCents: 12, catId: 'savingInterest' });
    await repo.upsert('transaction', SPACE, 'open', { ...row, date: '2026-10-18', amountCents: 500, catId: 'uncategorized' });
    await repo.upsert('transaction', SPACE, 'out', { ...row, date: '2026-10-19', amountCents: -500, catId: 'giftReceived' });
    const typeOf = new Map((await visibleTransactions(new DexieBackend(db), SPACE)).map((t) => [t.id, t.txType]));
    expect(typeOf.get('gift')).toBe('income');
    expect(typeOf.get('bonus')).toBe('income');
    expect(typeOf.get('interest')).toBe('saving');
    expect(typeOf.get('open')).toBe('saving');
    expect(typeOf.get('out')).toBe('saving');
  });

  it('#228: spread entries derive with the ROW\'s one counterparty; the row link speaks for the whole', async () => {
    await repo.upsert('account', SPACE, 'chk', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', SPACE, 'pot', { name: 'Holiday pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0 });
    // settled shape: a linked movement row whose spread holds the real entry + a `reimbursed` entry, which passes untouched
    await repo.upsert('transaction', SPACE, 'spread1', {
      accountId: 'chk', date: '2026-07-05', amountCents: -10_000, currency: 'EUR',
      merchant: 'Mixed', catId: 'savingDeposit', needsReview: 0,
      linkedAccountId: 'pot',
      cats: [
        { catId: 'savingDeposit', amountCents: 6_000 },
        { catId: 'reimbursed', amountCents: 4_000 },
      ],
    });
    await repo.upsert('transaction', SPACE, 'spread2', {
      accountId: 'chk', date: '2026-07-06', amountCents: -5_000, currency: 'EUR',
      merchant: 'Plain', catId: 'groceries', needsReview: 0,
      cats: [
        { catId: 'groceries', amountCents: 3_000 },
        { catId: 'sweets', amountCents: 2_000 },
      ],
    });
    const store = new DexieBackend(db);
    const rows = await visibleTransactions(store, SPACE);
    const settled = rows.find((t) => t.id === 'spread1');
    expect(settled?.cats?.map((c) => c.txType)).toEqual(['transfer', undefined]);
    expect(settled?.txType).toBe('transfer');
    const plain = rows.find((t) => t.id === 'spread2');
    expect(plain?.cats?.map((c) => c.txType)).toEqual(['expense', 'expense']);
    expect(plain?.txType).toBe('expense');
  });

  it('#152: the attachment owns the type — stamp overlay and the funding blackout', async () => {
    await seedFeed();
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { type: 'savings' });
    const store = new DexieBackend(db);
    const accounts = await visibleAccounts(store, SPACE);
    expect(accounts.find((a) => a.id === 'acct1')?.type).toBe('savings');
    const txs = await visibleTransactions(store, SPACE);
    expect(txs.find((t) => t.id === 'raw1')?.txType).toBe('saving');

    // another space calls the SAME account funding — it completes the
    // picture and shows nothing
    await repo.upsert('accountLink', OTHER_SPACE, accountLinkId(OTHER_SPACE, FEED), {
      feedSpaceId: FEED, accountId: 'acct1', historyFrom: '2026-01-01', type: 'funding',
    });
    expect((await visibleAccounts(store, OTHER_SPACE)).find((a) => a.id === 'acct1')?.type).toBe('funding');
    expect(await visibleTransactions(store, OTHER_SPACE)).toEqual([]);
  });

  it('a hand-kept account shows its opening plus its own rows, whatever total is stored; one not moved yet its stored total', async () => {
    const base = { type: 'savings', source: 'manual', currency: 'EUR' } as const;
    await repo.upsert('account', SPACE, 'pot', { ...base, name: 'Pot', balanceCents: 999_999, openingCents: 10_000, openingDate: '2026-06-01' });
    await repo.upsert('account', SPACE, 'jar', { ...base, name: 'Jar', balanceCents: 4_200 });
    const row = { currency: 'EUR', merchant: 'Move' };
    await repo.upsert('transaction', SPACE, 'in1', { ...row, accountId: 'pot', date: '2026-06-01', amountCents: 2_500 });
    await repo.upsert('transaction', SPACE, 'old1', { ...row, accountId: 'pot', date: '2026-05-31', amountCents: 7_000 });
    await repo.upsert('transaction', SPACE, 'jar1', { ...row, accountId: 'jar', date: '2026-06-02', amountCents: 300 });
    const store = new DexieBackend(db);

    const accounts = await visibleAccounts(store, SPACE);
    expect(accounts.find((a) => a.id === 'pot')?.balanceCents).toBe(12_500);
    expect(accounts.find((a) => a.id === 'jar')?.balanceCents).toBe(4_200);
    expect((await asSpaceAccount(store, SPACE, await store.get('account', 'pot')))?.balanceCents).toBe(12_500);
  });

  it.each([
    ['JPY', 'EUR'],
    ['EUR', 'JPY'],
    ['KWD', 'EUR'],
  ])('a %s account adds its own currency’s rows and entries, never a row in %s', async (currency, other) => {
    await repo.upsert('account', SPACE, 'pot', { name: 'Pot', type: 'savings', source: 'manual', currency, balanceCents: 0, openingCents: 10_000 });
    await repo.upsert('account', SPACE, 'bank', { name: 'Bank', type: 'checking', source: 'connector', currency, balanceCents: 50_000 });
    const row = { merchant: 'Move', date: '2026-06-02' };
    await repo.upsert('transaction', SPACE, 'own1', { ...row, currency, accountId: 'pot', amountCents: 2_500 });
    await repo.upsert('transaction', SPACE, 'far1', { ...row, currency: other, accountId: 'pot', amountCents: 700 });
    const entry = { ...row, enteredAt: '2026-06-02T09:00:00.000Z', inBalance: 1 as const, accountId: 'bank' };
    await repo.upsert('transaction', SPACE, 'e-own', { ...entry, currency, amountCents: -400 });
    await repo.upsert('transaction', SPACE, 'e-far', { ...entry, currency: other, amountCents: -300 });

    const accounts = await visibleAccounts(new DexieBackend(db), SPACE);
    expect(accounts.find((a) => a.id === 'pot')?.balanceCents).toBe(12_500);
    expect(accounts.find((a) => a.id === 'bank')).toMatchObject({ balanceCents: 49_600, bankBalanceCents: 50_000, entriesCents: -400 });
  });

  it('#239: a space-level display name wins in its space and NOWHERE else', async () => {
    await seedFeed();
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { displayName: 'Our groceries card' });
    await repo.upsert('accountLink', OTHER_SPACE, accountLinkId(OTHER_SPACE, FEED), {
      feedSpaceId: FEED, accountId: 'acct1', historyFrom: '2026-01-01',
    });
    const store = new DexieBackend(db);
    expect((await visibleAccounts(store, SPACE)).find((a) => a.id === 'acct1')?.name).toBe('Our groceries card');
    expect((await visibleAccounts(store, OTHER_SPACE)).find((a) => a.id === 'acct1')?.name).toBe('Bank · 6789');
    expect((await store.get('account', 'acct1'))?.name).toBe('Bank · 6789');
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { displayName: null as never });
    expect((await visibleAccounts(store, SPACE)).find((a) => a.id === 'acct1')?.name).toBe('Bank · 6789');
  });

  it('#545: one account looked up by id wears the name its space gave it — detail, review card, pickers', async () => {
    await seedFeed();
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { displayName: 'PayPal' });
    const store = new DexieBackend(db);
    const raw = await store.get('account', 'acct1');
    expect((await asSpaceAccount(store, SPACE, raw))?.name).toBe('PayPal');
    expect((await asSpaceAccount(store, OTHER_SPACE, raw))?.name).toBe('Bank · 6789');
    await repo.upsert('account', SPACE, 'own1', { name: 'Cash wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
    expect((await asSpaceAccount(store, SPACE, await store.get('account', 'own1')))?.name).toBe('Cash wallet');
    expect(await asSpaceAccount(store, SPACE, undefined)).toBeUndefined();
  });

  it('#152: a funding counterparty derives the funding family; nothing mints into the pot', async () => {
    await seedFeed();
    await repo.upsert('account', SPACE, 'pot1', {
      name: 'Family pot', type: 'funding', source: 'manual', currency: 'EUR', balanceCents: 0,
    });
    const store = new DexieBackend(db);
    const tx = (await visibleTransactions(store, SPACE)).find((t) => t.id === 'raw1')!;
    await writeTxTransform(repo, tx, { linkedAccountId: 'pot1' });
    const linked = (await visibleTransactions(store, SPACE)).find((t) => t.id === 'raw1');
    expect(linked?.txType).toBe('funding');
    const potRows = (await store.bySpace('transaction', SPACE)).filter(
      (t) => t.accountId === 'pot1' && t.deleted === 0,
    );
    expect(potRows).toEqual([]);
  });

  it('#815: an account the space neither owns nor attached is marked as outside it; its own and an attached one are not', async () => {
    await seedFeed();
    const store = new DexieBackend(db);
    await repo.upsert('account', SPACE, 'own', { name: 'Own', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', OTHER_SPACE, 'far', { name: 'Far', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', 'feed-elsewhere', 'loose', { name: 'Loose', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    const read = async (id: string) => asSpaceAccount(store, SPACE, await store.get('account', id));
    expect((await read('own'))?.outside).toBeUndefined();
    expect((await read('acct1'))?.outside).toBeUndefined();
    expect((await read('far'))?.outside).toBe(true);
    expect((await read('loose'))?.outside).toBe(true);
    // in its own space the same account is simply an account
    expect((await asSpaceAccount(store, OTHER_SPACE, await store.get('account', 'far')))?.outside).toBeUndefined();
  });

  it("the space's own rows are served as-is and write in place (no overlay)", async () => {
    await repo.upsert('transaction', SPACE, 'legacy1', {
      accountId: 'oldAcct',
      date: '2026-07-02',
      amountCents: -900,
      currency: 'EUR',
      merchant: 'Bakker',
      catId: 'groceries',
      needsReview: 0,
    });
    const txs = await visibleTransactions(new DexieBackend(db), SPACE);
    const ownRow = txs.find((t) => t.id === 'legacy1')!;
    expect(ownRow.feedSpaceId).toBeUndefined();
    expect(ownRow.catId).toBe('groceries');

    await writeTxTransform(repo, ownRow, { notes: 'ok' });
    expect((await db.transactions.get('legacy1'))?.notes).toBe('ok');
    expect(await db.txMeta.count()).toBe(0);
  });

  it('a set that writes a payment’s links and parts waits for no file: a browser ends the storage transaction meanwhile', async () => {
    await repo.upsert('transaction', SPACE, 'paid', { accountId: 'own', date: '2026-07-02', amountCents: -4600, currency: 'EUR', merchant: 'Shoes', catId: 'groceries', needsReview: 0 });
    await repo.upsert('transaction', SPACE, 'back', { accountId: 'own', date: '2026-07-04', amountCents: 4600, currency: 'EUR', merchant: 'Refund', needsReview: 0 });
    const rows = await visibleTransactions(new DexieBackend(db), SPACE);
    const paid = rows.find((t) => t.id === 'paid')!;
    const back = rows.find((t) => t.id === 'back')!;
    // a file asked for inside the set takes a moment to arrive, as a chunk of the built app does on a first save
    const planner = await vi.importActual<typeof import('@/application/mirrorMint')>('@/application/mirrorMint');
    vi.doMock('@/application/mirrorMint', async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return planner;
    });
    vi.resetModules();

    await repo.atomic(async (set) => {
      await writeTxTransform(set, paid, { reimbursements: [{ txId: 'back', amountCents: 4600 }] });
      await writeTxTransform(set, back, { splits: [{ id: 'p1', catId: 'groceries', amountCents: 4000 }, { id: 'p2', catId: 'reimburse', amountCents: 600 }] });
    });

    expect((await db.transactions.get('paid'))?.reimbursements).toEqual([{ txId: 'back', amountCents: 4600 }]);
    expect((await db.transactions.get('back'))?.splits?.map((part) => part.amountCents)).toEqual([4000, 600]);
    vi.doUnmock('@/application/mirrorMint');
  });

  it('visibleAccounts includes attached feed accounts with their link info', async () => {
    await seedFeed();
    const accounts = await visibleAccounts(new DexieBackend(db), SPACE);
    const attached = accounts.find((a) => a.id === 'acct1')!;
    expect(attached.link?.feedSpaceId).toBe(FEED);
    expect(attached.balanceCents).toBe(10_000); // balance is raw — same everywhere
  });

  it('feed and overlay ids are stable across devices/reconnects', () => {
    expect(feedSpaceId('nl69 ingb 0123 4567 89')).toBe(FEED);
    expect(txMetaId(SPACE, 'raw1')).toBe(txMetaId(SPACE, 'raw1'));
    expect(txMetaId(SPACE, 'raw1')).not.toBe(txMetaId(OTHER_SPACE, 'raw1'));
  });
});

describe('a merged account reads as the account it was merged into', () => {
  const FILE_FEED = 'feed_wallet_old';
  const account = { type: 'checking' as const, currency: 'EUR', balanceCents: 0 };
  const store = () => new DexieBackend(db);
  const ids = (rows: { id: string; accountId: string }[]) => rows.map((r) => `${r.id}@${r.accountId}`).sort((a, b) => a.localeCompare(b));

  beforeEach(async () => {
    db = new MunniDB(`joined_test_${++counter}`);
    repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await seedFeed();
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { feedSpaceId: FEED, accountId: 'acct1', historyFrom: '2026-01-01' });
  });

  it('in the same feed: the folded account’s rows show under the staying one, with this space’s own work on them', async () => {
    await repo.upsert('account', FEED, 'acct-file', { ...account, name: 'Statement', source: 'camt053', mergedInto: 'acct1', mergedFrom: '2026-06-15' });
    await repo.upsert('transaction', FEED, 'file1', { accountId: 'acct-file', date: '2026-03-02', amountCents: -800, currency: 'EUR', merchant: 'Old bakery' });
    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'file1'), { txId: 'file1', needsReview: 0, catId: 'groceries' });

    expect(ids(await visibleTransactions(store(), SPACE))).toEqual(['file1@acct1', 'raw1@acct1', 'raw2@acct1']);
    expect((await historyTransactions(store(), SPACE)).find((t) => t.id === 'file1')).toMatchObject({ accountId: 'acct1', catId: 'groceries' });
    expect((await visibleAccounts(store(), SPACE)).map((a) => a.id)).toEqual(['acct1']);
  });

  it('from another feed: the merged account’s own link only lets the space read it, and it is listed nowhere there', async () => {
    await repo.upsert('account', FILE_FEED, 'acct-old', { ...account, name: 'Wallet (old)', source: 'connector', mergedInto: 'acct1', mergedFrom: '2026-06-15' });
    await repo.upsert('transaction', FILE_FEED, 'old1', { accountId: 'acct-old', date: '2026-02-01', amountCents: -900, currency: 'EUR', merchant: 'Shop' });
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FILE_FEED), { feedSpaceId: FILE_FEED, accountId: 'acct-old', historyFrom: '2026-01-01' });
    // a space that shows only the merged account keeps it as itself
    await repo.upsert('accountLink', OTHER_SPACE, accountLinkId(OTHER_SPACE, FILE_FEED), { feedSpaceId: FILE_FEED, accountId: 'acct-old', historyFrom: '2026-01-01' });

    expect(ids(await visibleTransactions(store(), SPACE))).toEqual(['old1@acct1', 'raw1@acct1', 'raw2@acct1']);
    expect((await visibleAccounts(store(), SPACE)).map((a) => a.id)).toEqual(['acct1']);
    expect(ids(await visibleTransactions(store(), OTHER_SPACE))).toEqual(['old1@acct-old']);
    expect((await visibleAccounts(store(), OTHER_SPACE)).map((a) => a.id)).toEqual(['acct-old']);
  });

  it('a chain of merges reads as the furthest account the space shows; a loop folds nothing', () => {
    const row = (id: string, mergedInto?: string) => ({ id, deleted: 0 as const, mergedInto });
    expect(foldTargets([row('a', 'b'), row('b', 'c'), row('c')], new Set(['b', 'c']))).toEqual(new Map([['a', 'c'], ['b', 'c']]));
    expect(foldTargets([row('a', 'b'), row('b', 'c'), row('c')], new Set(['b']))).toEqual(new Map([['a', 'b']]));
    expect(foldTargets([row('a', 'b'), row('b', 'a')], new Set(['a', 'b']))).toEqual(new Map());
  });
});
