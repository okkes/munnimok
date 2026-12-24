// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageBackend } from '@/db/backend';
import { convert } from '@/domain/fx';
import { MANUAL_RATES_META_KEY, RATES_META_KEY, emptyFxCache, fxCacheOf, unpublished } from '@/lib/rates';
import type { FxCache } from '@/lib/rates';
import { currenciesHeld, rateBookFor, refreshRates, typedRatePairs } from './fxBook';
import { bookOf } from './storedRates';

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/api', () => api);

const cacheOf = (fixings: FxCache['fixings']): FxCache => ({ ...emptyFxCache(), fixings });

describe('the rate book', () => {
  const cache = cacheOf({
    '2026-12-01': { USD: '1.05', GBP: '0.85' },
    '2026-12-04': { USD: '1.10' },
    '2026-12-07': { USD: '1.20', JPY: '160' },
  });
  const book = bookOf(cache, {}, '2026-12-09');

  it('takes each currency’s own fixing on or before the day', () => {
    expect(book.between('EUR', 'USD', '2026-12-05')).toEqual({ rate: 1.1, on: '2026-12-04', source: 'ECB' });
    expect(book.between('USD', 'EUR', '2026-12-07')).toEqual({ rate: 1 / 1.2, on: '2026-12-07', source: 'ECB' });
    // the pound's last fixing is older than the dollar's: the pair is as old as its older side
    expect(book.between('GBP', 'USD', '2026-12-04')).toEqual({ rate: 1.1 / 0.85, on: '2026-12-01', source: 'ECB' });
    expect(book.between('EUR', 'USD', '2026-11-30')).toBeNull();
  });

  it('a fixing a week old still speaks for the day; one older does not', () => {
    expect(book.between('EUR', 'GBP', '2026-12-08')?.on).toBe('2026-12-01');
    expect(book.between('EUR', 'GBP', '2026-12-09')).toBeNull();
  });

  it('the latest is each currency’s newest fixing within a week of the newest day held', () => {
    expect(book.between('EUR', 'USD', 'latest')).toEqual({ rate: 1.2, on: '2026-12-07', source: 'ECB' });
    expect(book.between('EUR', 'GBP', 'latest')?.on).toBe('2026-12-01');
    expect(bookOf(cacheOf({ '2026-12-01': { GBP: '0.85' }, '2026-12-10': { USD: '1.1' } }), {}, '2026-12-11').between('EUR', 'GBP', 'latest')).toBeNull();
  });

  it('a typed pair answers both ways, only where the ECB has nothing', () => {
    const typed = bookOf(cache, { 'USD>ARS': 1000, 'USD>GBP': 0.5 }, '2026-12-09');
    expect(typed.between('USD', 'ARS', '2026-12-05')).toEqual({ rate: 1000, on: '2026-12-05', source: 'manual' });
    expect(typed.between('ARS', 'USD', '2026-12-05')).toEqual({ rate: 1 / 1000, on: '2026-12-05', source: 'manual' });
    expect(typed.between('ARS', 'USD', 'latest')?.on).toBe('2026-12-09');
    expect(typed.between('USD', 'GBP', '2026-12-04')?.source).toBe('ECB');
    expect(typed.between('USD', 'GBP', '2026-12-20')).toEqual({ rate: 0.5, on: '2026-12-20', source: 'manual' });
    expect(typed.between('ARS', 'GBP', '2026-12-05')).toBeNull();
  });

  it('gives the service an estimate it can tell apart from no rate', () => {
    expect(convert({ cents: 1000, currency: 'EUR' }, 'USD', '2026-12-05', book)).toMatchObject({ kind: 'estimated', cents: 1100, on: '2026-12-04' });
    expect(convert({ cents: 1000, currency: 'EUR' }, 'ARS', '2026-12-05', book)).toEqual({ kind: 'noRate' });
  });
});

describe('the pairs a person may type', () => {
  const all = () => true;

  it('every two currencies the device holds, those into the display currency first', () => {
    expect(typedRatePairs(['USD', 'EUR', 'TRY'], 'TRY', all)).toEqual([
      ['EUR', 'TRY'],
      ['USD', 'TRY'],
      ['EUR', 'USD'],
    ]);
    expect(typedRatePairs(['USD', 'EUR'], null, all)).toEqual([['EUR', 'USD']]);
    expect(typedRatePairs(['EUR'], 'EUR', all)).toEqual([]);
  });

  it('for a signed-in device only where one side has no ECB rate', () => {
    const cache: FxCache = {
      v: 2,
      fixings: { '2026-12-22': { USD: '1.05' } },
      asked: { USD: { from: '2026-12-01', to: '2026-12-23', at: 1 }, ARS: { from: '2026-12-01', to: '2026-12-23', at: 1 } },
    };
    expect([unpublished(cache, 'ARS'), unpublished(cache, 'USD'), unpublished(cache, 'EUR'), unpublished(cache, 'GBP')]).toEqual([true, false, false, false]);
    expect(typedRatePairs(['EUR', 'USD', 'ARS'], 'EUR', (code) => unpublished(cache, code))).toEqual([
      ['ARS', 'EUR'],
      ['ARS', 'USD'],
    ]);
  });
});

type HeldRows = Partial<Record<'account' | 'transaction' | 'receipt' | 'space' | 'holding' | 'quote', Record<string, unknown>[]>>;

function fakeStore(rows: HeldRows, meta: Record<string, unknown> = {}) {
  const kept = new Map(Object.entries(meta));
  const store = {
    kept,
    allRows: async (entity: string) => (rows[entity as keyof typeof rows] ?? []).map((row) => ({ deleted: 0, ...row })),
    quoteCacheAll: async () => rows.quote ?? [],
    metaGet: async (key: string) => (kept.has(key) ? { key, value: kept.get(key) } : undefined),
    metaPut: async (key: string, value: unknown) => void kept.set(key, value),
  };
  return store as typeof store & StorageBackend;
}

const signIn = (kind: 'user' | 'offline' | 'demo') =>
  localStorage.setItem('munni_session', JSON.stringify(kind === 'user' ? { kind, sub: 'fx-book', testAuth: true } : kind === 'offline' ? { kind, profileId: 'p1' } : { kind }));

const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('filling the rates a device holds', () => {
  beforeEach(() => {
    api.apiFetch.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T12:00:00'));
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  const HELD = {
    account: [{ currency: 'EUR' }, { currency: 'USD' }, { currency: 'GBP', deleted: 1 }],
    transaction: [
      { date: '2026-03-02', currency: 'EUR' },
      { date: '2026-01-15', currency: 'TRY' },
      { date: '2025-01-01', currency: 'CHF', deleted: 1 },
    ],
    receipt: [{ date: '2026-02-01', currency: 'JPY' }, { date: '2026-04-01' }],
    space: [{ currency: 'EUR' }],
    holding: [{ currency: 'SEK' }, { currency: 'NOK', deleted: 1 }],
    quote: [{ key: 'yahoo:ABC', price: 12, currency: 'DKK' }, { key: 'yahoo:DEF', price: 3, currency: '' }],
  };

  it('asks once for the span and the currencies the device holds, and keeps the answer', async () => {
    signIn('user');
    const store = fakeStore(HELD, { profile: { displayCurrency: 'KWD' } });
    api.apiFetch.mockResolvedValue(
      answer({ source: 'ECB', base: 'EUR', from: '2026-01-15', to: '2026-12-23', days: [{ date: '2026-12-22', rates: { USD: '1.0523', JPY: '160.2', TRY: '36.441' } }] }),
    );
    await refreshRates(store);
    expect(api.apiFetch).toHaveBeenCalledTimes(1);
    expect(api.apiFetch.mock.calls[0][0]).toBe('/rates/range?from=2026-01-15&to=2026-12-23&currencies=DKK,JPY,KWD,SEK,TRY,USD');
    const kept = fxCacheOf(store.kept.get(RATES_META_KEY));
    expect(kept.fixings['2026-12-22']).toEqual({ USD: '1.0523', JPY: '160.2', TRY: '36.441' });

    await refreshRates(store);
    expect(api.apiFetch).toHaveBeenCalledTimes(1);
    // the server publishes no dinar here: the device has no rate for it, never a guessed one
    expect((await rateBookFor(store)).between('EUR', 'KWD', 'latest')).toBeNull();
    expect((await rateBookFor(store)).between('EUR', 'USD', 'latest')).toEqual({ rate: 1.0523, on: '2026-12-22', source: 'ECB' });
  });

  it('a currency the device does not hold yet is asked from the day it is wanted, after a fill already running', async () => {
    signIn('user');
    const store = fakeStore({ account: [{ currency: 'USD' }], transaction: [{ date: '2026-12-01', currency: 'USD' }] });
    api.apiFetch.mockImplementation(async (path: string) =>
      answer({ days: path.includes('CHF') ? [{ date: '2026-11-10', rates: { CHF: '0.93' } }] : [{ date: '2026-12-22', rates: { USD: '1.05' } }] }),
    );
    const plain = refreshRates(store);
    await refreshRates(store, { from: '2026-11-10', currencies: ['CHF', 'EUR'] });
    await plain;
    expect(api.apiFetch.mock.calls.map((call) => call[0])).toEqual([
      '/rates/range?from=2026-12-01&to=2026-12-23&currencies=USD',
      '/rates/range?from=2026-11-10&to=2026-12-23&currencies=CHF',
      '/rates/range?from=2026-11-10&to=2026-11-30&currencies=USD',
    ]);
    expect((await rateBookFor(store)).between('CHF', 'EUR', '2026-11-12')).toEqual({ rate: 1 / 0.93, on: '2026-11-10', source: 'ECB' });
  });

  it('a wallet whose bank names no currency ("XXX") is no currency to hold: no rate is asked for it and no pair offered', async () => {
    signIn('user');
    const store = fakeStore({ account: [{ currency: 'XXX' }, { currency: 'EUR' }], transaction: [{ date: '2026-12-01', currency: 'USD' }] });
    api.apiFetch.mockResolvedValue(answer({ days: [{ date: '2026-12-22', rates: { USD: '1.05' } }] }));
    await refreshRates(store);
    expect(api.apiFetch.mock.calls.map((call) => call[0])).toEqual(['/rates/range?from=2026-12-01&to=2026-12-23&currencies=USD']);
    expect(await currenciesHeld(store)).toEqual(['EUR', 'USD']);
  });

  it('a refused request changes nothing; the next screen leaves the server alone for a while, then it is asked again', async () => {
    signIn('user');
    const store = fakeStore(HELD);
    api.apiFetch.mockResolvedValue(new Response('busy', { status: 429 }));
    await refreshRates(store);
    expect(store.kept.has(RATES_META_KEY)).toBe(false);
    expect(api.apiFetch).toHaveBeenCalledTimes(1);

    // every screen that shows money asks on opening: a server that just refused is not asked by each of them
    await refreshRates(store);
    await refreshRates(store);
    expect(api.apiFetch).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-12-23T12:00:31'));
    await refreshRates(store);
    expect(api.apiFetch).toHaveBeenCalledTimes(2);
  });

  it('a form that wants a currency asks at once, also right after a refusal, and an answer ends the wait', async () => {
    signIn('user');
    const held = { account: [{ currency: 'USD' }], transaction: [{ date: '2026-12-01', currency: 'USD' }] };
    const store = fakeStore(held);
    api.apiFetch.mockResolvedValueOnce(new Response('busy', { status: 429 }));
    await refreshRates(store);
    api.apiFetch.mockImplementation(async () => answer({ days: [{ date: '2026-12-22', rates: { USD: '1.05', CHF: '0.93', SEK: '11.2' } }] }));

    await refreshRates(store, { from: '2026-12-10', currencies: ['CHF'] });
    const asked = api.apiFetch.mock.calls.length;
    expect(asked).toBeGreaterThan(1);

    // answered: a currency the device comes to hold a moment later is asked for without waiting
    held.account.push({ currency: 'SEK' });
    await refreshRates(store);
    expect(api.apiFetch.mock.calls.length).toBeGreaterThan(asked);
  });

  it.each(['offline', 'demo'] as const)('an %s profile never asks the server: it reads what the device keeps, and its typed pairs where that has nothing', async (kind) => {
    signIn(kind);
    const store = fakeStore(HELD, {
      [MANUAL_RATES_META_KEY]: { 'CHF>EUR': 0.9 },
      [RATES_META_KEY]: { v: 2, fixings: { '2026-12-22': { USD: '1.05', TRY: '36' } }, asked: {} },
    });
    await refreshRates(store);
    const book = await rateBookFor(store);
    expect(api.apiFetch).not.toHaveBeenCalled();
    expect(book.between('EUR', 'TRY', '2026-12-22')).toEqual({ rate: 36, on: '2026-12-22', source: 'ECB' });
    expect(book.between('CHF', 'EUR', '2026-12-22')).toEqual({ rate: 0.9, on: '2026-12-22', source: 'manual' });
    expect(book.between('EUR', 'JPY', '2026-12-22')).toBeNull();
  });
});
