import { describe, expect, it } from 'vitest';
import type { AccountRow, GoalRow, TxView } from '@/db/types';
import { eventBudgetIn, eventCategoryBreakdown, eventFlowsEstimated, eventNetText, eventPerDayCents, eventSpentCents, eventSubcategoryBreakdown, eventTally, eventTotals, eventTxInCategory, isEventMoney, suggestableTxs } from './events';
import { goalOverview, goalProgress, paceCentsPerPeriod, savingsTotal } from './goals';
import { NO_RATE_BOOK } from './spaceLens';
import { inSpaceAt } from './trends';
import { NO_RATES, datedBook } from '@/test/rateBooks';

/** rows of the space's own currency only */
const SAME_LENS = { currency: 'EUR', book: NO_RATE_BOOK };
const SAME = inSpaceAt(SAME_LENS);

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

describe('an event in the space currency', () => {
  const lens = { currency: 'EUR', book: datedBook({ '2026-07-01': { USD: 1.25, JPY: 160, KWD: 0.25 }, '2026-07-20': { USD: 2.5 } }) };
  const inSpace = inSpaceAt(lens);

  it('a payment in dollars counts at the rate of its own day', () => {
    const txs = [tx({ eventId: 'e1', amountCents: -1250, currency: 'USD', date: '2026-07-05' }), tx({ eventId: 'e1', amountCents: -1250, currency: 'USD', date: '2026-07-25' })];
    expect(eventTotals(txs, 'e1', inSpace).spentCents).toBe(1000 + 500);
  });

  it('yen and dinar payments convert from their own minor units', () => {
    // 1,600 yen = 10 euro; 25.000 dinar = 100 euro
    const txs = [tx({ eventId: 'e1', amountCents: -1600, currency: 'JPY' }), tx({ eventId: 'e1', amountCents: -25_000, currency: 'KWD' })];
    expect(eventTotals(txs, 'e1', inSpace).spentCents).toBe(11_000);
  });

  it('a payment with no rate is left out and named', () => {
    const txs = [tx({ eventId: 'e1', amountCents: -1000 }), tx({ id: 'chf', eventId: 'e1', amountCents: -900, currency: 'CHF' })];
    expect(eventTotals(txs, 'e1', inSpace)).toEqual({ spentCents: 1000, receivedCents: 0, netCents: 1000 });
    expect(eventTally(txs, 'e1', lens)).toMatchObject({ estimated: false, missing: ['chf'] });
  });

  it('an event all in the space currency counts as before, with no mark', () => {
    const txs = [tx({ eventId: 'e1', amountCents: -1000 }), tx({ eventId: 'e1', amountCents: 300, txType: 'income' })];
    expect(eventTotals(txs, 'e1', inSpace)).toEqual({ spentCents: 1000, receivedCents: 300, netCents: 700 });
    expect(eventTally(txs, 'e1', lens)).toMatchObject({ estimated: false, missing: [] });
    expect(eventFlowsEstimated(txs, 'e1', lens)).toEqual({ spent: false, received: false });
    expect(eventCategoryBreakdown(txs, 'e1', { byId: (id) => ({ id: id ?? '' }) }, lens)).toEqual([{ catId: '', totalCents: 1000, estimated: false }]);
  });
});

describe('an event’s budget in the currency it was set in', () => {
  const euros = { budgetCents: 60_000, budgetCurrency: 'EUR' };

  it('a budget in euros seen from a dollar space reads at the latest rate, marked as worked out', () => {
    const book = datedBook({ '2026-07-01': { USD: 1.1 }, '2026-07-20': { USD: 1.25 } });
    expect(eventBudgetIn(euros, 'USD', book)).toEqual({ own: { cents: 60_000, currency: 'EUR' }, cents: 75_000, estimated: true });
  });

  it('with no rate it keeps its own figure and offers nothing to compare', () => {
    expect(eventBudgetIn(euros, 'USD', NO_RATES)).toEqual({ own: { cents: 60_000, currency: 'EUR' }, cents: null, estimated: false });
  });

  it('in the viewer’s own currency, or naming none as before, it is the figure as set', () => {
    expect(eventBudgetIn(euros, 'EUR', NO_RATES)).toEqual({ own: { cents: 60_000, currency: 'EUR' }, cents: 60_000, estimated: false });
    expect(eventBudgetIn({ budgetCents: 500 }, 'JPY', NO_RATES)).toEqual({ own: { cents: 500, currency: 'JPY' }, cents: 500, estimated: false });
    expect(eventBudgetIn({}, 'EUR', NO_RATES)).toBeNull();
  });
});

describe('events math', () => {
  const catalog = { byId: (id: string | undefined) => ({ id: id ?? '', parentId: id === 'restaurants' ? 'food' : undefined }) };

  it('spent sums expenses (refunds reduce) and ignores other events and money received', () => {
    const txs = [
      tx({ eventId: 'e1', amountCents: -4000 }),
      tx({ eventId: 'e1', amountCents: 500 }),
      tx({ eventId: 'e2', amountCents: -9999 }),
      tx({ eventId: 'e1', amountCents: 2000, txType: 'income' }),
    ];
    expect(eventSpentCents(txs, 'e1', SAME)).toBe(3500);
  });

  it('#448 (user): money received counts — the net is what the event cost, negative while it is in surplus', () => {
    const txs = [
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: -4000 }),
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: 500 }),
      tx({ eventId: 'e1', amountCents: 20_000, txType: 'income' }),
      tx({ eventId: 'e1', amountCents: -1500, txType: 'transfer' }), // own money moving: never the event's
      tx({ eventId: 'e1', amountCents: -1000, txType: 'funding' }), // a credit kind paid OUT is money gone
    ];
    expect(eventTotals(txs, 'e1', SAME)).toEqual({ spentCents: 4500, receivedCents: 20_000, netCents: -15_500 });
    expect(eventSpentCents(txs, 'e1', SAME)).toBe(4500);
    expect(eventCategoryBreakdown(txs, 'e1', catalog, SAME_LENS)).toEqual([{ catId: 'food', totalCents: 3500, estimated: false }]);
    expect(eventTotals(txs, 'e2', SAME)).toEqual({ spentCents: 0, receivedCents: 0, netCents: 0 });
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
    expect(eventTotals(txs, 'e1', SAME)).toEqual({ spentCents: 2646, receivedCents: 0, netCents: 2646 });
    expect(eventCategoryBreakdown(txs, 'e1', catalog, SAME_LENS)).toEqual([
      { catId: 'transport', totalCents: 1976, estimated: false },
      { catId: 'food', totalCents: 670, estimated: false },
    ]);
  });

  it('a payment in another currency counts for what it is worth in the space, in the totals and in both breakdowns', () => {
    // one pound is 1.20 here, on the rows' own day
    const lens = { currency: 'EUR', book: datedBook({ '2026-07-01': { GBP: 1 / 1.2 } }) };
    const inSpace = inSpaceAt(lens);
    const txs = [
      tx({ eventId: 'e1', amountCents: -20_000, catId: 'hotel' }),
      tx({ eventId: 'e1', amountCents: -15_000, currency: 'GBP', catId: 'restaurants' }),
      tx({ eventId: 'e1', amountCents: 5_000, currency: 'GBP', txType: 'income' }),
      tx({ eventId: 'e1', amountCents: -1_000, currency: 'GBP', txType: 'funding' }),
    ];

    expect(eventTotals(txs, 'e1', inSpace)).toEqual({ spentCents: 39_200, receivedCents: 6_000, netCents: 33_200 });
    // a row made of euros only is not marked; one that holds the converted pounds is
    expect(eventCategoryBreakdown(txs, 'e1', catalog, lens)).toEqual([
      { catId: 'hotel', totalCents: 20_000, estimated: false },
      { catId: 'food', totalCents: 18_000, estimated: true },
    ]);
    expect(eventSubcategoryBreakdown(txs, 'e1', catalog, 'food', lens)).toEqual([{ catId: 'restaurants', totalCents: 18_000, estimated: true }]);
    expect(eventTally(txs, 'e1', lens)).toMatchObject({ estimated: true, missing: [] });
    expect(eventFlowsEstimated(txs, 'e1', lens)).toEqual({ spent: true, received: true });
    expect(eventFlowsEstimated(txs.slice(0, 2), 'e1', lens)).toEqual({ spent: true, received: false });
    expect(eventFlowsEstimated([txs[0], txs[2]], 'e1', lens)).toEqual({ spent: false, received: true });
    expect(eventFlowsEstimated(txs, 'e1', SAME_LENS)).toEqual({ spent: false, received: false });
    // without a rate the pound rows are left out and named, never counted as euros
    expect(eventTotals(txs, 'e1', SAME)).toEqual({ spentCents: 20_000, receivedCents: 0, netCents: 20_000 });
    expect(eventTally(txs, 'e1', { currency: 'EUR', book: NO_RATE_BOOK }).missing).toHaveLength(3);
  });

  it('the parts of a payment in another currency are each converted, zero and very large amounts included', () => {
    const lens = { currency: 'EUR', book: datedBook({ '2026-07-01': { USD: 2 } }) };
    const inSpace = inSpaceAt(lens);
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
    expect(eventCategoryBreakdown([split], 'e1', catalog, lens)[0]).toEqual({ catId: 'hotel', totalCents: 4_999_999_999_99, estimated: true });
  });

  it('a category picked from the breakdown finds every payment with an entry in it, not only by the payment’s own category', () => {
    const shared = tx({ eventId: 'e1', catId: 'homeGoods', amountCents: -10_000, cats: [{ catId: 'homeGoods', amountCents: 6_000 }, { catId: 'restaurants', amountCents: 4_000 }] });
    const parted = tx({ catId: 'transport', amountCents: -5_000, splits: [{ id: 'p1', amountCents: 5_000, catId: 'restaurants', eventId: 'e1' }] });
    const elsewhere = tx({ eventId: 'e2', catId: 'restaurants', amountCents: -700 });
    const plain = tx({ eventId: 'e1', catId: 'transport', amountCents: -900 });
    const inFood = [shared, parted, elsewhere, plain].filter((one) => eventTxInCategory(one, 'e1', catalog, 'food'));
    expect(inFood).toEqual([shared, parted]);
    expect(eventCategoryBreakdown([shared, parted, elsewhere, plain], 'e1', catalog, SAME_LENS)).toContainEqual({ catId: 'food', totalCents: 9_000, estimated: false });
    expect(eventTxInCategory(shared, 'e1', catalog, 'food', 'restaurants')).toBe(true);
    expect(eventTxInCategory(shared, 'e1', catalog, 'food', 'cafes')).toBe(false);
    expect(eventTxInCategory(plain, 'e1', catalog, 'transport')).toBe(true);
  });

  it('breaks down by main category and averages per day', () => {
    const txs = [
      tx({ eventId: 'e1', catId: 'restaurants', amountCents: -3000 }),
      tx({ eventId: 'e1', catId: 'transport', amountCents: -1000 }),
    ];
    expect(eventCategoryBreakdown(txs, 'e1', catalog, SAME_LENS)).toEqual([
      { catId: 'food', totalCents: 3000, estimated: false },
      { catId: 'transport', totalCents: 1000, estimated: false },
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
    expect(eventSubcategoryBreakdown(txs, 'e1', catalog, 'food', SAME_LENS)).toEqual([
      { catId: 'restaurants', totalCents: 3500, estimated: false },
    ]);
    expect(eventSubcategoryBreakdown(txs, 'e1', catalog, 'transport', SAME_LENS)).toEqual([
      { catId: 'transport', totalCents: 1000, estimated: false },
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
