import { describe, expect, it } from 'vitest';
import type { AccountRow, TxView } from '@/db/types';
import { categoryBreakdown, collapsePairedLegs, contributionCents, overviewSummary, overviewSummarySeries, txsForCategory, txsForKind } from './overview';
import { inPeriod, periodHistory, periodHistoryCovering } from './periods';
import type { SpaceLens } from './spaceLens';
import { NO_RATES, datedBook } from '@/test/rateBooks';

const PERIOD = { start: '2026-07-01', end: '2026-07-31' };

const tx = (partial: Partial<TxView>): TxView =>
  ({
    id: Math.random().toString(36).slice(2),
    spaceId: 's',
    accountId: 'checking',
    date: '2026-07-10',
    amountCents: -1000,
    currency: 'EUR',
    merchant: 'M',
    txType: 'expense',
    needsReview: 0,
    deleted: 0,
    fieldVersions: {},
    ...partial,
  }) as TxView;

const EUR: SpaceLens = { currency: 'EUR', book: NO_RATES };

const accounts = new Map<string, AccountRow>([
  ['checking', { id: 'checking', type: 'checking' } as AccountRow],
  ['savings', { id: 'savings', type: 'savings' } as AccountRow],
  ['broker', { id: 'broker', type: 'brokerage' } as AccountRow],
  ['loan', { id: 'loan', type: 'loan' } as AccountRow],
]);

describe('collapsePairedLegs (user ss 2026-10-06: Debt Payment counted both legs of every repayment)', () => {
  const debtCatalog = {
    byId: (id: string | undefined) => (id === 'loanRepayment' ? { id: 'loanRepayment', parentId: 'debt' } : { id: id ?? 'uncategorized' }),
  };
  const repayment = (id: string, accountId: string, amountCents: number, peer?: string) =>
    tx({ id, accountId, amountCents, txType: 'debtPayment', catId: 'loanRepayment', ...(peer ? { transferPeerId: peer } : {}) });

  it('a pair filed Repaid on both legs counts once, by the loan ledger\'s leg; the other leg is its counterpart', () => {
    const txs = [repayment('in', 'loan', 5_208, 'out'), repayment('out', 'checking', -5_208)];
    const { kept, counterparts } = collapsePairedLegs('debt', txs, accounts);
    expect(kept.map((t) => t.id)).toEqual(['in']);
    expect(counterparts.get('in')?.id).toBe('out');
    expect(overviewSummary(txs, accounts, PERIOD, EUR).debtCents).toBe(5_208);
    const drill = txsForCategory('debt', txs, accounts, { period: PERIOD }, 'debt', debtCatalog, EUR);
    expect(drill.totalCents).toBe(5_208);
    expect(drill.txs.map((t) => t.id)).toEqual(['in']);
    expect(drill.counterparts.get('in')?.id).toBe('out');
  });

  it('the link may point either way; without a stamped ledger the positive leg wins; an unlinked leg stays', () => {
    const backwards = [repayment('in2', 'loan', 6_324), repayment('out2', 'checking', -6_324, 'in2')];
    expect(collapsePairedLegs('debt', backwards, accounts).kept.map((t) => t.id)).toEqual(['in2']);
    const unstamped = [repayment('a', 'checking', 1_000, 'b'), repayment('b', 'checking', -1_000)];
    expect(collapsePairedLegs('debt', unstamped, accounts).kept.map((t) => t.id)).toEqual(['a']);
    const lone = [repayment('solo', 'checking', -5_520)];
    expect(collapsePairedLegs('debt', lone, accounts).kept.map((t) => t.id)).toEqual(['solo']);
    expect(overviewSummary(lone, accounts, PERIOD, EUR).debtCents).toBe(5_520);
  });

  it('income and expense are left alone: a pair there is a mislabelled transfer, the person\'s to fix', () => {
    const txs = [tx({ id: 'x', amountCents: -2_000, transferPeerId: 'y' }), tx({ id: 'y', amountCents: 2_000, txType: 'income' })];
    expect(collapsePairedLegs('expense', txs, accounts).kept).toHaveLength(2);
  });
});

describe('periodHistory', () => {
  it('monthly periods start on the configured day', () => {
    const periods = periodHistory('month', 20, 3, new Date(2026, 6, 7));
    expect(periods).toHaveLength(3);
    expect(periods.at(-1)).toEqual({ start: '2026-06-20', end: '2026-07-19' });
    expect(periods[0]).toEqual({ start: '2026-04-20', end: '2026-05-19' });
  });

  it('monthly after the start day rolls into the new period', () => {
    const [current] = periodHistory('month', 5, 1, new Date(2026, 6, 7));
    expect(current).toEqual({ start: '2026-07-05', end: '2026-08-04' });
  });

  it('weekly periods are Monday-anchored and contiguous', () => {
    const periods = periodHistory('week', 1, 2, new Date(2026, 6, 8));
    expect(periods[1]).toEqual({ start: '2026-07-06', end: '2026-07-12' });
    expect(periods[0]).toEqual({ start: '2026-06-29', end: '2026-07-05' });
  });

  it('biweekly periods are 14 days and never drift', () => {
    const [p] = periodHistory('biweekly', 1, 1, new Date(2026, 6, 8));
    const days = (Date.parse(p.end) - Date.parse(p.start)) / 86_400_000 + 1;
    expect(days).toBe(14);
    expect(inPeriod('2026-07-08', p)).toBe(true);
  });

  it('weekly/biweekly periods start on the chosen weekday', () => {
    const [wed] = periodHistory('week', 3, 1, new Date(2026, 6, 8));
    expect(wed).toEqual({ start: '2026-07-08', end: '2026-07-14' });
    const [prev] = periodHistory('week', 3, 1, new Date(2026, 6, 7));
    expect(prev).toEqual({ start: '2026-07-01', end: '2026-07-07' });
    const [sun] = periodHistory('biweekly', 7, 1, new Date(2026, 6, 8));
    expect(new Date(sun.start).getDay()).toBe(0);
    expect((Date.parse(sun.end) - Date.parse(sun.start)) / 86_400_000 + 1).toBe(14);
  });
});

describe('contribution sign mechanics (user spec)', () => {
  it('-400 from checking to savings counts as +400 saved', () => {
    expect(contributionCents('saving', tx({ txType: 'saving', amountCents: -40_000 }))).toBe(40_000);
  });

  it('+400 back from savings counts as -400 saved', () => {
    expect(contributionCents('saving', tx({ txType: 'saving', amountCents: 40_000 }))).toBe(-40_000);
  });

  it('the same reversal applies to investments', () => {
    expect(contributionCents('investment', tx({ txType: 'investment', amountCents: -25_000 }))).toBe(25_000);
    expect(contributionCents('investment', tx({ txType: 'investment', amountCents: 25_000 }))).toBe(-25_000);
  });

  it('spending is positive, income keeps its sign', () => {
    expect(contributionCents('expense', tx({ amountCents: -1250 }))).toBe(1250);
    expect(contributionCents('income', tx({ txType: 'income', amountCents: 200_000 }))).toBe(200_000);
  });
});

describe('overviewSummary', () => {
  it('sums the family buckets from the special CATEGORIES (typed-splits v2, Q6)', () => {
    const txs = [
      tx({ txType: 'income', amountCents: 220_000 }),
      tx({ amountCents: -5_000 }),
      tx({ amountCents: -2_000 }),
      // R3 bare rows on regular accounts: the sub carries the meaning
      tx({ txType: 'saving', catId: 'savingDeposit', amountCents: -40_000 }),
      tx({ txType: 'investment', catId: 'investContribution', amountCents: -25_000 }),
      // -500 into the family pot, +100 taken back: net +400 funded (green)
      // — funding rows are standard-typed since the type retired
      tx({ txType: 'expense', catId: 'fundingOut', amountCents: -50_000 }),
      tx({ txType: 'income', catId: 'fundingIn', amountCents: 10_000 }),
      tx({ txType: 'debtPayment', catId: 'loanRepayment', amountCents: -30_000 }),
      tx({ amountCents: -99_900, date: '2026-06-30' }),
      tx({ amountCents: -99_900, deleted: 1 } as Partial<TxView>),
    ];
    const summary = overviewSummary(txs, accounts, PERIOD, EUR);
    expect(summary).toEqual({
      incomeCents: 220_000, // fundingIn stays OUT of income
      expenseCents: 7_000, // fundingOut stays OUT of spending
      savingCents: 40_000,
      investmentCents: 25_000,
      fundingCents: 40_000,
      debtCents: 30_000,
      estimated: [],
      missing: [],
    });
  });

  it('a linked pair counts once by construction: the transfer leg has no bucket', () => {
    const txs = [
      // both sides attached: the regular leg wears the locked Transfer
      // category (R2), only the stamped side carries the family meaning
      tx({ txType: 'transfer', catId: 'transferOut', amountCents: -40_000, accountId: 'checking' }),
      tx({ txType: 'saving', catId: 'savingDeposit', amountCents: 40_000, accountId: 'savings' }),
      tx({ txType: 'transfer', catId: 'transferOut', amountCents: -25_000, accountId: 'checking' }),
      tx({ txType: 'investment', catId: 'investContribution', amountCents: 25_000, accountId: 'broker' }),
    ];
    const summary = overviewSummary(txs, accounts, PERIOD, EUR);
    expect(summary.savingCents).toBe(40_000);
    expect(summary.investmentCents).toBe(25_000);
  });

  it('the approved table on the stamped ledgers: interest counts as Saved, Buy/Sell stay internal', () => {
    const txs = [
      tx({ txType: 'saving', catId: 'savingInterest', amountCents: 52, accountId: 'savings' }),
      tx({ txType: 'saving', catId: 'savingFees', amountCents: -30, accountId: 'savings' }),
      // cash → position inside the brokerage moves no new money
      tx({ txType: 'investment', catId: 'investBuy', amountCents: -9_000, accountId: 'broker' }),
      tx({ txType: 'investment', catId: 'investDividend', amountCents: 700, accountId: 'broker' }),
    ];
    const summary = overviewSummary(txs, accounts, PERIOD, EUR);
    expect(summary.savingCents).toBe(22);
    expect(summary.investmentCents).toBe(700);
  });

  it('#455: what a reached goal cashed out leaves the saving — the rest of the period and the other buckets stay as they are', () => {
    const txs = [
      tx({ id: 'dep', txType: 'saving', catId: 'savingDeposit', amountCents: -40_000 }),
      tx({ id: 'car-out', txType: 'saving', catId: 'savingWithdraw', amountCents: -1_800_000, accountId: 'savings', transferPeerId: 'car-in' }),
      tx({ id: 'car-in', txType: 'transfer', catId: 'transferIn', amountCents: 1_800_000, accountId: 'checking', transferPeerId: 'car-out' }),
      tx({ id: 'buy', catId: 'transportCar', amountCents: -1_800_000 }),
    ];
    expect(overviewSummary(txs, accounts, PERIOD, EUR).savingCents).toBe(40_000 - 1_800_000);
    const cashedOut = new Set(['car-out', 'car-in']);
    const summary = overviewSummary(txs, accounts, PERIOD, EUR, cashedOut);
    expect(summary.savingCents).toBe(40_000);
    expect(summary.expenseCents).toBe(1_800_000);
    expect(overviewSummarySeries(txs, accounts, [PERIOD], EUR, cashedOut)[0].savingCents).toBe(40_000);
    const catalog = { byId: (id: string | undefined) => ({ id: id ?? 'uncategorized', parentId: id?.startsWith('saving') ? 'saving' : undefined }) };
    expect(categoryBreakdown('saving', txs, accounts, PERIOD, catalog, EUR, cashedOut).map((g) => g.totalCents)).toEqual([40_000]);
    expect(txsForCategory('saving', txs, accounts, { period: PERIOD, cashedOut }, 'savingWithdraw', catalog, EUR).txs).toEqual([]);
  });
});

describe('categoryBreakdown', () => {
  const catalog = {
    byId: (id: string | undefined) => {
      const known: Record<string, { id: string; parentId?: string }> = {
        groceries: { id: 'groceries', parentId: 'consumption' },
        restaurants: { id: 'restaurants', parentId: 'consumption' },
        gym: { id: 'gym', parentId: 'sport' },
        salary: { id: 'salary', parentId: 'income' },
        reimbursed: { id: 'reimbursed', parentId: 'reimbursement' },
        expenseReimburse: { id: 'expenseReimburse', parentId: 'reimbursement' },
        reimburse: { id: 'reimburse', parentId: 'reimbursement' },
        uncategorized: { id: 'uncategorized' },
      };
      return known[id ?? 'uncategorized'] ?? known.uncategorized;
    },
  };

  it('groups by main category with sorted sub totals', () => {
    const txs = [
      tx({ catId: 'groceries', amountCents: -3_000 }),
      tx({ catId: 'groceries', amountCents: -1_000 }),
      tx({ catId: 'restaurants', amountCents: -6_000 }),
      tx({ catId: 'gym', amountCents: -2_500 }),
    ];
    const groups = categoryBreakdown('expense', txs, accounts, PERIOD, catalog, EUR);
    expect(groups.map((g) => g.catId)).toEqual(['consumption', 'sport']);
    expect(groups[0].totalCents).toBe(10_000);
    expect(groups[0].subs.map((s) => s.catId)).toEqual(['restaurants', 'groceries']);
    expect(groups[0].subs[1]).toEqual({ catId: 'groceries', totalCents: 4_000, count: 2 });
  });

  it('kind filtering flows through (income never mixes into expense)', () => {
    const txs = [tx({ txType: 'income', catId: 'groceries', amountCents: 5_000 })];
    expect(categoryBreakdown('expense', txs, accounts, PERIOD, catalog, EUR)).toEqual([]);
    expect(txsForKind('income', txs, accounts, PERIOD)).toHaveLength(1);
  });

  it('user ss 2026-10-06: the total and its breakdown read the same slices — settled value out, expected/received listed under Reimbursement', () => {
    const txs = [
      // a dinner partly paid back: 11.38 dining, 23.12 settled by a link — spent counts the dining alone
      tx({ catId: 'restaurants', amountCents: -3_450, cats: [{ catId: 'restaurants', amountCents: 1_138 }, { catId: 'reimbursed', amountCents: 2_312 }] }),
      // a dinner still waiting for its share: the expected part is money out until it settles
      tx({ catId: 'restaurants', amountCents: -3_450, cats: [{ catId: 'restaurants', amountCents: 1_138 }, { catId: 'expenseReimburse', amountCents: 2_312 }] }),
      // the credit that settled the first dinner is not income — it already reduced the spending
      tx({ txType: 'income', catId: 'reimbursed', amountCents: 2_312 }),
      // money that came back without a link IS income, under its own family
      tx({ txType: 'income', catId: 'reimburse', amountCents: 5_000 }),
      tx({ txType: 'income', catId: 'salary', amountCents: 100_000 }),
    ];
    const spent = categoryBreakdown('expense', txs, accounts, PERIOD, catalog, EUR);
    const spentTotal = txsForKind('expense', txs, accounts, PERIOD).reduce((sum, t) => sum + contributionCents('expense', t), 0);
    expect(spentTotal).toBe(1_138 + 1_138 + 2_312);
    expect(spent.reduce((sum, g) => sum + g.totalCents, 0)).toBe(spentTotal);
    expect(spent.find((g) => g.catId === 'reimbursement')?.subs).toEqual([{ catId: 'expenseReimburse', totalCents: 2_312, count: 1 }]);
    const earned = categoryBreakdown('income', txs, accounts, PERIOD, catalog, EUR);
    const earnedTotal = txsForKind('income', txs, accounts, PERIOD).reduce((sum, t) => sum + contributionCents('income', t), 0);
    expect(earnedTotal).toBe(105_000);
    expect(earned.reduce((sum, g) => sum + g.totalCents, 0)).toBe(earnedTotal);
    expect(earned.map((g) => g.catId)).toEqual(['income', 'reimbursement']);
    expect(overviewSummary(txs, accounts, PERIOD, EUR)).toMatchObject({ incomeCents: 105_000, expenseCents: 4_588 });
  });
});

describe('period history (the Periods screen, user 2026-10-06)', () => {
  it('overviewSummarySeries: one summary per period, in the order given', () => {
    const periods = [
      { start: '2026-06-01', end: '2026-06-30' },
      { start: '2026-07-01', end: '2026-07-31' },
    ];
    const txs = [tx({ date: '2026-06-10', amountCents: -2000 }), tx({ date: '2026-07-10', amountCents: -1000 }), tx({ date: '2026-07-12', amountCents: 5000, txType: 'income' })];
    const series = overviewSummarySeries(txs, accounts, periods, EUR);
    expect(series.map((s) => s.expenseCents)).toEqual([2000, 1000]);
    expect(series.map((s) => s.incomeCents)).toEqual([0, 5000]);
  });

  it('periodHistoryCovering: reaches back to the earliest date, at least two periods, at most the cap', () => {
    const now = new Date(2026, 9, 6);
    expect(periodHistoryCovering('month', 1, null, { cap: 36 }, now)).toHaveLength(2);
    const back = periodHistoryCovering('month', 1, '2026-03-15', { cap: 36 }, now);
    expect(back[0].start).toBe('2026-03-01');
    expect(back.at(-1)?.start).toBe('2026-10-01');
    expect(periodHistoryCovering('month', 1, '2000-01-01', { cap: 36 }, now)).toHaveLength(36);
    expect(periodHistoryCovering('month', 1, '2030-01-01', { cap: 36 }, now)).toHaveLength(2);
    // a period day in the future of the month: the running period started last month
    const day20 = periodHistoryCovering('month', 20, '2026-09-25', { cap: 36 }, now);
    expect(day20[0].start).toBe('2026-08-20');
    expect(day20[1].start).toBe('2026-09-20');
    expect(day20).toHaveLength(2);
  });
});

describe('the period figures in the space currency', () => {
  // a dollar is worth less at the end of the month than on the 10th: each row converts at its own day
  const book = datedBook({ '2026-07-01': { USD: 1.25, JPY: 160, KWD: 0.25 }, '2026-07-20': { USD: 2, JPY: 200, KWD: 0.5 } });
  const lens: SpaceLens = { currency: 'EUR', book };

  it('a row of another currency counts at the rate of its own date and marks the figure as an estimate', () => {
    const txs = [tx({ amountCents: -1000 }), tx({ amountCents: -1250, currency: 'USD', date: '2026-07-10' }), tx({ amountCents: -400, currency: 'USD', date: '2026-07-25' })];
    const summary = overviewSummary(txs, accounts, PERIOD, lens);
    expect(summary.expenseCents).toBe(1000 + 1000 + 200);
    expect(summary.estimated).toEqual(['expense']);
    expect(summary.missing).toEqual([]);
  });

  it('a row with no rate is left out of every figure and named as missing', () => {
    const txs = [tx({ amountCents: -1000 }), tx({ id: 'chf', amountCents: -5000, currency: 'CHF' }), tx({ id: 'chf-in', amountCents: 9000, currency: 'CHF', txType: 'income' })];
    const summary = overviewSummary(txs, accounts, PERIOD, lens);
    expect(summary.expenseCents).toBe(1000);
    expect(summary.incomeCents).toBe(0);
    expect(summary.estimated).toEqual([]);
    expect(summary.missing.sort()).toEqual(['chf', 'chf-in']);
  });

  it('yen and dinar rows beside euro rows convert from their own minor units', () => {
    const txs = [tx({ amountCents: -1000 }), tx({ amountCents: -1600, currency: 'JPY' }), tx({ amountCents: -25_000, currency: 'KWD' })];
    // 1,600 yen = 10 euro; 25.000 dinar = 100 euro
    expect(overviewSummary(txs, accounts, PERIOD, lens).expenseCents).toBe(1000 + 1000 + 10_000);
    const catalog = { byId: (id: string | undefined) => ({ id: id ?? 'uncategorized' }) };
    expect(categoryBreakdown('expense', txs, accounts, PERIOD, catalog, lens).map((g) => g.totalCents)).toEqual([12_000]);
    const drill = txsForCategory('expense', txs, accounts, { period: PERIOD }, 'uncategorized', catalog, lens);
    expect(drill).toMatchObject({ totalCents: 12_000, estimated: true, missing: [] });
  });

  it('a space whose rows are all in its own currency reads exactly as before, with no mark', () => {
    const txs = [tx({ amountCents: -1000 }), tx({ amountCents: 5000, txType: 'income' })];
    expect(overviewSummary(txs, accounts, PERIOD, lens)).toEqual({
      incomeCents: 5000,
      expenseCents: 1000,
      savingCents: 0,
      investmentCents: 0,
      fundingCents: 0,
      debtCents: 0,
      estimated: [],
      missing: [],
    });
  });

  it('the category list leaves out a row with no rate and the drill names it', () => {
    const catalog = { byId: (id: string | undefined) => ({ id: id ?? 'uncategorized' }) };
    const txs = [tx({ amountCents: -1000 }), tx({ id: 'x', amountCents: -700, currency: 'CHF' })];
    expect(categoryBreakdown('expense', txs, accounts, PERIOD, catalog, lens).map((g) => g.totalCents)).toEqual([1000]);
    expect(txsForCategory('expense', txs, accounts, { period: PERIOD }, 'uncategorized', catalog, lens)).toMatchObject({ totalCents: 1000, estimated: false, missing: ['x'] });
  });
});
