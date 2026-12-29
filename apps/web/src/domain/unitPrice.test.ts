import { describe, expect, it } from 'vitest';
import { addExact, exactPrice, keptPrice } from './unitPrice';

describe('a price per piece beside the minor units of its currency', () => {
  it.each([
    ['1234.5678', 'EUR', 123_457, '1234.5678'],
    ['1234.5', 'EUR', 123_450, null],
    ['1234.50', 'EUR', 123_450, null],
    ['0.004321', 'JPY', 0, '0.004321'],
    ['150', 'JPY', 150, null],
    ['1.2345', 'KWD', 1235, '1.2345'],
    ['1.234', 'KWD', 1234, null],
  ])('%s %s is kept as %s minor units and %s', (text, currency, cents, exact) => {
    expect(keptPrice(text, currency)).toEqual({ cents, exact });
    expect(Number(exactPrice(cents, exact, currency))).toBe(Number(text));
  });

  it('a price past what an amount can hold is none', () => {
    expect(keptPrice('99999999999999999', 'EUR')).toBeNull();
  });

  it('an exact price left beside minor units another price brought is not read', () => {
    expect(exactPrice(5000, '1234.5678', 'EUR')).toBe('50.00');
  });
});

describe('pieces added on their digits', () => {
  it.each([
    [0.1, 0.2, 0.3],
    [0.123456, 1, 1.123456],
    [0.00000012, 0.00000003, 0.00000015],
    [1.005, -1.005, 0],
    [0.3, -0.5, -0.2],
    [10, 5, 15],
  ])('%s and %s are %s', (a, b, sum) => {
    expect(addExact(a, b)).toBe(sum);
  });
});
