import { describe, expect, it } from 'vitest';
import type { AccountRow } from '@/db/types';
import { en } from '@/i18n/en';
import { nl } from '@/i18n/nl';
import { tr } from '@/i18n/tr';
import type { Lang, TFunc } from '@/i18n';
import { loanFacts } from './loanFacts';

const DICTS = { en, nl, tr };
const said = (lang: Lang): TFunc => (key, vars) =>
  Object.entries(vars ?? {}).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), DICTS[lang][key] as string);
const loan = (terms: Partial<AccountRow>) => ({ id: 'a', name: 'Loan', type: 'loan', currency: 'EUR', balanceCents: -100_000, ...terms }) as AccountRow;
const euros = (cents: number) => `€${(cents / 100).toFixed(2)}`;
const read = (terms: Partial<AccountRow>, lang: Lang = 'en') => loanFacts(loan(terms), said(lang), lang, euros).map((fact) => `${fact.key}: ${fact.label} = ${fact.value}`);

describe('#780: what an account sheet says about a loan', () => {
  it('names the four terms in the order the edit window asks for them', () => {
    expect(read({ originalCents: 500_000, interestPctYear: 7.4, paymentCents: 12_345, paymentEvery: 'month', paymentDay: 24 })).toEqual([
      'original: Original amount = €5000.00',
      'interest: Interest = 7.4% / year',
      'payment: Payment amount = €123.45 / month',
      'day: Due day = 24',
    ]);
  });

  it('says nothing for an account without terms, and leaves out only the ones that are missing', () => {
    expect(read({})).toEqual([]);
    expect(read({ interestPctYear: 5 })).toEqual(['interest: Interest = 5% / year']);
  });

  it('a loan at 0% says so; a weekly plan names no day of the month; "no fixed payment" names no amount', () => {
    expect(read({ interestPctYear: 0 })).toEqual(['interest: Interest = 0% / year']);
    expect(read({ paymentCents: 2_500, paymentEvery: 'week', paymentDay: 3 })).toEqual(['payment: Payment amount = €25.00 / week']);
    expect(read({ paymentCents: 0 })).toEqual([]);
  });

  it('the rate is written the way the language writes numbers', () => {
    expect(read({ interestPctYear: 7.4 }, 'nl')).toEqual(['interest: Rente = 7,4% / jaar']);
    expect(read({ interestPctYear: 7.4 }, 'tr')).toEqual(['interest: Faiz = yılda %7,4']);
  });
});
