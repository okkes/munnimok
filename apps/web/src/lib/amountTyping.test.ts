import { describe, expect, it } from 'vitest';
import { leaveAmount, typeAmount } from './amountTyping';
import type { AmountEntry } from './amountTyping';
import { fieldCents } from './money';
import type { Lang } from '@/i18n';

/** key by key at the end of the field, as a person types */
const typed = (keys: string, currency: string, lang: Lang, start = '', entry: AmountEntry = 'decimal'): string =>
  [...keys].reduce((text, key) => typeAmount(entry, text, text + key, currency, lang), start);

describe('typing an amount: digits are whole units, the decimal mark starts the fraction', () => {
  it.each<[string, Lang, string, string, number]>([
    // two decimals
    ['EUR', 'en', '125', '125', 12_500],
    ['EUR', 'en', '1.25', '1.25', 125],
    ['EUR', 'en', '1.255', '1.25', 125],
    ['EUR', 'en', '1234.56', '1234.56', 123_456],
    ['EUR', 'nl', '125', '125', 12_500],
    ['EUR', 'nl', '1,25', '1,25', 125],
    ['EUR', 'nl', '1,255', '1,25', 125],
    ['EUR', 'tr', '1,25', '1,25', 125],
    ['EUR', 'nl', ',5', ',5', 50],
    // none
    ['JPY', 'en', '125', '125', 125],
    ['JPY', 'en', '1.5', '15', 15],
    ['JPY', 'en', '1,234', '1234', 1234],
    ['JPY', 'nl', '125', '125', 125],
    ['JPY', 'nl', '1.234', '1234', 1234],
    // three
    ['KWD', 'en', '125', '125', 125_000],
    ['KWD', 'en', '1.234', '1.234', 1234],
    ['KWD', 'en', '1.2345', '1.234', 1234],
    ['KWD', 'nl', '1,234', '1,234', 1234],
    ['KWD', 'nl', '1,2345', '1,234', 1234],
  ])('%s in %s: %s reads %s', (currency, lang, keys, text, cents) => {
    expect(typed(keys, currency, lang)).toBe(text);
    expect(fieldCents(text, currency, lang)).toBe(cents);
  });

  it('the same digits give the same amount in an empty field and over a selected amount', () => {
    for (const [currency, lang, held] of [['EUR', 'en', '12.50'], ['EUR', 'nl', '12,50'], ['JPY', 'en', '1250'], ['KWD', 'nl', '12,500']] as const) {
      // the first key replaces the whole selection, the next ones follow it
      const over = typeAmount('decimal', held, '1', currency, lang);
      expect(typed('25', currency, lang, over)).toBe('125');
      expect(typed('125', currency, lang)).toBe('125');
    }
  });

  it('a key at a caret in the middle is held to the same rule', () => {
    expect(typeAmount('decimal', '125', '1.25', 'EUR', 'en')).toBe('1.25');
    expect(typeAmount('decimal', '1250', '1.250', 'EUR', 'en')).toBe('1250');
    expect(typeAmount('decimal', '12,50', '192,50', 'EUR', 'nl')).toBe('192,50');
    expect(typeAmount('decimal', '12,50', '12,950', 'EUR', 'nl')).toBe('12,50');
    expect(typeAmount('decimal', '125', '1.25', 'JPY', 'en')).toBe('125');
  });

  it('the other mark starts a fraction too, until three digits follow it and it groups a thousand', () => {
    expect(typed('12,5', 'EUR', 'en')).toBe('12,5');
    expect(fieldCents('12,5', 'EUR', 'en')).toBe(1250);
    expect(typed('1,234.56', 'EUR', 'en')).toBe('1,234.56');
    expect(fieldCents('1,234.56', 'EUR', 'en')).toBe(123_456);
    expect(typed('1.234.567,89', 'EUR', 'nl')).toBe('1.234.567,89');
    expect(fieldCents('1.234.567,89', 'EUR', 'nl')).toBe(123_456_789);
    expect(typed('1,234.500', 'KWD', 'en')).toBe('1,234.500');
  });

  it('a mark or a digit that can stand in no amount is refused', () => {
    expect(typed('12.5.', 'EUR', 'en')).toBe('12.5');
    expect(typed('12,5.', 'EUR', 'en')).toBe('12,5');
    expect(typed('12,,', 'EUR', 'nl')).toBe('12,');
    expect(typed('1234,567', 'EUR', 'en')).toBe('1234,56');
    expect(typed('0,125', 'EUR', 'en')).toBe('0,12');
  });

  it('a deletion is never refused', () => {
    expect(typeAmount('decimal', '1.234,5', '1.234,', 'EUR', 'nl')).toBe('1.234,');
    expect(typeAmount('decimal', '1.234', '1.23', 'EUR', 'nl')).toBe('1.23');
    expect(typeAmount('decimal', '12.50', '', 'EUR', 'en')).toBe('');
  });

  it('a pasted text is taken as it is, without what is no part of an amount', () => {
    expect(typeAmount('decimal', '', '€ 1.234,56', 'EUR', 'nl')).toBe('1.234,56');
    expect(typeAmount('decimal', '', '0.125', 'EUR', 'en')).toBe('0.125');
    expect(typeAmount('decimal', '5', '12.50', 'JPY', 'en')).toBe('12.50');
  });

  it('a text that did not fit already is the person’s to mend: no key is refused in it', () => {
    expect(typeAmount('decimal', '5.50', '15.50', 'JPY', 'en')).toBe('15.50');
    expect(typeAmount('decimal', '0.125', '0.1259', 'EUR', 'en')).toBe('0.1259');
  });

  it('a sum keeps its operators, and each of its amounts the decimals of the currency', () => {
    expect(typed('87,40-25', 'EUR', 'nl', '', 'sum')).toBe('87,40-25');
    expect(typed('1.255+2', 'EUR', 'en', '', 'sum')).toBe('1.25+2');
    // a factor is no amount: it is not held to the currency's decimals
    expect(typed('3*1.255', 'EUR', 'en', '', 'sum')).toBe('3*1.255');
  });

  it('a plain field takes any text, and holds a number to the same rule', () => {
    expect(typed('45 or so', 'EUR', 'en', '', 'plain')).toBe('45 or so');
    expect(typed('-1.255', 'EUR', 'en', '', 'plain')).toBe('-1.25');
  });
});

describe('leaving an amount field', () => {
  it.each<[string, Lang, AmountEntry, string, string]>([
    ['EUR', 'en', 'decimal', '125', '125.00'],
    ['EUR', 'nl', 'decimal', '12.5', '12,50'],
    ['EUR', 'en', 'decimal', '1,234', '1234.00'],
    ['EUR', 'nl', 'decimal', ',5', '0,50'],
    ['JPY', 'nl', 'decimal', '125', '125'],
    ['KWD', 'nl', 'decimal', '1,5', '1,500'],
    ['EUR', 'nl', 'sum', '3*250+100', '850,00'],
    ['EUR', 'nl', 'sum', '87,40-25', '62,40'],
    ['EUR', 'en', 'sum', '-25', '-25.00'],
    ['EUR', 'en', 'plain', '-25', '-25.00'],
  ])('%s in %s, %s: %s becomes %s', (currency, lang, entry, text, shown) => {
    expect(leaveAmount(entry, text, currency, lang)).toBe(shown);
    // what the field writes is what the reader reads
    expect(leaveAmount(entry, shown, currency, lang)).toBe(shown);
  });

  it('leaves alone what only the person can settle', () => {
    expect(leaveAmount('decimal', '1,234', 'KWD', 'en')).toBe('1,234');
    expect(leaveAmount('decimal', '1.234', 'KWD', 'nl')).toBe('1.234');
    expect(leaveAmount('sum', '1,234+1', 'KWD', 'en')).toBe('1,234+1');
  });

  it('leaves alone what reads as no amount, or as one the currency cannot hold', () => {
    expect(leaveAmount('decimal', '', 'EUR', 'en')).toBe('');
    expect(leaveAmount('decimal', ',', 'EUR', 'en')).toBe(',');
    expect(leaveAmount('decimal', '1.2.3', 'EUR', 'en')).toBe('1.2.3');
    expect(leaveAmount('decimal', '5.50', 'JPY', 'en')).toBe('5.50');
    expect(leaveAmount('sum', '10+', 'EUR', 'en')).toBe('10+');
    expect(leaveAmount('sum', '3*1.255', 'EUR', 'en')).toBe('3*1.255');
    expect(leaveAmount('plain', '45 or so', 'EUR', 'en')).toBe('45 or so');
  });
});
