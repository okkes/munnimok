// @vitest-environment node
/// <reference types="node" />
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ISO_MINOR_UNITS,
  convertMinor,
  decimalText,
  fromMinor,
  legacyHundredths,
  majorValue,
  minorFactor,
  minorOfMajor,
  minorUnits,
  mulDecimal,
  namedCurrency,
  roundToMajor,
  toMinor,
} from './currency';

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

describe('namedCurrency', () => {
  it('gives the code in capitals, and nothing where none is named: "XXX" is the ISO code for no currency', () => {
    expect(namedCurrency(' eur ')).toBe('EUR');
    expect(namedCurrency('USD')).toBe('USD');
    expect(['XXX', 'xxx', '', '  ', null, undefined].map(namedCurrency)).toEqual(['', '', '', '', '', '']);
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

describe('minorFactor', () => {
  it('is how many minor units make one major unit', () => {
    expect(['JPY', 'EUR', 'KWD', 'CLF'].map(minorFactor)).toEqual([1, 100, 1000, 10_000]);
    expect(minorFactor('XXX')).toBe(100);
    expect(minorFactor(undefined)).toBe(100);
  });
});

describe('minorOfMajor', () => {
  it('gives a threshold in major units as minor units of each currency', () => {
    expect(minorOfMajor(100, 'JPY')).toBe(100);
    expect(minorOfMajor(100, 'EUR')).toBe(10_000);
    expect(minorOfMajor(100, 'KWD')).toBe(100_000);
    expect(minorOfMajor(100, 'CLF')).toBe(1_000_000);
    expect(minorOfMajor(0.5, 'EUR')).toBe(50);
  });

  it('rounds half away from zero, negative amounts too', () => {
    expect(minorOfMajor(2.5, 'JPY')).toBe(3);
    expect(minorOfMajor(-2.5, 'JPY')).toBe(-3);
    expect(minorOfMajor(0.285, 'EUR')).toBe(29);
    expect(minorOfMajor(-0.285, 'EUR')).toBe(-29);
    expect(minorOfMajor(-0.0005, 'KWD')).toBe(-1);
    expect(minorOfMajor(0.00005, 'CLF')).toBe(1);
  });

  it('throws rather than lose digits past a safe integer or take no number', () => {
    expect(minorOfMajor(Number.MAX_SAFE_INTEGER, 'JPY')).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => minorOfMajor(Number.MAX_SAFE_INTEGER, 'EUR')).toThrow(RangeError);
    expect(() => minorOfMajor(1e15, 'CLF')).toThrow(RangeError);
    expect(() => minorOfMajor(Number.NaN, 'EUR')).toThrow(RangeError);
    expect(() => minorOfMajor(Number.POSITIVE_INFINITY, 'JPY')).toThrow(RangeError);
  });
});

describe('roundToMajor', () => {
  it('rounds to whole major units of each currency', () => {
    expect(roundToMajor(12_345, 'JPY')).toBe(12_345);
    expect(roundToMajor(12_345, 'EUR')).toBe(12_300);
    expect(roundToMajor(12_350, 'EUR')).toBe(12_400);
    expect(roundToMajor(12_345, 'KWD')).toBe(12_000);
    expect(roundToMajor(12_500, 'KWD')).toBe(13_000);
    expect(roundToMajor(125_000, 'CLF')).toBe(130_000);
  });

  it('rounds to a step of major units, coarser or finer than one', () => {
    expect(roundToMajor(12_345, 'JPY', 10)).toBe(12_350);
    expect(roundToMajor(12_345, 'JPY', 100)).toBe(12_300);
    expect(roundToMajor(12_345, 'EUR', 10)).toBe(12_000);
    expect(roundToMajor(12_347, 'EUR', 0.05)).toBe(12_345);
    expect(roundToMajor(12_348, 'EUR', '0.05')).toBe(12_350);
    expect(roundToMajor(1_234_567, 'KWD', 0.5)).toBe(1_234_500);
    expect(roundToMajor(1_234_567, 'CLF', 0.01)).toBe(1_234_600);
  });

  it('rounds half away from zero, negative amounts and a fractional average too', () => {
    expect(roundToMajor(-12_350, 'EUR')).toBe(-12_400);
    expect(roundToMajor(-12_349, 'EUR')).toBe(-12_300);
    expect(roundToMajor(-5, 'JPY', 10)).toBe(-10);
    expect(roundToMajor(-1_500, 'KWD')).toBe(-2_000);
    expect(roundToMajor(-5_000, 'CLF')).toBe(-10_000);
    expect(roundToMajor(14_999.5, 'EUR')).toBe(15_000);
    expect(roundToMajor(14_949.99, 'EUR')).toBe(14_900);
    expect(Object.is(roundToMajor(-40, 'EUR'), 0)).toBe(true);
  });

  it('refuses a step that is no whole number of minor units and a result past a safe integer', () => {
    expect(() => roundToMajor(5, 'JPY', 0.5)).toThrow(RangeError);
    expect(() => roundToMajor(5, 'EUR', 0.001)).toThrow(RangeError);
    expect(() => roundToMajor(5, 'EUR', 0)).toThrow(RangeError);
    expect(() => roundToMajor(5, 'EUR', -1)).toThrow(RangeError);
    expect(() => roundToMajor(Number.MAX_SAFE_INTEGER, 'EUR')).toThrow(RangeError);
    expect(() => roundToMajor(2 ** 60, 'JPY')).toThrow(RangeError);
  });
});

describe('convertMinor', () => {
  // made-up rates, in units of each currency one euro buys
  const RATE = { EUR: 1, USD: 1.25, JPY: 160, KWD: 0.33, CLF: 0.025 };

  it('converts between currencies of the same decimals', () => {
    expect(convertMinor(10_000, 'EUR', 'USD', RATE.EUR, RATE.USD)).toBe(12_500);
    expect(convertMinor(12_500, 'USD', 'EUR', RATE.USD, RATE.EUR)).toBe(10_000);
  });

  it('scales by the difference in decimals between the two currencies', () => {
    expect(convertMinor(10_000, 'EUR', 'JPY', RATE.EUR, RATE.JPY)).toBe(16_000);
    expect(convertMinor(16_000, 'JPY', 'EUR', RATE.JPY, RATE.EUR)).toBe(10_000);
    expect(convertMinor(10_000, 'EUR', 'KWD', RATE.EUR, RATE.KWD)).toBe(33_000);
    expect(convertMinor(33_000, 'KWD', 'EUR', RATE.KWD, RATE.EUR)).toBe(10_000);
    expect(convertMinor(33_000, 'KWD', 'JPY', RATE.KWD, RATE.JPY)).toBe(16_000);
    expect(convertMinor(16_000, 'JPY', 'KWD', RATE.JPY, RATE.KWD)).toBe(33_000);
    expect(convertMinor(10_000, 'EUR', 'CLF', RATE.EUR, RATE.CLF)).toBe(25_000);
    expect(convertMinor(25_000, 'CLF', 'JPY', RATE.CLF, RATE.JPY)).toBe(16_000);
    expect(convertMinor(25_000, 'CLF', 'KWD', RATE.CLF, RATE.KWD)).toBe(33_000);
  });

  it('rounds once, half away from zero, where a float rounds the wrong way', () => {
    // as floats 100 * 1.005 is 100.49999999999999
    expect(convertMinor(100, 'EUR', 'USD', 1, 1.005)).toBe(101);
    expect(convertMinor(-100, 'EUR', 'USD', 1, 1.005)).toBe(-101);
    expect(convertMinor(4, 'JPY', 'EUR', RATE.JPY, RATE.EUR)).toBe(3);
    expect(convertMinor(-4, 'JPY', 'EUR', RATE.JPY, RATE.EUR)).toBe(-3);
    expect(convertMinor(3, 'JPY', 'EUR', RATE.JPY, RATE.EUR)).toBe(2);
    expect(convertMinor(1, 'KWD', 'EUR', RATE.KWD, RATE.EUR)).toBe(0);
    expect(convertMinor(5, 'KWD', 'EUR', RATE.KWD, RATE.EUR)).toBe(2);
  });

  it('takes a manual pair as a rate against one', () => {
    expect(convertMinor(10_000, 'EUR', 'JPY', 1, '162.5')).toBe(16_250);
    expect(convertMinor(16_250, 'JPY', 'EUR', '162.5', 1)).toBe(10_000);
  });

  it('gives the same code back unchanged, in any case', () => {
    expect(convertMinor(1234, 'EUR', 'eur', 1, 2)).toBe(1234);
    expect(convertMinor(-1234, 'JPY', ' JPY ', 160, 1)).toBe(-1234);
  });

  it('throws for a rate that is no positive number and rather than lose digits past a safe integer', () => {
    expect(() => convertMinor(100, 'EUR', 'USD', 0, 1.25)).toThrow(RangeError);
    expect(() => convertMinor(100, 'EUR', 'USD', 1, -1.25)).toThrow(RangeError);
    expect(() => convertMinor(100, 'EUR', 'USD', 1, Number.NaN)).toThrow(RangeError);
    expect(() => convertMinor(Number.MAX_SAFE_INTEGER, 'EUR', 'JPY', 1, 160)).toThrow(RangeError);
    expect(() => convertMinor(1e15, 'JPY', 'KWD', 1, 1)).toThrow(RangeError);
    expect(() => convertMinor(2 ** 60, 'EUR', 'USD', 1, 1)).toThrow(RangeError);
  });
});

describe('mulDecimal', () => {
  it('multiplies minor units by a decimal factor and rounds half away from zero', () => {
    expect(mulDecimal(1299, 3, 'EUR')).toBe(3897);
    expect(mulDecimal(1299, 0.5, 'EUR')).toBe(650);
    expect(mulDecimal(-1299, 0.5, 'EUR')).toBe(-650);
    expect(mulDecimal(1299, '0.333', 'JPY')).toBe(433);
    expect(mulDecimal(1299, '0.5', 'KWD')).toBe(650);
    expect(mulDecimal(-12_345, '0.1', 'CLF')).toBe(-1235);
  });

  it('reads a major unit price as text and answers in the currency own minor units', () => {
    expect(mulDecimal('1.299', '0.5', 'JPY')).toBe(1);
    expect(mulDecimal('1.299', '0.5', 'EUR')).toBe(65);
    expect(mulDecimal('1.299', '0.5', 'KWD')).toBe(650);
    expect(mulDecimal('1.2345', 3, 'CLF')).toBe(37_035);
    expect(mulDecimal('1.29999', 2, 'CLF')).toBe(26_000);
    expect(mulDecimal('-0.005', 1, 'EUR')).toBe(-1);
  });

  it('takes a percent and a period of loan interest by a divisor, rounded once', () => {
    expect(mulDecimal(10_000, 5, 'EUR', 100)).toBe(500);
    expect(mulDecimal(100_000, 4.9, 'EUR', 1200)).toBe(408);
    expect(mulDecimal(100_000, 4.9, 'JPY', 1200)).toBe(408);
    expect(mulDecimal(3, 1, 'KWD', 2)).toBe(2);
    expect(mulDecimal(-3, 1, 'KWD', 2)).toBe(-2);
  });

  it('is exact where a float is not', () => {
    // as floats 100 * 1.005 is 100.49999999999999 and 100 * 0.285 is 28.499999999999996; Math.round takes -0.5 to zero
    expect(mulDecimal(100, 1.005, 'EUR')).toBe(101);
    expect(mulDecimal(100, 0.285, 'EUR')).toBe(29);
    expect(mulDecimal(-1000, '0.0005', 'EUR')).toBe(-1);
  });

  it('throws for what is no decimal, a divisor of zero or less, and rather than lose digits past a safe integer', () => {
    expect(() => mulDecimal(100, Number.NaN, 'EUR')).toThrow(RangeError);
    expect(() => mulDecimal('1,5', 2, 'EUR')).toThrow(RangeError);
    expect(() => mulDecimal(100, 'abc', 'EUR')).toThrow(RangeError);
    expect(() => mulDecimal(100, 1, 'EUR', 0)).toThrow(RangeError);
    expect(() => mulDecimal(100, 1, 'EUR', -2)).toThrow(RangeError);
    expect(() => mulDecimal(Number.MAX_SAFE_INTEGER, 2, 'EUR')).toThrow(RangeError);
    expect(() => mulDecimal(2 ** 60, 1, 'EUR')).toThrow(RangeError);
    expect(() => mulDecimal('90071992547409.92', 1, 'EUR')).toThrow(RangeError);
    expect(mulDecimal('90071992547409.91', 1, 'EUR')).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('decimalText', () => {
  it('writes a number as its shortest round-trip decimal, never with an exponent', () => {
    expect(decimalText(1.299)).toBe('1.299');
    expect(decimalText(1234)).toBe('1234');
    expect(decimalText(0.1 + 0.2)).toBe('0.30000000000000004');
    expect(decimalText(1e-7)).toBe('0.0000001');
    expect(decimalText(-1.5e-7)).toBe('-0.00000015');
    expect(decimalText(1e21)).toBe('1000000000000000000000');
    expect(decimalText(-0)).toBe('0');
  });

  it('gives back the decimal meant for up to 15 significant digits', () => {
    expect(decimalText(0.123456789012345)).toBe('0.123456789012345');
    expect(decimalText(123456789.012345)).toBe('123456789.012345');
    expect(decimalText(Number.MAX_SAFE_INTEGER)).toBe('9007199254740991');
  });

  it('throws for no number', () => {
    expect(() => decimalText(Number.NaN)).toThrow(RangeError);
    expect(() => decimalText(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('legacyHundredths', () => {
  it('is the minor amount itself for a two-decimal currency', () => {
    for (const minor of [0, 1, -1, 1234, -98_765, Number.MAX_SAFE_INTEGER]) expect(legacyHundredths(minor, 'EUR')).toBe(minor);
  });

  it('gives hundredths of the major unit, rounded half away from zero', () => {
    expect(legacyHundredths(1234, 'JPY')).toBe(123_400);
    expect(legacyHundredths(-1234, 'JPY')).toBe(-123_400);
    expect(legacyHundredths(1230, 'KWD')).toBe(123);
    expect(legacyHundredths(1234, 'KWD')).toBe(123);
    expect(legacyHundredths(1235, 'KWD')).toBe(124);
    expect(legacyHundredths(-1235, 'KWD')).toBe(-124);
    expect(legacyHundredths(12_350, 'CLF')).toBe(124);
    expect(legacyHundredths(-12_349, 'CLF')).toBe(-123);
  });

  it('throws rather than lose digits past a safe integer', () => {
    expect(() => legacyHundredths(Number.MAX_SAFE_INTEGER, 'JPY')).toThrow(RangeError);
    expect(() => legacyHundredths(2 ** 60, 'KWD')).toThrow(RangeError);
    expect(() => legacyHundredths(Number.NaN, 'EUR')).toThrow(RangeError);
  });
});

/** the server's copy of the table; it may live in the connector kit or in the shared currency project */
const SERVER = path.resolve(__dirname, '../../../../server/src');
const SERVER_TABLES = [path.join(SERVER, 'connectors/Connector.Kit/Normalization'), path.join(SERVER, 'Munni.Currency')];

function serverTableFiles(): string[] {
  const found: string[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== 'bin' && name !== 'obj') visit(full);
      } else if (name === 'CurrencyMinorUnits.cs') found.push(full);
    }
  };
  for (const dir of SERVER_TABLES.filter((d) => existsSync(d))) visit(dir);
  if (found.length === 0)
    throw new Error(`CurrencyMinorUnits.cs is in neither ${SERVER_TABLES.join(' nor ')}: point this test at where it moved`);
  return found;
}

/** each quoted code with the first digit the table pairs with it: `Create(code, 0)`, `("CLF", 4)`, `=> 3` or `] = 3` */
function serverDecimals(source: string): Record<string, number> {
  const code = source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/\/\/.*$/gm, '');
  const table: Record<string, number> = {};
  for (const match of code.matchAll(/"([A-Z]{3})"/g)) {
    const digit = /(?:,|=>?)\s*(\d)\s*[),;}]/.exec(code.slice(match.index + match[0].length));
    if (digit) table[match[1]] = Number(digit[1]);
  }
  return table;
}

describe('the server currency table', () => {
  it('lists the same currencies with the same decimals as this one', () => {
    for (const file of serverTableFiles()) {
      const server = serverDecimals(readFileSync(file, 'utf8'));
      expect(Object.keys(server).length, `no codes read from ${file}: teach this test its new shape`).toBeGreaterThan(0);
      const notTwo = Object.fromEntries(Object.entries(server).filter(([, digits]) => digits !== 2));
      expect(notTwo, file).toEqual(ISO_MINOR_UNITS);
    }
  });
});
