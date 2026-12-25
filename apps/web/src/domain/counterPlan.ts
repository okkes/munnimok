import type { AccountRow, RecurringEvery, RecurringRow } from '@/db/types';
import { minorOfMajor } from '@/domain/currency';
import { convert } from '@/domain/fx';
import type { RateBook } from '@/domain/fx';
import { recurringCurrency } from '@/domain/recurring';

export interface CounterPlan {
  cents: number;
  /** a loan's own payment is in the account's currency; a recurring cost paid into it in the cost's own */
  currency: string;
  every: RecurringEvery;
  everyN?: number;
}

// #556: several "ING Loan" rows read alike, so the payment each takes tells them apart; a loan's own plan answers first,
// any other account answers with an active recurring paid into it (#274), whose amount is in the cost's own currency
export function counterPlanOf(
  account: Pick<AccountRow, 'id' | 'currency' | 'paymentCents' | 'paymentEvery' | 'paymentEveryN'>,
  recurrings: readonly Pick<RecurringRow, 'linkedAccountId' | 'active' | 'amountCents' | 'currency' | 'every' | 'everyN'>[],
  spaceCurrency: string,
): CounterPlan | undefined {
  if (account.paymentCents && account.paymentCents > 0) {
    return { cents: account.paymentCents, currency: account.currency, every: account.paymentEvery ?? 'month', everyN: account.paymentEveryN };
  }
  const rec = recurrings.find((r) => r.active === 1 && r.linkedAccountId === account.id && r.amountCents > 0);
  return rec ? { cents: rec.amountCents, currency: recurringCurrency(rec, spaceCurrency), every: rec.every, everyN: rec.everyN } : undefined;
}

const codeOf = (currency: string): string => currency.trim().toUpperCase();

/** the plan is this payment: the amount within 2 % (at least half a major unit of the plan's currency), compared in the
 *  plan's currency only. A payment in another one is converted at its date through `book`; with no book or no rate
 *  nothing is said either way (undefined) */
export function planFits(
  plan: CounterPlan,
  payment: { amountCents: number; currency: string; date: string },
  book: RateBook | null,
): boolean | undefined {
  let cents = Math.abs(payment.amountCents);
  if (codeOf(payment.currency) !== codeOf(plan.currency)) {
    if (!book || !codeOf(payment.currency)) return undefined;
    const out = convert({ cents, currency: payment.currency }, plan.currency, payment.date, book);
    if (out.kind === 'noRate') return undefined;
    cents = out.cents;
  }
  return Math.abs(cents - plan.cents) <= Math.max(minorOfMajor(0.5, plan.currency), Math.round(plan.cents * 0.02));
}

/** the last four characters of an account's number — "ING Loan" twice is two numbers */
export function accountTail(account: Pick<AccountRow, 'iban' | 'maskedNumber'>): string | undefined {
  const digits = (account.iban ?? account.maskedNumber ?? '').replaceAll(/[^0-9A-Za-z]/g, '');
  return digits.length >= 4 ? digits.slice(-4) : undefined;
}
