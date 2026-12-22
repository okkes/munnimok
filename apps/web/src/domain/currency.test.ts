import { describe, expect, it } from 'vitest';
import { fromMinor, majorValue, minorUnits, toMinor } from './currency';

describe('minorUnits (ISO 4217)', () => {
  it('gives each currency its own decimals', () => {
    expect(['EUR', 'USD', 'GBP', 'TRY', 'HUF', 'TWD'].map(minorUnits)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XOF'].map(minorUnits)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(['BHD', 'KWD', 'OMR', 'JOD', 'TND', 'IQD', 'LYD'].map(minorUnits)).toEqual([3, 3, 3, 3, 3, 3, 3]);
    expect(['CLF', 'UYW'].map(minorUnits)).toEqual([4, 4]);
  });

  it('reads a code in any case and gives two to no currency or an unknown one', () => {
    expect(minorUnits('jpy')).toBe(0);
    expect(minorUnits(' kwd ')).toBe(3);
    expect(minorUnits('XXX')).toBe(2);
    expect(minorUnits('')).toBe(2);
    expect(minorUnits(undefined)).toBe(2);
    expect(minorUnits(null)).toBe(2);
    expect(minorUnits('ABC')).toBe(2);
  });
});

describe('toMinor', () => {
  it('scales by the currency', () => {
    expect(toMinor('12.34', 'EUR')).toBe(1234);
    expect(toMinor('1234', 'JPY')).toBe(1234);
    expect(toMinor('1.234', 'KWD')).toBe(1234);
    expect(toMinor('1', 'KWD')).toBe(1000);
    expect(toMinor('0.0001', 'CLF')).toBe(1);
  });

  it('rounds half away from zero on the decimal digits', () => {
    expect(toMinor('0.285', 'EUR')).toBe(29);
    expect(toMinor('-0.285', 'EUR')).toBe(-29);
    expect(toMinor('0.284999', 'EUR')).toBe(28);
    expect(toMinor('-0.005', 'EUR')).toBe(-1);
    expect(toMinor('0.0049', 'EUR')).toBe(0);
    expect(toMinor('1.5', 'JPY')).toBe(2);
    expect(toMinor('-1.5', 'JPY')).toBe(-2);
    expect(toMinor('2.4999', 'JPY')).toBe(2);
    expect(toMinor('1.2345', 'KWD')).toBe(1235);
    expect(toMinor('-1.2345', 'KWD')).toBe(-1235);
  });

  it('gets right what a binary float gets wrong', () => {
    // as floats 1.005 * 100 is 100.49999999999999 and 0.285 * 100 is 28.499999999999996
    expect(toMinor(1.005, 'EUR')).toBe(101);
    expect(toMinor(0.285, 'EUR')).toBe(29);
    expect(toMinor(1.0005, 'KWD')).toBe(1001);
    expect(toMinor(0.1 + 0.2, 'EUR')).toBe(30);
    expect(toMinor(4.35, 'EUR')).toBe(435);
    expect(toMinor(-8.675, 'EUR')).toBe(-868);
  });

  it('reads numbers that print with an exponent', () => {
    expect(toMinor(1e-7, 'EUR')).toBe(0);
    expect(toMinor(5e-3, 'EUR')).toBe(1);
    expect(toMinor(1.5e3, 'JPY')).toBe(1500);
    expect(toMinor('2.5E2', 'EUR')).toBe(25_000);
  });

  it('accepts a leading sign, a bare fraction and a trailing mark', () => {
    expect(toMinor('+7', 'EUR')).toBe(700);
    expect(toMinor('.5', 'EUR')).toBe(50);
    expect(toMinor('5.', 'EUR')).toBe(500);
    expect(toMinor('-0', 'EUR')).toBe(0);
    expect(Object.is(toMinor('-0.001', 'EUR'), 0)).toBe(true);
  });

  it('refuses what is no plain decimal or past a safe integer', () => {
    for (const bad of ['', '-', '.', '1,5', '1.2.3', '12 34', 'abc', '1e', '€5'])
      expect(toMinor(bad, 'EUR'), bad).toBeNull();
    expect(toMinor(Number.NaN, 'EUR')).toBeNull();
    expect(toMinor(Number.POSITIVE_INFINITY, 'EUR')).toBeNull();
    expect(toMinor('90071992547409.92', 'EUR')).toBeNull();
    expect(toMinor('90071992547409.91', 'EUR')).toBe(Number.MAX_SAFE_INTEGER);
    expect(toMinor(1e21, 'EUR')).toBeNull();
  });
});

describe('fromMinor', () => {
  it('writes every decimal the currency has', () => {
    expect(fromMinor(1234, 'EUR')).toBe('12.34');
    expect(fromMinor(5, 'EUR')).toBe('0.05');
    expect(fromMinor(0, 'EUR')).toBe('0.00');
    expect(fromMinor(1234, 'JPY')).toBe('1234');
    expect(fromMinor(0, 'JPY')).toBe('0');
    expect(fromMinor(1234, 'KWD')).toBe('1.234');
    expect(fromMinor(7, 'KWD')).toBe('0.007');
    expect(fromMinor(1, 'CLF')).toBe('0.0001');
  });

  it('keeps the sign and never writes a negative zero', () => {
    expect(fromMinor(-5, 'EUR')).toBe('-0.05');
    expect(fromMinor(-1234, 'JPY')).toBe('-1234');
    expect(fromMinor(-1234, 'KWD')).toBe('-1.234');
    expect(fromMinor(-0, 'EUR')).toBe('0.00');
  });

  it('rounds a fractional minor amount half away from zero and throws for no number', () => {
    expect(fromMinor(12.5, 'EUR')).toBe('0.13');
    expect(fromMinor(-12.5, 'EUR')).toBe('-0.13');
    expect(() => fromMinor(Number.NaN, 'EUR')).toThrow(RangeError);
  });

  it('is exact for the largest safe amount and reads back through toMinor', () => {
    expect(fromMinor(Number.MAX_SAFE_INTEGER, 'EUR')).toBe('90071992547409.91');
    for (const currency of ['EUR', 'JPY', 'KWD', 'CLF'])
      for (const minor of [0, 1, -1, 99, 1001, -123_456_789, Number.MAX_SAFE_INTEGER])
        expect(toMinor(fromMinor(minor, currency), currency)).toBe(minor);
  });
});

describe('majorValue', () => {
  it('is the number Intl and charts take, equal to the old division by a hundred for two decimals', () => {
    for (const cents of [0, 1, 5, 1234, -1234, 28, 101, 999_999]) expect(majorValue(cents, 'EUR')).toBe(cents / 100);
    expect(majorValue(1234, 'JPY')).toBe(1234);
    expect(majorValue(1234, 'KWD')).toBe(1.234);
  });
});
