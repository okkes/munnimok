import type { RateBook } from '@/domain/fx';

/** fixings per euro by day; a day reads the newest fixing on or before it, as the device's book does */
export function datedBook(days: Readonly<Record<string, Readonly<Record<string, number>>>>): RateBook {
  const sorted = Object.keys(days).sort((a, b) => b.localeCompare(a));
  return {
    between(from, to, on) {
      const day = on === 'latest' ? sorted[0] : sorted.find((d) => d <= on);
      if (!day) return null;
      const perEur = (code: string) => (code === 'EUR' ? 1 : (days[day][code] ?? 0));
      if (!(perEur(from) > 0) || !(perEur(to) > 0)) return null;
      return { rate: perEur(to) / perEur(from), on: day, source: 'ECB' };
    },
  };
}

export const NO_RATES: RateBook = { between: () => null };
