import type { AccountRow, RecurringEvery } from '@/db/types';
import { LOCALES } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';

const PAYMENT_LABEL = { week: 'debts.perWeek', month: 'debts.perMonth', year: 'debts.perYear' } as const;

export const paymentLabelKey = (every?: RecurringEvery): (typeof PAYMENT_LABEL)[keyof typeof PAYMENT_LABEL] =>
  PAYMENT_LABEL[every ?? 'month'];

export type LoanFact = Readonly<{ key: 'original' | 'interest' | 'payment' | 'day'; label: string; value: string }>;

/** the terms a loan carries, typed in or stated by its bank, in the order its edit window asks for them; none for an account without any */
export function loanFacts(account: AccountRow, t: TFunc, lang: Lang, money: (cents: number) => string): LoanFact[] {
  const facts: LoanFact[] = [];
  if (account.originalCents) facts.push({ key: 'original', label: t('debts.original'), value: money(account.originalCents) });
  // 0% is a term too: only an absent rate says nothing
  if (typeof account.interestPctYear === 'number') {
    const pct = account.interestPctYear.toLocaleString(LOCALES[lang], { maximumFractionDigits: 10 });
    facts.push({ key: 'interest', label: t('debts.interest'), value: t('debts.aprValue', { pct }) });
  }
  if (account.paymentCents) {
    facts.push({ key: 'payment', label: t('debts.payment'), value: t(paymentLabelKey(account.paymentEvery), { amount: money(account.paymentCents) }) });
  }
  // a weekly plan has no day of the month
  if (account.paymentDay && account.paymentEvery !== 'week') facts.push({ key: 'day', label: t('debts.dueDay'), value: String(account.paymentDay) });
  return facts;
}
