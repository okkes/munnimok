import { describe, expect, it } from 'vitest';
import { amountProblem, amountSays } from './amountProblem';
import type { TFunc } from '@/i18n';
import { en } from '@/i18n/en';

const t = ((key: keyof typeof en) => en[key]) as TFunc;

describe('what is wrong with an amount field', () => {
  it.each([
    ['', 'EUR', 'missing'],
    ['  ', 'EUR', 'missing'],
    [',', 'EUR', 'unreadable'],
    ['1.2.3', 'EUR', 'unreadable'],
    ['5.50', 'JPY', 'tooFine'],
    ['0.125', 'EUR', 'tooFine'],
    ['0', 'EUR', 'range'],
    ['0.00', 'EUR', 'range'],
    ['5.50', 'EUR', null],
    ['550', 'JPY', null],
    ['1.234', 'KWD', null],
    ['1,234', 'KWD', 'twoWays'],
    ['1,234', 'EUR', null],
  ] as const)('"%s" in %s: %s', (text, currency, problem) => {
    expect(amountProblem(text, { currency, lang: 'en' })).toBe(problem);
  });

  it.each([
    ['aboveZero', 'range', 'range'],
    ['zeroToo', null, 'range'],
    ['anySign', null, null],
  ] as const)('a field that takes %s: zero is %s, below it %s', (allows, zero, below) => {
    for (const [currency, lang, nothing] of [['EUR', 'en', '0.00'], ['EUR', 'nl', '0,00'], ['JPY', 'tr', '0'], ['KWD', 'nl', '0,000']] as const) {
      expect(amountProblem(nothing, { currency, lang, allows }), `${currency} ${lang}`).toBe(zero);
      expect(amountProblem('-5', { currency, lang, allows }), `${currency} ${lang}`).toBe(below);
      expect(amountProblem('5', { currency, lang, allows }), `${currency} ${lang}`).toBeNull();
      expect(amountProblem('', { currency, lang, allows }), `${currency} ${lang}`).toBe('missing');
    }
  });

  it('the form says which amounts it takes, and a sum is read as one', () => {
    expect(amountProblem('0', { currency: 'EUR', lang: 'en', allows: (cents) => cents !== 0 })).toBe('range');
    expect(amountProblem('10+5', { currency: 'EUR', lang: 'en', entry: 'sum' })).toBeNull();
    expect(amountProblem('10+', { currency: 'EUR', lang: 'en', entry: 'sum' })).toBe('unreadable');
  });

  it('a form asks for an amount only where none is typed, and leaves to the field what the field says', () => {
    expect(amountSays(t, 'missing')).toBe('Enter an amount first');
    expect(amountSays(t, 'range')).toBe('Enter an amount above zero');
    expect(amountSays(t, 'range', 'At most ten')).toBe('At most ten');
    for (const problem of ['unreadable', 'tooFine', null] as const) expect(amountSays(t, problem)).toBe('');
  });
});
