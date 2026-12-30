// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { visibleTransactions } from '@/db/joined';
import type { LineCat, ReceiptItem } from '@/db/types';
import { receiptLinkId } from '@/domain/feedIds';
import { lineMark } from '@/domain/receiptLineCats';
import { RATES_META_KEY } from '@/lib/rates';
import { rememberCorrections } from './linePreferenceRows';
import { fileByReceipt } from './receiptFiling';

const SPACE = 'space_filing';
let counter = 0;
let db: MunniDB;
let store: DexieBackend;
let repo: Repo;

const known = () => true;
/** lines with the reader's key on some of them, as a reading keeps them */
const answered = (items: ReceiptItem[], keys: Record<number, string>): { items: ReceiptItem[]; lineCats: Record<string, LineCat> } => ({
  items,
  lineCats: Object.fromEntries(Object.entries(keys).map(([line, k]) => [line, { of: lineMark(items[Number(line)]), s: 'cat', k, v: 'c1' }])),
});
const LINES = answered(
  [
    { name: 'Halfvolle melk', totalCents: 1000 },
    { name: 'Chocolade', totalCents: 800 },
    { name: 'Brood', totalCents: 760 },
    { name: 'Bonus', totalCents: -250, kind: 'discount' },
  ],
  { 1: 'sweets' },
);

const payment = (id: string, amountCents: number, more: Record<string, unknown> = {}) =>
  repo.upsert('transaction', SPACE, id, {
    accountId: 'wallet', date: '2026-11-12', amountCents, currency: 'EUR', merchant: 'Albert Heijn', needsReview: 0, catId: 'groceries', txType: 'expense', ...more,
  } as never);
/** a photo taken on the payment: the space's own receipt, and the link that ties it to the payment */
const receipt = async (id: string, txId: string, totalCents: number, facts: Record<string, unknown> = {}, state: Record<string, unknown> = {}) => {
  await repo.upsert('receipt', SPACE, id, { source: 'photo', date: '2026-11-12', totalCents, merchant: 'Albert Heijn', ...LINES, ...facts } as never);
  await repo.upsert('receiptLink', SPACE, receiptLinkId(SPACE, id), { receiptId: id, feedSpaceId: SPACE, txId, auto: 0, ...state });
};
const linkOf = (id: string) => store.get('receiptLink', receiptLinkId(SPACE, id));
const viewed = async (id: string) => (await visibleTransactions(store, SPACE)).find((tx) => tx.id === id)!;

describe('a payment filed by its receipt', () => {
  beforeEach(async () => {
    db = new MunniDB(`munni_receipt_filing_${++counter}`);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('filing'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 } as never);
    await repo.upsert('account', SPACE, 'wallet', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
  });
  afterEach(() => db.close());

  it('the same amount: the line the reader named takes its paid share, the rest stays where the payment was — and the picks are kept with the receipt', async () => {
    await payment('t1', -2310, { needsReview: 1 });
    await receipt('r1', 't1', 2310);
    expect(await fileByReceipt(store, repo, SPACE, 't1', known)).toBe(true);

    const tx = await viewed('t1');
    expect(tx.cats?.map(({ catId, amountCents }) => ({ catId, amountCents }))).toEqual([
      { catId: 'sweets', amountCents: 722 },
      { catId: 'groceries', amountCents: 1588 },
    ]);
    expect(tx.catId).toBe('groceries');
    expect(tx.needsReview).toBe(1);
    expect((await linkOf('r1'))?.picks).toEqual({ t1: [{ line: 1, catId: 'sweets', amountCents: 722 }] });
    expect(await fileByReceipt(store, repo, SPACE, 't1', known)).toBe(false);
  });

  it('a new receipt is filed by its own reading, whatever the space filed the same product under before — and a payment still to review stays to review', async () => {
    await payment('old', -800, { cats: undefined });
    await receipt('r0', 'old', 800, { date: '2026-11-01', items: [{ name: 'Chocolade', totalCents: 800 }], lineCats: {} }, { picks: { old: [{ line: 0, catId: 'coffee', amountCents: 800 }] } });
    await payment('t2', -2310, { needsReview: 1 });
    await receipt('r2', 't2', 2310);
    expect(await fileByReceipt(store, repo, SPACE, 't2', known)).toBe(true);
    const tx = await viewed('t2');
    expect(tx.cats?.find((entry) => entry.catId === 'sweets')?.amountCents).toBe(722);
    expect(tx.cats?.some((entry) => entry.catId === 'coffee')).toBe(false);
    expect(tx.needsReview).toBe(1);
  });

  it('what the space’s people corrected such a line to files the next one; a payment that was verified, and another space, keep what they have', async () => {
    const elsewhere = 'other-space';
    await rememberCorrections(repo, SPACE, [{ shop: 'Albert Heijn', item: 'Chocolade', catId: 'coffee' }]);
    await payment('done', -2310);
    await receipt('r-done', 'done', 2310);
    await payment('next', -2310, { needsReview: 1 });
    await receipt('r-next', 'next', 2310);

    expect(await fileByReceipt(store, repo, SPACE, 'done', known)).toBe(false);
    expect((await viewed('done')).catId).toBe('groceries');
    expect(await fileByReceipt(store, repo, SPACE, 'next', known)).toBe(true);
    expect((await viewed('next')).cats?.find((entry) => entry.catId === 'coffee')?.amountCents).toBe(722);
    // the reader's answer is as it was given
    expect((await store.get('receipt', 'r-next'))?.lineCats).toEqual(LINES.lineCats);

    await repo.upsert('space', elsewhere, elsewhere, { name: 'Other', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 } as never);
    await repo.upsert('account', elsewhere, 'wallet-2', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('transaction', elsewhere, 'there', { accountId: 'wallet-2', date: '2026-11-12', amountCents: -2310, currency: 'EUR', merchant: 'Albert Heijn', needsReview: 1, catId: 'groceries', txType: 'expense' } as never);
    await repo.upsert('receipt', elsewhere, 'r-there', { source: 'photo', date: '2026-11-12', totalCents: 2310, merchant: 'Albert Heijn', ...LINES } as never);
    await repo.upsert('receiptLink', elsewhere, receiptLinkId(elsewhere, 'r-there'), { receiptId: 'r-there', feedSpaceId: elsewhere, txId: 'there', auto: 0 });
    expect(await fileByReceipt(store, repo, elsewhere, 'there', known)).toBe(true);
    expect((await visibleTransactions(store, elsewhere)).find((tx) => tx.id === 'there')?.cats?.some((entry) => entry.catId === 'sweets')).toBe(true);
  });

  it('every line under one category is a plain category, no spread', async () => {
    await payment('t3', -500, { catId: 'groceries', needsReview: 1 });
    await receipt('r3', 't3', 500, answered([{ name: 'Reep', totalCents: 500 }], { 0: 'sweets' }));
    expect(await fileByReceipt(store, repo, SPACE, 't3', known)).toBe(true);
    const tx = await viewed('t3');
    expect(tx.catId).toBe('sweets');
    expect(tx.cats ?? []).toEqual([]);
  });

  it('#648: a payment the person verified and categorised keeps its category — the receipt only offers its own', async () => {
    await payment('t6', -2310);
    await receipt('r6', 't6', 2310);
    expect(await fileByReceipt(store, repo, SPACE, 't6', known)).toBe(false);
    const tx = await viewed('t6');
    expect(tx.catId).toBe('groceries');
    expect(tx.cats ?? []).toEqual([]);
    expect((await linkOf('r6'))?.picks).toBeUndefined();

    // verified but never categorised: there is nothing of the person's to override
    await payment('t7', -500, { catId: undefined });
    await receipt('r7', 't7', 500, answered([{ name: 'Reep', totalCents: 500 }], { 0: 'sweets' }));
    expect(await fileByReceipt(store, repo, SPACE, 't7', known)).toBe(true);
    expect((await viewed('t7')).catId).toBe('sweets');
  });

  it('#712: a receipt in pounds files its euro payment through the day’s rate, its lines carried over to the cent; without a rate nothing is filed', async () => {
    // £23.10 of lines (£25.60 printed, £2.50 off); a pound is 1.25 euro that day, the card was charged €29.40
    await payment('t8', -2940, { needsReview: 1 });
    await receipt('r8', 't8', 2310, { currency: 'GBP' });
    expect(await fileByReceipt(store, repo, SPACE, 't8', known)).toBe(false);

    await store.metaPut(RATES_META_KEY, { days: { '2026-11-12': { date: '2026-11-12', rates: { EUR: 1, GBP: 0.8 } } } });
    expect(await fileByReceipt(store, repo, SPACE, 't8', known)).toBe(true);
    const tx = await viewed('t8');
    expect(tx.cats?.map(({ catId, amountCents }) => ({ catId, amountCents }))).toEqual([
      { catId: 'sweets', amountCents: 919 },
      { catId: 'groceries', amountCents: 2021 },
    ]);
    expect((await linkOf('r8'))?.picks).toEqual({ t8: [{ line: 1, catId: 'sweets', amountCents: 919 }] });

    // the bare number of a receipt in pounds says nothing about a euro payment
    await payment('t9', -2310, { needsReview: 1 });
    await receipt('r9', 't9', 2310, { currency: 'GBP' });
    expect(await fileByReceipt(store, repo, SPACE, 't9', known)).toBe(false);
  });

  it('#806: two receipts that together state the payment’s amount file it by the lines of both, each keeping its own picks', async () => {
    await payment('t10', -3310, { needsReview: 1 });
    await receipt('r10', 't10', 2310);
    await receipt('r11', 't10', 1000, { date: '2026-11-13', ...answered([{ name: 'Made-up tea', totalCents: 1000 }], { 0: 'coffee' }) });
    expect(await fileByReceipt(store, repo, SPACE, 't10', known)).toBe(true);
    const tx = await viewed('t10');
    expect(tx.cats?.map(({ catId, amountCents }) => ({ catId, amountCents }))).toEqual([
      { catId: 'sweets', amountCents: 722 },
      { catId: 'coffee', amountCents: 1000 },
      { catId: 'groceries', amountCents: 1588 },
    ]);
    expect((await linkOf('r10'))?.picks).toEqual({ t10: [{ line: 1, catId: 'sweets', amountCents: 722 }] });
    expect((await linkOf('r11'))?.picks).toEqual({ t10: [{ line: 0, catId: 'coffee', amountCents: 1000 }] });

    // together a cent short of the payment: the person files it
    await payment('t11', -3311, { needsReview: 1 });
    await receipt('r12', 't11', 2310);
    await receipt('r13', 't11', 1000, { date: '2026-11-13', ...answered([{ name: 'Made-up tea', totalCents: 1000 }], { 0: 'coffee' }) });
    expect(await fileByReceipt(store, repo, SPACE, 't11', known)).toBe(false);
  });

  it('a different amount, no receipt, or a category that is gone: nothing is filed', async () => {
    await payment('t4', -2500, { needsReview: 1 });
    await receipt('r4', 't4', 2310);
    expect(await fileByReceipt(store, repo, SPACE, 't4', known)).toBe(false);
    expect((await viewed('t4')).cats ?? []).toEqual([]);

    await payment('t5', -2310, { needsReview: 1 });
    expect(await fileByReceipt(store, repo, SPACE, 't5', known)).toBe(false);
    expect(await fileByReceipt(store, repo, SPACE, 'nobody', known)).toBe(false);

    await receipt('r5', 't5', 2310);
    expect(await fileByReceipt(store, repo, SPACE, 't5', () => false)).toBe(false);
    expect((await linkOf('r5'))?.picks).toBeUndefined();
  });
});
