import type { StorageBackend } from '@/db/backend';
import type { RateBook } from '@/domain/fx';
import { NEAREST_FIXING_DAYS, daysBefore, readFxCache, readManualRates } from '@/lib/rates';
import type { FxCache } from '@/lib/rates';

// Nothing of the page in here: a service worker reads the same book the screens do, and the page's data context would
// bring its router along, which stops a worker at load.

interface Fixing {
  value: number;
  day: string | null;
}

/** each currency's fixing days, newest first, so an on-or-before lookup stops at the first one in reach */
function daysByCurrency(cache: FxCache): Map<string, { day: string; value: number }[]> {
  const byCode = new Map<string, { day: string; value: number }[]>();
  for (const [day, rates] of Object.entries(cache.fixings)) {
    for (const [code, text] of Object.entries(rates)) {
      const value = Number(text);
      if (value > 0) byCode.set(code, [...(byCode.get(code) ?? []), { day, value }]);
    }
  }
  for (const days of byCode.values()) days.sort((a, b) => b.day.localeCompare(a.day));
  return byCode;
}

export function bookOf(cache: FxCache, manual: Readonly<Record<string, number>>, today: string): RateBook {
  const byCode = daysByCurrency(cache);
  const newestHeld = Object.keys(cache.fixings).reduce((newest, day) => (day > newest ? day : newest), '');
  // the newest fixing a balance converts at; a currency the ECB stopped publishing has none within a week of it
  const latestDay = newestHeld && newestHeld < today ? newestHeld : today;

  const fixing = (code: string, on: string): Fixing | null => {
    if (code === 'EUR') return { value: 1, day: null };
    const anchor = on === 'latest' ? latestDay : on;
    const floor = daysBefore(anchor, NEAREST_FIXING_DAYS);
    const found = byCode.get(code)?.find((entry) => entry.day <= anchor);
    return found && found.day >= floor ? { value: found.value, day: found.day } : null;
  };

  const typed = (from: string, to: string): number | null => {
    const direct = manual[`${from}>${to}`];
    if (direct > 0) return direct;
    const inverse = manual[`${to}>${from}`];
    return inverse > 0 ? 1 / inverse : null;
  };

  return {
    between(from, to, on) {
      const day = on === 'latest' ? today : on;
      if (from === to) return { rate: 1, on: day, source: 'ECB' };
      const a = fixing(from, on);
      const b = fixing(to, on);
      if (a && b) {
        // the pair is as old as its older side
        const used = [a.day, b.day].filter((d): d is string => d !== null).sort((x, y) => x.localeCompare(y))[0] ?? day;
        return { rate: b.value / a.value, on: used, source: 'ECB' };
      }
      const rate = typed(from, to);
      return rate === null ? null : { rate, on: day, source: 'manual' };
    },
  };
}

/** the book as the device holds it now, nothing asked of the server: all a service worker, which knows no identity, may read */
export async function storedRateBook(store: Pick<StorageBackend, 'metaGet' | 'metaPut'>, today: string): Promise<RateBook> {
  const [cache, manual] = await Promise.all([readFxCache(store), readManualRates(store)]);
  return bookOf(cache, manual, today);
}
