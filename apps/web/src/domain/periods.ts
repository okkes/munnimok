import type { SpacePeriodType } from '@/db/types';

/** bi-weekly periods use a fixed 2020 anchor so the cycle never drifts */
export interface Period {
  /** inclusive yyyy-mm-dd bounds (local time) */
  start: string;
  end: string;
}

/** the LOCAL calendar day as yyyy-mm-dd (toISOString is UTC: wrong in the first hours of a day east of Greenwich) */
export const localIsoDay = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const shift = (d: Date, days: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

function weeklyStart(today: Date, lengthDays: number, weekday: number): Date {
  // 6 Jan 2020 is a Monday: a fixed anchor, so the cycle never drifts
  const anchor = new Date(2020, 0, 6 + (weekday - 1));
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  // both are local midnights, but DST makes the raw diff N days ± 1h —
  // floor would land a day short exactly on period-boundary days
  const daysSince = Math.round((midnight.getTime() - anchor.getTime()) / 86_400_000);
  const periods = Math.floor(daysSince / lengthDays);
  return shift(anchor, periods * lengthDays);
}

/** `periodDay`: day-of-month (1-28) for monthly, day-of-week (1 = Monday … 7 = Sunday) for weekly/bi-weekly */
export function periodHistory(periodType: SpacePeriodType, periodDay: number, count: number, now = new Date()): Period[] {
  const result: Period[] = [];
  if (periodType === 'week' || periodType === 'biweekly') {
    const length = periodType === 'week' ? 7 : 14;
    const weekday = Math.min(Math.max(periodDay || 1, 1), 7);
    const current = weeklyStart(now, length, weekday);
    for (let i = count - 1; i >= 0; i--) {
      const start = shift(current, -i * length);
      result.push({ start: localIsoDay(start), end: localIsoDay(shift(start, length - 1)) });
    }
    return result;
  }
  // monthly (and legacy 'custom' rows fall back to monthly)
  const day = Math.min(Math.max(periodDay || 1, 1), 28);
  const offset = now.getDate() < day ? 1 : 0;
  for (let i = count - 1; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - offset - i, day);
    const end = shift(new Date(start.getFullYear(), start.getMonth() + 1, day), -1);
    result.push({ start: localIsoDay(start), end: localIsoDay(end) });
  }
  return result;
}

export function nextPeriod(periodType: SpacePeriodType, periodDay: number, now = new Date()): Period {
  const current = periodHistory(periodType, periodDay, 1, now)[0];
  const [y, m, d] = current.end.split('-').map(Number);
  return periodHistory(periodType, periodDay, 1, new Date(y, m - 1, d + 1))[0];
}

export const inPeriod = (date: string, period: Period): boolean => date >= period.start && date <= period.end;

/** a yyyy-mm-dd as a local date (a bare `new Date(iso)` is UTC midnight — the day before, west of Greenwich); a
 *  full timestamp is a moment and is read as one */
export function localDate(iso: string): Date {
  if (iso.length > 10) return new Date(iso);
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d || 1);
}

/** #511: a period on a months axis: the month when it is one calendar month, else the months it spans ("Jul–Aug") */
export function periodMonthsLabel(period: Period, locale: string): string {
  const from = localDate(period.start).toLocaleDateString(locale, { month: 'short' });
  const to = localDate(period.end).toLocaleDateString(locale, { month: 'short' });
  return from === to ? from : `${from}–${to}`;
}

/** newest last, from the period holding `earliest`: at least `min` periods so a chart has two points, at most `cap` */
export function periodHistoryCovering(
  periodType: SpacePeriodType,
  periodDay: number,
  earliest: string | null,
  { min = 2, cap = 36 }: { min?: number; cap?: number } = {},
  now = new Date(),
): Period[] {
  const all = periodHistory(periodType, periodDay, Math.max(min, cap), now);
  const first = earliest === null ? -1 : all.findIndex((p) => p.end >= earliest);
  const from = first < 0 ? all.length - min : Math.min(first, all.length - min);
  return all.slice(Math.max(0, from));
}
