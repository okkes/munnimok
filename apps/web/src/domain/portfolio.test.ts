import { describe, expect, it } from 'vitest';
import { holdingPrice, holdingView, portfolioTotals, positionOf, quoteKey } from './portfolio';
import type { RateBook } from './fx';
import { keptPrice } from './unitPrice';
import type { HoldingRow, LotRow, QuoteCacheRow } from '@/db/types';

const lot = (partial: Partial<LotRow>): LotRow =>
  ({ id: Math.random().toString(36).slice(2), spaceId: 's1', holdingId: 'h1', kind: 'buy', date: '2026-01-05', totalCents: 0, deleted: 0, ...partial }) as LotRow;

const holding = (partial: Partial<HoldingRow>): HoldingRow =>
  ({ id: 'h1', spaceId: 's1', name: 'ASML', assetClass: 'stock', currency: 'EUR', deleted: 0, ...partial }) as HoldingRow;

/** made-up rates: units of the second currency one of the first buys */
const book = (rates: Record<string, number>): RateBook => ({
  between: (from, to) => (rates[`${from}>${to}`] ? { rate: rates[`${from}>${to}`], on: '2026-12-01', source: 'ECB' } : null),
});
const NO_RATES = book({});

describe('position math (average cost)', () => {
  it('sells release cost proportionally and realize the difference', () => {
    const position = positionOf([
      lot({ kind: 'buy', quantity: 10, totalCents: 100_000, date: '2026-01-01' }), // 10 @ €100
      lot({ kind: 'buy', quantity: 10, totalCents: 140_000, date: '2026-02-01' }), // 10 @ €140 → avg €120
      lot({ kind: 'sell', quantity: 5, totalCents: 75_000, date: '2026-03-01' }), // 5 @ €150
      lot({ kind: 'dividend', totalCents: 1_200, date: '2026-03-15' }),
      lot({ kind: 'fee', totalCents: 400, date: '2026-03-15' }),
    ]);
    expect(position.qty).toBe(15);
    expect(position.costCents).toBe(180_000); // 15 × avg €120
    expect(position.realizedCents).toBe(15_000); // (150−120) × 5
    expect(position.dividendCents).toBe(1_200);
    expect(position.feeCents).toBe(400);
  });

  it('all holdings in the space’s currency: the figures as they always were, nothing marked', () => {
    const quotes = new Map<string, QuoteCacheRow>([
      ['yahoo:ASML.AS', { key: 'yahoo:ASML.AS', price: 650, currency: 'EUR', dayChangePct: 2, at: 'now' }],
    ]);
    const asml = holdingView(holding({ id: 'h1', priceSource: 'yahoo', priceKey: 'ASML.AS' }), [lot({ holdingId: 'h1', quantity: 2, totalCents: 120_000 })], quotes, NO_RATES);
    expect(asml.valueCents).toBe(130_000);
    expect(asml.valueEstimated).toBe(false);
    expect(asml.gainCents).toBe(10_000);
    // day change backs out of the +2% move
    expect(asml.dayChangeCents).toBe(130_000 - Math.round(130_000 / 1.02));

    const manual = holdingView(holding({ id: 'h3', name: 'Garage fund', manualPriceCents: 5_000 }), [lot({ holdingId: 'h3', quantity: 3, totalCents: 12_000 })], quotes, NO_RATES);
    expect(manual.valueCents).toBe(15_000);
    const unpriced = holdingView(holding({ id: 'h4', name: 'Mystery' }), [lot({ holdingId: 'h4', quantity: 1, totalCents: 1_000 })], quotes, NO_RATES);
    expect(unpriced.valueCents).toBeNull();

    const totals = portfolioTotals([asml, manual, unpriced], 'EUR', NO_RATES);
    expect(totals).toMatchObject({ totalCents: 145_000, gainCents: 13_000, dayChangeCents: asml.dayChangeCents, estimated: false, notCounted: 0, unpricedCount: 1 });
    expect(totals.concentrated).toBe('ASML'); // 130k of 145k
    expect(totals.allocation[0].assetClass).toBe('stock');
  });

  it('a dollar stock in a euro space: its row and gain in dollars, the total in euro and marked as converted', () => {
    const quotes = new Map<string, QuoteCacheRow>([['yahoo:XMPL', { key: 'yahoo:XMPL', price: 200, currency: 'USD', dayChangePct: 1, at: 'now' }]]);
    const dollar = holdingView(
      holding({ id: 'h2', name: 'Example Tech', currency: 'USD', priceSource: 'yahoo', priceKey: 'XMPL' }),
      [lot({ holdingId: 'h2', quantity: 10, totalCents: -150_000 })],
      quotes,
      NO_RATES,
    );
    expect(dollar.price).toEqual({ text: '200', currency: 'USD' });
    expect(dollar.valueCents).toBe(200_000); // $2,000
    expect(dollar.valueEstimated).toBe(false);
    expect(dollar.gainCents).toBe(50_000); // $500 over a $1,500 cost
    const euro = holdingView(holding({ id: 'h1', manualPriceCents: 1_000 }), [lot({ holdingId: 'h1', quantity: 10, totalCents: -5_000 })], quotes, NO_RATES);

    const withRate = portfolioTotals([dollar, euro], 'EUR', book({ 'USD>EUR': 0.9 }));
    expect(withRate).toMatchObject({ totalCents: 180_000 + 10_000, gainCents: 45_000 + 5_000, estimated: true, notCounted: 0 });
    expect(withRate.dayChangeCents).toBe(Math.round((200_000 - 200_000 / 1.01) * 0.9));

    // no rate: the dollar holding is left out and counted as such, never added as if it were euro
    const without = portfolioTotals([dollar, euro], 'EUR', NO_RATES);
    expect(without).toMatchObject({ totalCents: 10_000, gainCents: 5_000, estimated: false, notCounted: 1, unpricedCount: 0, dayChangeCents: null });
    expect(without.concentrated).toBe('ASML');
  });

  it('a stock quoted in dollars but bought from a euro account: value and gain in euro, converted at the latest rate', () => {
    const quotes = new Map<string, QuoteCacheRow>([['yahoo:XMPL', { key: 'yahoo:XMPL', price: 200, currency: 'USD', at: 'now' }]]);
    const row = holding({ id: 'h5', currency: 'EUR', priceSource: 'yahoo', priceKey: 'XMPL' });
    const lots = [lot({ holdingId: 'h5', quantity: 10, totalCents: -150_000 })];
    const converted = holdingView(row, lots, quotes, book({ 'USD>EUR': 0.9 }));
    expect(converted).toMatchObject({ worth: { cents: 200_000, currency: 'USD' }, valueCents: 180_000, valueEstimated: true, gainCents: 30_000 });
    expect(portfolioTotals([converted], 'EUR', book({ 'USD>EUR': 0.9 }))).toMatchObject({ totalCents: 180_000, gainCents: 30_000, estimated: true });

    // without a rate the row has no figure in its own currency and no gain, and the total leaves it out
    const stranded = holdingView(row, lots, quotes, NO_RATES);
    expect(stranded).toMatchObject({ worth: { cents: 200_000, currency: 'USD' }, valueCents: null, gainCents: null });
    expect(portfolioTotals([stranded], 'EUR', NO_RATES)).toMatchObject({ totalCents: 0, notCounted: 1, unpricedCount: 0 });
  });

  it('a yen holding is valued in whole yen and converted into the space’s currency', () => {
    const yen = holdingView(holding({ id: 'h6', currency: 'JPY', manualPriceCents: 2_500 }), [lot({ holdingId: 'h6', quantity: 100, totalCents: -200_000 })], new Map(), NO_RATES);
    expect(yen).toMatchObject({ price: { text: '2500', currency: 'JPY' }, valueCents: 250_000, gainCents: 50_000 });
    // ¥250,000 at 0.0062 is €1,550.00; the gain ¥50,000 is €310.00
    expect(portfolioTotals([yen], 'EUR', book({ 'JPY>EUR': 0.0062 }))).toMatchObject({ totalCents: 155_000, gainCents: 31_000, estimated: true });
  });

  it('a hand-typed price is in the holding’s currency, not the space’s', () => {
    const typed = holdingView(holding({ id: 'h7', currency: 'USD', manualPriceCents: 5_000 }), [lot({ holdingId: 'h7', quantity: 3, totalCents: -12_000 })], new Map(), NO_RATES);
    expect(holdingPrice(typed.holding, new Map())).toEqual({ price: { text: '50.00', currency: 'USD' } });
    expect(typed).toMatchObject({ valueCents: 15_000, gainCents: 3_000 });
    expect(portfolioTotals([typed], 'EUR', NO_RATES)).toMatchObject({ totalCents: 0, notCounted: 1 });
    expect(portfolioTotals([typed], 'USD', NO_RATES)).toMatchObject({ totalCents: 15_000, gainCents: 3_000, estimated: false });
  });

  it('a holding sold out in another currency is worth nothing and asks no rate', () => {
    const lots = [lot({ holdingId: 'h8', quantity: 2, totalCents: -1_000, date: '2026-01-01' }), lot({ holdingId: 'h8', kind: 'sell', quantity: 2, totalCents: 1_400, date: '2026-02-01' })];
    const soldOut = holdingView(holding({ id: 'h8', currency: 'USD', manualPriceCents: 700 }), lots, new Map(), NO_RATES);
    expect(soldOut).toMatchObject({ valueCents: 0, gainCents: null });
    expect(portfolioTotals([soldOut], 'EUR', NO_RATES)).toMatchObject({ totalCents: 0, notCounted: 0, unpricedCount: 0 });
  });

  it.each([
    // 0.123456 × 1234.5678 is 152.4148…
    ['JPY', 152],
    ['EUR', 15_241],
    ['KWD', 152_415],
  ])('0.123456 pieces at 1234.5678 are worth it to the last digit in %s, rounded once at the end', (currency, worth) => {
    const kept = keptPrice('1234.5678', currency)!;
    const typed = holding({ currency, manualPriceCents: kept.cents, manualPriceExact: kept.exact });
    const pieces = [lot({ quantity: 0.12, totalCents: 0 }), lot({ quantity: 0.003456, totalCents: 0 })];
    expect(holdingView(typed, pieces, new Map(), NO_RATES)).toMatchObject({ price: { text: '1234.5678', currency }, position: { qty: 0.123456 }, valueCents: worth });
  });

  it('a coin quoted far below a cent, and a thousandth of a millionth of one held, are both counted', () => {
    const coin = (price: number) => new Map<string, QuoteCacheRow>([['coingecko:tiny', { key: 'coingecko:tiny', price, currency: 'USD', at: 'now' }]]);
    const held = holding({ currency: 'USD', priceSource: 'coingecko', priceKey: 'tiny' });
    expect(holdingView(held, [lot({ quantity: 2_000_000, totalCents: 0 })], coin(0.00001234), NO_RATES).valueCents).toBe(2468);
    expect(holdingView(held, [lot({ quantity: 0.00000012, totalCents: 0 })], coin(90_000_000), NO_RATES)).toMatchObject({ position: { qty: 0.00000012 }, valueCents: 1080 });
  });

  it('a quoted price is kept as quoted, in the quote’s own currency; a quote naming no plain currency is not used', () => {
    const quote = (key: string, price: number, currency: string): [string, QuoteCacheRow] => [`yahoo:${key}`, { key: `yahoo:${key}`, price, currency, at: 'now' }];
    const quotes = new Map<string, QuoteCacheRow>([quote('Y', 1234.5, 'JPY'), quote('E', 12.34, 'EUR'), quote('K', 1.2345, 'KWD'), quote('P', 1234, 'GBp')]);
    const priced = (key: string, extra: Partial<HoldingRow> = {}) => holding({ priceSource: 'yahoo', priceKey: key, ...extra });

    expect(holdingPrice(priced('Y'), quotes)?.price).toEqual({ text: '1234.5', currency: 'JPY' });
    expect(holdingPrice(priced('E'), quotes)?.price).toEqual({ text: '12.34', currency: 'EUR' });
    expect(holdingPrice(priced('K'), quotes)?.price).toEqual({ text: '1.2345', currency: 'KWD' });
    // a price in pence is no price in pounds: the hand-typed price stands in, or nothing
    expect(holdingPrice(priced('P'), quotes)).toBeNull();
    expect(holdingPrice(priced('P', { manualPriceCents: 900 }), quotes)?.price).toEqual({ text: '9.00', currency: 'EUR' });

    const valueOf = (key: string, currency: string) => holdingView(priced(key, { currency }), [lot({ quantity: 1.5, totalCents: 0 })], quotes, NO_RATES).valueCents;
    expect(valueOf('Y', 'JPY')).toBe(1852);
    expect(valueOf('E', 'EUR')).toBe(1851);
    expect(valueOf('K', 'KWD')).toBe(1852);
  });

  it('quoteKey only exists for live sources', () => {
    expect(quoteKey({ priceSource: 'yahoo', priceKey: 'ASML.AS' })).toBe('yahoo:ASML.AS');
    expect(quoteKey({ priceSource: 'manual', priceKey: 'x' })).toBeNull();
    expect(quoteKey({})).toBeNull();
  });
});

