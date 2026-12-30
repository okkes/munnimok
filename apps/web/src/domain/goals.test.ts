import { describe, expect, it } from 'vitest';
import type { AccountRow, GoalRow, TxView } from '@/db/types';
import { pickedFields } from '@/test/ticks';
import {
  GOAL_POOL_SET,
  cashOutCandidates,
  cashOutCents,
  cashOutSet,
  goalCashOutsIn,
  goalOverview,
  goalPaidTxs,
  goalsAllocated,
  poolAfterCashOut,
  purchaseCandidates,
  monthsLeft,
  paceCentsPerPeriod,
  periodUnitKey,
  periodsLeft,
  poolAccounts,
  savingsTotal,
  cashOutFields,
  cashOutOf,
} from './goals';
import type { SpaceLens } from './spaceLens';
import { NO_RATES, datedBook } from '@/test/rateBooks';

const EUR: SpaceLens = { currency: 'EUR', book: NO_RATES };

const account = (partial: Partial<AccountRow>): AccountRow =>
  ({
    id: 'a',
    spaceId: 's1',
    name: 'Savings',
    type: 'savings',
    source: 'manual',
    currency: 'EUR',
    balanceCents: 0,
    deleted: 0,
    fieldVersions: {},
    ...partial,
  }) as AccountRow;

describe('#368: the savings pool behind the goals', () => {
  const accounts = [
    account({ id: 'manual', balanceCents: 50_000 }),
    account({ id: 'linked', source: 'connector', balanceCents: 20_000 }),
    account({ id: 'imported', source: 'camt053', balanceCents: 10_000 }),
    account({ id: 'gone', balanceCents: 99_999, archived: 1 }),
    account({ id: 'checking', type: 'checking', balanceCents: 99_999 }),
  ];

  it('with nothing picked every live savings account feeds the pool — manual, linked and imported alike', () => {
    expect(poolAccounts(accounts, undefined).map((a) => a.id)).toEqual(['manual', 'linked', 'imported']);
    expect(savingsTotal(accounts, EUR)).toEqual({ cents: 80_000, estimated: false, missing: [] });
  });

  it('a picked list narrows the pool to those accounts; an empty pick is an empty pool', () => {
    expect(savingsTotal(accounts, EUR, pickedFields(GOAL_POOL_SET, ['linked', 'checking'])).cents).toBe(20_000);
    expect(savingsTotal(accounts, EUR, pickedFields(GOAL_POOL_SET, [])).cents).toBe(0);
  });

  it('the overview reads the pool; a pool that shrank under its goals goes negative', () => {
    const goal = { id: 'g', spaceId: 's1', name: 'g', targetCents: 100_000, allocatedCents: 60_000, deleted: 0, fieldVersions: {} } as never;
    expect(goalOverview([goal], accounts, EUR, pickedFields(GOAL_POOL_SET, ['manual'])).unallocatedCents).toBe(-10_000);
    expect(goalOverview([goal], accounts, EUR, undefined).unallocatedCents).toBe(20_000);
  });

  it('months left only needs the target date', () => {
    expect(monthsLeft({ targetDate: '2026-12-01' }, '2026-09-29')).toBe(3);
  });

  it('user 2026-10-04: the pace counts the space’s periods, this one and the one holding the deadline both', () => {
    const monthly = { periodType: 'month' as const, periodDay: 1 };
    expect(periodsLeft(monthly, '2026-11-15', '2026-10-04')).toBe(2);
    expect(periodsLeft(monthly, '2026-10-20', '2026-10-04')).toBe(1);
    expect(periodsLeft(monthly, '2027-01-02', '2026-10-04')).toBe(4);
    // a space that counts from the 25th: 4 October sits in the period that started 25 September
    const fromThe25th = { periodType: 'month' as const, periodDay: 25 };
    expect(periodsLeft(fromThe25th, '2026-11-01', '2026-10-04')).toBe(2);
    expect(periodsLeft(fromThe25th, '2026-10-20', '2026-10-04')).toBe(1);
    expect(periodsLeft({ periodType: 'week', periodDay: 1 }, '2026-10-20', '2026-10-04')).toBe(4);
    // the space not loaded yet reads as monthly from the 1st; undated is undated
    expect(periodsLeft(undefined, '2026-11-15', '2026-10-04')).toBe(2);
    expect(periodsLeft(monthly, undefined, '2026-10-04')).toBeNull();

    const goal = (over: Partial<GoalRow>): GoalRow => ({ id: 'g', spaceId: 's1', name: 'g', targetCents: 100_000, allocatedCents: 0, deleted: 0, fieldVersions: {}, ...over }) as GoalRow;
    expect(paceCentsPerPeriod(goal({ targetDate: '2026-11-15' }), monthly, '2026-10-04')).toBe(50_000);
    expect(paceCentsPerPeriod(goal({ targetDate: '2026-11-15', allocatedCents: 100_000 }), monthly, '2026-10-04')).toBe(0);
    expect(paceCentsPerPeriod(goal({}), monthly, '2026-10-04')).toBeNull();
    expect(periodUnitKey('week')).toBe('goals.unitWeek');
    expect(periodUnitKey('biweekly')).toBe('goals.unitBiweekly');
    expect(periodUnitKey('custom')).toBe('goals.unitPeriod');
    expect(periodUnitKey(undefined)).toBe('goals.unitMonth');
    expect(monthsLeft({}, '2026-09-29')).toBeNull();
  });
});

describe('#455: cashing out a reached goal', () => {
  const row = (partial: Partial<TxView>): TxView =>
    ({ id: 'x', spaceId: 's1', accountId: 'checking', date: '2026-10-12', amountCents: -1_000, currency: 'EUR', merchant: 'M', txType: 'expense', needsReview: 0, deleted: 0, fieldVersions: {}, ...partial }) as TxView;
  const savings = account({ id: 'savings', balanceCents: 200_000 });
  const checking = account({ id: 'checking', type: 'checking', name: 'Checking' });
  const accounts = [savings, checking];
  const out = row({ id: 'out', accountId: 'savings', amountCents: -1_800_000, txType: 'saving', catId: 'savingWithdraw', transferPeerId: 'in' });
  const inLeg = row({ id: 'in', accountId: 'checking', amountCents: 1_800_000, txType: 'transfer', catId: 'transferIn', transferPeerId: 'out' });
  const goal = (over: Partial<GoalRow>): GoalRow =>
    ({ id: 'car', spaceId: 's1', name: 'Car', targetCents: 2_000_000, allocatedCents: 2_000_000, deleted: 0, fieldVersions: {}, ...over }) as GoalRow;
  const cashed = goal({ archived: 1, ...cashOutFields('2026-10-14', ['out']) });

  it('the overview keeps both legs of a cashed-out pair out — the link may point either way', () => {
    expect([...cashOutSet([cashed], [out, inLeg])].sort()).toEqual(['in', 'out']);
    const oneWay = { ...inLeg, transferPeerId: undefined };
    expect([...cashOutSet([cashed], [out, oneWay])].sort()).toEqual(['in', 'out']);
    expect(cashOutSet([{ ...cashed, deleted: 1 }], [out, inLeg]).size).toBe(0);
    // undone here while another device still named a payment: nothing is cashed out
    expect(cashOutSet([{ ...cashed, cashedOut: null }], [out, inLeg]).size).toBe(0);
    expect(cashOutOf({ ...cashed, cashedOut: null })).toBeNull();
  });

  it('what left savings for the goal, per period — the money of the rows still there', () => {
    expect(cashOutCents(cashed, [out, inLeg], EUR).cents).toBe(1_800_000);
    expect(cashOutCents(cashed, [{ ...out, deleted: 1 }], EUR).cents).toBe(0);
    const october = { start: '2026-10-01', end: '2026-10-31' };
    expect(goalCashOutsIn([cashed, goal({ id: 'trip' })], [out, inLeg], october, EUR)).toEqual([{ goal: cashed, cents: 1_800_000, estimated: false, missing: [] }]);
    expect(goalCashOutsIn([cashed], [out, inLeg], { start: '2026-11-01', end: '2026-11-30' }, EUR)).toEqual([]);
  });

  it('the picker offers money that left the pool — one leg per pair, newest first; fees, reserved and taken rows stay out', () => {
    const fee = row({ id: 'fee', accountId: 'savings', amountCents: -250, txType: 'saving', catId: 'savingFees', date: '2026-10-01' });
    const reserved = row({ id: 'res', accountId: 'savings', amountCents: -50_000, txType: 'saving', catId: 'savingWithdraw', pending: 1 });
    const direct = row({ id: 'direct', accountId: 'savings', amountCents: -40_000, catId: 'electronics', date: '2026-10-13' });
    const bare = row({ id: 'bare', accountId: 'checking', amountCents: 30_000, txType: 'saving', catId: 'savingWithdraw', date: '2026-09-20' });
    const deposit = row({ id: 'dep', accountId: 'checking', amountCents: -20_000, txType: 'saving', catId: 'savingDeposit' });
    const old = row({ id: 'old', accountId: 'savings', amountCents: -10_000, txType: 'saving', catId: 'savingWithdraw', date: '2025-08-01' });
    const all = [out, inLeg, fee, reserved, direct, bare, deposit, old];
    const picks = cashOutCandidates(all, accounts, undefined, [], '2026-10-20');
    expect(picks.map((t) => t.id)).toEqual(['direct', 'out', 'bare']);
    expect(cashOutCandidates(all, accounts, undefined, [cashed], '2026-10-20').map((t) => t.id)).toEqual(['direct', 'bare']);
    expect(cashOutCandidates(all, accounts, pickedFields(GOAL_POOL_SET, []), [], '2026-10-20').map((t) => t.id)).toEqual(['bare']);
  });

  it('what the money bought is picked from the spending outside the pool — newest first; moves, income, reserved rows and another goal’s purchase stay out', () => {
    const car = row({ id: 'car', amountCents: -1_800_000, catId: 'transport', date: '2026-10-13' });
    const lunch = row({ id: 'lunch', amountCents: -1_500, catId: 'food', date: '2026-10-14' });
    const reserved = row({ id: 'res', amountCents: -9_000, pending: 1 });
    const salary = row({ id: 'sal', amountCents: 300_000, txType: 'income' });
    const toLoan = row({ id: 'loan', amountCents: -20_000, txType: 'debtPayment', linkedAccountId: 'mortgage' });
    const fromSavings = row({ id: 'direct', accountId: 'savings', amountCents: -40_000, catId: 'electronics' });
    const ancient = row({ id: 'old', amountCents: -5_000, date: '2025-08-01' });
    const all = [car, lunch, reserved, salary, toLoan, fromSavings, ancient, out, inLeg];
    expect(purchaseCandidates(all, accounts, undefined, [], '2026-10-20').map((t) => t.id)).toEqual(['lunch', 'car']);
    const bought = goal({ id: 'car', archived: 1, ...cashOutFields('2026-10-14', ['out'], ['car']) });
    expect(purchaseCandidates(all, accounts, undefined, [bought], '2026-10-20').map((t) => t.id)).toEqual(['lunch']);
    expect(purchaseCandidates(all, accounts, undefined, [bought], '2026-10-20', 'car').map((t) => t.id)).toEqual(['lunch', 'car']);
  });

  it('every row a goal answers for names its goal: what left savings and what that bought', () => {
    const bought = goal({ archived: 1, ...cashOutFields('2026-10-14', ['out'], ['car']) });
    const paid = goalPaidTxs([bought, goal({ id: 'trip' }), goal({ id: 'gone', deleted: 1, ...cashOutFields('2026-10-14', ['x']) })]);
    expect([...paid]).toEqual([['out', 'car'], ['car', 'car']]);
  });

  it('the pool after a cash-out: the goal lets go of what it held — more than that comes out of the unallocated savings, below zero when they run out', () => {
    // €2,000 in savings after the withdrawal; this goal held 20,000, another holds 1,500
    const others = [goal({}), goal({ id: 'trip', allocatedCents: 150_000 })];
    const pool = [account({ id: 'savings', balanceCents: 200_000 })];
    expect(goalOverview(others, pool, EUR).unallocatedCents).toBe(-1_950_000);
    expect(poolAfterCashOut(others[0], others, pool, EUR).cents).toBe(50_000);
    // €1,000 left: the other goal's 1,500 no longer fits — the pool reads −500 and the other goal keeps its money
    expect(poolAfterCashOut(others[0], others, [account({ id: 'savings', balanceCents: 100_000 })], EUR).cents).toBe(-50_000);
  });
});

describe('a goal holds what was put into it', () => {
  it('each goal sums its own contributions, whatever its stored total says; a goal with none holds nothing', () => {
    const goals = [{ id: 'trip', allocatedCents: 999 }, { id: 'car', allocatedCents: 5 }];
    const contributions = [
      { goalId: 'trip', amountCents: 10_000 },
      { goalId: 'trip', amountCents: -2_500 },
      { goalId: 'other', amountCents: 700 },
    ];
    expect(goalsAllocated(goals, contributions)).toEqual([
      { id: 'trip', allocatedCents: 7_500 },
      { id: 'car', allocatedCents: 0 },
    ]);
  });
});

describe('the savings pool in the space currency', () => {
  // a balance converts at the newest fixing; a cash-out at its own day's
  const book = datedBook({ '2026-10-01': { USD: 1.25, JPY: 160, KWD: 0.25 }, '2026-12-01': { USD: 2, JPY: 200, KWD: 0.5 } });
  const lens: SpaceLens = { currency: 'EUR', book };
  const g = { id: 'g', spaceId: 's1', name: 'g', targetCents: 100_000, allocatedCents: 30_000, deleted: 0, fieldVersions: {} } as never;

  it('a savings account in dollars counts at the newest rate and marks the pool as an estimate', () => {
    const pool = [account({ id: 'eur', balanceCents: 10_000 }), account({ id: 'usd', currency: 'USD', balanceCents: 40_000 })];
    expect(goalOverview([g], pool, lens)).toEqual({ savedCents: 30_000, allocatedCents: 30_000, unallocatedCents: 0, estimated: true, missing: [] });
  });

  it('a savings account with no rate is left out and named as missing', () => {
    const pool = [account({ id: 'eur', balanceCents: 10_000 }), account({ id: 'chf', currency: 'CHF', balanceCents: 40_000 })];
    expect(goalOverview([g], pool, lens)).toMatchObject({ savedCents: 10_000, unallocatedCents: -20_000, estimated: false, missing: ['chf'] });
    expect(poolAfterCashOut(g, [g], pool, lens)).toEqual({ cents: 10_000, estimated: false, missing: ['chf'] });
  });

  it('yen and dinar balances convert from their own minor units', () => {
    // 20,000 yen = 100 euro; 5.000 dinar = 10 euro
    const pool = [account({ id: 'jpy', currency: 'JPY', balanceCents: 20_000 }), account({ id: 'kwd', currency: 'KWD', balanceCents: 5_000 })];
    expect(savingsTotal(pool, lens).cents).toBe(11_000);
  });

  it('a cash-out in dollars counts at the rate of its own day', () => {
    const cashed = { id: 'car', deleted: 0 as const, ...cashOutFields('2026-10-14', ['out']) };
    const out = { id: 'out', amountCents: -12_500, currency: 'USD', date: '2026-10-14', deleted: 0 as const };
    expect(cashOutCents(cashed, [out], lens)).toEqual({ cents: 10_000, estimated: true, missing: [] });
  });

  it('a pool all in the space currency reads as before, with no mark', () => {
    expect(goalOverview([g], [account({ id: 'eur', balanceCents: 50_000 })], lens)).toEqual({ savedCents: 50_000, allocatedCents: 30_000, unallocatedCents: 20_000, estimated: false, missing: [] });
  });
});
