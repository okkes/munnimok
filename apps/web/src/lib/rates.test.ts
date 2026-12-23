// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MANUAL_RATES_META_KEY,
  MANUAL_RATE_MAX,
  NEWEST_STALE_MS,
  RANGE_MAX_CURRENCIES,
  RATES_META_KEY,
  convertCents,
  convertOnDay,
  dayRatesOn,
  dayView,
  emptyFxCache,
  ensureRates,
  fmtDisplay,
  fxCacheOf,
  inSpaceLens,
  moveRatesCache,
  rangeAsks,
  readFxCache,
  readManualRates,
  readRatesCache,
  sumCents,
  withRange,
  withTypedRate,
} from './rates';
import type { DayRates, DisplayContext, FxCache, RatesCache } from './rates';

function memStore() {
  const meta = new Map<string, unknown>();
  return {
    meta,
    metaGet: async (key: string) => (meta.has(key) ? { key, value: meta.get(key) } : undefined),
    metaPut: async (key: string, value: unknown) => void meta.set(key, value),
  };
}

const DAY: DayRates = { date: '2026-07-22', rates: { EUR: 1, USD: 1.085, TRY: 37.5 } };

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

describe('inSpaceLens', () => {
  const display: DisplayContext = { currency: null, cache: { days: { latest: DAY } } as RatesCache, manual: { 'GBP>EUR': 1.2 } };

  it('converts another currency at the latest fixing, else at a manual pair; the space currency and a row without one stay as recorded', () => {
    const inEur = inSpaceLens(display, 'EUR');
    expect(inEur(1085, 'USD')).toBe(1000);
    expect(inEur(-15_000, 'GBP')).toBe(-18_000);
    expect(inEur(1234, 'EUR')).toBe(1234);
    expect(inEur(1234, undefined)).toBe(1234);
    expect(inEur(0, 'USD')).toBe(0);
  });

  it('keeps the recorded figure where no rate is known, and with no rates at all', () => {
    expect(inSpaceLens(display, 'EUR')(500, 'CHE')).toBe(500);
    expect(inSpaceLens(null, 'EUR')(500, 'USD')).toBe(500);
    // the figure, not its digits: 1234 yen and 1.234 dinar count as 1234 and 1.23 of the space's currency
    expect(inSpaceLens(null, 'EUR')(1234, 'JPY')).toBe(123_400);
    expect(inSpaceLens(null, 'EUR')(1234, 'KWD')).toBe(123);
    expect(inSpaceLens(null, 'JPY')(1234, 'EUR')).toBe(12);
  });
});

describe('convertCents', () => {
  it('is identity for the same currency and EUR-based across pairs', () => {
    expect(convertCents(1000, 'EUR', 'EUR', DAY)).toBe(1000);
    expect(convertCents(1000, 'EUR', 'USD', DAY)).toBe(1085);
    expect(convertCents(1000, 'USD', 'TRY', DAY)).toBe(Math.round((1000 * 37.5) / 1.085));
  });

  it('falls back to manual pairs (direct, then inverse) and null when unknown', () => {
    expect(convertCents(1000, 'USD', 'TRY', undefined, { 'USD>TRY': 36 })).toBe(36_000);
    expect(convertCents(36_000, 'TRY', 'USD', undefined, { 'USD>TRY': 36 })).toBe(1000);
    expect(convertCents(1000, 'USD', 'TRY', undefined, {})).toBeNull();
    expect(convertCents(1000, 'USD', 'CHE', DAY)).toBeNull();
  });

  it('a two-decimal pair keeps the cents it always gave', () => {
    expect(convertCents(12_345, 'EUR', 'USD', DAY)).toBe(13_394);
    expect(convertCents(-9999, 'EUR', 'USD', DAY)).toBe(-10_849);
    expect(convertCents(777, 'USD', 'EUR', DAY)).toBe(716);
    expect(convertCents(-12_345, 'USD', 'EUR', DAY)).toBe(-11_378);
    expect(convertCents(123_456_789, 'EUR', 'USD', DAY)).toBe(133_950_616);
    expect(convertCents(2599, 'USD', 'TRY', undefined, { 'USD>TRY': 36 })).toBe(93_564);
    expect(convertCents(99_999, 'TRY', 'USD', undefined, { 'USD>TRY': 36 })).toBe(2778);
  });

  it('scales between currencies of different decimals, at a fixing and at a manual pair', () => {
    const day: DayRates = { date: '2026-07-22', rates: { EUR: 1, JPY: 160.5, KWD: 0.3345 } };
    expect(convertCents(1000, 'EUR', 'JPY', day)).toBe(1605);
    expect(convertCents(1605, 'JPY', 'EUR', day)).toBe(1000);
    expect(convertCents(1000, 'EUR', 'KWD', day)).toBe(3345);
    expect(convertCents(3345, 'KWD', 'EUR', day)).toBe(1000);
    expect(convertCents(3345, 'KWD', 'JPY', day)).toBe(1605);
    expect(convertCents(-1605, 'JPY', 'KWD', day)).toBe(-3345);
    expect(convertCents(1000, 'EUR', 'JPY', undefined, { 'EUR>JPY': 160 })).toBe(1600);
    expect(convertCents(1600, 'JPY', 'EUR', undefined, { 'EUR>JPY': 160 })).toBe(1000);
    expect(convertCents(1000, 'KWD', 'EUR', undefined, { 'KWD>EUR': 3 })).toBe(300);
    expect(convertCents(300, 'EUR', 'KWD', undefined, { 'KWD>EUR': 3 })).toBe(1000);
    expect(convertCents(1234, 'JPY', 'JPY', day)).toBe(1234);
  });
});

describe('sumCents', () => {
  it('converts each item, then adds; a real conversion makes the total approximate', () => {
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, { cents: -250, currency: 'EUR' }], 'EUR', DAY)).toEqual({ cents: 750, approximate: false });
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, { cents: 1085, currency: 'USD' }], 'EUR', DAY)).toEqual({ cents: 2000, approximate: true });
    expect(sumCents([], 'EUR', DAY)).toEqual({ cents: 0, approximate: false });
    // a currency without a rate is added as it stands, and the total says it is not exact
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, { cents: 500, currency: 'XXX' }], 'EUR', DAY)).toEqual({ cents: 1500, approximate: true });
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, { cents: 500, currency: 'USD' }], 'EUR', undefined)).toEqual({ cents: 1500, approximate: true });
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, { cents: 0, currency: 'XXX' }], 'EUR', DAY)).toEqual({ cents: 1000, approximate: false });
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, { cents: 1234, currency: 'JPY' }], 'EUR', undefined)).toEqual({ cents: 124_400, approximate: true });
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, { cents: 1234, currency: 'KWD' }], 'EUR', undefined)).toEqual({ cents: 1123, approximate: true });
  });

  it('an account whose bank states no balance adds nothing, and the rest still adds up', () => {
    const noBalance = { cents: undefined as unknown as number, currency: 'EUR' };
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, noBalance], 'EUR', DAY)).toEqual({ cents: 1000, approximate: false });
    expect(sumCents([{ cents: 1000, currency: 'EUR' }, { ...noBalance, currency: 'USD' }], 'EUR', DAY).cents).toBe(1000);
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

  it('converts at that fixing, or by a pinned pair where the cache has none', () => {
    const convert = convertOnDay(cache, { 'USD>EUR': 0.9 });
    expect(convert(1700, 'GBP', 'EUR', '2026-07-12')).toBe(2000);
    expect(convert(1000, 'USD', 'EUR', '2026-07-12')).toBe(900);
    expect(convert(1000, 'GBP', 'EUR', '2026-06-01')).toBeNull();
    expect(convert(1000, 'EUR', 'EUR', '2026-06-01')).toBe(1000);
  });
});

describe('fmtDisplay', () => {
  const display: DisplayContext = {
    currency: 'TRY',
    cache: { days: { latest: DAY, '2026-01-05': { date: '2026-01-05', rates: { EUR: 1, TRY: 34 } } } },
    manual: {},
  };

  it('renders as recorded without a display currency, converted-with-≈ with one', () => {
    expect(fmtDisplay(1234, 'EUR', 'en', null)).toBe(fmtDisplay(1234, 'EUR', 'en', { ...display, currency: null }));
    expect(fmtDisplay(1234, 'EUR', 'en', null)).toContain('12.34');
    const converted = fmtDisplay(1000, 'EUR', 'en', display);
    expect(converted.startsWith('≈ ')).toBe(true);
    expect(converted).toContain('375.00');
  });

  it('same-currency amounts never get the marker', () => {
    expect(fmtDisplay(1000, 'TRY', 'en', display).includes('≈')).toBe(false);
  });

  it('a dated amount converts at that day, not at the latest fixing', () => {
    const dated = fmtDisplay(1000, 'EUR', 'en', display, { date: '2026-01-05' });
    expect(dated).toContain('340.00');
  });

  it('an unknown rate renders the true amount unconverted and unmarked', () => {
    const out = fmtDisplay(1000, 'CHF', 'en', display);
    expect(out.includes('≈')).toBe(false);
    expect(out).toContain('10.00');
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
    expect((await readRatesCache(store)).days['2026-07-17'].rates).toEqual({ EUR: 1, USD: 1.08 });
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

describe('ensureRates', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    localStorage.setItem(
      'munni_session',
      JSON.stringify({ kind: 'user', sub: 'rates-test', name: 'R', testAuth: true }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const ok = (body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));

  it('asks a day the cache has no fixing near once, files it under the real fixing day, and keeps what it held', async () => {
    const store = memStore();
    store.meta.set(RATES_META_KEY, { v: 2, fixings: { '2026-06-01': { USD: '1.1' } }, asked: {} });
    fetchMock.mockImplementation(() => ok({ date: '2026-07-17', rates: { EUR: 1, USD: 1.08 } }));

    await ensureRates(store, ['2026-07-18']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((store.meta.get(RATES_META_KEY) as FxCache).fixings).toEqual({ '2026-06-01': { USD: '1.1' }, '2026-07-17': { USD: '1.08' } });

    await ensureRates(store, ['2026-07-18', '2026-07-17']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a failed fetch keeps the existing cache intact', async () => {
    const store = memStore();
    const held = { v: 2, fixings: { '2026-07-22': { USD: '1.085' } }, asked: {} };
    store.meta.set(RATES_META_KEY, held);
    fetchMock.mockImplementation(() => Promise.resolve(new Response('down', { status: 503 })));
    await ensureRates(store, ['2026-08-15']);
    expect(store.meta.get(RATES_META_KEY)).toBe(held);
  });

  it('readManualRates tolerates a missing key', async () => {
    const store = memStore();
    expect(await readManualRates(store)).toEqual({});
    store.meta.set(MANUAL_RATES_META_KEY, { 'USD>TRY': 36 });
    expect(await readManualRates(store)).toEqual({ 'USD>TRY': 36 });
  });
});
