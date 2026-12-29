import { describe, expect, it } from 'vitest';
import { mulDecimal } from '@/domain/currency';
import { convert } from '@/domain/fx';
import type { RateBook } from '@/domain/fx';
import { resolveSplitsFor } from '@/domain/splits';
import type { Lang } from '@/i18n';
import { accountChanges, accountForm } from '@/features/accounts/accountForm';
import type { AccountRow } from '@/db/types';
import { decimalToInput, parseDecimal, parsePct } from './money';
import { withTypedRate } from './rates';
import { fmtUnitPrice, fmtWorkedPrice, readUnitPrice, unitPriceToInput } from './unitPrice';

// currencies with no, two and three decimals: nothing here may follow them
const CURRENCIES = ['JPY', 'EUR', 'KWD'] as const;
const MARKS: readonly (readonly [Lang, string, string])[] = [['en', '.', ','], ['nl', ',', '.'], ['tr', ',', '.']];

describe('a typed price per piece', () => {
  it.each(CURRENCIES)('keeps every decimal typed in %s, in each language, and is written back as typed', (currency) => {
    for (const [lang, mark] of MARKS) {
      for (const digits of ['1234.5678', '0.00001234', '0.0000000001', '12.34567']) {
        const text = digits.replace('.', mark);
        expect(readUnitPrice(text, currency, lang), `${text} ${lang}`).toEqual({ price: digits, problem: null });
        expect(unitPriceToInput(digits, currency, lang)).toBe(text);
      }
    }
  });

  it('a short one is written with the decimals of its currency', () => {
    expect(unitPriceToInput('12.5', 'EUR', 'nl')).toBe('12,50');
    expect(unitPriceToInput('12', 'KWD', 'en')).toBe('12.000');
    expect(unitPriceToInput('12', 'JPY', 'en')).toBe('12');
  });

  it('the language’s own mark before three digits is a fraction, its thousands mark there is the person’s to settle', () => {
    for (const currency of CURRENCIES) {
      for (const [lang, own, other] of MARKS) {
        expect(readUnitPrice(`1${own}234`, currency, lang)).toEqual({ price: '1.234', problem: null });
        expect(readUnitPrice(`1${other}234`, currency, lang)).toEqual({ price: null, problem: 'twoWays', open: { grouped: '1234', fraction: '1.234' } });
        expect(readUnitPrice(`1${other}234${own}5`, currency, lang).price).toBe('1234.5');
      }
    }
  });

  it.each([
    ['', 'missing'],
    ['1.2.3', 'unreadable'],
    ['.', 'unreadable'],
    ['0.12345678901', 'tooFine'],
    ['99999999999999999', 'unreadable'],
  ])('"%s" is %s', (text, problem) => {
    expect(readUnitPrice(text, 'EUR', 'en')).toEqual({ price: null, problem });
  });

  it('is shown with its own decimals, and one that was worked out with the digits that say something', () => {
    expect(fmtUnitPrice({ text: '1234.5678', currency: 'EUR' }, 'en')).toBe('€1,234.5678');
    expect(fmtUnitPrice({ text: '0.004321', currency: 'JPY' }, 'en')).toBe('¥0.004321');
    expect(fmtUnitPrice({ text: '5', currency: 'EUR' }, 'en')).toBe('€5.00');
    expect(fmtWorkedPrice(0.00041236, 'EUR', 'en')).toBe('€0.0004124');
    expect(fmtWorkedPrice(50, 'EUR', 'en')).toBe('€50.00');
    expect(fmtWorkedPrice(1234.5678, 'EUR', 'en')).toBe('€1,234.57');
    expect(fmtWorkedPrice(0, 'EUR', 'en')).toBe('€0.00');
  });
});

describe('what is no amount keeps its own precision beside any currency', () => {
  it('an exchange rate: typed, kept, written back, and used whole', () => {
    for (const [lang, mark] of MARKS) {
      const text = `0${mark}004321`;
      const kept = withTypedRate({}, 'JPY>EUR', text);
      expect(kept).toEqual({ 'JPY>EUR': 0.004321 });
      expect(decimalToInput(kept!['JPY>EUR'], lang)).toBe(text);
    }
    const book: RateBook = { between: () => ({ rate: 0.004321, on: '2026-12-01', source: 'manual' }) };
    // 100 000 yen at 0.004321 is 432.1: rounded once, in the decimals of what it became
    expect(convert({ cents: 100_000, currency: 'JPY' }, 'EUR', '2026-12-01', book)).toMatchObject({ cents: 43_210, rate: 0.004321 });
    expect(convert({ cents: 100_000, currency: 'JPY' }, 'KWD', '2026-12-01', book)).toMatchObject({ cents: 432_100, rate: 0.004321 });
    expect(convert({ cents: 10_000_000, currency: 'EUR' }, 'JPY', '2026-12-01', book)).toMatchObject({ cents: 432, rate: 0.004321 });
  });

  it.each(CURRENCIES)('an interest of 3.875 % on a loan in %s', (currency) => {
    const loan = { id: 'l', spaceId: 's', name: 'Loan', type: 'loan', source: 'manual', currency, balanceCents: -100_000, deleted: 0 } as unknown as AccountRow;
    for (const [lang, mark] of MARKS) {
      const text = `3${mark}875`;
      const changes = accountChanges(loan, { apr: text }, currency, lang);
      expect(changes.interestPctYear).toBe(3.875);
      expect(accountForm({ ...loan, ...changes }, lang).apr).toBe(text);
    }
  });

  it('a share in percent is kept to a hundredth, whatever the currency; only what it takes is rounded to an amount', () => {
    for (const [lang, mark] of MARKS) {
      expect(parsePct(`33${mark}33`)).toBe(33.33);
      expect(decimalToInput(33.33, lang)).toBe(`33${mark}33`);
    }
    // 1000 yen, 10.00 euro, 1.000 dinar: the same minor units, the same shares
    const rows = resolveSplitsFor(1000, [33.33, 33.33, 33.34].map((pct, i) => ({ catId: `c${i}`, amountCents: 0, pct })));
    expect(rows.map((row) => row.pct)).toEqual([33.33, 33.33, 33.34]);
    expect(rows.reduce((sum, row) => sum + row.amountCents, 0)).toBe(1000);
  });

  it('a quantity, and what a weighed line comes to: 0.455 kg at 12.99', () => {
    expect(parseDecimal('0,123456')).toBe(0.123456);
    expect(CURRENCIES.map((currency) => mulDecimal('12.99', parseDecimal('0,455')!, currency))).toEqual([6, 591, 5910]);
  });
});
