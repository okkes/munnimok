import { convertMinor, minorUnits } from '@/domain/currency';
import { apiFetch } from '@/lib/api';
import { fmtCents, knownCents, parseDecimal } from '@/lib/money';
import type { Lang } from '@/i18n';

// conversion is a rendering aid, never applied in storage, marked ≈; rates are the ECB daily reference via /rates,
// every day seen is cached in meta so offline renders the last known rate;
// offline profiles have no rate source and pin manual rates per pair

export interface DayRates {
  /** the ECB fixing day actually used (≤ the requested day) */
  date: string;
  /** EUR-based: units of currency per 1 EUR, EUR itself included at 1 */
  rates: Record<string, number>;
}

export interface RatesCache {
  /** keyed by request: 'latest' or the requested yyyy-mm-dd */
  days: Record<string, DayRates>;
  latestAt?: number;
}

export const RATES_META_KEY = 'fxRates';
/** manual pairs for offline profiles: 'USD>TRY' → units of TRY per 1 USD */
export const MANUAL_RATES_META_KEY = 'fxManualRates';

const LATEST_STALE_MS = 12 * 60 * 60 * 1000;
const MAX_CACHED_DAYS = 180;

/** the slice of the store this module needs (avoids an import cycle) */
interface MetaStore {
  metaGet(key: string): Promise<{ key: string; value: unknown } | undefined>;
  metaPut(key: string, value: unknown): Promise<void>;
}

export async function readRatesCache(store: MetaStore): Promise<RatesCache> {
  const raw = (await store.metaGet(RATES_META_KEY))?.value as RatesCache | undefined;
  return raw && typeof raw === 'object' && raw.days ? raw : { days: {} };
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

// 'latest' refreshes every 12h, dated days never change so they cache forever; signed-in identities only: callers guard
export async function ensureRates(store: MetaStore, dates: readonly string[]): Promise<void> {
  const cache = await readRatesCache(store);
  const now = Date.now();
  const wanted = [...new Set(dates)].filter((d) =>
    d === 'latest' ? !cache.days.latest || now - (cache.latestAt ?? 0) > LATEST_STALE_MS : !cache.days[d],
  );
  if (wanted.length === 0) return;

  let changed = false;
  for (const d of wanted) {
    const res = await apiFetch(d === 'latest' ? '/rates' : `/rates?date=${d}`).catch(() => null);
    if (!res?.ok) continue; // offline/unavailable — the cache keeps serving
    const day = (await res.json()) as DayRates;
    if (!day?.rates) continue;
    cache.days[d] = day;
    // the actual fixing day doubles as a key: a weekend request and a request for the Friday share one entry's data
    cache.days[day.date] = day;
    if (d === 'latest') cache.latestAt = now;
    changed = true;
  }
  if (!changed) return;

  // prune to 'latest' plus the newest dated keys: the cache must not grow unbounded on a long-lived device
  const dated = Object.keys(cache.days).filter((k) => k !== 'latest');
  if (dated.length > MAX_CACHED_DAYS) {
    dated.sort((a, b) => b.localeCompare(a));
    for (const stale of dated.slice(MAX_CACHED_DAYS)) delete cache.days[stale];
  }
  await store.metaPut(RATES_META_KEY, cache);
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

/** a fixing older than this no longer speaks for the day asked: a rate weeks old can be off by more than a match allows */
const NEAREST_FIXING_DAYS = 7;

const daysBefore = (date: string, days: number): string => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - days);
  return day.toISOString().slice(0, 10);
};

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
