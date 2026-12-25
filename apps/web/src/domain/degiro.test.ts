import { describe, expect, it } from 'vitest';
import { parseDegiroNumber, parseDegiroPortfolio, parseDegiroTransactions } from './degiro';

// a made-up export in the broker's layout: every money column is followed by an unnamed column with its currency
const HEADER =
  'Datum,Tijd,Product,ISIN,Beurs,Uitvoeringsplaats,Aantal,Koers,,Lokale waarde,,Waarde,,Wisselkoers,Transactiekosten en/of,,Totaal,,Order ID';
const EXPORT = [
  HEADER,
  '02-06-2026,09:15,WORLD INDEX FUND UCITS ETF,XX0000000001,EAM,XAMS,4,25.50,EUR,-102.00,EUR,-102.00,EUR,,-1.00,EUR,-103.00,EUR,ord-a',
  '03-06-2026,15:40,EXAMPLE TECH INC,XX0000000002,NDQ,XNAS,10,150.00,USD,-1500.00,USD,-1385.00,EUR,1.0830,-2.50,EUR,-1387.50,EUR,ord-b',
  '04-06-2026,02:10,SAMPLE MOTORS,XX0000000003,TYO,XTKS,100,2500,JPY,-250000,JPY,-250000,JPY,,-500,JPY,-250500,JPY,ord-c',
  '05-06-2026,10:00,BROKEN ROW CO,XX0000000004,EAM,XAMS,1,10.00,E?R,-10.00,,-10.00,12,,,,-10.00,,ord-d',
].join('\n');

describe('DEGIRO transactions export', () => {
  const parsed = parseDegiroTransactions(EXPORT);
  const lot = (key: string) => parsed.lots.find((l) => l.key === key)!;
  const holding = (isin: string) => parsed.holdings.find((h) => h.isin === isin)!;

  it('a euro fund: every column in euro, the fee its own lot', () => {
    expect(holding('XX0000000001')).toMatchObject({ assetClass: 'etf', currency: 'EUR' });
    expect(lot('deg:ord-a')).toMatchObject({ kind: 'buy', date: '2026-06-02', quantity: 4, amount: { amount: -102, currency: 'EUR', cents: -10_200 } });
    expect(lot('deg:ord-a').trade).toEqual({
      price: { amount: 25.5, currency: 'EUR', cents: 2550 },
      local: { amount: -102, currency: 'EUR', cents: -10_200 },
      total: { amount: -103, currency: 'EUR', cents: -10_300 },
    });
    expect(lot('deg:ord-a:fee')).toMatchObject({ kind: 'fee', amount: { currency: 'EUR', cents: -100 } });
  });

  it('a dollar stock bought from a euro account: price and local value in dollars, value and total in euro', () => {
    // the cost is what the account was booked: euro, so the holding is kept in euro
    expect(holding('XX0000000002').currency).toBe('EUR');
    expect(lot('deg:ord-b').amount).toEqual({ amount: -1385, currency: 'EUR', cents: -138_500 });
    expect(lot('deg:ord-b').trade).toEqual({
      price: { amount: 150, currency: 'USD', cents: 15_000 },
      local: { amount: -1500, currency: 'USD', cents: -150_000 },
      total: { amount: -1387.5, currency: 'EUR', cents: -138_750 },
    });
    expect(lot('deg:ord-b:fee').amount).toEqual({ amount: -2.5, currency: 'EUR', cents: -250 });
  });

  it('a row in yen is read in whole yen', () => {
    expect(holding('XX0000000003').currency).toBe('JPY');
    expect(lot('deg:ord-c').amount).toEqual({ amount: -250_000, currency: 'JPY', cents: -250_000 });
    expect(lot('deg:ord-c').trade?.price).toEqual({ amount: 2500, currency: 'JPY', cents: 2500 });
    expect(lot('deg:ord-c:fee').amount.cents).toBe(-500);
  });

  it('a damaged or empty currency cell keeps the figure and says the currency is not known', () => {
    expect(holding('XX0000000004').currency).toBeNull();
    expect(lot('deg:ord-d').amount).toEqual({ amount: -10, currency: null, cents: null });
    expect(lot('deg:ord-d').trade).toEqual({
      price: { amount: 10, currency: null, cents: null },
      local: { amount: -10, currency: null, cents: null },
      total: { amount: -10, currency: null, cents: null },
    });
  });

  it('a header without the currency columns states no currency at all', () => {
    const bare = [
      'Datum,Tijd,Product,ISIN,Beurs,Uitvoeringsplaats,Aantal,Koers,Lokale waarde,Waarde,Wisselkoers,Transactiekosten en/of,Totaal,Order ID',
      '02-06-2026,09:15,EXAMPLE TECH INC,XX0000000002,NDQ,XNAS,10,150.00,-1500.00,-1385.00,1.0830,-2.50,-1387.50,ord-b',
    ].join('\n');
    const { holdings, lots } = parseDegiroTransactions(bare);
    expect(holdings[0].currency).toBeNull();
    expect(lots.map((l) => l.amount)).toEqual([
      { amount: -1385, currency: null, cents: null },
      { amount: -2.5, currency: null, cents: null },
    ]);
  });

  it('lots keep their keys across a second read, and a sell is a sell', () => {
    const csv = [HEADER, '15-06-2026,14:30,EXAMPLE TECH INC,XX0000000002,NDQ,XNAS,-4,160.00,USD,640.00,USD,590.00,EUR,1.0850,,,590.00,EUR,ord-e'].join('\n');
    const first = parseDegiroTransactions(csv);
    expect(first.lots).toHaveLength(1);
    expect(first.lots[0]).toMatchObject({ key: 'deg:ord-e', kind: 'sell', quantity: 4, amount: { currency: 'EUR', cents: 59_000 } });
    expect(parseDegiroTransactions(csv).lots.map((l) => l.key)).toEqual(first.lots.map((l) => l.key));
    expect(parseDegiroTransactions(EXPORT).lots.map((l) => l.key)).toEqual(parsed.lots.map((l) => l.key));
  });
});

describe('DEGIRO portfolio export', () => {
  it('positions become holdings in the currency the value column names; cash rows stay out', () => {
    const csv = [
      'Product,Symbool/ISIN,Aantal,Slotkoers,Lokale waarde,Waarde in EUR',
      'WORLD INDEX FUND UCITS ETF,XX0000000001,12,105.2,1262.4,1262.40',
      '"EXAMPLE TECH INC",XX0000000002,3,650,1950,1950.00',
      'CASH & CASH FUND & FTX CASH (EUR),,,,,"123.45"',
    ].join('\n');
    const holdings = parseDegiroPortfolio(csv);
    expect(holdings).toHaveLength(2);
    expect(holdings[0]).toMatchObject({ key: 'hold:XX0000000001', assetClass: 'etf', quantity: 12, currency: 'EUR' });
    expect(holdings[1]).toMatchObject({ key: 'hold:XX0000000002', name: 'EXAMPLE TECH INC', assetClass: 'stock', currency: 'EUR' });
  });

  it('a value column that names no currency leaves the holding without one', () => {
    const csv = ['Product,Symbool/ISIN,Aantal,Slotkoers,Lokale waarde,Waarde', 'EXAMPLE TECH INC,XX0000000002,3,650,1950,1950.00'].join('\n');
    expect(parseDegiroPortfolio(csv)[0].currency).toBeNull();
  });

  it('numbers arrive in NL or EN notation', () => {
    expect(parseDegiroNumber('1234,56')).toBe(1234.56);
    expect(parseDegiroNumber('12,5')).toBe(12.5);
    expect(parseDegiroNumber('1,234.56')).toBe(1234.56);
    expect(parseDegiroNumber('')).toBeNull();
  });
});
