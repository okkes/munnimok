import { useEffect, useMemo } from 'react';
import { useData } from '@/app/data';
import { readSessionIdentity, useSession } from '@/app/session';
import type { StorageBackend } from '@/db/backend';
import { useQuery } from '@/db/useQuery';
import { namedCurrency } from '@/domain/currency';
import type { RateBook } from '@/domain/fx';
import { apiFetch } from '@/lib/api';
import {
  RATES_META_KEY,
  emptyFxCache,
  isRateCurrency,
  rangeAsks,
  readFxCache,
  readManualRates,
  withRange,
} from '@/lib/rates';
import type { RangeAsk } from '@/lib/rates';
import { localToday } from './recurring';
import { bookOf, storedRateBook } from './storedRates';

// The device's rate book: the ECB fixings it keeps, and the pairs the person typed where the ECB has nothing. Only a
// signed-in identity ever asks the server; every identity reads what its own device already keeps (a service worker
// knows no identity, and a profile taken offline still holds the fixings of its signed-in days).

type RatesStore = Pick<StorageBackend, 'allRows' | 'metaGet' | 'metaPut' | 'quoteCacheAll'>;

const mayAsk = (): boolean => readSessionIdentity()?.kind === 'user';

const liveRows = async <E extends 'account' | 'transaction' | 'receipt' | 'space' | 'holding'>(store: RatesStore, entity: E) =>
  (await store.allRows(entity)).filter((row) => row.deleted === 0);

const CODE = /^[A-Z]{3}$/;

/** the device's oldest dated row (or today) and every currency a row, account, receipt, space, holding or kept quote
 *  names, EUR included */
async function holdings(store: RatesStore, today: string): Promise<{ from: string; currencies: string[] }> {
  const [accounts, txs, receipts, spaces, held, quotes] = await Promise.all([
    liveRows(store, 'account'),
    liveRows(store, 'transaction'),
    liveRows(store, 'receipt'),
    liveRows(store, 'space'),
    liveRows(store, 'holding'),
    store.quoteCacheAll(),
  ]);
  const codes = new Set<string>();
  let from = today;
  for (const row of [...txs, ...receipts]) {
    codes.add(namedCurrency(row.currency));
    if (row.date && row.date < from) from = row.date;
  }
  // a holding is valued in its own currency and its quote may name a third: both from today, their value has no older day
  for (const row of [...accounts, ...spaces, ...held, ...quotes]) codes.add(namedCurrency(row.currency));
  return { from, currencies: [...codes].filter((code) => CODE.test(code)).sort((a, b) => a.localeCompare(b)) };
}

export async function currenciesHeld(store: RatesStore): Promise<string[]> {
  return (await holdings(store, localToday())).currencies;
}

/** what the cache should cover: the holdings and the display setting, from the oldest dated row to today */
async function ratesNeeded(store: RatesStore, today: string): Promise<{ from: string; currencies: string[] }> {
  const [held, profile] = await Promise.all([holdings(store, today), store.metaGet('profile')]);
  const display = (profile?.value as { displayCurrency?: string } | undefined)?.displayCurrency;
  return { from: held.from, currencies: [...held.currencies, ...(display ? [display] : [])].filter(isRateCurrency) };
}

/** the pairs a person may type: into the display currency first, then any other two the device holds; `needsPair`
 *  narrows them to pairs with a side the ECB has nothing for */
export function typedRatePairs(held: readonly string[], display: string | null, needsPair: (code: string) => boolean): [string, string][] {
  const codes = [...new Set([...held, ...(display ? [display] : [])])].sort((a, b) => a.localeCompare(b));
  const intoDisplay: [string, string][] = display ? codes.filter((code) => code !== display).map((code) => [code, display]) : [];
  const others: [string, string][] = [];
  codes.forEach((a, i) => {
    for (const b of codes.slice(i + 1)) if (a !== display && b !== display) others.push([a, b]);
  });
  return [...intoDisplay, ...others].filter(([a, b]) => needsPair(a) || needsPair(b));
}

const rangePath = (ask: RangeAsk): string => `/rates/range?from=${ask.from}&to=${ask.to}&currencies=${ask.currencies.join(',')}`;

/** a currency a form wants that the device may not hold yet, from the day it is wanted */
export interface RatesWanted {
  from: string;
  currencies: readonly string[];
}

// every screen that shows money asks on opening: a server that answered nothing is left alone this long, or each of
// those screens would ask it again
const REFUSED_PAUSE_MS = 30 * 1000;
const refusedAt = new WeakMap<object, number>();

async function fillRates(store: RatesStore, wanted: RatesWanted | null): Promise<void> {
  const today = localToday();
  const held = await ratesNeeded(store, today);
  const need = wanted ? { from: wanted.from < held.from ? wanted.from : held.from, currencies: [...held.currencies, ...wanted.currencies] } : held;
  const asks = rangeAsks(await readFxCache(store), need, today, Date.now());
  const answers: { ask: RangeAsk; body: unknown }[] = [];
  for (const ask of asks) {
    const res = await apiFetch(rangePath(ask)).catch(() => null);
    if (!res?.ok) continue; // offline or refused: the cache keeps serving, the span is asked again next time
    answers.push({ ask, body: await res.json().catch(() => null) });
  }
  if (asks.length > 0 && answers.length === 0) refusedAt.set(store, Date.now());
  else refusedAt.delete(store);
  if (answers.length === 0) return;
  // merged into what is stored now: the receipt matcher may have written a day meanwhile
  const stored = await readFxCache(store);
  const next = answers.reduce((cache, { ask, body }) => withRange(cache, ask, body, Date.now()), stored);
  if (next !== stored) await store.metaPut(RATES_META_KEY, next);
}

const running = new WeakMap<object, Promise<void>>();

/** fills the cache for what the device holds; nothing for an identity that may not call out */
export function refreshRates(store: RatesStore, wanted: RatesWanted | null = null): Promise<void> {
  if (!mayAsk()) return Promise.resolve();
  const already = running.get(store);
  if (already && !wanted) return already;
  // a form that wants a currency is a person waiting: it asks whatever the last answer was
  if (!wanted && Date.now() - (refusedAt.get(store) ?? Number.NEGATIVE_INFINITY) < REFUSED_PAUSE_MS) return Promise.resolve();
  // a wanted currency waits for the fill running now, so the two never ask the same span twice
  const run: Promise<void> = (already ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => fillRates(store, wanted))
    .finally(() => {
      if (running.get(store) === run) running.delete(store);
    });
  running.set(store, run);
  return run;
}

/** a pass reads the book often; the device's holdings are walked at most this often */
const PASS_REFRESH_MS = 10 * 60 * 1000;
const lastPassRefresh = new WeakMap<object, number>();

/** the book for a pass outside React */
export async function rateBookFor(store: RatesStore): Promise<RateBook> {
  const now = Date.now();
  if (mayAsk() && now - (lastPassRefresh.get(store) ?? 0) > PASS_REFRESH_MS) {
    lastPassRefresh.set(store, now);
    await refreshRates(store).catch(() => undefined);
  }
  return storedRateBook(store, localToday());
}

/** the book for a screen; it fills the cache when a signed-in device holds a currency it has no rates for */
export function useRateBook(): RateBook {
  const { store } = useData();
  const online = useSession((s) => s.identity?.kind === 'user');
  const cache = useQuery(store, async () => readFxCache(store), [], undefined, 'rates:fx');
  const manual = useQuery(store, async () => readManualRates(store), [], undefined, 'rates:manual');
  const held = useQuery(
    store,
    async () => [...new Set((await liveRows(store, 'account')).map((a) => a.currency))].sort((a, b) => a.localeCompare(b)).join(','),
    [],
  );
  useEffect(() => {
    if (online) void refreshRates(store).catch(() => undefined);
  }, [online, store, held]);
  return useMemo(() => bookOf(cache ?? emptyFxCache(), manual ?? {}, localToday()), [cache, manual]);
}
