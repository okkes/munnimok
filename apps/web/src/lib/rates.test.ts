// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  MANUAL_RATES_META_KEY,
  MANUAL_RATE_MAX,
  NEWEST_STALE_MS,
  RANGE_MAX_CURRENCIES,
  RATES_META_KEY,
  dayRatesOn,
  dayView,
  emptyFxCache,
  fxCacheOf,
  moveRatesCache,
  rangeAsks,
  readFxCache,
  readManualRates,
  withRange,
  withTypedRate,
} from './rates';
import type { RatesCache } from './rates';

function memStore() {
  const meta = new Map<string, unknown>();
  return {
    meta,
    metaGet: async (key: string) => (meta.has(key) ? { key, value: meta.get(key) } : undefined),
    metaPut: async (key: string, value: unknown) => void meta.set(key, value),
  };
}

describe('a typed manual rate', () => {
  const saved = { 'USD>TRY': 34.5, 'GBP>TRY': 43 };

  it('sets a rate in either decimal mark, and an emptied field clears it', () => {
    expect(withTypedRate(saved, 'USD>TRY', '35,25')).toEqual({ 'USD>TRY': 35.25, 'GBP>TRY': 43 });
    expect(withTypedRate(saved, 'EUR>TRY', ' 0.5 ')).toEqual({ ...saved, 'EUR>TRY': 0.5 });
    expect(withTypedRate(saved, 'USD>TRY', '  ')).toEqual({ 'GBP>TRY': 43 });
  });

  it('what is no usable rate leaves the saved one as it was', () => {
    for (const typed of ['1.234,5', 'abc', '0', '-2', '1e300', String(MANUAL_RATE_MAX * 10)]) {
      expect(withTypedRate(saved, 'USD>TRY', typed), typed).toBeNull();
    }
    expect(withTypedRate(saved, 'USD>TRY', String(MANUAL_RATE_MAX))).toEqual({ ...saved, 'USD>TRY': MANUAL_RATE_MAX });
  });
});

describe('a day’s fixing (#712)', () => {
  const cache: RatesCache = {
    days: {
      latest: { date: '2026-07-22', rates: { EUR: 1, GBP: 0.8 } },
      '2026-07-22': { date: '2026-07-22', rates: { EUR: 1, GBP: 0.8 } },
      '2026-07-10': { date: '2026-07-10', rates: { EUR: 1, GBP: 0.85 } },
      '2026-07-12': { date: '2026-07-10', rates: { EUR: 1, GBP: 0.85 } },
    },
  };

  it('is the day’s own entry, else the nearest earlier one within a week — never a later one', () => {
    expect(dayRatesOn(cache, '2026-07-12')?.date).toBe('2026-07-10');
    expect(dayRatesOn(cache, '2026-07-15')?.date).toBe('2026-07-10');
    expect(dayRatesOn(cache, '2026-07-17')?.date).toBe('2026-07-10');
    expect(dayRatesOn(cache, '2026-07-18')).toBeUndefined();
    expect(dayRatesOn(cache, '2026-07-01')).toBeUndefined();
    expect(dayRatesOn(cache, 'someday')).toBeUndefined();
  });
});

describe('the cache the device keeps', () => {
  /** what an older build stored: one entry per request, the fixing day inside, numbers per euro */
  const OLD = {
    days: {
      latest: { date: '2026-07-22', rates: { EUR: 1, USD: 1.085, TRY: 37.5 } },
      '2026-07-18': { date: '2026-07-17', rates: { EUR: 1, USD: 1.08 } },
      '2026-07-17': { date: '2026-07-17', rates: { EUR: 1, USD: 1.08 } },
    },
    latestAt: 5,
  };

  it('the one-time move keeps every fixing the older cache held, as text per day', async () => {
    const store = memStore();
    store.meta.set(RATES_META_KEY, OLD);
    expect(await moveRatesCache(store)).toBe(true);
    expect(store.meta.get(RATES_META_KEY)).toEqual({
      v: 2,
      fixings: { '2026-07-22': { USD: '1.085', TRY: '37.5' }, '2026-07-17': { USD: '1.08' } },
      asked: {},
    });
  });

  it('a second move finds nothing to do, and a device without a cache gets none', async () => {
    const store = memStore();
    store.meta.set(RATES_META_KEY, OLD);
    await moveRatesCache(store);
    const moved = store.meta.get(RATES_META_KEY);
    expect(await moveRatesCache(store)).toBe(false);
    expect(store.meta.get(RATES_META_KEY)).toBe(moved);
    const empty = memStore();
    expect(await moveRatesCache(empty)).toBe(false);
    expect(empty.meta.has(RATES_META_KEY)).toBe(false);
  });

  it('reads an older cache the move has not reached yet the same way', async () => {
    const store = memStore();
    store.meta.set(RATES_META_KEY, OLD);
    expect((await readFxCache(store)).fixings['2026-07-17']).toEqual({ USD: '1.08' });
    expect(dayView(await readFxCache(store)).days['2026-07-17'].rates).toEqual({ EUR: 1, USD: 1.08 });
  });

  it('the per-day view keys each fixing day and gives each currency its newest fixing within a week as the latest', () => {
    const view = dayView(fxCacheOf({ v: 2, fixings: { '2026-07-22': { USD: '1.085' }, '2026-07-20': { USD: '1.07', TRY: '37' }, '2026-07-01': { GBP: '0.85' } }, asked: {} }));
    expect(view.days['2026-07-20']).toEqual({ date: '2026-07-20', rates: { EUR: 1, USD: 1.07, TRY: 37 } });
    expect(view.days.latest).toEqual({ date: '2026-07-22', rates: { EUR: 1, USD: 1.085, TRY: 37 } });
    expect(dayView(emptyFxCache())).toEqual({ days: {} });
  });
});

describe('filling the cache by range', () => {
  const TODAY = '2026-12-23';
  const NOW = Date.parse('2026-12-23T12:00:00Z');

  it('asks once for every currency in use, from the oldest row to today', () => {
    expect(rangeAsks(emptyFxCache(), { from: '2026-03-01', currencies: ['USD', 'EUR', 'TRY', 'USD', 'xx'] }, TODAY, NOW)).toEqual([
      { from: '2026-03-01', to: TODAY, currencies: ['TRY', 'USD'] },
    ]);
  });

  it('asks nothing while the span is held and its newest edge is fresh; then only the newest edge', () => {
    const held = { ...emptyFxCache(), asked: { USD: { from: '2026-03-01', to: TODAY, at: NOW - 60_000 } } };
    expect(rangeAsks(held, { from: '2026-03-01', currencies: ['USD'] }, TODAY, NOW)).toEqual([]);
    expect(rangeAsks(held, { from: '2026-03-01', currencies: ['USD'] }, TODAY, NOW + NEWEST_STALE_MS)).toEqual([{ from: TODAY, to: TODAY, currencies: ['USD'] }]);
    expect(rangeAsks(held, { from: '2026-03-01', currencies: ['USD'] }, '2026-12-28', NOW)).toEqual([{ from: TODAY, to: '2026-12-28', currencies: ['USD'] }]);
  });

  it('an older row asks only the days before what is held; a new currency asks its whole span', () => {
    const held = { ...emptyFxCache(), asked: { USD: { from: '2026-03-01', to: TODAY, at: NOW } } };
    expect(rangeAsks(held, { from: '2026-01-10', currencies: ['USD', 'GBP'] }, TODAY, NOW)).toEqual([
      { from: '2026-01-10', to: TODAY, currencies: ['GBP'] },
      { from: '2026-01-10', to: '2026-02-28', currencies: ['USD'] },
    ]);
  });

  it('one request never asks more than the bounds allow', () => {
    const many = Array.from({ length: RANGE_MAX_CURRENCIES + 1 }, (_, i) => `C${String.fromCodePoint(65 + Math.floor(i / 26))}${String.fromCodePoint(65 + (i % 26))}`);
    const asks = rangeAsks(emptyFxCache(), { from: '2023-01-01', currencies: many }, TODAY, NOW);
    expect(asks.every((ask) => ask.currencies.length <= RANGE_MAX_CURRENCIES)).toBe(true);
    const spans = [...new Set(asks.map((ask) => `${ask.from}|${ask.to}`))];
    expect(spans).toEqual(['2023-01-01|2025-09-26', `2025-09-27|${TODAY}`]);
    expect(asks).toHaveLength(4);
  });

  it('a row dated before the first ECB fixing asks nothing older than that fixing', () => {
    expect(rangeAsks(emptyFxCache(), { from: '1900-01-01', currencies: ['USD'] }, '2000-06-01', NOW)).toEqual([
      { from: '1999-01-04', to: '2000-06-01', currencies: ['USD'] },
    ]);
  });

  it('merges the answer as text; a currency the answer leaves out has no fixing but counts as asked', () => {
    const ask = { from: '2026-12-01', to: TODAY, currencies: ['TRY', 'USD'] };
    const answer = { source: 'ECB', base: 'EUR', from: ask.from, to: TODAY, days: [{ date: '2026-12-01', rates: { USD: '1.0523' } }, { date: '2026-12-02', rates: { USD: '1.0530', EUR: '1' } }] };
    const next = withRange(emptyFxCache(), ask, answer, NOW);
    expect(next.fixings).toEqual({ '2026-12-01': { USD: '1.0523' }, '2026-12-02': { USD: '1.0530' } });
    expect(next.asked.TRY).toEqual({ from: '2026-12-01', to: TODAY, at: NOW });
    expect(dayView(next).days.latest.rates.TRY).toBeUndefined();
    expect(withRange(next, ask, { error: 'nope' }, NOW + 1)).toBe(next);
  });

  it('an older span joins the one held without moving its newest edge', () => {
    const held = { ...emptyFxCache(), asked: { USD: { from: '2026-03-01', to: TODAY, at: NOW } } };
    const next = withRange(held, { from: '2026-01-10', to: '2026-02-28', currencies: ['USD'] }, { days: [] }, NOW + 5);
    expect(next.asked.USD).toEqual({ from: '2026-01-10', to: TODAY, at: NOW });
  });
});

describe('the pairs a person typed', () => {
  it('readManualRates tolerates a missing key', async () => {
    const store = memStore();
    expect(await readManualRates(store)).toEqual({});
    store.meta.set(MANUAL_RATES_META_KEY, { 'USD>TRY': 36 });
    expect(await readManualRates(store)).toEqual({ 'USD>TRY': 36 });
  });
});
