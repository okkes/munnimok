import { describe, expect, it } from 'vitest';
import { amountPlaceholder, centsToInput, decimalMark, decimalPlaceholder, decimalToInput, evalAmountCents, fieldCents, finerThanCurrency, openTwoWays, parseDecimal, parsePct, settledTwoWays } from './money';

describe('evalAmountCents (little arithmetic in amount fields)', () => {
  it('evaluates + − * / with precedence and parentheses', () => {
    expect(evalAmountCents('3*250+100', 'EUR', 'nl')).toBe(85_000);
    expect(evalAmountCents('(100-25)/2', 'EUR', 'nl')).toBe(3_750);
    expect(evalAmountCents('100-3*10', 'EUR', 'nl')).toBe(7_000);
    expect(evalAmountCents('-50+20', 'EUR', 'nl')).toBe(-3_000);
  });

  it('keeps the EU comma rule: with a comma, dots are thousand separators', () => {
    expect(evalAmountCents('1.250,50+100', 'EUR', 'nl')).toBe(135_050);
    expect(evalAmountCents('12.5*2', 'EUR', 'nl')).toBe(2_500);
  });

  it('reads every number in it as an amount field does', () => {
    expect(evalAmountCents('1,234.56+100', 'EUR', 'nl')).toBe(133_456);
    expect(evalAmountCents('1,5+2.5', 'EUR', 'nl')).toBe(400);
    expect(evalAmountCents('1.234*2', 'EUR', 'nl')).toBe(246_800);
    expect(evalAmountCents('2*1,2,3', 'EUR', 'nl')).toBeNull();
  });

  it('refuses garbage, unbalanced parens and division by zero', () => {
    expect(evalAmountCents('abc', 'EUR', 'nl')).toBeNull();
    expect(evalAmountCents('1+(2', 'EUR', 'nl')).toBeNull();
    expect(evalAmountCents('10/0', 'EUR', 'nl')).toBeNull();
    expect(evalAmountCents('', 'EUR', 'nl')).toBeNull();
    expect(evalAmountCents('1+2)', 'EUR', 'nl')).toBeNull();
  });
});
import { fmtCents, knownCents, parseCents } from './money';

describe('parseCents (user input -> integer cents)', () => {
  it('parses EU format (comma decimal, dot thousands)', () => {
    expect(parseCents('12,50', 'EUR', 'nl')).toBe(1250);
    expect(parseCents('1.234,56', 'EUR', 'nl')).toBe(123456);
    expect(parseCents('0,01', 'EUR', 'nl')).toBe(1);
    expect(parseCents('1.000.000,00', 'EUR', 'nl')).toBe(100000000);
  });

  it('parses plain and dot-decimal input', () => {
    expect(parseCents('12.50', 'EUR', 'nl')).toBe(1250);
    expect(parseCents('1234', 'EUR', 'nl')).toBe(123400);
    expect(parseCents('0', 'EUR', 'nl')).toBe(0);
  });

  it('reads an amount as each language writes it: the last of two marks is the decimal mark', () => {
    expect(parseCents('1,234.56', 'EUR', 'nl')).toBe(123456);
    expect(parseCents('1,000,000.00', 'EUR', 'nl')).toBe(100000000);
    expect(parseCents('12,345.6', 'EUR', 'nl')).toBe(1234560);
    expect(parseCents('1.234,5', 'EUR', 'nl')).toBe(123450);
  });

  it('reads one mark before exactly three digits as thousands where the language groups with it', () => {
    expect(parseCents('1,234', 'EUR', 'en')).toBe(123400);
    expect(parseCents('250,000', 'EUR', 'en')).toBe(25000000);
    expect(parseCents('1.234', 'EUR', 'nl')).toBe(123400);
    expect(parseCents('999.999', 'EUR', 'tr')).toBe(99999900);
    // repeated, a mark groups in every language
    expect(parseCents('1.000.000', 'EUR', 'en')).toBe(100000000);
    expect(parseCents('1,000,000', 'EUR', 'nl')).toBe(100000000);
    // not thousands: a leading zero, more than three digits before the mark, or not three after it
    expect(parseCents('0.125', 'EUR', 'nl')).toBe(13);
    expect(parseCents('1234.567', 'EUR', 'nl')).toBe(123457);
    expect(parseCents('1.23', 'EUR', 'nl')).toBe(123);
    expect(parseCents('1.2345', 'EUR', 'nl')).toBe(123);
  });

  it('keeps the sign, zero, the smallest and very large amounts, and rounds half a cent up', () => {
    expect(parseCents('-12,50', 'EUR', 'nl')).toBe(-1250);
    expect(parseCents('+12.50', 'EUR', 'nl')).toBe(1250);
    expect(parseCents('-0', 'EUR', 'nl')).toBe(-0);
    expect(parseCents('0,00', 'EUR', 'nl')).toBe(0);
    expect(parseCents('0.01', 'EUR', 'nl')).toBe(1);
    expect(parseCents('99999999999.99', 'EUR', 'nl')).toBe(9999999999999);
    expect(parseCents('99.999.999.999,99', 'EUR', 'nl')).toBe(9999999999999);
    expect(parseCents('1,005', 'EUR', 'en')).toBe(100500);
    expect(parseCents('2,675', 'EUR', 'en')).toBe(267500);
    expect(parseCents('0,125', 'EUR', 'nl')).toBe(13);
    expect(parseCents('.5', 'EUR', 'nl')).toBe(50);
    expect(parseCents('5,', 'EUR', 'nl')).toBe(500);
  });

  it('refuses what is no amount instead of guessing', () => {
    for (const text of ['1,2.3', '12,34.56', '1.2.3', '1..2', '1,,2', '1.234.56', '1e3', '0x1A', 'Infinity', '12 50', '€12,50', '--5', ',', '.', '-', '12,50-']) {
      expect(parseCents(text, 'EUR', 'nl'), text).toBeNull();
    }
  });

  it('trims whitespace and rejects garbage', () => {
    expect(parseCents(' 12,50 ', 'EUR', 'nl')).toBe(1250);
    expect(parseCents('', 'EUR', 'nl')).toBeNull();
    expect(parseCents('abc', 'EUR', 'nl')).toBeNull();
    expect(parseCents('12,5x', 'EUR', 'nl')).toBeNull();
    expect(parseCents('1,2,3', 'EUR', 'nl')).toBeNull();
  });

  it('never produces fractional cents', () => {
    expect(parseCents('0,005', 'EUR', 'nl')).toBe(1);
    expect(Number.isInteger(parseCents('123,4567', 'EUR', 'nl')!)).toBe(true);
  });

  it('reads the language decimal mark before three digits as a fraction: refused where the currency cannot hold it, never a thousand', () => {
    expect(parseCents('1.234', 'EUR', 'en')).toBeNull();
    expect(parseCents('1,234', 'EUR', 'nl')).toBeNull();
    expect(parseCents('1,234', 'EUR', 'tr')).toBeNull();
    expect(fieldCents('1.234', 'EUR', 'en')).toBeNull();
    expect(finerThanCurrency('1.234', 'EUR', 'en')).toBe(true);
    expect(finerThanCurrency('1,234', 'EUR', 'nl')).toBe(true);
    expect(finerThanCurrency('1,234', 'EUR', 'en')).toBe(false);
    expect(evalAmountCents('1.234*2', 'EUR', 'en')).toBeNull();
    expect(evalAmountCents('1,234*2', 'EUR', 'en')).toBe(246_800);
    expect(parseCents('1.234', 'JPY', 'en')).toBeNull();
    expect(parseCents('1,234', 'JPY', 'en')).toBe(1234);
    expect(parseCents('1,234', 'JPY', 'nl')).toBeNull();
    // a fraction the currency holds is the language's own reading
    expect(parseCents('1,230', 'EUR', 'nl')).toBe(123);
    expect(parseCents('1,230', 'EUR', 'en')).toBe(123_000);
  });

  it('reads three decimals in a dinar where the language writes them so; its thousands mark before three digits is the person’s to settle', () => {
    for (const [lang, own, other] of [['en', '.', ','], ['nl', ',', '.'], ['tr', ',', '.']] as const) {
      expect(parseCents(`1${own}234`, 'KWD', lang), lang).toBe(1234);
      expect(openTwoWays(`1${own}234`, 'KWD', lang), lang).toBeNull();
      expect(parseCents(`1${other}234`, 'KWD', lang), lang).toBeNull();
      expect(openTwoWays(`1${other}234`, 'KWD', lang), lang).toEqual({ token: `1${other}234`, grouped: 1_234_000, fraction: 1234 });
      // nothing is left to settle once the text says more than those four digits
      expect(parseCents(`1${other}234${own}500`, 'KWD', lang), lang).toBe(1_234_500);
      expect(parseCents(`1${other}23`, 'KWD', lang), lang).toBe(1230);
      expect(parseCents(`0${other}234`, 'KWD', lang), lang).toBe(234);
      expect(parseCents(`1234${other}567`, 'KWD', lang), lang).toBe(1_234_567);
    }
  });

  it('says of a text two ways of writing fit that the language settled it', () => {
    expect(settledTwoWays('1,234', 'EUR', 'en')).toBe(true);
    expect(settledTwoWays('1.000', 'EUR', 'en')).toBe(true);
    expect(settledTwoWays('1.234', 'JPY', 'nl')).toBe(true);
    for (const text of ['1234', '1,23', '1,234.50', '1,234,567', '0.500']) expect(settledTwoWays(text, 'EUR', 'en'), text).toBe(false);
    expect(settledTwoWays('1.234', 'KWD', 'en')).toBe(false);
  });
});

// what each text reads as, in English and in Dutch; Turkish reads as Dutch. null: refused, or asked about (`openTwoWays`)
const READINGS: ReadonlyArray<readonly [string, Record<'EUR' | 'JPY' | 'KWD', readonly [number | null, number | null]>]> = [
  ['12.5', { EUR: [1250, 1250], JPY: [null, null], KWD: [12_500, 12_500] }],
  ['12,5', { EUR: [1250, 1250], JPY: [null, null], KWD: [12_500, 12_500] }],
  ['1234,56', { EUR: [123_456, 123_456], JPY: [null, null], KWD: [1_234_560, 1_234_560] }],
  ['1234.56', { EUR: [123_456, 123_456], JPY: [null, null], KWD: [1_234_560, 1_234_560] }],
  ['1.234,56', { EUR: [123_456, 123_456], JPY: [null, null], KWD: [1_234_560, 1_234_560] }],
  ['1,234.56', { EUR: [123_456, 123_456], JPY: [null, null], KWD: [1_234_560, 1_234_560] }],
  ['1.234', { EUR: [null, 123_400], JPY: [null, 1234], KWD: [1234, null] }],
  ['1,234', { EUR: [123_400, null], JPY: [1234, null], KWD: [null, 1234] }],
  ['12.345', { EUR: [null, 1_234_500], JPY: [null, 12_345], KWD: [12_345, null] }],
  ['1.234,5', { EUR: [123_450, 123_450], JPY: [null, null], KWD: [1_234_500, 1_234_500] }],
  ['1,234.5', { EUR: [123_450, 123_450], JPY: [null, null], KWD: [1_234_500, 1_234_500] }],
  ['1.23', { EUR: [123, 123], JPY: [null, null], KWD: [1230, 1230] }],
  ['1,23', { EUR: [123, 123], JPY: [null, null], KWD: [1230, 1230] }],
  ['0,5', { EUR: [50, 50], JPY: [null, null], KWD: [500, 500] }],
  ['.5', { EUR: [50, 50], JPY: [null, null], KWD: [500, 500] }],
  ['1.000', { EUR: [100, 100_000], JPY: [1, 1000], KWD: [1000, null] }],
  ['1,000', { EUR: [100_000, 100], JPY: [1000, 1], KWD: [null, 1000] }],
  ['1.000.000', { EUR: [100_000_000, 100_000_000], JPY: [1_000_000, 1_000_000], KWD: [1_000_000_000, 1_000_000_000] }],
  ['1,0000', { EUR: [100, 100], JPY: [1, 1], KWD: [1000, 1000] }],
  ['1 234,56', { EUR: [123_456, 123_456], JPY: [null, null], KWD: [1_234_560, 1_234_560] }],
  ['1 234,50', { EUR: [123_450, 123_450], JPY: [null, null], KWD: [1_234_500, 1_234_500] }],
  ["1'234.50", { EUR: [123_450, 123_450], JPY: [null, null], KWD: [1_234_500, 1_234_500] }],
  ['1\u00A0234', { EUR: [123_400, 123_400], JPY: [1234, 1234], KWD: [1_234_000, 1_234_000] }],
  ['1 23', { EUR: [null, null], JPY: [null, null], KWD: [null, null] }],
  ['12,345.6', { EUR: [1_234_560, 1_234_560], JPY: [null, null], KWD: [12_345_600, 12_345_600] }],
  ['-12,5', { EUR: [-1250, -1250], JPY: [null, null], KWD: [-12_500, -12_500] }],
  ['12,50 + 3', { EUR: [null, null], JPY: [null, null], KWD: [null, null] }],
  [',5', { EUR: [50, 50], JPY: [null, null], KWD: [500, 500] }],
  ['5,', { EUR: [500, 500], JPY: [5, 5], KWD: [5000, 5000] }],
];

describe('the one reader of a typed amount, text by text', () => {
  it('reads each text as the table says, in a field and alone', () => {
    for (const [text, byCurrency] of READINGS) {
      for (const currency of ['EUR', 'JPY', 'KWD'] as const) {
        const [en, nl] = byCurrency[currency];
        expect(parseCents(text, currency, 'en'), `${text} ${currency} en`).toBe(en);
        expect(fieldCents(text, currency, 'en'), `${text} ${currency} en field`).toBe(en);
        expect(parseCents(text, currency, 'nl'), `${text} ${currency} nl`).toBe(nl);
        expect(fieldCents(text, currency, 'nl'), `${text} ${currency} nl field`).toBe(nl);
        expect(parseCents(text, currency, 'tr'), `${text} ${currency} tr`).toBe(nl);
      }
    }
  });

  it('works out a little sum, and refuses one with a slip in it', () => {
    expect(evalAmountCents('12,50 + 3', 'EUR', 'en')).toBe(1550);
    expect(evalAmountCents('12,50 + 3', 'KWD', 'nl')).toBe(15_500);
    expect(evalAmountCents('12,50 + 3', 'JPY', 'nl')).toBeNull();
    expect(evalAmountCents('1 234,56 + 10', 'EUR', 'nl')).toBe(124_456);
    expect(evalAmountCents('1 23', 'EUR', 'nl')).toBeNull();
    // one amount the person has to settle leaves the whole sum open
    expect(evalAmountCents('10+1,234', 'KWD', 'en')).toBeNull();
    expect(openTwoWays('10+1,234', 'KWD', 'en')).toEqual({ token: '1,234', grouped: 1_234_000, fraction: 1234 });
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
        expect(parseCents(centsToInput(cents, 'EUR', lang), 'EUR', 'nl')).toBe(cents);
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
    expect(parseCents('1.234', 'JPY', 'nl')).toBe(1234);
    expect(parseCents('1234', 'JPY', 'nl')).toBe(1234);
    expect(parseCents('1234,00', 'JPY', 'nl')).toBe(1234);
    expect(parseCents('1,234', 'KWD', 'nl')).toBe(1234);
    expect(parseCents('1.234,567', 'KWD', 'nl')).toBe(1_234_567);
    expect(parseCents('0,0005', 'KWD', 'nl')).toBe(1);
    expect(parseCents('12,34', 'EUR', 'nl')).toBe(1234);
    expect(parseCents('1.234', 'EUR', 'nl')).toBe(123_400);
  });

  it('refuses a fraction of a yen as it refuses what is no amount', () => {
    for (const text of ['12,5', '-12,5', '0,01', '1.234,5', '1,5']) expect(parseCents(text, 'JPY', 'nl'), text).toBeNull();
    expect(parseCents('12,5', 'EUR', 'nl')).toBe(1250);
    expect(parseCents('12,5', 'KWD', 'nl')).toBe(12_500);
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
        expect(parseCents(centsToInput(cents, currency, lang), currency, 'nl')).toBe(cents);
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
    expect(finerThanCurrency('5,50', 'JPY', 'nl')).toBe(true);
    expect(finerThanCurrency('5,00', 'JPY', 'nl')).toBe(false);
    expect(finerThanCurrency('5,000', 'JPY', 'nl')).toBe(false);
    expect(finerThanCurrency('5,5055', 'EUR', 'nl')).toBe(true);
    expect(finerThanCurrency('0,125', 'EUR', 'nl')).toBe(true);
    expect(finerThanCurrency('1,234', 'EUR', 'en')).toBe(false);
    expect(finerThanCurrency('5,50', 'EUR', 'nl')).toBe(false);
    expect(finerThanCurrency('1,2345', 'KWD', 'nl')).toBe(true);
    expect(finerThanCurrency('1,234', 'KWD', 'nl')).toBe(false);
    expect(finerThanCurrency('10+0,125', 'EUR', 'nl')).toBe(true);
    expect(finerThanCurrency('10+0,12', 'EUR', 'nl')).toBe(false);
    expect(finerThanCurrency('', 'EUR', 'nl')).toBe(false);
    expect(finerThanCurrency('abc', 'EUR', 'nl')).toBe(false);
  });

  it('reads what fits and refuses what it would have to cut', () => {
    expect(fieldCents('5,50', 'EUR', 'nl')).toBe(550);
    expect(fieldCents('550', 'JPY', 'nl')).toBe(550);
    expect(fieldCents('1,234', 'KWD', 'nl')).toBe(1234);
    expect(fieldCents('0,125', 'EUR', 'nl')).toBeNull();
    expect(fieldCents('5,50', 'JPY', 'nl')).toBeNull();
    expect(fieldCents('1,2345', 'KWD', 'nl')).toBeNull();
    expect(fieldCents('99999999999999999', 'EUR', 'nl')).toBeNull();
  });
});

describe('evalAmountCents in the currency of the amount', () => {
  it('sums in yen, euro and dinar minor units', () => {
    expect(evalAmountCents('3*250+100', 'JPY', 'nl')).toBe(850);
    expect(evalAmountCents('3*250+100', 'EUR', 'nl')).toBe(85_000);
    expect(evalAmountCents('3*250+100', 'KWD', 'nl')).toBe(850_000);
    expect(evalAmountCents('1.234+1', 'JPY', 'nl')).toBe(1235);
    expect(evalAmountCents('1,234+0,001', 'KWD', 'nl')).toBe(1235);
    expect(evalAmountCents('1.250,50+100', 'EUR', 'nl')).toBe(135_050);
  });

  it('rounds the result once, half away from zero, in the currency own decimals', () => {
    expect(evalAmountCents('10/3', 'JPY', 'nl')).toBe(3);
    expect(evalAmountCents('5/2', 'JPY', 'nl')).toBe(3);
    expect(evalAmountCents('-5/2', 'JPY', 'nl')).toBe(-3);
    expect(evalAmountCents('10/3', 'EUR', 'nl')).toBe(333);
    expect(evalAmountCents('10/3', 'KWD', 'nl')).toBe(3333);
    expect(evalAmountCents('0,0025*2', 'KWD', 'nl')).toBe(5);
    expect(evalAmountCents('0,285', 'EUR', 'nl')).toBe(29);
    expect(evalAmountCents('0,1+0,2', 'EUR', 'nl')).toBe(30);
  });

  it('refuses a fraction of a yen in any of its numbers', () => {
    expect(evalAmountCents('12,5*2', 'JPY', 'nl')).toBeNull();
    expect(evalAmountCents('12,5*2', 'EUR', 'nl')).toBe(2500);
    expect(evalAmountCents('10/0', 'KWD', 'nl')).toBeNull();
  });
});
