import { describe, expect, it } from 'vitest';
import type { AccountRow, GoalRow, TxView } from '@/db/types';
import { eventCategoryBreakdown, eventNetText, eventPerDayCents, eventSpentCents, eventSubcategoryBreakdown, eventTotals, eventTxInCategory, isEventMoney, suggestableTxs } from './events';
import { goalOverview, goalProgress, paceCentsPerPeriod, savingsTotal } from './goals';
import { NO_RATE_BOOK } from './spaceLens';

const tx = (partial: Partial<TxView>): TxView =>
  ({
    id: Math.random().toString(36).slice(2),
    spaceId: 's1',
    accountId: 'a',
    date: '2026-07-05',
    amountCents: -1000,
    currency: 'EUR',
    merchant: 'x',
    txType: 'expense',
    needsReview: 0,
    deleted: 0,
    fieldVersions: {},
    ...partial,
  }) as TxView;

const account = (partial: Partial<AccountRow>): AccountRow =>
  ({
    id: Math.random().toString(36).slice(2),
    spaceId: 's1',
    name: 'acct',
    type: 'savings',
    source: 'manual',
    currency: 'EUR',
    balanceCents: 0,
    deleted: 0,
    fieldVersions: {},
    ...partial,
  }) as AccountRow;

describe('events math', () => {
  const catalog = { byId: (id: string | undefined) => ({ id: id ?? '', parentId: id === 'restaurants' ? 'food' : undefined }) };

  it('spent sums expenses (refunds reduce) and ignores other events and money received', () => {
    const txs = [
      tx({ eventId: 'e1', amountCents: -4000 }),
      tx({ eventId: 'e1', amountCents: 500 }),
      tx({ eventId: 'e2', amountCents: -9999 }),
      tx({ eventId: 'e1', amountCents: 2000, txType: 'income' }),
    ];
    expect(eventSpentCents(txs, 'e1')).toBe(3500);
  });

  it('#448 (user): money received counts — the net is what the event cost, negative while it is in surplus', () => {
    const txs = [
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: -4000 }),
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: 500 }),
      tx({ eventId: 'e1', amountCents: 20_000, txType: 'income' }),
      tx({ eventId: 'e1', amountCents: -1500, txType: 'transfer' }), // own money moving: never the event's
      tx({ eventId: 'e1', amountCents: -1000, txType: 'funding' }), // a credit kind paid OUT is money gone
    ];
    expect(eventTotals(txs, 'e1')).toEqual({ spentCents: 4500, receivedCents: 20_000, netCents: -15_500 });
    expect(eventSpentCents(txs, 'e1')).toBe(4500);
    expect(eventCategoryBreakdown(txs, 'e1', catalog)).toEqual([{ catId: 'food', totalCents: 3500 }]);
    expect(eventTotals(txs, 'e2')).toEqual({ spentCents: 0, receivedCents: 0, netCents: 0 });
  });

  it('#493 (user ss): a paid-back expense and the credit that paid it cost the event nothing — no Reimbursement line, nothing received', () => {
    const txs = [
      tx({ eventId: 'e1', catId: 'transport', amountCents: -976 }),
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: -670 }),
      // the hotel, expected back in full and settled by the credit below
      tx({ eventId: 'e1', catId: 'expenseReimburse', amountCents: -10_100, cats: [{ catId: 'reimbursed', amountCents: 10_100 }], reimbursements: [{ txId: 'cr', amountCents: 10_100 }] }),
      tx({ id: 'cr', eventId: 'e1', catId: 'reimbursed', txType: 'income', amountCents: 10_100, cats: [{ catId: 'reimbursed', amountCents: 10_100 }] }),
      // half of a taxi paid back: only the open half is the event's cost
      tx({ eventId: 'e1', catId: 'transport', amountCents: -2000, cats: [{ catId: 'transport', amountCents: 1000 }, { catId: 'reimbursed', amountCents: 1000 }] }),
    ];
    expect(eventTotals(txs, 'e1')).toEqual({ spentCents: 2646, receivedCents: 0, netCents: 2646 });
    expect(eventCategoryBreakdown(txs, 'e1', catalog)).toEqual([
      { catId: 'transport', totalCents: 1976 },
      { catId: 'food', totalCents: 670 },
    ]);
  });

  it('a payment in another currency counts for what it is worth in the space, in the totals and in both breakdowns', () => {
    // one pound is 1.20 here; a row with the space's own currency or none is taken as recorded
    const inSpace = (cents: number, currency: string | undefined): number => (currency === 'GBP' ? Math.round(cents * 1.2) : cents);
    const txs = [
      tx({ eventId: 'e1', amountCents: -20_000, catId: 'hotel' }),
      tx({ eventId: 'e1', amountCents: -15_000, currency: 'GBP', catId: 'restaurants' }),
      tx({ eventId: 'e1', amountCents: 5_000, currency: 'GBP', txType: 'income' }),
      tx({ eventId: 'e1', amountCents: -1_000, currency: 'GBP', txType: 'funding' }),
    ];

    expect(eventTotals(txs, 'e1', inSpace)).toEqual({ spentCents: 39_200, receivedCents: 6_000, netCents: 33_200 });
    expect(eventCategoryBreakdown(txs, 'e1', catalog, inSpace)).toEqual([
      { catId: 'hotel', totalCents: 20_000 },
      { catId: 'food', totalCents: 18_000 },
    ]);
    expect(eventSubcategoryBreakdown(txs, 'e1', catalog, 'food', inSpace)).toEqual([{ catId: 'restaurants', totalCents: 18_000 }]);
    // without a rate the figures are what was recorded, as before
    expect(eventTotals(txs, 'e1')).toEqual({ spentCents: 36_000, receivedCents: 5_000, netCents: 31_000 });
  });

  it('the parts of a payment in another currency are each converted, zero and very large amounts included', () => {
    const inSpace = (cents: number, currency: string | undefined): number => (currency === 'USD' ? Math.round(cents * 0.5) : cents);
    const split = tx({
      eventId: 'e1',
      amountCents: -9_999_999_999_98,
      currency: 'USD',
      splits: [
        { id: 'p1', amountCents: 9_999_999_999_98, catId: 'hotel' },
        { id: 'p2', amountCents: 0, catId: 'restaurants' },
      ],
    });
    expect(eventTotals([split], 'e1', inSpace).spentCents).toBe(4_999_999_999_99);
    expect(eventCategoryBreakdown([split], 'e1', catalog, inSpace)[0]).toEqual({ catId: 'hotel', totalCents: 4_999_999_999_99 });
  });

  it('a category picked from the breakdown finds every payment with an entry in it, not only by the payment’s own category', () => {
    const shared = tx({ eventId: 'e1', catId: 'homeGoods', amountCents: -10_000, cats: [{ catId: 'homeGoods', amountCents: 6_000 }, { catId: 'restaurants', amountCents: 4_000 }] });
    const parted = tx({ catId: 'transport', amountCents: -5_000, splits: [{ id: 'p1', amountCents: 5_000, catId: 'restaurants', eventId: 'e1' }] });
    const elsewhere = tx({ eventId: 'e2', catId: 'restaurants', amountCents: -700 });
    const plain = tx({ eventId: 'e1', catId: 'transport', amountCents: -900 });
    const inFood = [shared, parted, elsewhere, plain].filter((one) => eventTxInCategory(one, 'e1', catalog, 'food'));
    expect(inFood).toEqual([shared, parted]);
    expect(eventCategoryBreakdown([shared, parted, elsewhere, plain], 'e1', catalog)).toContainEqual({ catId: 'food', totalCents: 9_000 });
    expect(eventTxInCategory(shared, 'e1', catalog, 'food', 'restaurants')).toBe(true);
    expect(eventTxInCategory(shared, 'e1', catalog, 'food', 'cafes')).toBe(false);
    expect(eventTxInCategory(plain, 'e1', catalog, 'transport')).toBe(true);
  });

  it('breaks down by main category and averages per day', () => {
    const txs = [
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: -3000 }),
      tx({ eventId: 'e1', catId: 'transport', amountCents: -1000 }),
    ];
    expect(eventCategoryBreakdown(txs, 'e1', catalog)).toEqual([
      { catId: 'food', totalCents: 3000 },
      { catId: 'transport', totalCents: 1000 },
    ]);
    expect(eventPerDayCents(7000, '2026-07-01', '2026-07-07')).toBe(1000);
    expect(eventPerDayCents(7000)).toBeNull();
  });

  it('drills a main category into its sub totals (user request)', () => {
    const txs = [
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: -3000 }),
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: -500 }),
      tx({ eventId: 'e1', catId: 'transport', amountCents: -1000 }),
    ];
    expect(eventSubcategoryBreakdown(txs, 'e1', catalog, 'food')).toEqual([
      { catId: 'restaurants', totalCents: 3500 },
    ]);
    expect(eventSubcategoryBreakdown(txs, 'e1', catalog, 'transport')).toEqual([
      { catId: 'transport', totalCents: 1000 },
    ]);
  });

  it('suggests unattached expenses inside the date range', () => {
    const inside = tx({ date: '2026-07-03', amountCents: -100 });
    const attached = tx({ date: '2026-07-03', eventId: 'other' });
    const outside = tx({ date: '2026-08-01' });
    expect(suggestableTxs([inside, attached, outside], 'e1', '2026-07-01', '2026-07-07')).toEqual([inside]);
  });

  it('#447 (user): money received in the range is offered too; own-account movements never are', () => {
    const received = tx({ date: '2026-07-03', amountCents: 20_000, txType: 'income' });
    const funded = tx({ date: '2026-07-04', amountCents: 5_000, txType: 'funding' });
    const toSavings = tx({ date: '2026-07-04', amountCents: -40_000, txType: 'saving' });
    const transfer = tx({ date: '2026-07-05', amountCents: -10_000, txType: 'transfer' });
    const correction = tx({ date: '2026-07-05', amountCents: 300, txType: 'adjustment' });
    expect(suggestableTxs([received, funded, toSavings, transfer, correction], 'e1', '2026-07-01', '2026-07-07')).toEqual([received, funded]);
    expect(['expense', 'income', 'funding'].every((type) => isEventMoney(type as never))).toBe(true);
    expect(['transfer', 'saving', 'investment', 'debtPayment', 'adjustment'].some((type) => isEventMoney(type as never))).toBe(false);
  });

  it('#448: the headline is the cost, or the surplus with a plus', () => {
    const fmt = (cents: number, _currency: string, opts?: { sign?: boolean }) => `${opts?.sign && cents > 0 ? '+' : ''}${(cents / 100).toFixed(2)}`;
    expect(eventNetText(12_345, 'EUR', fmt)).toBe('123.45');
    expect(eventNetText(0, 'EUR', fmt)).toBe('0.00');
    expect(eventNetText(-20_000, 'EUR', fmt)).toBe('+200.00');
  });
});

describe('goals math', () => {
  const goal = (partial: Partial<GoalRow>): GoalRow =>
    ({ id: 'g', spaceId: 's1', name: 'g', targetCents: 100_000, allocatedCents: 0, deleted: 0, fieldVersions: {}, ...partial }) as GoalRow;

  it('saved total counts non-archived savings accounts only', () => {
    const accounts = [
      account({ balanceCents: 50_000 }),
      account({ balanceCents: 20_000, archived: 1 }),
      account({ balanceCents: 99_999, type: 'checking' }),
    ];
    expect(savingsTotal(accounts, { currency: 'EUR', book: NO_RATE_BOOK }).cents).toBe(50_000);
  });

  it('unallocated may go negative after a savings withdrawal (ruling)', () => {
    const overview = goalOverview([goal({ allocatedCents: 60_000 })], [account({ balanceCents: 40_000 })], { currency: 'EUR', book: NO_RATE_BOOK });
    expect(overview.unallocatedCents).toBe(-20_000);
  });

  it('pace divides the gap over the periods left, this one included (user 2026-10-04)', () => {
    const monthly = { periodType: 'month' as const, periodDay: 1 };
    const g = goal({ allocatedCents: 40_000, targetDate: '2027-01-15' });
    expect(paceCentsPerPeriod(g, monthly, '2026-07-09')).toBe(8572); // 60k over seven months, July's included
    expect(paceCentsPerPeriod(goal({ allocatedCents: 100_000, targetDate: '2027-01-15' }), monthly, '2026-07-09')).toBe(0);
    expect(paceCentsPerPeriod(goal({}), monthly, '2026-07-09')).toBeNull();
    expect(goalProgress(goal({ allocatedCents: 25_000 }))).toBeCloseTo(0.25);
  });
});
