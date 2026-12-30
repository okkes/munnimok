import type { RecurringKind, RecurringRow } from '@/db/types';
import { minorOfMajor } from '@/domain/currency';
import { convert, sumIn } from '@/domain/fx';
import type { Converted, Money, RateBook } from '@/domain/fx';
import { NO_RATE_BOOK, tallyRows } from '@/domain/spaceLens';
import type { SpaceLens } from '@/domain/spaceLens';

// all date arithmetic is calendar-based (year/month/day), never millisecond diffs: DST burned us once

const pad = (n: number) => String(n).padStart(2, '0');
const toIso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (isoDate: string): [number, number, number] => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return [y, m, d];
};
const daysInMonth = (y: number, m: number) => new Date(y, m, 0).getDate();

export const addDays = (isoDate: string, n: number): string => {
  const [y, m, d] = parts(isoDate);
  const dt = new Date(y, m - 1, d + n, 12); // noon: immune to DST day-shifts
  return toIso(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
};

type CadenceFields = Pick<RecurringRow, 'every' | 'everyN' | 'dueDay' | 'dueMonth' | 'since' | 'until'>;

const stepN = (rec: Pick<RecurringRow, 'everyN'>): number => Math.max(1, rec.everyN ?? 1);

/** ISO date strings parse as UTC midnights — day diffs come out exact */
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** every-N cadences (N > 1) anchor their cycle on `since` */
function occurrenceIn(rec: CadenceFields, y: number, m: number): string | null {
  const n = stepN(rec);
  if (rec.every === 'year') {
    if (m !== (rec.dueMonth ?? 1)) return null;
    if (n > 1 && rec.since && (y - parts(rec.since)[0]) % n !== 0) return null;
  } else if (n > 1 && rec.since) {
    const [sy, sm] = parts(rec.since);
    if (((y - sy) * 12 + (m - sm)) % n !== 0) return null;
  }
  return toIso(y, m, Math.min(rec.dueDay, daysInMonth(y, m)));
}

const withinLifetime = (rec: Pick<RecurringRow, 'since' | 'until'>, date: string): boolean =>
  (!rec.since || date >= rec.since) && (!rec.until || date <= rec.until);

function weeklyOccurrencesBetween(rec: CadenceFields, from: string, to: string): string[] {
  const anchor = rec.since;
  if (!anchor) return [];
  const step = 7 * stepN(rec);
  const k = Math.max(0, Math.ceil(daysBetween(anchor, from) / step));
  const out: string[] = [];
  for (let date = addDays(anchor, k * step); date <= to; date = addDays(date, step)) {
    if (date >= from && withinLifetime(rec, date)) out.push(date);
  }
  return out;
}

export function occurrencesBetween(rec: CadenceFields, from: string, to: string): string[] {
  if (rec.every === 'week') return weeklyOccurrencesBetween(rec, from, to);
  const [fy, fm] = parts(from);
  const [ty, tm] = parts(to);
  const out: string[] = [];
  for (let y = fy, m = fm; y < ty || (y === ty && m <= tm); m === 12 ? (y++, (m = 1)) : m++) {
    const date = occurrenceIn(rec, y, m);
    if (date && date >= from && date <= to && withinLifetime(rec, date)) out.push(date);
  }
  return out;
}

export function nextDueDate(rec: Pick<RecurringRow, 'active'> & CadenceFields, today: string): string | null {
  if (rec.active !== 1) return null;
  if (rec.every === 'week') {
    const horizon = addDays(today, 7 * stepN(rec) + 7);
    return weeklyOccurrencesBetween(rec, today, horizon)[0] ?? null;
  }
  const [y, m] = parts(today);
  // enough months to reach the next cycle even for every-5-years
  const monthsToScan = Math.max(24, 12 * stepN(rec) + 12);
  for (let i = 0; i < monthsToScan; i++) {
    const mm = ((m - 1 + i) % 12) + 1;
    const yy = y + Math.floor((m - 1 + i) / 12);
    const date = occurrenceIn(rec, yy, mm);
    if (date && date >= today && withinLifetime(rec, date)) return date;
    if (rec.until && toIso(yy, mm, 1) > rec.until) return null;
  }
  return null;
}

/** the due date one cycle before `due` — where the cycle that ends on `due` began, whether or not the cost existed then */
export function previousDueDate(rec: Pick<RecurringRow, 'every' | 'everyN' | 'dueDay'>, due: string): string {
  const n = stepN(rec);
  if (rec.every === 'week') return addDays(due, -7 * n);
  const [y, m] = parts(due);
  const months = y * 12 + (m - 1) - (rec.every === 'year' ? 12 * n : n);
  const py = Math.floor(months / 12);
  const pm = (months % 12) + 1;
  return toIso(py, pm, Math.min(rec.dueDay, daysInMonth(py, pm)));
}

export type LuxuryScope = 'only' | 'without';

/** #690: which recurring costs a graph reads; every part left out reads everything */
export interface RecurringScope {
  kinds?: readonly RecurringKind[];
  luxury?: LuxuryScope;
  /** main categories; '' is a cost without one */
  catIds?: readonly string[];
}

/** the costs a scope leaves in; `mainOf` names a cost's main category ('' for none) */
export function recurringsInScope<R extends Pick<RecurringRow, 'kind' | 'luxury' | 'catId'>>(
  recs: readonly R[],
  scope: RecurringScope,
  mainOf: (catId: string | undefined) => string,
): R[] {
  const kinds = scope.kinds ? new Set(scope.kinds) : null;
  const cats = scope.catIds ? new Set(scope.catIds) : null;
  return recs.filter((rec) => {
    if (kinds && !kinds.has(rec.kind)) return false;
    if (scope.luxury && (rec.luxury === 1) !== (scope.luxury === 'only')) return false;
    return !cats || cats.has(mainOf(rec.catId));
  });
}

/** stable id of the billing cycle containing `date` — caps auto-linking at one payment per cycle */
export function cycleKeyOf(rec: CadenceFields, date: string): string {
  const n = stepN(rec);
  if (rec.every === 'week') {
    if (!rec.since) return date.slice(0, 7); // anchorless weekly can't cycle — degrade to monthly
    return `w${Math.floor(daysBetween(rec.since, date) / (7 * n))}`;
  }
  if (rec.every === 'year') {
    if (n > 1 && rec.since) return `y${Math.floor((parts(date)[0] - parts(rec.since)[0]) / n)}`;
    return date.slice(0, 4);
  }
  if (n > 1 && rec.since) {
    const [sy, sm] = parts(rec.since);
    const [y, m] = parts(date);
    return `m${Math.floor(((y - sy) * 12 + (m - sm)) / n)}`;
  }
  return date.slice(0, 7);
}

/** how many months one billing cycle spans (weekly ≈ 4.345 weeks/month) */
export const cycleMonths = (rec: Pick<RecurringRow, 'every' | 'everyN'>): number => {
  const n = stepN(rec);
  if (rec.every === 'year') return 12 * n;
  if (rec.every === 'week') return n / 4.345;
  return n;
};

/** the currency a cost's amount and payments are in: a cost from before named none and was kept in the space's */
export const recurringCurrency = (rec: Pick<RecurringRow, 'currency'>, spaceCurrency: string): string => rec.currency ?? spaceCurrency;

/** #649: a recurring COST is money going out — money coming in is never one, however alike the party and the amount */
export const canBeRecurringCost = (txAmountCents: number): boolean => txAmountCents < 0;

/** the recurring costs a payment is linked to, as a whole or by its parts */
export const costIdsOf = (tx: { recurringId?: string | null; splits?: readonly { recurringId?: string | null }[] | null }): string[] => [
  ...new Set([tx.recurringId, ...(tx.splits ?? []).map((part) => part.recurringId)].filter((id): id is string => !!id)),
];

/** a cost's estimate in its own currency (`recurringCurrency`) */
export interface CostAmount {
  amountCents: number;
  currency: string;
}

/** a payment in its own currency, on its own day */
export interface PaymentAmount {
  amountCents: number;
  currency: string;
  date: string;
}

/** an actual payment within 25% (or one major unit of the cost's currency, for small ones) of the estimate, weighed in the
 *  cost's currency. A payment in another currency is weighed converted at its own date, and only with a `book`: what
 *  links by itself passes none, so an estimate never links a payment without the person */
export function recurringAmountMatches(cost: CostAmount, tx: PaymentAmount, book: RateBook | null): boolean {
  if (!canBeRecurringCost(tx.amountCents)) return false;
  const paid = convert({ cents: Math.abs(tx.amountCents), currency: tx.currency }, cost.currency, tx.date, book ?? NO_RATE_BOOK);
  if (paid.kind === 'noRate') return false;
  return Math.abs(paid.cents - cost.amountCents) <= Math.max(minorOfMajor(1, cost.currency), cost.amountCents * 0.25);
}

export const isDueWithin = (
  rec: Pick<RecurringRow, 'active'> & CadenceFields,
  today: string,
  days: number,
): boolean => {
  const next = nextDueDate(rec, today);
  return next !== null && next <= addDays(today, days);
};

// the amount is the USER's hard value: the system never rewrites it, it only detects drift (detectPriceChange)
export function effectiveAmountCents(rec: Pick<RecurringRow, 'amountCents'>): number {
  return Math.abs(rec.amountCents);
}

export interface LinkedTx {
  id: string;
  date: string;
  amountCents: number;
  currency: string;
}

export interface RecurringComputed {
  rec: RecurringRow;
  /** the currency every figure of this cost is in: its own */
  currency: string;
  expectedCents: number;
  /** what its payments came to, each in the cost's currency at its own date */
  paidCents: number;
  /** a converted payment is part of `paidCents` */
  paidEstimated: boolean;
  /** ids of the payments left out of `paidCents` for want of a rate */
  paidMissing: string[];
  occurrences: number;
  paid: boolean;
  nextDue: string | null;
  effectiveCents: number;
}

/** the days a range reads; #189: `floor` is the space's start date, an earlier occurrence is unknowable: neither expected
 *  nor "not paid yet" */
export interface RangeWindow {
  from: string;
  to: string;
  today: string;
  floor?: string;
}

/** `space` is the space's currency, which a cost that names none is in, and the rates a payment in another currency is
 *  converted by */
export function computeRange(
  recs: readonly RecurringRow[],
  linkedByRec: ReadonlyMap<string, readonly LinkedTx[]>,
  { from, to, today, floor }: RangeWindow,
  space: SpaceLens,
): RecurringComputed[] {
  return recs.map((rec) => {
    const currency = recurringCurrency(rec, space.currency);
    const linked = [...(linkedByRec.get(rec.id) ?? [])].sort((a, b) => a.date.localeCompare(b.date));
    const effectiveCents = effectiveAmountCents(rec);
    const occurrences =
      rec.active === 1 ? occurrencesBetween(rec, from, to).filter((d) => !floor || d >= floor).length : 0;
    const inRange = linked.filter((t) => t.date >= from && t.date <= to);
    const paid = tallyRows(inRange, { currency, book: space.book }, (t) => Math.abs(t.amountCents));
    return {
      rec,
      currency,
      expectedCents: occurrences * effectiveCents,
      paidCents: paid.cents,
      paidEstimated: paid.estimated,
      paidMissing: paid.missing,
      occurrences,
      paid: inRange.length > 0,
      nextDue: nextDueDate(rec, today),
      effectiveCents,
    };
  });
}

/** in the space's currency */
export interface RecurringSummary {
  totalCents: number;
  paidCents: number;
  remainingCents: number;
  luxuryCents: number;
  /** a cost or a payment in another currency is in the figures, converted */
  estimated: boolean;
  /** costs left out of every figure, and payments left out of a cost's paid, for want of a rate */
  notCounted: number;
}

/** figures of several costs, each in its own currency, as one in the space's currency at the newest rate */
export function costsTotal(
  items: readonly { rec: Pick<RecurringRow, 'currency'>; cents: number }[],
  space: SpaceLens,
): { cents: number; estimated: boolean; missing: Money[] } {
  const money = items.map(({ rec, cents }) => ({ money: { cents, currency: recurringCurrency(rec, space.currency) }, on: 'latest' }));
  return sumIn(money, space.currency, space.book);
}

export function monthlyRecurringSeries(
  recs: readonly RecurringRow[],
  linkedByRec: ReadonlyMap<string, readonly LinkedTx[]>,
  { year, today, floor }: { year: number; today: string; floor?: string },
  space: SpaceLens,
): { expected: number[]; paid: number[]; estimated: boolean } {
  const active = recs.filter((r) => r.active === 1);
  const expected: number[] = [];
  const paid: number[] = [];
  let estimated = false;
  for (let m = 1; m <= 12; m += 1) {
    const mm = String(m).padStart(2, '0');
    const lastDay = new Date(year, m, 0).getDate();
    const rows = computeRange(active, linkedByRec, { from: `${year}-${mm}-01`, to: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`, today, floor }, space);
    const month = summarize(rows, space);
    expected.push(month.totalCents);
    paid.push(month.paidCents);
    estimated = estimated || month.estimated;
  }
  return { expected, paid, estimated };
}

const centsOf = (out: Converted): number => (out.kind === 'noRate' ? 0 : out.cents);

/** each cost's figures, in its own currency, at the newest rate in the space's; a cost without a rate is left out whole */
export function summarize(computed: readonly RecurringComputed[], space: SpaceLens): RecurringSummary {
  const sum: RecurringSummary = { totalCents: 0, paidCents: 0, remainingCents: 0, luxuryCents: 0, estimated: false, notCounted: 0 };
  for (const c of computed) {
    sum.notCounted += c.paidMissing.length;
    const toSpace = (cents: number) => convert({ cents, currency: c.currency }, space.currency, 'latest', space.book);
    const [expected, paid, remaining] = [c.expectedCents, c.paidCents, Math.max(0, c.expectedCents - c.paidCents)].map(toSpace);
    if (expected.kind === 'noRate') {
      if (c.expectedCents !== 0 || c.paidCents !== 0) sum.notCounted += 1;
      continue;
    }
    sum.totalCents += centsOf(expected);
    sum.paidCents += centsOf(paid);
    sum.remainingCents += centsOf(remaining);
    if (c.rec.luxury === 1) sum.luxuryCents += centsOf(expected);
    sum.estimated = sum.estimated || expected.kind === 'estimated' || c.paidEstimated;
  }
  return sum;
}
