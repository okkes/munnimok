import { describe, expect, it } from 'vitest';
import { holdingPriceCents, holdingView, portfolioTotals, positionOf, quoteKey } from './portfolio';
import type { HoldingRow, LotRow, QuoteCacheRow } from '@/db/types';

const lot = (partial: Partial<LotRow>): LotRow =>
  ({ id: Math.random().toString(36).slice(2), spaceId: 's1', holdingId: 'h1', kind: 'buy', date: '2026-01-05', totalCents: 0, deleted: 0, ...partial }) as LotRow;

const holding = (partial: Partial<HoldingRow>): HoldingRow =>
  ({ id: 'h1', spaceId: 's1', name: 'ASML', assetClass: 'stock', currency: 'EUR', deleted: 0, ...partial }) as HoldingRow;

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

  it('view + totals: quotes in the space currency, USD via the rate, manual as fallback', () => {
    const quotes = new Map<string, QuoteCacheRow>([
      ['yahoo:ASML.AS', { key: 'yahoo:ASML.AS', price: 650, currency: 'EUR', dayChangePct: 2, at: 'now' }],
      ['yahoo:AAPL', { key: 'yahoo:AAPL', price: 200, currency: 'USD', dayChangePct: -1, at: 'now' }],
    ]);
    const asml = holdingView(
      holding({ id: 'h1', priceSource: 'yahoo', priceKey: 'ASML.AS' }),
      [lot({ holdingId: 'h1', quantity: 2, totalCents: 120_000 })],
      quotes,
      'EUR',
      0.9,
    );
    expect(asml.valueCents).toBe(130_000);
    expect(asml.gainCents).toBe(10_000);
    // day change backs out of the +2% move
    expect(asml.dayChangeCents).toBe(130_000 - Math.round(130_000 / 1.02));

    const apple = holdingView(
      holding({ id: 'h2', name: 'Apple', priceSource: 'yahoo', priceKey: 'AAPL' }),
      [lot({ holdingId: 'h2', quantity: 1, totalCents: 15_000 })],
      quotes,
      'EUR',
      0.9,
    );
    expect(apple.valueCents).toBe(18_000); // 200 USD × 0.9 × 100

    const manual = holdingView(
      holding({ id: 'h3', name: 'Garage fund', manualPriceCents: 5_000 }),
      [lot({ holdingId: 'h3', quantity: 3, totalCents: 12_000 })],
      quotes,
      'EUR',
    );
    expect(manual.valueCents).toBe(15_000);

    const unpriced = holdingView(holding({ id: 'h4', name: 'Mystery' }), [lot({ holdingId: 'h4', quantity: 1, totalCents: 1_000 })], quotes, 'EUR');
    expect(unpriced.valueCents).toBeNull();

    const totals = portfolioTotals([asml, apple, manual, unpriced]);
    expect(totals.totalCents).toBe(163_000);
    expect(totals.unpricedCount).toBe(1);
    expect(totals.concentrated).toBe('ASML'); // 130k of 163k
    expect(totals.allocation[0].assetClass).toBe('stock');
  });

  it('a quoted price and a value are in minor units of the space’s currency', () => {
    const quote = (key: string, price: number, currency: string): [string, QuoteCacheRow] => [`yahoo:${key}`, { key: `yahoo:${key}`, price, currency, at: 'now' }];
    const quotes = new Map<string, QuoteCacheRow>([quote('Y', 1234.5, 'JPY'), quote('E', 12.34, 'EUR'), quote('K', 1.2345, 'KWD'), quote('U', 10, 'USD')]);
    const priced = (key: string) => holding({ priceSource: 'yahoo', priceKey: key });
    const priceIn = (key: string, currency: string, usdRate?: number) => holdingPriceCents(priced(key), quotes, currency, usdRate)?.priceCents;

    expect(priceIn('Y', 'JPY')).toBe(1235);
    expect(priceIn('E', 'EUR')).toBe(1234);
    expect(priceIn('K', 'KWD')).toBe(1235);
    expect(priceIn('U', 'JPY', 150.5)).toBe(1505);
    expect(priceIn('U', 'EUR', 0.9)).toBe(900);
    expect(priceIn('U', 'KWD', 0.3071)).toBe(3071);

    const valueIn = (key: string, currency: string) => holdingView(priced(key), [lot({ quantity: 1.5, totalCents: 0 })], quotes, currency).valueCents;
    expect(valueIn('Y', 'JPY')).toBe(1853);
    expect(valueIn('E', 'EUR')).toBe(1851);
    expect(valueIn('K', 'KWD')).toBe(1853);
  });

  it('quoteKey only exists for live sources', () => {
    expect(quoteKey({ priceSource: 'yahoo', priceKey: 'ASML.AS' })).toBe('yahoo:ASML.AS');
    expect(quoteKey({ priceSource: 'manual', priceKey: 'x' })).toBeNull();
    expect(quoteKey({})).toBeNull();
  });
});

