// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MANUAL_RATES_META_KEY, MANUAL_RATE_MAX, RATES_META_KEY, convertCents, convertOnDay, dayRatesOn, ensureRates, fmtDisplay, inSpaceLens, readManualRates, sumCents, withTypedRate } from './rates';
import type { DayRates, DisplayContext, RatesCache } from './rates';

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

  it('fetches missing days once, aliases the actual fixing day, and skips cached ones', async () => {
    const store = memStore();
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('date=2026-07-18')) return ok({ date: '2026-07-17', rates: { EUR: 1, USD: 1.08 } });
      return ok(DAY);
    });

    await ensureRates(store, ['latest', '2026-07-18']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const cache = store.meta.get(RATES_META_KEY) as { days: Record<string, DayRates> };
    expect(cache.days.latest.date).toBe('2026-07-22');
    // Saturday's answer is filed under the request AND the real fixing day
    expect(cache.days['2026-07-18'].date).toBe('2026-07-17');
    expect(cache.days['2026-07-17'].date).toBe('2026-07-17');

    await ensureRates(store, ['latest', '2026-07-18', '2026-07-17']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a failed fetch keeps the existing cache intact', async () => {
    const store = memStore();
    store.meta.set(RATES_META_KEY, { days: { latest: DAY }, latestAt: 1 });
    fetchMock.mockImplementation(() => Promise.resolve(new Response('down', { status: 503 })));
    await ensureRates(store, ['latest']);
    const cache = store.meta.get(RATES_META_KEY) as { days: Record<string, DayRates> };
    expect(cache.days.latest.date).toBe('2026-07-22');
  });

  it('readManualRates tolerates a missing key', async () => {
    const store = memStore();
    expect(await readManualRates(store)).toEqual({});
    store.meta.set(MANUAL_RATES_META_KEY, { 'USD>TRY': 36 });
    expect(await readManualRates(store)).toEqual({ 'USD>TRY': 36 });
  });
});
