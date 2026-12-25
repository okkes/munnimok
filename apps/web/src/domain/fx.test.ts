import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { convertMinor } from './currency';
import { convert, sumIn } from './fx';
import type { RateBook } from './fx';

interface Vector {
  from: string;
  to: string;
  cents: number;
  perEurFrom: string;
  perEurTo: string;
  expected: number;
}

const VECTORS = (JSON.parse(readFileSync(path.resolve(__dirname, 'fx-vectors.json'), 'utf8')) as { vectors: Vector[] }).vectors;

/** a book of fixed rates per euro on one day, the way the cache answers */
const ecbBook = (perEur: Record<string, string>, day = '2026-12-01'): RateBook => ({
  between: (from, to) => {
    const rate = (code: string) => (code === 'EUR' ? 1 : Number(perEur[code]));
    if (!(rate(from) > 0) || !(rate(to) > 0)) return null;
    return { rate: rate(to) / rate(from), on: day, source: 'ECB' };
  },
});

const EMPTY: RateBook = { between: () => null };

describe('the shared rounding vectors', () => {
  it('cover JPY, EUR, KWD and CLF both ways, through convertMinor', () => {
    const pairs = new Set(VECTORS.map((v) => `${v.from}>${v.to}`));
    for (const [a, b] of [['EUR', 'JPY'], ['EUR', 'KWD'], ['EUR', 'CLF'], ['JPY', 'KWD']]) {
      expect(pairs.has(`${a}>${b}`) && pairs.has(`${b}>${a}`), `${a} and ${b}`).toBe(true);
    }
    for (const v of VECTORS) {
      expect(convertMinor(v.cents, v.from, v.to, v.perEurFrom, v.perEurTo), JSON.stringify(v)).toBe(v.expected);
    }
  });

  it('give the same figures through the conversion service', () => {
    for (const v of VECTORS) {
      const book = ecbBook({ [v.from]: v.perEurFrom, [v.to]: v.perEurTo });
      const out = convert({ cents: v.cents, currency: v.from }, v.to, '2026-12-01', book);
      expect(out, JSON.stringify(v)).toMatchObject({ kind: 'estimated', cents: v.expected });
    }
  });
});

describe('convert', () => {
  const book = ecbBook({ USD: '1.25' });

  it('without a rate gives no figure at all, never the amount as it stands', () => {
    expect(convert({ cents: 1000, currency: 'USD' }, 'EUR', '2026-12-01', EMPTY)).toEqual({ kind: 'noRate' });
    expect(convert({ cents: 1000, currency: 'GBP' }, 'EUR', 'latest', book)).toEqual({ kind: 'noRate' });
  });

  it('leaves an amount in its own currency alone', () => {
    expect(convert({ cents: 1234, currency: 'EUR' }, 'EUR', '2026-12-01', EMPTY)).toEqual({ kind: 'same', cents: 1234 });
  });

  it('an amount that names no currency is taken as it stands: there is nothing to convert it from', () => {
    // a wallet's bank states "XXX", the ISO code for no currency
    expect(convert({ cents: 1250, currency: 'XXX' }, 'EUR', 'latest', EMPTY)).toEqual({ kind: 'same', cents: 1250 });
    expect(convert({ cents: 1250, currency: '' }, 'EUR', '2026-12-01', book)).toEqual({ kind: 'same', cents: 1250 });
    expect(convert({ cents: 1250, currency: 'EUR' }, 'xxx', '2026-12-01', book)).toEqual({ kind: 'same', cents: 1250 });
  });

  it('an estimate carries its rate, its day and where the rate came from', () => {
    expect(convert({ cents: 1000, currency: 'EUR' }, 'USD', '2026-12-03', ecbBook({ USD: '1.25' }, '2026-12-02'))).toEqual({
      kind: 'estimated',
      cents: 1250,
      rate: 1.25,
      on: '2026-12-02',
      source: 'ECB',
    });
    const manual: RateBook = { between: () => ({ rate: 30, on: '2026-12-03', source: 'manual' }) };
    expect(convert({ cents: 200, currency: 'USD' }, 'TRY', '2026-12-03', manual)).toMatchObject({ kind: 'estimated', cents: 6000, source: 'manual' });
  });

  it('a stated counterpart wins over any rate and is confirmed', () => {
    expect(convert({ cents: 1000, currency: 'EUR' }, 'USD', '2026-12-01', book, { cents: 1190, currency: 'USD' })).toEqual({ kind: 'confirmed', cents: 1190 });
    expect(convert({ cents: 1000, currency: 'EUR' }, 'USD', '2026-12-01', EMPTY, { cents: 1190, currency: 'USD' })).toEqual({ kind: 'confirmed', cents: 1190 });
  });

  it('a counterpart in a third currency says nothing about this one', () => {
    expect(convert({ cents: 1000, currency: 'EUR' }, 'USD', '2026-12-01', EMPTY, { cents: 900, currency: 'GBP' })).toEqual({ kind: 'noRate' });
  });

  it('a rate that is no rate, or a result past a safe integer, gives no figure', () => {
    const broken: RateBook = { between: () => ({ rate: 0, on: '2026-12-01', source: 'manual' }) };
    expect(convert({ cents: 1000, currency: 'EUR' }, 'USD', '2026-12-01', broken)).toEqual({ kind: 'noRate' });
    const huge: RateBook = { between: () => ({ rate: 1e12, on: '2026-12-01', source: 'manual' }) };
    expect(convert({ cents: 9_000_000_000_000, currency: 'EUR' }, 'VND', '2026-12-01', huge)).toEqual({ kind: 'noRate' });
  });
});

describe('sumIn', () => {
  const book = ecbBook({ USD: '1.25' });

  it('adds what it can convert and says an estimate is in it', () => {
    const out = sumIn(
      [
        { money: { cents: 1000, currency: 'EUR' }, on: 'latest' },
        { money: { cents: 1250, currency: 'USD' }, on: 'latest' },
      ],
      'EUR',
      book,
    );
    expect(out).toEqual({ cents: 2000, estimated: true, missing: [] });
  });

  it('never adds an amount it has no rate for: it is listed as missing', () => {
    const out = sumIn(
      [
        { money: { cents: 1000, currency: 'EUR' }, on: 'latest' },
        { money: { cents: 500, currency: 'GBP' }, on: 'latest' },
      ],
      'EUR',
      book,
    );
    expect(out).toEqual({ cents: 1000, estimated: false, missing: [{ cents: 500, currency: 'GBP' }] });
  });

  it('counts the balance of a wallet whose bank names no currency, as it stands and not as an estimate', () => {
    const out = sumIn(
      [
        { money: { cents: 5000, currency: 'EUR' }, on: 'latest' },
        { money: { cents: 1250, currency: 'XXX' }, on: 'latest' },
      ],
      'EUR',
      EMPTY,
    );
    expect(out).toEqual({ cents: 6250, estimated: false, missing: [] });
  });

  it('a stated counterpart adds as confirmed; nothing at all and empty amounts add nothing', () => {
    expect(sumIn([{ money: { cents: 1000, currency: 'EUR' }, on: '2026-12-01', actual: { cents: 1190, currency: 'USD' } }], 'USD', EMPTY)).toEqual({
      cents: 1190,
      estimated: false,
      missing: [],
    });
    expect(sumIn([], 'EUR', book)).toEqual({ cents: 0, estimated: false, missing: [] });
    const noBalance = { cents: undefined as unknown as number, currency: 'GBP' };
    expect(sumIn([{ money: noBalance, on: 'latest' }, { money: { cents: 0, currency: 'GBP' }, on: 'latest' }], 'EUR', book)).toEqual({
      cents: 0,
      estimated: false,
      missing: [],
    });
  });
});
