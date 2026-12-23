import { convertMinor, decimalText, minorUnits } from '@/domain/currency';
import { apiFetch } from '@/lib/api';
import { fmtCents, knownCents, parseDecimal } from '@/lib/money';
import type { Lang } from '@/i18n';

// conversion is a rendering aid, never applied in storage; the device keeps the ECB fixings of every currency it holds,
// per day and as the server's decimal text, so an old flow converts at its own day and offline still has the last ones

export interface DayRates {
  /** the ECB fixing day actually used (≤ the requested day) */
  date: string;
  /** EUR-based: units of currency per 1 EUR, EUR itself included at 1 */
  rates: Record<string, number>;
}

/** the per-day view the older helpers read, built from the stored cache */
export interface RatesCache {
  /** keyed by fixing day, and 'latest' for the newest fixing of each currency */
  days: Record<string, DayRates>;
}

/** what the device stores: per fixing day, units per euro as decimal text per currency (EUR implied) */
export interface FxCache {
  v: 2;
  fixings: Record<string, Record<string, string>>;
  /** per currency, the days already asked by range and when its newest edge was last asked */
  asked: Record<string, AskedSpan>;
}

export interface AskedSpan {
  from: string;
  to: string;
  at: number;
}

export const RATES_META_KEY = 'fxRates';
/** pairs the person typed: 'USD>TRY' → units of TRY per 1 USD */
export const MANUAL_RATES_META_KEY = 'fxManualRates';

/** today's fixing arrives in the afternoon: the newest edge is asked again after this */
export const NEWEST_STALE_MS = 12 * 60 * 60 * 1000;
/** what one range request asks at most: below the server's own limits of 1,100 days and 40 currencies */
export const RANGE_MAX_DAYS = 1000;
export const RANGE_MAX_CURRENCIES = 40;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_CODE = /^[A-Z]{3}$/;
const RATE_TEXT = /^\d+(\.\d+)?$/;

/** the slice of the store this module needs (avoids an import cycle) */
interface MetaStore {
  metaGet(key: string): Promise<{ key: string; value: unknown } | undefined>;
  metaPut(key: string, value: unknown): Promise<void>;
}

export const emptyFxCache = (): FxCache => ({ v: 2, fixings: {}, asked: {} });

/** a currency the cache keeps a fixing for: EUR is the base and never stored */
export const isRateCurrency = (code: string): boolean => code !== 'EUR' && CURRENCY_CODE.test(code);

function rateText(value: unknown): string | null {
  if (typeof value === 'string') {
    const text = value.trim();
    return RATE_TEXT.test(text) && Number(text) > 0 ? text : null;
  }
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? decimalText(value) : null;
}

/** one day's answer merged into the fixings, without touching the day objects it was given */
function mergeDay(fixings: FxCache['fixings'], day: unknown, rates: unknown): void {
  if (typeof day !== 'string' || !DAY_KEY.test(day) || !rates || typeof rates !== 'object') return;
  const kept: Record<string, string> = {};
  for (const [code, value] of Object.entries(rates as Record<string, unknown>)) {
    const text = isRateCurrency(code) ? rateText(value) : null;
    if (text) kept[code] = text;
  }
  if (Object.keys(kept).length > 0) fixings[day] = { ...fixings[day], ...kept };
}

/** the stored cache, whatever shape an older build left it in: an older per-request cache gives its fixings */
export function fxCacheOf(raw: unknown): FxCache {
  if (!raw || typeof raw !== 'object') return emptyFxCache();
  const value = raw as { v?: unknown; fixings?: unknown; asked?: unknown; days?: unknown };
  if (value.v === 2 && value.fixings && typeof value.fixings === 'object') {
    const asked = value.asked && typeof value.asked === 'object' ? (value.asked as FxCache['asked']) : {};
    return { v: 2, fixings: value.fixings as FxCache['fixings'], asked };
  }
  const cache = emptyFxCache();
  if (value.days && typeof value.days === 'object') {
    for (const day of Object.values(value.days as Record<string, Partial<DayRates> | undefined>)) mergeDay(cache.fixings, day?.date, day?.rates);
  }
  return cache;
}

/** a currency the server was asked for and gave no fixing on any day: the ECB does not publish it */
export const unpublished = (cache: FxCache, code: string): boolean =>
  isRateCurrency(code) && !!cache.asked[code] && !Object.values(cache.fixings).some((rates) => code in rates);

export async function readFxCache(store: MetaStore): Promise<FxCache> {
  return fxCacheOf((await store.metaGet(RATES_META_KEY))?.value);
}

/** the one-time move of an older build's cache into the stored shape: the device's own key, no sync change; a second
 *  run finds nothing to do */
export async function moveRatesCache(store: MetaStore): Promise<boolean> {
  const raw = (await store.metaGet(RATES_META_KEY))?.value;
  if (raw === undefined || (raw as { v?: unknown } | null)?.v === 2) return false;
  await store.metaPut(RATES_META_KEY, fxCacheOf(raw));
  return true;
}

export const daysBefore = (date: string, days: number): string => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - days);
  return day.toISOString().slice(0, 10);
};

/** a fixing older than this no longer speaks for the day asked: a rate weeks old can be off by more than a match allows */
export const NEAREST_FIXING_DAYS = 7;

const numbersOf = (rates: Record<string, string>): Record<string, number> =>
  Object.fromEntries(Object.entries(rates).map(([code, text]) => [code, Number(text)]));

/** each currency's newest fixing on or before `newest`, no older than a week before it */
function newestRates(cache: FxCache, newest: string): Record<string, number> {
  const floor = daysBefore(newest, NEAREST_FIXING_DAYS);
  const rates: Record<string, number> = { EUR: 1 };
  const days = Object.keys(cache.fixings)
    .filter((day) => day <= newest && day >= floor)
    .sort((a, b) => b.localeCompare(a));
  for (const day of days) for (const [code, value] of Object.entries(numbersOf(cache.fixings[day]))) rates[code] ??= value;
  return rates;
}

export function dayView(cache: FxCache): RatesCache {
  const days: Record<string, DayRates> = {};
  for (const [day, rates] of Object.entries(cache.fixings)) days[day] = { date: day, rates: { EUR: 1, ...numbersOf(rates) } };
  const newest = Object.keys(cache.fixings).sort((a, b) => a.localeCompare(b)).at(-1);
  if (newest) days.latest = { date: newest, rates: newestRates(cache, newest) };
  return { days };
}

export async function readRatesCache(store: MetaStore): Promise<RatesCache> {
  return dayView(await readFxCache(store));
}

export async function readManualRates(store: MetaStore): Promise<Record<string, number>> {
  const raw = (await store.metaGet(MANUAL_RATES_META_KEY))?.value as Record<string, number> | undefined;
  return raw && typeof raw === 'object' ? raw : {};
}

// no currency is worth ten million of another: a rate beyond it is a slip of the keyboard
export const MANUAL_RATE_MAX = 10_000_000;

/** the manual rates with one pair as typed: an emptied field clears it; null when the text is no usable rate, so a
 *  slip never deletes the rate that was saved */
export function withTypedRate(saved: Record<string, number>, pair: string, typed: string): Record<string, number> | null {
  if (!typed.trim()) {
    const rest = { ...saved };
    delete rest[pair];
    return rest;
  }
  const value = parseDecimal(typed);
  if (value === null || value <= 0 || value > MANUAL_RATE_MAX) return null;
  return { ...saved, [pair]: value };
}

export interface RangeAsk {
  from: string;
  to: string;
  currencies: string[];
}

const daysAfter = (date: string, days: number): string => daysBefore(date, -days);

/** a span cut into requests the server takes, oldest first */
function cutAsks(from: string, to: string, currencies: readonly string[]): RangeAsk[] {
  const asks: RangeAsk[] = [];
  for (let start = from; start <= to; start = daysAfter(start, RANGE_MAX_DAYS)) {
    const last = daysAfter(start, RANGE_MAX_DAYS - 1);
    const end = last < to ? last : to;
    for (let i = 0; i < currencies.length; i += RANGE_MAX_CURRENCIES) asks.push({ from: start, to: end, currencies: currencies.slice(i, i + RANGE_MAX_CURRENCIES) });
  }
  return asks;
}

/** the ECB's first reference rates: a row dated earlier (a slip, an old import) has nothing older to ask for */
const ECB_FIRST_DAY = '1999-01-04';

/** what is still to ask so every currency in use has its fixings from `need.from` to today, the newest edge fresh;
 *  currencies with the same gap share a request */
export function rangeAsks(cache: FxCache, need: { from: string; currencies: readonly string[] }, today: string, now: number): RangeAsk[] {
  const gaps = new Map<string, string[]>();
  const gap = (from: string, to: string, code: string) => {
    if (from > to) return;
    const key = `${from}|${to}`;
    gaps.set(key, [...(gaps.get(key) ?? []), code]);
  };
  const wanted = need.from > ECB_FIRST_DAY ? need.from : ECB_FIRST_DAY;
  const from = wanted < today ? wanted : today;
  for (const code of [...new Set(need.currencies)].filter(isRateCurrency).sort((a, b) => a.localeCompare(b))) {
    const asked = cache.asked[code];
    if (!asked) {
      gap(from, today, code);
      continue;
    }
    if (from < asked.from) gap(from, daysBefore(asked.from, 1), code);
    if (asked.to < today || now - asked.at > NEWEST_STALE_MS) gap(asked.to, today, code);
  }
  return [...gaps].flatMap(([key, codes]) => {
    const [start, end] = key.split('|');
    return cutAsks(start, end, codes);
  });
}

/** a range answer merged in; every currency asked counts as asked for the span, so one the ECB does not publish is
 *  not asked again until its newest edge is stale. An answer without days changes nothing */
export function withRange(cache: FxCache, ask: RangeAsk, answer: unknown, now: number): FxCache {
  const days = (answer as { days?: unknown } | null)?.days;
  if (!Array.isArray(days)) return cache;
  const fixings = { ...cache.fixings };
  for (const entry of days as { date?: unknown; rates?: unknown }[]) mergeDay(fixings, entry?.date, entry?.rates);
  const asked = { ...cache.asked };
  for (const code of ask.currencies) {
    const was = asked[code];
    const reachesNewest = !was || ask.to >= was.to;
    asked[code] = {
      from: was && was.from < ask.from ? was.from : ask.from,
      to: reachesNewest ? ask.to : was.to,
      at: reachesNewest ? now : was.at,
    };
  }
  return { v: 2, fixings, asked };
}

// a day the cache has no fixing near is asked by itself, so a receipt's day can be matched before the range fill ran;
// signed-in identities only, callers guard
export async function ensureRates(store: MetaStore, dates: readonly string[]): Promise<void> {
  const cache = await readFxCache(store);
  const view = dayView(cache);
  const wanted = [...new Set(dates)].filter((d) => DAY_KEY.test(d) && !dayRatesOn(view, d));
  let changed = false;
  for (const d of wanted) {
    const res = await apiFetch(`/rates?date=${d}`).catch(() => null);
    if (!res?.ok) continue; // offline/unavailable — the cache keeps serving
    const day = (await res.json()) as Partial<DayRates> | null;
    const before = cache.fixings[String(day?.date)];
    mergeDay(cache.fixings, day?.date, day?.rates);
    changed = changed || cache.fixings[String(day?.date)] !== before;
  }
  if (changed) await store.metaPut(RATES_META_KEY, cache);
}


/** null when no rate is known: callers then render the original amount unconverted */
export function convertCents(
  cents: number,
  from: string,
  to: string,
  day: DayRates | undefined,
  manual?: Record<string, number>,
): number | null {
  if (from === to) return cents;
  const rates = ratesBetween(from, to, day, manual);
  if (!rates) return null;
  // a figure that is no amount stays what it was rather than break the render it is shown in
  if (!Number.isFinite(cents)) return cents;
  return convertMinor(cents, from, to, rates[0], rates[1]);
}

/** the two rates per euro that carry `from` to `to`: the fixing's, else a manual pair read either way */
function ratesBetween(
  from: string,
  to: string,
  day: DayRates | undefined,
  manual: Record<string, number> | undefined,
): readonly [number, number] | null {
  const rFrom = day?.rates[from];
  const rTo = day?.rates[to];
  if (rFrom && rTo && rFrom > 0 && rTo > 0) return [rFrom, rTo];
  const direct = manual?.[`${from}>${to}`];
  if (direct && direct > 0) return [1, direct];
  const inverse = manual?.[`${to}>${from}`];
  if (inverse && inverse > 0) return [inverse, 1];
  return null;
}

/** a day's fixing: its own entry, else the nearest earlier day the cache holds (a device that could not fetch it) */
export function dayRatesOn(cache: RatesCache, date: string): DayRates | undefined {
  const own = cache.days[date];
  if (own) return own;
  if (Number.isNaN(Date.parse(date))) return undefined;
  // the age is the fixing's own: a weekend's key carries the Friday before it
  const floor = daysBefore(date, NEAREST_FIXING_DAYS);
  const earlier = Object.entries(cache.days).filter(([key, day]) => key !== 'latest' && key < date && day.date >= floor);
  let nearest: (typeof earlier)[number] | undefined;
  for (const entry of earlier) if (!nearest || entry[0] > nearest[0]) nearest = entry;
  return nearest?.[1];
}

/** cents of one currency in another at a given day's fixing (pinned pairs where the cache has none); null when unknown */
export function convertOnDay(cache: RatesCache, manual: Record<string, number>): (cents: number, from: string, to: string, date: string) => number | null {
  return (cents, from, to, date) => convertCents(cents, from, to, dayRatesOn(cache, date), manual);
}

/** with no rate known an amount counts as the same figure of the target currency, as it always has: its digits
 *  alone would count a yen as a cent */
export function asRecorded(cents: number, from: string | undefined, to: string): number {
  if (!from || !Number.isSafeInteger(cents) || minorUnits(from) === minorUnits(to)) return cents;
  return convertMinor(cents, from, to, 1, 1);
}

// unknown rates fall back to the figure as recorded; the total says ≈ whenever a conversion happened, or could not
export function sumCents(
  items: readonly { cents: number; currency: string }[],
  target: string,
  day: DayRates | undefined,
  manual?: Record<string, number>,
): { cents: number; approximate: boolean } {
  let total = 0;
  let approximate = false;
  for (const item of items) {
    // a bank that states no balance leaves the field out: it adds nothing, it does not undo the whole total
    const cents = knownCents(item.cents);
    const converted = convertCents(cents, item.currency, target, day, manual);
    if (converted === null) {
      total += asRecorded(cents, item.currency, target);
      approximate = approximate || cents !== 0;
    } else {
      total += converted;
      approximate = approximate || item.currency !== target;
    }
  }
  return { cents: total, approximate };
}

export interface DisplayContext {
  /** null = "as recorded": no conversion anywhere */
  currency: string | null;
  cache: RatesCache;
  manual: Record<string, number>;
}

/** an amount in a space's currency, at the rate Home's sums use: the latest fixing, a manual pair without a server;
 *  as recorded while neither is known */
export function inSpaceLens(display: DisplayContext | null | undefined, currency: string): (cents: number, from: string | undefined) => number {
  const day = display?.cache.days.latest;
  return (cents, from) => (from && from !== currency ? (convertCents(cents, from, currency, day, display?.manual) ?? asRecorded(cents, from, currency)) : cents);
}

// `date` picks that day's cached fixing for historically honest lists;
// totals and balances omit it and use the latest rate
export function fmtDisplay(
  cents: number,
  currency: string,
  lang: Lang,
  display: DisplayContext | null | undefined,
  opts?: { sign?: boolean; date?: string },
): string {
  const target = display?.currency;
  if (!display || !target || target === currency || !Number.isFinite(cents)) return fmtCents(cents, currency, lang, opts);
  const day = (opts?.date ? display.cache.days[opts.date] : undefined) ?? display.cache.days.latest;
  const converted = convertCents(cents, currency, target, day, display.manual);
  if (converted === null) return fmtCents(cents, currency, lang, opts);
  return `≈ ${fmtCents(converted, target, lang, opts)}`;
}
