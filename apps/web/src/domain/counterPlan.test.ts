import { describe, expect, it } from 'vitest';
import { accountTail, counterPlanOf, planFits } from './counterPlan';
import type { RateBook } from './fx';

const pay = (amountCents: number, currency: string) => ({ amountCents, currency, date: '2026-12-01' });

describe('#556 what a counterparty account is regularly paid', () => {
  it('a loan answers with its own payment plan, rhythm included', () => {
    expect(counterPlanOf({ id: 'l1', currency: 'EUR', paymentCents: 5520, paymentEvery: 'month' }, [], 'EUR')).toEqual({
      cents: 5520,
      currency: 'EUR',
      every: 'month',
      everyN: undefined,
    });
    // no rhythm stored: monthly, the loan default
    expect(counterPlanOf({ id: 'l1', currency: 'EUR', paymentCents: 5520 }, [], 'EUR')?.every).toBe('month');
  });

  it('any other account answers with an active recurring cost paid into it', () => {
    const recs = [
      { linkedAccountId: 'pot', active: 0 as const, amountCents: 9999, every: 'month' as const },
      { linkedAccountId: 'pot', active: 1 as const, amountCents: 20000, every: 'week' as const, everyN: 2 },
    ];
    expect(counterPlanOf({ id: 'pot', currency: 'EUR' }, recs, 'EUR')).toEqual({ cents: 20000, currency: 'EUR', every: 'week', everyN: 2 });
    expect(counterPlanOf({ id: 'other', currency: 'EUR' }, recs, 'EUR')).toBeUndefined();
  });

  it('a payment fits a plan within 2 % — at least half a euro', () => {
    const plan = { cents: 5520, currency: 'EUR', every: 'month' as const };
    expect(planFits(plan, pay(-5520, 'EUR'), null)).toBe(true);
    expect(planFits(plan, pay(-5569, 'EUR'), null)).toBe(true);
    expect(planFits(plan, pay(-6324, 'EUR'), null)).toBe(false);
    expect(planFits({ cents: 1000, currency: 'EUR', every: 'month' }, pay(-1049, 'EUR'), null)).toBe(true);
  });

  it('the least slack is half a major unit of the plan currency: one yen, half a dinar', () => {
    expect(planFits({ cents: 1000, currency: 'JPY', every: 'month' }, pay(-1020, 'JPY'), null)).toBe(true);
    expect(planFits({ cents: 1000, currency: 'JPY', every: 'month' }, pay(-1049, 'JPY'), null)).toBe(false);
    expect(planFits({ cents: 10, currency: 'JPY', every: 'month' }, pay(-11, 'JPY'), null)).toBe(true);
    expect(planFits({ cents: 10, currency: 'JPY', every: 'month' }, pay(-12, 'JPY'), null)).toBe(false);
    expect(planFits({ cents: 10_000, currency: 'KWD', every: 'month' }, pay(-10_499, 'KWD'), null)).toBe(true);
    expect(planFits({ cents: 10_000, currency: 'KWD', every: 'month' }, pay(-10_501, 'KWD'), null)).toBe(false);
  });

  it('a recurring cost paid into an account is in its own currency, and one that names none in the space\'s, whatever the account\'s', () => {
    const recs = [{ linkedAccountId: 'pot', active: 1 as const, amountCents: 20_000, every: 'month' as const }];
    expect(counterPlanOf({ id: 'pot', currency: 'USD' }, recs, 'EUR')).toMatchObject({ cents: 20_000, currency: 'EUR' });
    const inPounds = recs.map((rec) => ({ ...rec, currency: 'GBP' }));
    expect(counterPlanOf({ id: 'pot', currency: 'USD' }, inPounds, 'EUR')).toMatchObject({ cents: 20_000, currency: 'GBP' });
    expect(counterPlanOf({ id: 'loan', currency: 'USD', paymentCents: 5_000 }, recs, 'EUR')).toMatchObject({ cents: 5_000, currency: 'USD' });
  });

  it('a payment in another currency is compared in the plan\'s at its date, or not at all without a rate', () => {
    const plan = { cents: 8_000, currency: 'EUR', every: 'month' as const };
    const book: RateBook = { between: (from, to) => (from === 'USD' && to === 'EUR' ? { rate: 0.8, on: '2026-11-30', source: 'ECB' } : null) };
    expect(planFits(plan, pay(-10_000, 'USD'), book)).toBe(true);
    expect(planFits(plan, pay(-12_000, 'USD'), book)).toBe(false);
    // 8,000 dollars-cents is never 8,000 euro-cents: without a rate nothing is said either way
    expect(planFits(plan, pay(-8_000, 'USD'), null)).toBeUndefined();
    expect(planFits(plan, pay(-8_000, 'USD'), { between: () => null })).toBeUndefined();
    expect(planFits(plan, pay(-8_000, 'EUR'), null)).toBe(true);
  });

  it('the number\'s last four tell two look-alike accounts apart', () => {
    expect(accountTail({ iban: 'NL00 TEST 0000 0086 90' })).toBe('8690');
    expect(accountTail({ maskedNumber: '5248********7201' })).toBe('7201');
    expect(accountTail({})).toBeUndefined();
  });
});
