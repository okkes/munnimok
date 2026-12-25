import { describe, expect, it } from 'vitest';
import { buildCatalog } from './catalog';
import {
  balanceProjection,
  balancesEstimated,
  balancesLeftOut,
  cashAccounts,
  cashflowSeries,
  categorySeries,
  chosenAccountIds,
  cumulativeByDay,
  dailyBalanceSeries,
  dayIndexOf,
  expenseSeries,
  estimatedCats,
  estimatedPeriods,
  estimatedSinceDay,
  finishedAverage,
  incomeSpikeFloor,
  incomeSpikes,
  inSpaceAt,
  median,
  netWorthSeries,
  periodBalanceRange,
  periodDays,
  periodLabel,
  projectionNotCounted,
  reachedBy,
  recurringsOnAccounts,
  scopeIds,
  scopedBreakdown,
  scopedContribution,
  trendLabels,
  windowTally,
} from './trends';
import { NO_RATES, datedBook } from '@/test/rateBooks';
import type { RecurringRow, TxView } from '@/db/types';

/** rows of the space's own currency only */
const SAME = inSpaceAt({ currency: 'EUR', book: NO_RATES });

const tx = (over: Partial<TxView>): TxView => ({
  id: Math.random().toString(36).slice(2),
  spaceId: 's1',
  accountId: 'a1',
  date: '2026-06-10',
  amountCents: -1000,
  currency: 'EUR',
  merchant: 'X',
  txType: 'expense',
  needsReview: 0,
  fieldVersions: {},
  deleted: 0,
  ...over,
});

const rec = (over: Partial<RecurringRow>): RecurringRow => ({
  id: Math.random().toString(36).slice(2),
  spaceId: 's1',
  name: 'R',
  kind: 'fixed',
  amountCents: 1000,
  every: 'month',
  dueDay: 15,
  active: 1,
  fieldVersions: {},
  deleted: 0,
  ...over,
});

const periods = [
  { start: '2026-05-01', end: '2026-05-31' },
  { start: '2026-06-01', end: '2026-06-30' },
];
const catalog = buildCatalog([], false);

describe('categorySeries', () => {
  it('buckets net expenses per period, all categories by default', () => {
    const txs = [
      tx({ date: '2026-05-05', amountCents: -2000 }),
      tx({ date: '2026-06-05', amountCents: -1000, reimbursements: [{ txId: 'r', amountCents: 400 }] }),
      tx({ date: '2026-06-06', amountCents: 5000, txType: 'income' }),
      tx({ date: '2026-06-07', amountCents: -999, pending: 1 }),
    ];
    expect(categorySeries(txs, periods, catalog, SAME)).toEqual([2000, 600]);
  });

  it('a main covers its subs; category spreads and parts count toward their own category (#211)', () => {
    const txs = [
      tx({ date: '2026-06-05', catId: 'restaurants', amountCents: -1500 }),
      tx({ date: '2026-06-06', catId: 'gym', amountCents: -3000 }),
      tx({
        date: '2026-06-07',
        catId: 'consumptionOther',
        amountCents: -1000,
        cats: [
          { catId: 'consumptionOther', amountCents: 700 },
          { catId: 'alcohol', amountCents: 300 },
        ],
      }),
      tx({
        date: '2026-06-08',
        catId: 'restaurants',
        amountCents: -900,
        splits: [
          { id: 'p1', catId: 'restaurants', amountCents: 400 },
          { id: 'p2', catId: 'gym', amountCents: 500, label: 'day pass' },
        ],
      }),
    ];
    expect(categorySeries(txs, periods, catalog, SAME, 'consumption')).toEqual([0, 2900]);
    expect(categorySeries(txs, periods, catalog, SAME, 'restaurants')).toEqual([0, 1900]);
  });
});

describe('estimatedPeriods', () => {
  // a stand-in rate book that converts every amount one to one
  const converts = { currency: 'EUR', inSpace: (cents: number) => cents };

  it('marks a period whose sum holds a payment converted from another currency, and only that one', () => {
    const txs = [
      tx({ date: '2026-05-05', catId: 'restaurants', amountCents: -1500 }),
      tx({ date: '2026-06-06', catId: 'restaurants', amountCents: -3000, currency: 'USD' }),
    ];
    expect(estimatedPeriods(txs, periods, null, converts)).toEqual([false, true]);
  });

  it('leaves a period unmarked when the foreign payment is outside the graph, not counted or has no rate', () => {
    const txs = [
      tx({ date: '2026-06-06', catId: 'gym', amountCents: -3000, currency: 'USD' }),
      tx({ date: '2026-06-07', catId: 'restaurants', amountCents: -100, currency: 'USD', pending: 1 }),
    ];
    expect(estimatedPeriods(txs, periods, scopeIds(catalog, ['consumption']), converts)).toEqual([false, false]);
    expect(estimatedPeriods(txs, periods, null, { currency: 'EUR', inSpace: SAME })).toEqual([false, false]);
  });

  it('marks only the categories of a period whose sum holds a converted payment', () => {
    const txs = [
      tx({ date: '2026-06-05', catId: 'restaurants', amountCents: -1500 }),
      tx({ date: '2026-06-06', catId: 'gym', amountCents: -3000, currency: 'USD' }),
      tx({ date: '2026-05-06', catId: 'restaurants', amountCents: -700, currency: 'USD' }),
    ];
    expect([...estimatedCats(txs, periods[1], null, converts)]).toEqual(['gym']);
    expect([...estimatedCats(txs, periods[1], null, { currency: 'EUR', inSpace: SAME })]).toEqual([]);
  });

  it('names the day from which a period’s running sum holds a converted payment', () => {
    const txs = [
      tx({ date: '2026-06-03', catId: 'restaurants', amountCents: -1500 }),
      tx({ date: '2026-06-09', catId: 'gym', amountCents: -100, currency: 'USD' }),
      tx({ date: '2026-06-06', catId: 'gym', amountCents: -3000, currency: 'USD' }),
    ];
    expect(estimatedSinceDay(txs, periods[1], null, converts)).toBe(dayIndexOf('2026-06-06', periods[1]));
    expect(estimatedSinceDay(txs, periods[1], scopeIds(catalog, ['restaurants']), converts)).toBeNull();
    expect(estimatedSinceDay(txs, periods[0], null, converts)).toBeNull();
  });
});

describe('scopeIds + expenseSeries (custom graphs, user 2026-10-08)', () => {
  it('a graph scope unions mains (with their subs) and lone subs; empty means everything', () => {
    expect(scopeIds(catalog, null)).toBeNull();
    expect(scopeIds(catalog, [])).toBeNull();
    const ids = scopeIds(catalog, ['consumption', 'gym'])!;
    expect(ids.has('consumption')).toBe(true);
    expect(ids.has('restaurants')).toBe(true);
    expect(ids.has('gym')).toBe(true);
    expect(ids.has('sport')).toBe(false);
  });

  it('expenseSeries sums the scope per period and scopedContribution names a row’s share', () => {
    const txs = [
      tx({ date: '2026-06-05', catId: 'restaurants', amountCents: -1500 }),
      tx({ date: '2026-06-06', catId: 'gym', amountCents: -3000 }),
      tx({ date: '2026-06-07', catId: 'subs', amountCents: -400 }),
      tx({ date: '2026-06-08', catId: 'gym', amountCents: -100, pending: 1 }),
    ];
    const ids = scopeIds(catalog, ['consumption', 'gym']);
    expect(expenseSeries(txs, periods, ids, SAME)).toEqual([0, 4500]);
    expect(scopedContribution(txs[0], ids)).toBe(1500);
    expect(scopedContribution(txs[2], ids)).toBe(0);
    expect(scopedContribution(txs[3], ids)).toBe(0);
  });

  it('scopedBreakdown files each slice under its own category, largest first', () => {
    const txs = [
      tx({ date: '2026-06-05', catId: 'restaurants', amountCents: -1500 }),
      tx({ date: '2026-06-06', catId: 'restaurants', amountCents: -500 }),
      tx({ date: '2026-06-06', catId: 'coffee', amountCents: -400 }),
      tx({
        date: '2026-06-07',
        catId: 'restaurants',
        amountCents: -900,
        splits: [
          { id: 'p1', catId: 'restaurants', amountCents: 400 },
          { id: 'p2', catId: 'alcohol', amountCents: 500 },
        ],
      }),
      tx({ date: '2026-06-08', amountCents: -250 }),
      tx({ date: '2026-06-09', catId: 'gym', amountCents: -3000 }),
    ];
    expect(scopedBreakdown(txs, periods[1], scopeIds(catalog, ['consumption']), SAME)).toEqual([
      { catId: 'restaurants', cents: 2400 },
      { catId: 'alcohol', cents: 500 },
      { catId: 'coffee', cents: 400 },
    ]);
    expect(scopedBreakdown(txs, periods[1], null, SAME).at(-1)).toEqual({ catId: '', cents: 250 });
  });

  it('finishedAverage ignores the running period and empty periods', () => {
    expect(finishedAverage([1000, 0, 3000, 500])).toBe(2000);
    expect(finishedAverage([0, 0, 700])).toBe(0);
  });
});

describe('cumulativeByDay + reachedBy (user 2026-10-08)', () => {
  const june = periods[1];
  const txs = [
    tx({ date: '2026-06-01', amountCents: -1000 }),
    tx({ date: '2026-06-03', amountCents: -500 }),
    tx({ date: '2026-06-03', amountCents: -250, catId: 'gym' }),
    tx({ date: '2026-06-30', amountCents: -100 }),
    tx({ date: '2026-07-01', amountCents: -9999 }),
    tx({ date: '2026-05-02', amountCents: -2000 }),
  ];

  it('runs one entry per day of the period, summing as it goes', () => {
    const cumulative = cumulativeByDay(txs, june, null, SAME);
    expect(cumulative).toHaveLength(30);
    expect(cumulative.slice(0, 4)).toEqual([1000, 1000, 1750, 1750]);
    expect(cumulative.at(-1)).toBe(1850);
    expect(cumulativeByDay(txs, june, scopeIds(catalog, ['gym']), SAME)[2]).toBe(250);
  });

  it('periodDays and dayIndexOf read inclusive bounds', () => {
    expect(periodDays(june)).toBe(30);
    expect(dayIndexOf('2026-06-01', june)).toBe(0);
    expect(dayIndexOf('2026-06-30', june)).toBe(29);
  });

  it('reads every period at the same day-of-period, clamped to a shorter period', () => {
    const cumulatives = periods.map((period) => cumulativeByDay(txs, period, null, SAME));
    expect(cumulatives.map((cumulative) => reachedBy(cumulative, 2))).toEqual([2000, 1750]);
    expect(reachedBy(cumulatives[1], 99)).toBe(1850);
    expect(reachedBy(cumulatives[1], -1)).toBe(0);
    expect(reachedBy([], 3)).toBe(0);
  });
});

describe('cashflowSeries', () => {
  it('opposes gross income and net expenses per period', () => {
    const txs = [
      tx({ date: '2026-05-15', amountCents: 220_000, txType: 'income' }),
      tx({ date: '2026-05-20', amountCents: -80_000 }),
      tx({ date: '2026-06-20', amountCents: -50_000, reimbursements: [{ txId: 'r', amountCents: 20_000 }] }),
    ];
    expect(cashflowSeries(txs, periods, SAME)).toEqual([
      { incomeCents: 220_000, expenseCents: 80_000, netCents: 140_000 },
      { incomeCents: 0, expenseCents: 30_000, netCents: -30_000 },
    ]);
  });
});

describe('a payment taken apart', () => {
  it('spends only its expense parts: a part that pays off a loan or moves money is no spending', () => {
    const phoneBill = tx({
      date: '2026-06-10',
      amountCents: -10_000,
      splits: [
        { id: 'p1', amountCents: 7_000, catId: 'telecom' },
        { id: 'p2', amountCents: 3_000, catId: 'loanRepayment', txType: 'debtPayment' },
      ],
    });
    expect(expenseSeries([phoneBill], periods, null, SAME)).toEqual([0, 7_000]);
    expect(scopedBreakdown([phoneBill], periods[1], null, SAME)).toEqual([{ catId: 'telecom', cents: 7_000 }]);
  });

  it.each([
    ['moves to another account', { catId: 'transferOut', txType: 'transfer' }],
    ['is set aside', { catId: 'savingDeposit', txType: 'saving' }],
    ['is invested', { catId: 'investmentBuy', txType: 'investment' }],
  ] as const)('a part that %s is no spending either', (_what, part) => {
    const taken = tx({
      date: '2026-06-10',
      amountCents: -10_000,
      splits: [
        { id: 'p1', amountCents: 6_000, catId: 'groceries' },
        { id: 'p2', amountCents: 4_000, ...part },
      ],
    });
    expect(expenseSeries([taken], periods, null, SAME)).toEqual([0, 6_000]);
    expect(scopedBreakdown([taken], periods[1], null, SAME)).toEqual([{ catId: 'groceries', cents: 6_000 }]);
  });
});

describe('money that came back', () => {
  it('counts once: it lowers the spending it paid back and is no income', () => {
    const txs = [
      tx({ date: '2026-06-20', amountCents: -3_450, reimbursements: [{ txId: 'tikkie', amountCents: 2_312 }] }),
      tx({ id: 'tikkie', date: '2026-06-21', amountCents: 2_312, txType: 'income', catId: 'reimbursed' }),
      // a credit of which only a part paid something back: the rest is income
      tx({ date: '2026-06-22', amountCents: 5_000, txType: 'income', catId: 'salary', cats: [{ catId: 'salary', amountCents: 2_688 }, { catId: 'reimbursed', amountCents: 2_312 }] }),
    ];
    expect(cashflowSeries(txs, periods, SAME)[1]).toEqual({ incomeCents: 2_688, expenseCents: 1_138, netCents: 1_550 });
  });

  it('is no income spike, however large', () => {
    const txs = [
      tx({ date: '2026-06-10', amountCents: 90_000, txType: 'income', catId: 'reimbursed', merchant: 'Paid back' }),
      tx({ date: '2026-06-11', amountCents: 120_000, txType: 'income', merchant: 'Partly', cats: [{ catId: 'salary', amountCents: 70_000 }, { catId: 'reimbursed', amountCents: 50_000 }] }),
    ];
    expect(incomeSpikes(txs, '2026-06-01', '2026-06-30', incomeSpikeFloor('EUR'), SAME)).toEqual([{ date: '2026-06-11', merchant: 'Partly', cents: 70_000 }]);
  });
});

describe('netWorthSeries', () => {
  it('walks the current balance backwards through the transactions', () => {
    const accounts = [
      { id: 'a1', balanceCents: 100_000, archived: 0 as const, deleted: 0 as const },
      { id: 'flat', balanceCents: 50_000, archived: 0 as const, deleted: 0 as const },
    ];
    const txs = [
      tx({ date: '2026-06-05', amountCents: -20_000 }),
      tx({ date: '2026-06-20', amountCents: 220_000, txType: 'income' }),
    ];
    const series = netWorthSeries(accounts, txs, ['2026-05-31', '2026-06-10', '2026-06-30'], SAME);
    expect(series.map((p) => p.cents)).toEqual([-50_000, -70_000, 150_000]);
    expect(netWorthSeries([{ id: 'a1', balanceCents: 1, archived: 1, deleted: 0 }], [], ['2026-06-30'], SAME)[0].cents).toBe(0);
  });
});

describe('the balances a balance figure leaves out for want of a rate', () => {
  const accounts = [
    { id: 'eur', type: 'checking' as const, balanceCents: 100_00, currency: 'EUR', archived: 0 as const, deleted: 0 as const },
    { id: 'usd', type: 'checking' as const, balanceCents: 50_00, currency: 'USD', archived: 0 as const, deleted: 0 as const },
    { id: 'usdLoan', type: 'loan' as const, balanceCents: -900_00, currency: 'USD', archived: 0 as const, deleted: 0 as const },
    { id: 'usdEmpty', type: 'savings' as const, balanceCents: 0, currency: 'USD', archived: 0 as const, deleted: 0 as const },
    { id: 'usdOld', type: 'cash' as const, balanceCents: 30_00, currency: 'USD', archived: 1 as const, deleted: 0 as const },
  ];

  it('names each live account whose balance has no rate; one without a balance, or in the space’s currency, is not missing', () => {
    expect(balancesLeftOut(accounts, SAME)).toEqual(['usd', 'usdLoan']);
    expect(balancesLeftOut(cashAccounts(accounts, null), SAME)).toEqual(['usd']);
    expect(balancesLeftOut(cashAccounts(accounts, ['usdLoan', 'eur']), SAME)).toEqual(['usdLoan']);
    expect(balancesLeftOut(accounts, inSpaceAt({ currency: 'EUR', book: datedBook({ '2026-06-01': { USD: 1.25 } }) }))).toEqual([]);
  });

  it('a figure that adds a live balance at a rate is an estimate; not when the balance has no rate, is empty, or its account is put away', () => {
    const rated = { currency: 'EUR', book: datedBook({ '2026-06-01': { USD: 1.25 } }) };
    expect(balancesEstimated(accounts, rated)).toBe(true);
    expect(balancesEstimated(accounts.filter((account) => account.id !== 'usd' && account.id !== 'usdLoan'), rated)).toBe(false);
    expect(balancesEstimated(accounts, { currency: 'EUR', book: NO_RATES })).toBe(false);
  });
});

describe('dailyBalanceSeries (the balance line, user 2026-10-08)', () => {
  const accounts = [
    { id: 'a1', type: 'checking' as const, balanceCents: 100_000, archived: 0 as const, deleted: 0 as const },
    { id: 'sav', type: 'savings' as const, balanceCents: 50_000, archived: 0 as const, deleted: 0 as const },
    { id: 'loan', type: 'loan' as const, balanceCents: -900_000, archived: 0 as const, deleted: 0 as const },
    { id: 'pot', type: 'funding' as const, balanceCents: 7_000, archived: 0 as const, deleted: 0 as const },
    { id: 'old', type: 'cash' as const, balanceCents: 3_000, archived: 1 as const, deleted: 0 as const },
  ];

  it('one point per day, walked back from today’s liquid balances', () => {
    const txs = [
      tx({ date: '2026-06-02', amountCents: -20_000 }),
      tx({ date: '2026-06-04', amountCents: 220_000, txType: 'income' }),
      tx({ date: '2026-06-04', amountCents: -5_000, accountId: 'loan' }),
      tx({ date: '2026-06-09', amountCents: -1_000, pending: 1 }),
      tx({ date: '2026-06-20', amountCents: -30_000 }),
    ];
    const daily = dailyBalanceSeries(accounts, txs, '2026-06-01', '2026-06-05', null, SAME);
    expect(daily.map((p) => p.date)).toEqual(['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04', '2026-06-05']);
    expect(daily.map((p) => p.cents)).toEqual([-20_000, -40_000, -40_000, 180_000, 180_000]);
  });

  it('an empty window yields nothing', () => {
    expect(dailyBalanceSeries(accounts, [], '2026-06-05', '2026-06-01', null, SAME)).toEqual([]);
  });

  it('a custom graph sums the accounts it names, whatever their type (#531)', () => {
    const txs = [
      tx({ date: '2026-06-03', amountCents: -20_000 }),
      tx({ date: '2026-06-03', amountCents: -5_000, accountId: 'loan' }),
      tx({ date: '2026-06-04', amountCents: 10_000, accountId: 'sav' }),
    ];
    const daily = dailyBalanceSeries(accounts, txs, '2026-06-02', '2026-06-04', ['sav', 'loan', 'old'], SAME);
    expect(daily.map((p) => p.cents)).toEqual([-855_000, -860_000, -850_000]);
  });
});

describe('another currency in a sum: restated in the space’s own first', () => {
  // two dollars to the euro
  const halve = inSpaceAt({ currency: 'EUR', book: datedBook({ '2026-01-01': { USD: 2 } }) });

  it('a balance line and the net worth restate each account and each of its rows', () => {
    const accounts = [
      { id: 'eur', type: 'checking' as const, currency: 'EUR', balanceCents: 50_000, archived: 0 as const, deleted: 0 as const },
      { id: 'usd', type: 'savings' as const, currency: 'USD', balanceCents: 100_000, archived: 0 as const, deleted: 0 as const },
    ];
    const txs = [tx({ date: '2026-06-03', accountId: 'usd', currency: 'USD', amountCents: 20_000, txType: 'saving' })];
    expect(dailyBalanceSeries(accounts, txs, '2026-06-02', '2026-06-03', null, halve).map((p) => p.cents)).toEqual([90_000, 100_000]);
    expect(dailyBalanceSeries(accounts, txs, '2026-06-03', '2026-06-03', ['usd'], halve).map((p) => p.cents)).toEqual([50_000]);
    expect(netWorthSeries(accounts, txs, ['2026-06-02', '2026-06-03'], halve).map((p) => p.cents)).toEqual([90_000, 100_000]);
  });

  it('spending, the net and a pay day count a row of another currency at its restated worth', () => {
    const txs = [
      tx({ date: '2026-06-05', amountCents: -1000 }),
      tx({ date: '2026-06-05', amountCents: -3000, currency: 'USD', catId: 'restaurants' }),
      tx({ date: '2026-06-06', amountCents: 100_000, currency: 'USD', txType: 'income' }),
    ];
    expect(expenseSeries(txs, periods, null, halve)).toEqual([0, 2500]);
    expect(cumulativeByDay(txs, periods[1], null, halve)[4]).toBe(2500);
    expect(scopedBreakdown(txs, periods[1], null, halve).find((row) => row.catId === 'restaurants')?.cents).toBe(1500);
    expect(cashflowSeries(txs, [periods[1]], halve)[0]).toEqual({ incomeCents: 50_000, expenseCents: 2500, netCents: 47_500 });
    expect(incomeSpikes(txs, '2026-06-01', '2026-06-30', 50_000, halve).map((spike) => spike.cents)).toEqual([50_000]);
    expect(incomeSpikes(txs, '2026-06-01', '2026-06-30', 60_000, halve)).toEqual([]);
  });
});

describe('each row at the rate of its own day', () => {
  // the dollar is worth half as much after the 15th; a row without a rate is left out of every figure
  const lens = { currency: 'EUR', book: datedBook({ '2026-06-01': { USD: 1.25, JPY: 160, KWD: 0.25 }, '2026-06-15': { USD: 2.5, JPY: 200, KWD: 0.5 } }) };
  const inSpace = inSpaceAt(lens);

  it('spending converts a row at its own day, not today’s', () => {
    const txs = [tx({ date: '2026-06-05', amountCents: -1250, currency: 'USD' }), tx({ date: '2026-06-20', amountCents: -1250, currency: 'USD' })];
    expect(expenseSeries(txs, periods, null, inSpace)).toEqual([0, 1000 + 500]);
    expect(windowTally(txs, '2026-06-01', '2026-06-30', lens)).toMatchObject({ estimated: true, missing: [] });
  });

  it('a row with no rate adds nothing and is named as missing', () => {
    const txs = [tx({ date: '2026-06-05', amountCents: -1000 }), tx({ id: 'chf', date: '2026-06-06', amountCents: -5000, currency: 'CHF' })];
    expect(expenseSeries(txs, periods, null, inSpace)).toEqual([0, 1000]);
    expect(cashflowSeries(txs, [periods[1]], inSpace)[0]).toEqual({ incomeCents: 0, expenseCents: 1000, netCents: -1000 });
    expect(windowTally(txs, '2026-06-01', '2026-06-30', lens)).toMatchObject({ estimated: false, missing: ['chf'] });
  });

  it('yen and dinar rows convert from their own minor units', () => {
    // 1,600 yen = 10 euro; 25.000 dinar = 100 euro
    const txs = [tx({ date: '2026-06-05', amountCents: -1600, currency: 'JPY' }), tx({ date: '2026-06-05', amountCents: -25_000, currency: 'KWD' })];
    expect(expenseSeries(txs, periods, null, inSpace)).toEqual([0, 11_000]);
  });

  it('a space whose rows are all in its own currency counts as before, with no mark', () => {
    const txs = [tx({ date: '2026-06-05', amountCents: -1000 }), tx({ date: '2026-06-06', amountCents: -500 })];
    expect(expenseSeries(txs, periods, null, inSpace)).toEqual(expenseSeries(txs, periods, null, SAME));
    expect(expenseSeries(txs, periods, null, inSpace)).toEqual([0, 1500]);
    expect(windowTally(txs, '2026-06-01', '2026-06-30', lens)).toMatchObject({ estimated: false, missing: [] });
  });
});

describe('recurringsOnAccounts (#531)', () => {
  it('a recurring counts on the account its latest payment landed on; one never paid belongs nowhere', () => {
    const gym = rec({ id: 'gym' });
    const rent = rec({ id: 'rent' });
    const fresh = rec({ id: 'fresh' });
    const txs = [
      tx({ date: '2026-05-01', accountId: 'old-bank', recurringId: 'gym' }),
      tx({ date: '2026-06-01', accountId: 'a1', recurringId: 'gym' }),
      tx({ date: '2026-06-01', accountId: 'sav', recurringId: 'rent' }),
      tx({ date: '2026-06-05', accountId: 'a1', recurringId: 'rent', deleted: 1 }),
    ];
    expect(recurringsOnAccounts([gym, rent, fresh], txs, ['a1']).map((r) => r.id)).toEqual(['gym']);
    expect(recurringsOnAccounts([gym, rent, fresh], txs, ['sav', 'old-bank']).map((r) => r.id)).toEqual(['rent']);
  });
});

describe('chosenAccountIds (#531: the built-in card’s accounts)', () => {
  const accounts = [{ id: 'checking' }, { id: 'card' }];

  it('keeps the chosen accounts that still exist; nothing chosen, or none of them left, reads every account', () => {
    expect(chosenAccountIds(['card', 'closed'], accounts)).toEqual(['card']);
    expect(chosenAccountIds(['closed'], accounts)).toBeNull();
    expect(chosenAccountIds([], accounts)).toBeNull();
    expect(chosenAccountIds(null, accounts)).toBeNull();
    expect(chosenAccountIds(undefined, accounts)).toBeNull();
  });

  it('while the accounts are still loading the choice stands as stored', () => {
    expect(chosenAccountIds(['card', 'closed'], undefined)).toEqual(['card', 'closed']);
  });
});

describe('incomeSpikes', () => {
  it('names each day’s largest credit of at least €500, income rows only', () => {
    const txs = [
      tx({ date: '2026-06-25', amountCents: 220_000, txType: 'income', merchant: 'Demo Corp BV' }),
      tx({ date: '2026-06-25', amountCents: 60_000, txType: 'income', merchant: 'Bonus' }),
      tx({ date: '2026-06-10', amountCents: 55_000, txType: 'income', merchant: 'Freelance', titleOverride: 'Side gig' }),
      tx({ date: '2026-06-12', amountCents: 40_000, txType: 'income', merchant: 'small' }),
      tx({ date: '2026-06-13', amountCents: 90_000, txType: 'transfer', merchant: 'From savings' }),
      tx({ date: '2026-07-02', amountCents: 220_000, txType: 'income', merchant: 'next month' }),
    ];
    expect(incomeSpikes(txs, '2026-06-01', '2026-06-30', incomeSpikeFloor('EUR'), SAME)).toEqual([
      { date: '2026-06-10', merchant: 'Side gig', cents: 55_000 },
      { date: '2026-06-25', merchant: 'Demo Corp BV', cents: 220_000 },
    ]);
    expect(incomeSpikes(txs, '2026-06-01', '2026-06-30', 100_000, SAME)).toHaveLength(1);
  });

  it('the floor is 500 of the space’s currency, in its own minor units', () => {
    expect(incomeSpikeFloor('JPY')).toBe(500);
    expect(incomeSpikeFloor('EUR')).toBe(50_000);
    expect(incomeSpikeFloor('KWD')).toBe(500_000);
    const yen = [tx({ date: '2026-06-10', amountCents: 499, txType: 'income', currency: 'JPY', merchant: 'Under' }), tx({ date: '2026-06-11', amountCents: 500, txType: 'income', currency: 'JPY', merchant: 'At' })];
    expect(incomeSpikes(yen, '2026-06-01', '2026-06-30', incomeSpikeFloor('JPY'), inSpaceAt({ currency: 'JPY', book: NO_RATES })).map((spike) => spike.merchant)).toEqual(['At']);
  });
});

describe('periodBalanceRange + median', () => {
  it('finds each period’s low and high with their dates; a period without days is null', () => {
    const daily = [
      { date: '2026-05-30', cents: 500 },
      { date: '2026-05-31', cents: 100 },
      { date: '2026-06-01', cents: 300 },
      { date: '2026-06-02', cents: 900 },
      { date: '2026-06-03', cents: 200 },
    ];
    const ranges = periodBalanceRange(daily, [...periods, { start: '2026-07-01', end: '2026-07-31' }]);
    expect(ranges[0]).toEqual({ low: 100, high: 500, lowDate: '2026-05-31', highDate: '2026-05-30' });
    expect(ranges[1]).toEqual({ low: 200, high: 900, lowDate: '2026-06-03', highDate: '2026-06-02' });
    expect(ranges[2]).toBeNull();
  });

  it('median: odd picks the middle, even averages the two middles, empty is null', () => {
    expect(median([30, 10, 20])).toBe(20);
    expect(median([10, 40])).toBe(25);
    expect(median([])).toBeNull();
  });
});

describe('balanceProjection (the dashed expected path)', () => {
  it('walks the recurring costs and the payday to the period end, flat afterwards', () => {
    const recurrings = [
      rec({ amountCents: 1_500, dueDay: 20, catId: 'subs' }),
      rec({ amountCents: 1_000, dueDay: 25, catId: 'subs', active: 0 }),
      rec({ amountCents: 2_000, dueDay: 10, catId: 'subs' }),
    ];
    const path = balanceProjection(10_000, '2026-06-15', '2026-06-30', recurrings, { date: '2026-06-24', merchant: 'Demo Corp', amountCents: 50_000 }, SAME);
    expect(path).toEqual([
      { date: '2026-06-15', cents: 10_000 },
      { date: '2026-06-20', cents: 8_500 },
      { date: '2026-06-24', cents: 58_500 },
      { date: '2026-06-30', cents: 58_500 },
    ]);
  });

  it('an income recurring pays in — and claims its day, so the detected payday is not counted twice', () => {
    const recurrings = [rec({ amountCents: 40_000, dueDay: 24, catId: 'salary' })];
    const path = balanceProjection(10_000, '2026-06-15', '2026-06-30', recurrings, { date: '2026-06-24', merchant: 'Demo Corp', amountCents: 50_000 }, SAME);
    expect(path.map((p) => p.cents)).toEqual([10_000, 50_000, 50_000]);
  });

  it('a payday outside the period and a period already over add nothing', () => {
    expect(balanceProjection(1, '2026-06-15', '2026-06-30', [], { date: '2026-07-24', merchant: 'x', amountCents: 5 }, SAME)).toEqual([
      { date: '2026-06-15', cents: 1 },
      { date: '2026-06-30', cents: 1 },
    ]);
    expect(balanceProjection(1, '2026-06-30', '2026-06-30', [rec({})], null, SAME)).toEqual([{ date: '2026-06-30', cents: 1 }]);
  });

  it('a dollar cost is walked converted at the newest rate; without a rate it is left out and counted', () => {
    const recurrings = [rec({ amountCents: 12_50, currency: 'USD', dueDay: 20, catId: 'subs' }), rec({ amountCents: 20_00, dueDay: 25, catId: 'subs' })];
    const rated = inSpaceAt({ currency: 'EUR', book: datedBook({ '2026-06-01': { USD: 1.25 } }) });
    expect(balanceProjection(100_00, '2026-06-15', '2026-06-30', recurrings, null, rated).map((p) => p.cents)).toEqual([100_00, 90_00, 70_00, 70_00]);
    expect(projectionNotCounted(recurrings, '2026-06-15', '2026-06-30', rated)).toBe(0);
    // never 12.50 dollars taken off as if they were euro
    expect(balanceProjection(100_00, '2026-06-15', '2026-06-30', recurrings, null, SAME).map((p) => p.cents)).toEqual([100_00, 80_00, 80_00]);
    expect(projectionNotCounted(recurrings, '2026-06-15', '2026-06-30', SAME)).toBe(1);
    // a cost in the space's own currency needs no rate
    expect(projectionNotCounted([recurrings[1]], '2026-06-15', '2026-06-30', SAME)).toBe(0);
  });
});

describe('trendLabels (the period axis respects the period dates)', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => {
    const month = String(i + 1).padStart(2, '0');
    return { start: `2026-${month}-01`, end: `2026-${month}-28` };
  });

  it('periods on the 1st read as months — first, middle and last only', () => {
    const labels = trendLabels(twelve, 'month', 1, 'en-GB');
    expect(labels[0]).toBe('Jan');
    expect(labels[6]).toBe('Jul');
    expect(labels[11]).toBe('Dec');
    expect(labels.filter(Boolean)).toHaveLength(3);
  });

  it('a period that starts mid-month is named by its start date; weekly rhythms too', () => {
    const shifted = twelve.map((p) => ({ start: `${p.start.slice(0, 8)}21`, end: p.end }));
    expect(trendLabels(shifted, 'month', 21, 'en-GB')[0]).toBe('21 Jan');
    expect(trendLabels(twelve, 'week', 1, 'en-GB')[11]).toBe('1 Dec');
    expect(periodLabel(twelve[2], 'month', 1, 'en-GB')).toBe('Mar');
    expect(periodLabel(twelve[2], 'biweekly', 1, 'en-GB')).toBe('1 Mar');
  });
});
