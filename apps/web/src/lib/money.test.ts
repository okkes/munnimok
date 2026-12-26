import { describe, expect, it } from 'vitest';
import { amountPlaceholder, centsToInput, decimalMark, decimalPlaceholder, decimalToInput, evalAmountCents, fieldCents, finerThanCurrency, parseDecimal, parsePct } from './money';

describe('evalAmountCents (little arithmetic in amount fields)', () => {
  it('evaluates + − * / with precedence and parentheses', () => {
    expect(evalAmountCents('3*250+100', 'EUR')).toBe(85_000);
    expect(evalAmountCents('(100-25)/2', 'EUR')).toBe(3_750);
    expect(evalAmountCents('100-3*10', 'EUR')).toBe(7_000);
    expect(evalAmountCents('-50+20', 'EUR')).toBe(-3_000);
  });

  it('keeps the EU comma rule: with a comma, dots are thousand separators', () => {
    expect(evalAmountCents('1.250,50+100', 'EUR')).toBe(135_050);
    expect(evalAmountCents('12.5*2', 'EUR')).toBe(2_500);
  });

  it('reads every number in it as an amount field does', () => {
    expect(evalAmountCents('1,234.56+100', 'EUR')).toBe(133_456);
    expect(evalAmountCents('1,5+2.5', 'EUR')).toBe(400);
    expect(evalAmountCents('1.234*2', 'EUR')).toBe(246_800);
    expect(evalAmountCents('2*1,2,3', 'EUR')).toBeNull();
  });

  it('refuses garbage, unbalanced parens and division by zero', () => {
    expect(evalAmountCents('abc', 'EUR')).toBeNull();
    expect(evalAmountCents('1+(2', 'EUR')).toBeNull();
    expect(evalAmountCents('10/0', 'EUR')).toBeNull();
    expect(evalAmountCents('', 'EUR')).toBeNull();
    expect(evalAmountCents('1+2)', 'EUR')).toBeNull();
  });
});
import { fmtCents, knownCents, parseCents } from './money';

describe('parseCents (user input -> integer cents)', () => {
  it('parses EU format (comma decimal, dot thousands)', () => {
    expect(parseCents('12,50', 'EUR')).toBe(1250);
    expect(parseCents('1.234,56', 'EUR')).toBe(123456);
    expect(parseCents('0,01', 'EUR')).toBe(1);
    expect(parseCents('1.000.000,00', 'EUR')).toBe(100000000);
  });

  it('parses plain and dot-decimal input', () => {
    expect(parseCents('12.50', 'EUR')).toBe(1250);
    expect(parseCents('1234', 'EUR')).toBe(123400);
    expect(parseCents('0', 'EUR')).toBe(0);
  });

  it('reads an amount as each language writes it: the last of two marks is the decimal mark', () => {
    expect(parseCents('1,234.56', 'EUR')).toBe(123456);
    expect(parseCents('1,000,000.00', 'EUR')).toBe(100000000);
    expect(parseCents('12,345.6', 'EUR')).toBe(1234560);
    expect(parseCents('1.234,5', 'EUR')).toBe(123450);
  });

  it('reads one mark before exactly three digits as thousands, in either language', () => {
    expect(parseCents('1.234', 'EUR')).toBe(123400);
    expect(parseCents('1,234', 'EUR')).toBe(123400);
    expect(parseCents('250,000', 'EUR')).toBe(25000000);
    expect(parseCents('999.999', 'EUR')).toBe(99999900);
    expect(parseCents('1.000.000', 'EUR')).toBe(100000000);
    expect(parseCents('1,000,000', 'EUR')).toBe(100000000);
    // not thousands: a leading zero, more than three digits before the mark, or not three after it
    expect(parseCents('0.125', 'EUR')).toBe(13);
    expect(parseCents('1234.567', 'EUR')).toBe(123457);
    expect(parseCents('1.23', 'EUR')).toBe(123);
    expect(parseCents('1.2345', 'EUR')).toBe(123);
  });

  it('keeps the sign, zero, the smallest and very large amounts, and rounds half a cent up', () => {
    expect(parseCents('-12,50', 'EUR')).toBe(-1250);
    expect(parseCents('+12.50', 'EUR')).toBe(1250);
    expect(parseCents('-0', 'EUR')).toBe(-0);
    expect(parseCents('0,00', 'EUR')).toBe(0);
    expect(parseCents('0.01', 'EUR')).toBe(1);
    expect(parseCents('99999999999.99', 'EUR')).toBe(9999999999999);
    expect(parseCents('99.999.999.999,99', 'EUR')).toBe(9999999999999);
    expect(parseCents('1,005', 'EUR')).toBe(100500);
    expect(parseCents('2,675', 'EUR')).toBe(267500);
    expect(parseCents('0,125', 'EUR')).toBe(13);
    expect(parseCents('.5', 'EUR')).toBe(50);
    expect(parseCents('5,', 'EUR')).toBe(500);
  });

  it('refuses what is no amount instead of guessing', () => {
    for (const text of ['1,2.3', '12,34.56', '1.2.3', '1..2', '1,,2', '1.234.56', '1e3', '0x1A', 'Infinity', '12 50', '€12,50', '--5', ',', '.', '-', '12,50-']) {
      expect(parseCents(text, 'EUR'), text).toBeNull();
    }
  });

  it('trims whitespace and rejects garbage', () => {
    expect(parseCents(' 12,50 ', 'EUR')).toBe(1250);
    expect(parseCents('', 'EUR')).toBeNull();
    expect(parseCents('abc', 'EUR')).toBeNull();
    expect(parseCents('12,5x', 'EUR')).toBeNull();
    expect(parseCents('1,2,3', 'EUR')).toBeNull();
  });

  it('never produces fractional cents', () => {
    expect(parseCents('0,005', 'EUR')).toBe(1);
    expect(Number.isInteger(parseCents('123,456', 'EUR')!)).toBe(true);
  });
});

describe('fmtCents (integer cents -> localized string)', () => {
  it('formats per language locale', () => {
    expect(fmtCents(123456, 'EUR', 'en')).toBe('€1,234.56');
    expect(fmtCents(123456, 'EUR', 'nl')).toBe('€\u00A01.234,56');
    expect(fmtCents(-2899, 'EUR', 'en')).toBe('-€28.99');
  });

  it('#656: an amount that is not known prints a dash, never "NaN"; a sum reads it as nothing', () => {
    expect(fmtCents(undefined as unknown as number, 'EUR', 'en')).toBe('—');
    expect(fmtCents(Number.NaN, 'EUR', 'nl', { sign: true })).toBe('—');
    expect(knownCents(undefined)).toBe(0);
    expect(knownCents(Number.NaN)).toBe(0);
    expect(knownCents(-1250)).toBe(-1250);
  });

  it('adds an explicit plus sign only when asked and positive', () => {
    expect(fmtCents(2000, 'EUR', 'en', { sign: true })).toBe('+€20.00');
    expect(fmtCents(-2000, 'EUR', 'en', { sign: true })).toBe('-€20.00');
    expect(fmtCents(0, 'EUR', 'en', { sign: true })).toBe('€0.00');
    expect(fmtCents(2000, 'EUR', 'en')).toBe('€20.00');
  });

  it('writes a zero without a minus, also one a calculation left negative', () => {
    expect(fmtCents(-0, 'EUR', 'en')).toBe('€0.00');
    expect(fmtCents(-0, 'EUR', 'en', { sign: true })).toBe('€0.00');
    // what is left of a difference that rounds to nothing
    expect(fmtCents(Math.round(-0.4), 'EUR', 'en')).toBe('€0.00');
    expect(fmtCents(-0.4, 'EUR', 'en')).toBe('€0.00');
    expect(fmtCents(-0, 'JPY', 'en')).toBe('¥0');
    expect(fmtCents(-0, 'XXX', 'en')).toBe('0.00');
  });

  it('handles non-euro currencies', () => {
    expect(fmtCents(123456, 'TRY', 'tr')).toContain('1.234,56');
    expect(fmtCents(100, 'GBP', 'en')).toBe('£1.00');
  });

  it('renders the bare symbol, never the country-prefixed one (#150)', () => {
    // en-IE spelled foreign dollars as "US$1,234.50" without narrowSymbol
    expect(fmtCents(123450, 'USD', 'en')).toBe('$1,234.50');
    expect(fmtCents(-123450, 'USD', 'en')).toBe('-$1,234.50');
  });
});

describe('parseDecimal (a typed rate, percentage or quantity)', () => {
  it('reads a comma or a point as the decimal mark, and keeps every decimal', () => {
    expect(parseDecimal('3,75')).toBe(3.75);
    expect(parseDecimal('3.75')).toBe(3.75);
    expect(parseDecimal(' 12 ')).toBe(12);
    expect(parseDecimal('0,1234')).toBe(0.1234);
    expect(parseDecimal('1,234')).toBe(1.234);
    expect(parseDecimal('-2,5')).toBe(-2.5);
    expect(parseDecimal('0')).toBe(0);
  });

  it('refuses text after the number, two marks and nothing at all', () => {
    for (const text of ['', ' ', '12abc', '1.234,5', '1,2,3', 'abc', '1e3', ',']) expect(parseDecimal(text), text).toBeNull();
  });
});

describe('decimalToInput (a rate, percentage or quantity as the text of its field)', () => {
  it('writes the decimal mark of the language and as many decimals as the number has', () => {
    expect(decimalToInput(33.33, 'en')).toBe('33.33');
    expect(decimalToInput(33.33, 'nl')).toBe('33,33');
    expect(decimalToInput(33.33, 'tr')).toBe('33,33');
    expect(decimalToInput(12.5, 'nl')).toBe('12,5');
    expect(decimalToInput(100, 'nl')).toBe('100');
    expect(decimalToInput(-2.5, 'en')).toBe('-2.5');
    expect(decimalToInput(1.0834, 'nl')).toBe('1,0834');
  });

  it('writes what parseDecimal and parsePct read back, in every language', () => {
    for (const lang of ['en', 'nl', 'tr'] as const) {
      for (const value of [0, 7.4, 33.33, 100, 0.25]) {
        expect(parseDecimal(decimalToInput(value, lang))).toBe(value);
        expect(parsePct(decimalToInput(value, lang))).toBe(value);
      }
    }
  });

  it('hints an empty field with the decimals asked for, in the mark of the language', () => {
    expect(decimalPlaceholder(1, 'en')).toBe('0.0');
    expect(decimalPlaceholder(1, 'nl')).toBe('0,0');
    expect(decimalPlaceholder(2, 'tr')).toBe('0,00');
  });
});

describe('parsePct (a typed share, two decimals)', () => {
  it('reads either mark, rounds to two decimals and is 0 for what it cannot read', () => {
    expect(parsePct('33,333')).toBe(33.33);
    expect(parsePct('12.5')).toBe(12.5);
    expect(parsePct('')).toBe(0);
    expect(parsePct('12abc')).toBe(0);
  });
});

describe('decimalMark (the mark of an editable amount or share)', () => {
  it('is a point in English and a comma in Dutch and Turkish', () => {
    expect(decimalMark('en')).toBe('.');
    expect(decimalMark('nl')).toBe(',');
    expect(decimalMark('tr')).toBe(',');
  });
});

describe('centsToInput (cents as the text of an amount field)', () => {
  it('writes the decimal mark of the language', () => {
    expect(centsToInput(123456, 'EUR', 'en')).toBe('1234.56');
    expect(centsToInput(123456, 'EUR', 'nl')).toBe('1234,56');
    expect(centsToInput(123456, 'EUR', 'tr')).toBe('1234,56');
  });

  it('writes no thousands separator, also for large and negative amounts', () => {
    expect(centsToInput(9_999_999_999_999, 'EUR', 'en')).toBe('99999999999.99');
    expect(centsToInput(9_999_999_999_999, 'EUR', 'nl')).toBe('99999999999,99');
    expect(centsToInput(-9_876_543, 'EUR', 'en')).toBe('-98765.43');
    expect(centsToInput(-9_876_543, 'EUR', 'tr')).toBe('-98765,43');
    expect(centsToInput(123_456_789, 'JPY', 'en')).toBe('123456789');
    expect(centsToInput(1_234_567_890, 'KWD', 'nl')).toBe('1234567,890');
  });

  it('writes zero and small amounts with the currency decimals, and a zero without a minus', () => {
    expect(centsToInput(0, 'EUR', 'en')).toBe('0.00');
    expect(centsToInput(0, 'EUR', 'nl')).toBe('0,00');
    expect(centsToInput(-0, 'EUR', 'en')).toBe('0.00');
    expect(centsToInput(-5, 'EUR', 'en')).toBe('-0.05');
    expect(centsToInput(-5, 'EUR', 'nl')).toBe('-0,05');
  });

  it('writes what parseCents reads back, in every language', () => {
    for (const lang of ['en', 'nl', 'tr'] as const) {
      for (const cents of [0, 1, -1, 99, 100, 123456, -9876543, 9999999999999]) {
        expect(parseCents(centsToInput(cents, 'EUR', lang), 'EUR')).toBe(cents);
      }
    }
  });
});

describe('amounts in a currency without two decimals (ISO 4217 minor units)', () => {
  it('formats yen without decimals and dinars with three', () => {
    expect(fmtCents(123456, 'JPY', 'en')).toBe('¥123,456');
    expect(fmtCents(-500, 'JPY', 'nl')).toBe('¥ -500');
    expect(fmtCents(1234567, 'KWD', 'en')).toBe('KWD 1,234.567');
    expect(fmtCents(5, 'KWD', 'en', { sign: true })).toBe('+KWD 0.005');
    expect(fmtCents(123456, 'HUF', 'en')).toBe('Ft 1,234.56');
  });

  it('reads a typed amount in the currency minor units', () => {
    expect(parseCents('1.234', 'JPY')).toBe(1234);
    expect(parseCents('1234', 'JPY')).toBe(1234);
    expect(parseCents('1234,00', 'JPY')).toBe(1234);
    expect(parseCents('1.234', 'KWD')).toBe(1234);
    expect(parseCents('1,234', 'KWD')).toBe(1234);
    expect(parseCents('1.234,567', 'KWD')).toBe(1_234_567);
    expect(parseCents('0,0005', 'KWD')).toBe(1);
    expect(parseCents('12,34', 'EUR')).toBe(1234);
    expect(parseCents('1.234', 'EUR')).toBe(123_400);
  });

  it('refuses a fraction of a yen as it refuses what is no amount', () => {
    for (const text of ['12,5', '-12,5', '0,01', '1.234,5', '1,5']) expect(parseCents(text, 'JPY'), text).toBeNull();
    expect(parseCents('12,5', 'EUR')).toBe(1250);
    expect(parseCents('12,5', 'KWD')).toBe(12_500);
  });

  it('writes an amount field with exactly the currency decimals, which the reader reads back', () => {
    expect(centsToInput(1234, 'JPY', 'nl')).toBe('1234');
    expect(centsToInput(-1234, 'JPY', 'en')).toBe('-1234');
    expect(centsToInput(1234, 'KWD', 'en')).toBe('1.234');
    expect(centsToInput(1234, 'KWD', 'nl')).toBe('1,234');
    expect(centsToInput(-7, 'KWD', 'nl')).toBe('-0,007');
    expect(centsToInput(0, 'KWD', 'en')).toBe('0.000');
    for (const lang of ['en', 'nl', 'tr'] as const) {
      for (const [cents, currency] of [[1234, 'JPY'], [-1_234_567, 'KWD'], [5, 'KWD'], [999_999, 'EUR']] as const) {
        expect(parseCents(centsToInput(cents, currency, lang), currency)).toBe(cents);
      }
    }
  });
});

describe('amountPlaceholder (the hint of an empty amount field)', () => {
  it('shows zero with the currency decimals in the mark of the language', () => {
    expect(amountPlaceholder('JPY', 'en')).toBe('0');
    expect(amountPlaceholder('JPY', 'nl')).toBe('0');
    expect(amountPlaceholder('EUR', 'en')).toBe('0.00');
    expect(amountPlaceholder('EUR', 'nl')).toBe('0,00');
    expect(amountPlaceholder('EUR', 'tr')).toBe('0,00');
    expect(amountPlaceholder('KWD', 'en')).toBe('0.000');
    expect(amountPlaceholder('KWD', 'nl')).toBe('0,000');
  });
});

describe('an amount field holds only what its currency can', () => {
  it('a fraction finer than the currency takes is too fine, in each number of a sum too', () => {
    expect(finerThanCurrency('5,50', 'JPY')).toBe(true);
    expect(finerThanCurrency('5,00', 'JPY')).toBe(false);
    expect(finerThanCurrency('5,000', 'JPY')).toBe(false);
    expect(finerThanCurrency('5,5055', 'EUR')).toBe(true);
    expect(finerThanCurrency('0,125', 'EUR')).toBe(true);
    expect(finerThanCurrency('1,234', 'EUR')).toBe(false);
    expect(finerThanCurrency('5,50', 'EUR')).toBe(false);
    expect(finerThanCurrency('1,2345', 'KWD')).toBe(true);
    expect(finerThanCurrency('1,234', 'KWD')).toBe(false);
    expect(finerThanCurrency('10+0,125', 'EUR')).toBe(true);
    expect(finerThanCurrency('10+0,12', 'EUR')).toBe(false);
    expect(finerThanCurrency('', 'EUR')).toBe(false);
    expect(finerThanCurrency('abc', 'EUR')).toBe(false);
  });

  it('reads what fits and refuses what it would have to cut', () => {
    expect(fieldCents('5,50', 'EUR')).toBe(550);
    expect(fieldCents('550', 'JPY')).toBe(550);
    expect(fieldCents('1,234', 'KWD')).toBe(1234);
    expect(fieldCents('0,125', 'EUR')).toBeNull();
    expect(fieldCents('5,50', 'JPY')).toBeNull();
    expect(fieldCents('1,2345', 'KWD')).toBeNull();
    expect(fieldCents('99999999999999999', 'EUR')).toBeNull();
  });
});

describe('evalAmountCents in the currency of the amount', () => {
  it('sums in yen, euro and dinar minor units', () => {
    expect(evalAmountCents('3*250+100', 'JPY')).toBe(850);
    expect(evalAmountCents('3*250+100', 'EUR')).toBe(85_000);
    expect(evalAmountCents('3*250+100', 'KWD')).toBe(850_000);
    expect(evalAmountCents('1.234+1', 'JPY')).toBe(1235);
    expect(evalAmountCents('1.234+0,001', 'KWD')).toBe(1235);
    expect(evalAmountCents('1.250,50+100', 'EUR')).toBe(135_050);
  });

  it('rounds the result once, half away from zero, in the currency own decimals', () => {
    expect(evalAmountCents('10/3', 'JPY')).toBe(3);
    expect(evalAmountCents('5/2', 'JPY')).toBe(3);
    expect(evalAmountCents('-5/2', 'JPY')).toBe(-3);
    expect(evalAmountCents('10/3', 'EUR')).toBe(333);
    expect(evalAmountCents('10/3', 'KWD')).toBe(3333);
    expect(evalAmountCents('0,0025*2', 'KWD')).toBe(5);
    expect(evalAmountCents('0,285', 'EUR')).toBe(29);
    expect(evalAmountCents('0,1+0,2', 'EUR')).toBe(30);
  });

  it('refuses a fraction of a yen in any of its numbers', () => {
    expect(evalAmountCents('12,5*2', 'JPY')).toBeNull();
    expect(evalAmountCents('12,5*2', 'EUR')).toBe(2500);
    expect(evalAmountCents('10/0', 'KWD')).toBeNull();
  });
});
