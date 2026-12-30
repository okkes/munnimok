import type { BudgetRow, SpacePeriodType, TxSplit, TxView, WeekStart } from '@/db/types';
import { txSliceViews } from './txSlices';
import type { Period } from './periods';
import { localIsoDay, nextPeriod } from './periods';
import { addInto, emptyTally, missingAcross } from './spaceLens';
import type { SpaceLens, Tally } from './spaceLens';

/** budget math is pure: carry-over is REPLAYED from history, never stored, so every device computes the same numbers */

const DAY_MS = 86_400_000;
// replay guard: weekly budgets anchored years back stay bounded
const MAX_REPLAY_PERIODS = 260;

const parse = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const shiftDays = (d: Date, days: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** the space facts a budget's cycle depends on: the week's first day (weekly cadences) and the space period ('period' cadence) */
export interface BudgetPeriodOpts {
  weekStart?: WeekStart;
  spacePeriod?: { periodType: SpacePeriodType; periodDay: number };
}
/** the options every budget call derives from the space row (no space = Monday, monthly from the 1st) */
export const budgetOptsFor = (
  space: { weekStart?: WeekStart; periodType: SpacePeriodType; periodDay: number } | null | undefined,
): BudgetPeriodOpts => (space ? { weekStart: space.weekStart, spacePeriod: { periodType: space.periodType, periodDay: space.periodDay } } : {});

const MAX_CYCLES = 2000;
/** day `day` of the month `m` of year `y`, clamped into short months (31st → Feb 28) */
const dayOfMonth = (y: number, m: number, day: number): Date => {
  const first = new Date(y, m, 1);
  const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(day, lastDay));
};
const weekStartOnOrAfter = (d: Date, weekStart: WeekStart): Date => {
  const target = weekStart === 'sunday' ? 0 : 1;
  return shiftDays(d, (target - d.getDay() + 7) % 7);
};
const monthResetOnOrAfter = (d: Date, day: number): Date => {
  const inMonth = dayOfMonth(d.getFullYear(), d.getMonth(), day);
  return inMonth >= d ? inMonth : dayOfMonth(d.getFullYear(), d.getMonth() + 1, day);
};
const spacePeriodStartAfter = (d: Date, sp: NonNullable<BudgetPeriodOpts['spacePeriod']>): Date =>
  parse(nextPeriod(sp.periodType, sp.periodDay, d).start);

// cycle 0 opens on the start date and runs to the first reset after it, so it may be partial (monthly: reset day #371;
// weekly: the space's first weekday #370); a weekly budget starting on that weekday keeps whole weeks;
// 'period' follows the space's own period (#369)
function cycleStart(budget: BudgetRow, index: number, opts: BudgetPeriodOpts): Date {
  const anchor = parse(budget.anchor);
  if (index <= 0) return anchor;
  const weekStart = opts.weekStart ?? 'monday';
  const sp = opts.spacePeriod ?? { periodType: 'month' as SpacePeriodType, periodDay: 1 };
  const len = budget.every === 'week' ? 7 : 14;
  const resetDay = budget.resetDay ?? anchor.getDate();
  let start: Date;
  if (budget.every === 'month') start = monthResetOnOrAfter(shiftDays(anchor, 1), resetDay);
  else if (budget.every === 'period') start = spacePeriodStartAfter(anchor, sp);
  else {
    const aligned = weekStartOnOrAfter(anchor, weekStart);
    start = aligned.getTime() === anchor.getTime() ? shiftDays(anchor, len) : aligned;
  }
  for (let i = 1; i < index; i += 1) {
    if (budget.every === 'month') start = dayOfMonth(start.getFullYear(), start.getMonth() + 1, resetDay);
    else if (budget.every === 'period') start = spacePeriodStartAfter(start, sp);
    else start = shiftDays(start, len);
  }
  return start;
}

/** the budget's period at cycle `index` (0 = the period the start date opens) */
export function budgetPeriodAt(budget: BudgetRow, index: number, opts: BudgetPeriodOpts = {}): Period {
  const i = Math.max(0, index);
  return { start: localIsoDay(cycleStart(budget, i, opts)), end: localIsoDay(shiftDays(cycleStart(budget, i + 1, opts), -1)) };
}

/** the start date opened its first period between two resets, so that period is shorter than the ones after it */
export function firstCycleIsShort(budget: BudgetRow, opts: BudgetPeriodOpts = {}): boolean {
  // the same budget opened a day earlier: its first reset is this start date only where a period begins on it anyway;
  // the reset day is held, or a monthly budget without one would move along with its start date
  const anchor = parse(budget.anchor);
  const dayEarlier = { ...budget, anchor: localIsoDay(shiftDays(anchor, -1)), resetDay: budget.resetDay ?? anchor.getDate() };
  return localIsoDay(cycleStart(dayEarlier, 1, opts)) !== budget.anchor;
}

export function cycleIndex(budget: BudgetRow, today: string, opts: BudgetPeriodOpts = {}): number {
  const now = parse(today);
  if (now < parse(budget.anchor)) return 0;
  for (let index = 0; index < MAX_CYCLES; index += 1) {
    if (now < cycleStart(budget, index + 1, opts)) return index;
  }
  return MAX_CYCLES;
}

/** the period containing `today` (or the start date's period before it opens) */
export const currentBudgetPeriod = (budget: BudgetRow, today: string, opts: BudgetPeriodOpts = {}): Period =>
  budgetPeriodAt(budget, cycleIndex(budget, today, opts), opts);

/** whole days until the cycle resets, today included (list/home/detail) */
export const budgetDaysLeft = (budget: BudgetRow, today: string, opts: BudgetPeriodOpts = {}): number =>
  Math.max(0, Math.round((Date.parse(currentBudgetPeriod(budget, today, opts).end) - Date.parse(today)) / DAY_MS)) + 1;

interface CatalogLookup {
  byId: (id: string | undefined) => { id: string; parentId?: string };
  childrenOf: (id: string) => { id: string }[];
}

export function budgetFamily(catIds: readonly string[], catalog: CatalogLookup): Set<string> {
  return new Set(catIds.flatMap((id) => [id, ...catalog.childrenOf(id).map((c) => c.id)]));
}

// slice-aware: a split transaction contributes only its family slices, so reimbursed value never counts as spending;
// a typed part answers to its OWN kind (a loan part in the phone bill never eats the telecom budget); each payment
// converts at its own day's rate, and one without a rate is left out and named
export function budgetSpent(
  txs: readonly TxView[],
  family: ReadonlySet<string>,
  period: Period,
  lens: SpaceLens,
): Tally {
  const tally = emptyTally();
  for (const tx of txs) {
    if (tx.deleted !== 0) continue;
    if (tx.date < period.start || tx.date > period.end) continue;
    let own = 0;
    for (const view of txSliceViews(tx)) {
      if (view.effType !== 'expense' || !family.has(view.catId ?? '')) continue;
      // whole-row views (a category spread included, #211) contribute
      // SIGNED — refunds keep reducing spend; parts are magnitudes
      own += view.fromParts ? Math.abs(view.amountCents) : -view.amountCents;
    }
    addInto(tally, lens, { id: tx.id, currency: tx.currency, on: tx.date }, own);
  }
  return tally;
}

/** one line of a budget's payments: the transaction, the split part the
 *  money came from (a split's family parts are lines of their own), and
 *  what it puts into the budget (positive = spent, a refund negative) */
export interface BudgetPayment {
  tx: TxView;
  part?: TxSplit;
  spentCents: number;
}

// #579: the payments behind budgetSpent (same slices, each in its own currency), newest first:
// a split whose part is in the budget is listed even when the rest belongs elsewhere
export function budgetPayments(
  txs: readonly TxView[],
  family: ReadonlySet<string>,
  period: Period,
): BudgetPayment[] {
  const out: BudgetPayment[] = [];
  for (const tx of txs) {
    if (tx.deleted !== 0 || tx.date < period.start || tx.date > period.end) continue;
    const counted = txSliceViews(tx).filter((view) => view.effType === 'expense' && family.has(view.catId ?? ''));
    const byPart = new Map<TxSplit | undefined, number>();
    for (const view of counted) {
      byPart.set(view.part, (byPart.get(view.part) ?? 0) + (view.fromParts ? Math.abs(view.amountCents) : -view.amountCents));
    }
    for (const [part, spentCents] of byPart) out.push({ tx, ...(part ? { part } : {}), spentCents });
  }
  return out.sort((a, b) => b.tx.date.localeCompare(a.tx.date));
}

// #534: a budget's maximum is the most ONE period may hold; the row stores what may pile up on top of the amount,
// so a budget made before the change keeps its numbers
export const carryCapFor = (periodMaxCents: number, amountCents: number): number => Math.max(0, periodMaxCents - amountCents);

/** the most one period of the budget may hold; null when nothing limits it that way */
export const periodMaxOf = (budget: Pick<BudgetRow, 'amountCents' | 'carryMode' | 'carryCapCents'>): number | null =>
  budget.carryMode === 'cap' && budget.carryCapCents ? budget.amountCents + budget.carryCapCents : null;

// replayed from history: 'periods' looks back at most N cycles; 'cap' replays the bounded history, never beyond the cap
export function carriedCents(
  budget: BudgetRow,
  txs: readonly TxView[],
  family: ReadonlySet<string>,
  today: string,
  lens: SpaceLens,
  opts: BudgetPeriodOpts = {},
): number {
  return carryReplay(budget, txs, family, today, lens, opts).cents;
}

/** the carried leftover, with what the replayed periods converted or had no rate for */
function carryReplay(
  budget: BudgetRow,
  txs: readonly TxView[],
  family: ReadonlySet<string>,
  today: string,
  lens: SpaceLens,
  opts: BudgetPeriodOpts,
): Tally {
  if (budget.carryOver !== 1) return emptyTally();
  const current = cycleIndex(budget, today, opts);
  if (current <= 0) return emptyTally();

  const window =
    budget.carryMode === 'periods'
      ? Math.min(current, Math.max(1, budget.carryPeriods ?? 1))
      : Math.min(current, MAX_REPLAY_PERIODS);
  const cap = budget.carryMode === 'cap' ? Math.max(0, budget.carryCapCents ?? 0) : Number.POSITIVE_INFINITY;

  let carried = 0;
  const replayed: Tally[] = [];
  for (let index = current - window; index < current; index++) {
    const spent = budgetSpent(txs, family, budgetPeriodAt(budget, index, opts), lens);
    replayed.push(spent);
    const leftover = budget.amountCents + carried - spent.cents;
    carried = Math.min(Math.max(leftover, 0), cap);
  }
  return { cents: carried, estimated: replayed.some((t) => t.estimated), missing: missingAcross(replayed) };
}

export interface BudgetStatus {
  budget: BudgetRow;
  period: Period;
  spentCents: number;
  carriedCents: number;
  limitCents: number;
  /** limit − spent (negative = over) */
  leftCents: number;
  /** spent / limit (`spentRatio`) */
  ratio: number;
  /** a payment in another currency is in the figures, converted */
  estimated: boolean;
  /** payments in another currency without a rate, left out of this period and of the carried leftover */
  missing: string[];
}

/** how much of the limit is spent; anything spent of a budget set to nothing is past every limit */
export function spentRatio(spent: number, limit: number): number {
  if (limit > 0) return spent / limit;
  // finite, so two of them still sort
  return spent > 0 ? Number.MAX_VALUE : 0;
}

export function budgetStatus(
  budget: BudgetRow,
  txs: readonly TxView[],
  catalog: CatalogLookup,
  today: string,
  lens: SpaceLens,
  opts: BudgetPeriodOpts = {},
): BudgetStatus {
  const family = budgetFamily(budget.catIds, catalog);
  const period = currentBudgetPeriod(budget, today, opts);
  const carry = carryReplay(budget, txs, family, today, lens, opts);
  const now = budgetSpent(txs, family, period, lens);
  const spent = now.cents;
  const limit = budget.amountCents + carry.cents;
  return {
    budget,
    period,
    spentCents: spent,
    carriedCents: carry.cents,
    limitCents: limit,
    leftCents: limit - spent,
    ratio: spentRatio(spent, limit),
    estimated: now.estimated || carry.estimated,
    missing: missingAcross([now, carry]),
  };
}

export const sortByUrgency = (statuses: readonly BudgetStatus[]): BudgetStatus[] =>
  [...statuses].sort((a, b) => b.ratio - a.ratio);

// a category may live in one budget per space: maps each candidate to the budget already claiming it
// (directly or via main/sub family)
export function categoryConflicts(
  candidates: readonly string[],
  otherBudgets: readonly BudgetRow[],
  catalog: CatalogLookup,
): Map<string, string> {
  const conflicts = new Map<string, string>();
  const families = otherBudgets.map((b) => ({ name: b.name, family: budgetFamily(b.catIds, catalog) }));
  for (const id of candidates) {
    const own = budgetFamily([id], catalog);
    const owner = families.find((f) => [...own].some((member) => f.family.has(member)));
    if (owner) conflicts.set(id, owner.name);
  }
  return conflicts;
}
