import { describe, expect, it } from 'vitest';
import type { AccountRow, RecurringRow, SpaceRow, SpendSetAside, TxView } from '@/db/types';
import { SET_ASIDES_SET, SPEND_ACCOUNTS_SET, isDefaultSpendPick, isSpendAccount, safeToSpend } from './safeToSpend';
import type { SpaceLens } from './spaceLens';
import { NO_RATES, datedBook } from '@/test/rateBooks';
import { pickedFields, tickedFields } from '@/test/ticks';

const account = (id: string, type: AccountRow['type'], balanceCents: number, over: Partial<AccountRow> = {}): AccountRow => ({
  id,
  spaceId: 's1',
  name: id,
  type,
  source: 'manual',
  currency: 'EUR',
  balanceCents,
  fieldVersions: {},
  deleted: 0,
  ...over,
});

const rec = (over: Partial<RecurringRow>): RecurringRow => ({
  id: 'rent',
  spaceId: 's1',
  name: 'Rent',
  kind: 'fixed',
  amountCents: 85_000,
  every: 'month',
  dueDay: 20,
  active: 1,
  fieldVersions: {},
  deleted: 0,
  ...over,
});

const tx = (over: Partial<TxView>): TxView => ({
  id: Math.random().toString(36).slice(2),
  spaceId: 's1',
  accountId: 'main',
  date: '2026-07-01',
  amountCents: -1000,
  currency: 'EUR',
  merchant: 'X',
  txType: 'expense',
  needsReview: 0,
  fieldVersions: {},
  deleted: 0,
  ...over,
});

type Space = Pick<SpaceRow, 'periodType' | 'periodDay' | 'spendAccounts' | `spendAccounts/${string}` | `setAsides/${string}`>;
const MONTH: Space = { periodType: 'month', periodDay: 1 };
const TODAY = '2026-07-10';
const NO_PLAN = null;
const EUR: SpaceLens = { currency: 'EUR', book: NO_RATES };
const held = (over: Partial<Record<SpendSetAside, number>> = {}): Record<SpendSetAside, number> => ({
  goals: 0,
  events: 0,
  expenses: 0,
  budgets: 0,
  ahead: 0,
  ...over,
});

const main = account('main', 'checking', 150_000);
const wallet = account('wallet', 'cash', 2_000, { defaultFor: 'cash' });
const savings = account('savings', 'savings', 900_000);
const card = account('card', 'credit', -20_000, { paymentCents: 20_000, paymentDay: 25 });
const carLoan = account('car', 'loan', -500_000, { paymentCents: 25_000, paymentDay: 15 });

const run = (over: Partial<Parameters<typeof safeToSpend>[0]> = {}) =>
  safeToSpend({ accounts: [main, wallet, savings], space: MONTH, recurrings: [], txs: [], held: NO_PLAN, today: TODAY, lens: EUR, ...over });

describe('safe to spend — the accounts (#541)', () => {
  it('sums every checking and cash account until the space picks its own', () => {
    const result = run({ accounts: [main, wallet, savings, card, account('old', 'checking', 99_999, { archived: 1 })] })!;
    expect(result.accounts.map((a) => a.id)).toEqual(['main', 'wallet']);
    expect(result.balanceCents).toBe(152_000);
  });

  it('#656: an account whose bank states no balance adds nothing, and the total stays a number', () => {
    const blank = account('blank', 'checking', undefined as unknown as number);
    expect(run({ accounts: [main, wallet, blank] })!.balanceCents).toBe(152_000);
  });

  it('a picked list wins — savings and a credit card count once picked, what is owed taking off', () => {
    const result = run({ accounts: [main, wallet, savings, card], space: { ...MONTH, ...pickedFields(SPEND_ACCOUNTS_SET, ['main', 'card']) } })!;
    expect(result.accounts.map((a) => a.id)).toEqual(['main', 'card']);
    expect(result.balanceCents).toBe(130_000);
    expect(isSpendAccount(savings, pickedFields(SPEND_ACCOUNTS_SET, ['savings']))).toBe(true);
    expect(isSpendAccount(carLoan, pickedFields(SPEND_ACCOUNTS_SET, ['car']))).toBe(false);
  });

  it('a pick that equals the default is no pick, so later accounts join by themselves', () => {
    expect(isDefaultSpendPick(new Set(['main', 'wallet']), [main, wallet, savings])).toBe(true);
    expect(isDefaultSpendPick(new Set(['main']), [main, wallet, savings])).toBe(false);
    expect(isDefaultSpendPick(new Set(['main', 'wallet', 'savings']), [main, wallet, savings])).toBe(false);
  });

  it('says nothing without an account money is spent from; an emptied pick sums nothing', () => {
    expect(run({ accounts: [carLoan, account('broker', 'brokerage', 10_000)] })).toBeNull();
    const emptied = run({ space: { ...MONTH, ...pickedFields(SPEND_ACCOUNTS_SET, ['gone']) } })!;
    expect(emptied.accounts).toEqual([]);
    expect(emptied.balanceCents).toBe(0);
  });
});

describe('safe to spend — the hard facts', () => {
  it('a recurring cost still due before the period ends comes off, with its date', () => {
    const result = run({ recurrings: [rec({}), rec({ id: 'gym', name: 'Gym', amountCents: 3_000, dueDay: 5 })] })!;
    expect(result.dues).toEqual([{ kind: 'recurring', id: 'rent', name: 'Rent', dates: ['2026-07-20'], cents: 85_000 }]);
    expect(result.dueCents).toBe(85_000);
    expect(result.cents).toBe(152_000 - 85_000);
  });

  it('a cost paid early this period is no longer due; a stopped one never is', () => {
    const paidEarly = tx({ date: '2026-07-08', amountCents: -85_000, recurringId: 'rent' });
    expect(run({ recurrings: [rec({})], txs: [paidEarly] })!.dues).toEqual([]);
    expect(run({ recurrings: [rec({ active: 0 })] })!.dues).toEqual([]);
  });

  it('every occurrence still ahead counts — a weekly cost in a monthly period — the payments covering the nearest first', () => {
    const weekly = rec({ id: 'box', name: 'Veg box', amountCents: 2_500, every: 'week', since: '2026-07-02', dueDay: 1 });
    const paidOn = (date: string) => tx({ date, amountCents: -2_500, recurringId: 'box' });
    const result = run({ recurrings: [weekly], txs: [paidOn('2026-07-02')] })!;
    expect(result.dues[0]).toMatchObject({ dates: ['2026-07-16', '2026-07-23', '2026-07-30'], cents: 7_500 });
    const early = run({ recurrings: [weekly], txs: [paidOn('2026-07-02'), paidOn('2026-07-09'), paidOn('2026-07-10')] })!;
    expect(early.dues[0]).toMatchObject({ dates: ['2026-07-23', '2026-07-30'], cents: 5_000 });
  });

  it('a payment booked just after the period began paid the occurrence before it — this period’s own stays due', () => {
    // the 31st of October was a Saturday: the bank took the rent on Monday the 2nd
    const endOfMonth = rec({ dueDay: 31 });
    const late = tx({ date: '2026-11-02', amountCents: -85_000, recurringId: 'rent' });
    const result = run({ recurrings: [endOfMonth], txs: [late], today: '2026-11-09' })!;
    expect(result.dues).toEqual([{ kind: 'recurring', id: 'rent', name: 'Rent', dates: ['2026-11-30'], cents: 85_000 }]);
    expect(result.cents).toBe(152_000 - 85_000);
    const onTime = tx({ date: '2026-10-30', amountCents: -85_000, recurringId: 'rent' });
    expect(run({ recurrings: [endOfMonth], txs: [onTime, late], today: '2026-11-09' })!.dues).toEqual([]);
    const first = rec({ dueDay: 1 });
    const dayBefore = tx({ date: '2026-10-31', amountCents: -85_000, recurringId: 'rent' });
    expect(run({ recurrings: [first], txs: [dayBefore], today: '2026-11-01' })!.dues).toEqual([]);
  });

  it('a payment covers its occurrence whatever it came to — an estimate paid for less leaves nothing listed', () => {
    const energy = rec({ id: 'energy', name: 'Energy', amountCents: 5_000, dueDay: 25 });
    const lower = tx({ date: '2026-11-20', amountCents: -4_500, recurringId: 'energy' });
    expect(run({ recurrings: [energy], txs: [lower], today: '2026-11-21' })!.dues).toEqual([]);
  });

  it('a loan’s payments are matched the same way: last period’s, booked late, leaves this period’s due', () => {
    const endOfMonthLoan = account('car', 'loan', -500_000, { paymentCents: 25_000, paymentDay: 31 });
    const late = tx({ date: '2026-11-02', amountCents: -25_000, linkedAccountId: 'car' });
    const result = run({ accounts: [main, wallet, endOfMonthLoan], txs: [late], today: '2026-11-09' })!;
    expect(result.dues).toEqual([{ kind: 'loan', id: 'car', name: 'car', dates: ['2026-11-30'], cents: 25_000 }]);
  });

  it('a loan payment still due comes off; one paid this period, or a loan among the picked accounts, does not', () => {
    const due = run({ accounts: [main, wallet, carLoan] })!;
    expect(due.dues).toEqual([{ kind: 'loan', id: 'car', name: 'car', dates: ['2026-07-15'], cents: 25_000 }]);
    const paid = tx({ date: '2026-07-03', amountCents: -25_000, linkedAccountId: 'car' });
    expect(run({ accounts: [main, wallet, carLoan], txs: [paid] })!.dues).toEqual([]);
    expect(run({ accounts: [main, card], space: { ...MONTH, ...pickedFields(SPEND_ACCOUNTS_SET, ['main', 'card']) } })!.dues).toEqual([]);
    expect(run({ accounts: [main, card] })!.dues.map((d) => d.id)).toEqual(['card']);
  });

  it('a transfer to a picked account is no cost; a recurring payment to a loan with a plan is listed once, as the loan', () => {
    const toSavings = rec({ id: 'save', name: 'Savings', amountCents: 10_000, dueDay: 25, linkedAccountId: 'savings' });
    expect(run({ recurrings: [toSavings] })!.dues.map((d) => d.id)).toEqual(['save']);
    expect(run({ recurrings: [toSavings], space: { ...MONTH, ...pickedFields(SPEND_ACCOUNTS_SET, ['main', 'savings']) } })!.dues).toEqual([]);
    const loanRec = rec({ id: 'carrec', name: 'Car payment', amountCents: 25_000, dueDay: 15, linkedAccountId: 'car' });
    expect(run({ accounts: [main, carLoan], recurrings: [loanRec] })!.dues.map((d) => d.id)).toEqual(['car']);
  });

  it('the window is the space’s own period: a period from the 21st ends on the 20th', () => {
    const result = run({ space: { periodType: 'month', periodDay: 21 }, recurrings: [rec({ dueDay: 15 }), rec({ id: 'late', name: 'Late', dueDay: 25 })] })!;
    expect(result.period).toEqual({ start: '2026-06-21', end: '2026-07-20' });
    expect(result.dues.map((d) => d.id)).toEqual(['rent']);
    expect(result.days).toBe(11);
  });
});

describe('safe to spend — the plan’s set-asides', () => {
  it('offers nothing while the space plans nothing', () => {
    expect(run()!.setAsides).toEqual([]);
  });

  it('only the picked set-asides come off; the rest stay on offer with their amounts', () => {
    const result = run({
      space: { ...MONTH, ...tickedFields(SET_ASIDES_SET, ['goals', 'ahead']) },
      held: held({ goals: 20_000, events: 5_000, expenses: 40_000, ahead: 30_000 }),
    })!;
    expect(result.setAsides).toEqual([
      { kind: 'goals', cents: 20_000, picked: true },
      { kind: 'events', cents: 5_000, picked: false },
      { kind: 'expenses', cents: 40_000, picked: false },
      { kind: 'budgets', cents: 0, picked: false },
      { kind: 'ahead', cents: 30_000, picked: true },
    ]);
    expect(result.setAsideCents).toBe(50_000);
    expect(result.cents).toBe(152_000 - 50_000);
  });

  it('a fully planned period no longer leaves nothing: the result is what the facts and the picks leave, per day', () => {
    const result = run({ recurrings: [rec({})], held: held({ expenses: 152_000 }) })!;
    expect(result.cents).toBe(67_000);
    // Jul 10 – Jul 31, both counted
    expect(result.days).toBe(22);
    expect(result.perDayCents).toBe(Math.floor(67_000 / 22));
  });
});

describe('safe to spend — accounts in another currency', () => {
  // a balance converts at the newest fixing, not at an older one
  const book = datedBook({ '2026-06-01': { USD: 4, JPY: 100, KWD: 1 }, '2026-07-09': { USD: 2, JPY: 200, KWD: 0.5 } });
  const lens: SpaceLens = { currency: 'EUR', book };

  it('a balance in dollars counts at the newest rate and marks the figure as an estimate', () => {
    const result = run({ lens, accounts: [main, account('usd', 'checking', 10_000, { currency: 'USD' })] })!;
    expect(result.balanceCents).toBe(150_000 + 5_000);
    expect(result.estimated).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.accounts.find((a) => a.id === 'usd')).toMatchObject({ balanceCents: 5_000, currency: 'USD' });
  });

  it('an account with no rate is left out of the figure and named as missing', () => {
    const result = run({ lens, accounts: [main, account('chf', 'checking', 40_000, { currency: 'CHF' })] })!;
    expect(result.balanceCents).toBe(150_000);
    expect(result.accounts.map((a) => a.id)).toEqual(['main']);
    expect(result.estimated).toBe(false);
    expect(result.missing).toEqual(['chf']);
  });

  it('a wallet whose bank names no currency ("XXX") counts as it stands: no estimate and nothing missing', () => {
    const result = run({ lens, accounts: [main, account('wallet', 'checking', 2_500, { currency: 'XXX' })] })!;
    expect(result.balanceCents).toBe(150_000 + 2_500);
    expect(result.estimated).toBe(false);
    expect(result.missing).toEqual([]);
  });

  it('yen and dinar balances convert from their own minor units', () => {
    const yen = account('jpy', 'checking', 20_000, { currency: 'JPY' });
    const dinar = account('kwd', 'cash', 5_000, { currency: 'KWD' });
    // 20,000 yen = 100 euro; 5.000 dinar = 10 euro
    expect(run({ lens, accounts: [main, yen, dinar] })!.balanceCents).toBe(150_000 + 10_000 + 1_000);
  });

  it('a loan payment in dollars comes off converted', () => {
    const usdLoan = account('car', 'loan', -500_000, { currency: 'USD', paymentCents: 50_000, paymentDay: 15 });
    const result = run({ lens, accounts: [main, usdLoan] })!;
    expect(result.dues).toEqual([{ kind: 'loan', id: 'car', name: 'car', dates: ['2026-07-15'], cents: 25_000 }]);
    expect(result.estimated).toBe(true);
  });

  it('a recurring cost in dollars comes off at the newest rate, marked; one in a currency without a rate stays out and is named', () => {
    const result = run({ lens, recurrings: [rec({ currency: 'USD', amountCents: 2_000 }), rec({ id: 'gym', name: 'Gym', currency: 'CHF', amountCents: 3_000 })] })!;
    expect(result.dues).toEqual([{ kind: 'recurring', id: 'rent', name: 'Rent', dates: ['2026-07-20'], cents: 1_000 }]);
    expect(result.estimated).toBe(true);
    expect(result.missing).toEqual(['gym']);
    // a yen cost converts from its own minor units: 4,000 yen = 20 euro
    expect(run({ lens, recurrings: [rec({ currency: 'JPY', amountCents: 4_000 })] })!.dueCents).toBe(2_000);
  });

  it('a space whose accounts are all in its own currency reads as before, with no mark', () => {
    const result = run({ lens })!;
    expect(result.balanceCents).toBe(152_000);
    expect(result.estimated).toBe(false);
    expect(result.missing).toEqual([]);
  });
});
