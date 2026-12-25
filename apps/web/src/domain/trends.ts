import type { AccountRow, RecurringRow, SpacePeriodType, TxView } from '@/db/types';
import { knownCents } from '@/lib/money';
import { LIQUID_TYPES } from './balanceBand';
import type { PaydayInfo } from './cashflow';
import { REIMBURSED_ID, mainCatOf } from './categories';
import { minorOfMajor, namedCurrency } from './currency';
import { addDays, occurrencesBetween } from './recurring';
import { netAmountCents } from './reimbursement';
import { txSliceViews } from './txSlices';
import { localDate } from './periods';
import type { Period } from './periods';
import { addInto, emptyTally, inLens } from './spaceLens';
import type { SpaceLens, Tally } from './spaceLens';

// reimbursements count NET (consistent with every list); pending rows are the bank's reservation noise and stay out

interface CatalogLookup {
  byId: (id: string | undefined) => { id: string; parentId?: string };
  childrenOf: (id: string) => { id: string }[];
}

/** the earlier of two ISO dates (lexicographic — these are strings, not numbers) */
export const minIso = (a: string, b: string): string => (a < b ? a : b); // NOSONAR(S7766)

/** an amount restated in the space's own currency at its own day (`on`, or 'latest' for a balance); null without a
 *  rate, and a sum then leaves the amount out */
export type InSpaceAt = (cents: number, currency: string | undefined, on: string) => number | null;

export const inSpaceAt =
  (lens: SpaceLens): InSpaceAt =>
  (cents, currency, on) => {
    if (!currency) return cents;
    const out = inLens(lens, cents, currency, on);
    return out.kind === 'noRate' ? null : out.cents;
  };

/** what the rows of a window converted and could not: the screen's ≈ and its "not counted" line */
export function windowTally(txs: readonly TxView[], from: string, to: string, lens: SpaceLens): Tally {
  const tally = emptyTally();
  for (const tx of txs) {
    if (tx.deleted !== 0 || tx.pending === 1 || tx.date < from || tx.date > to) continue;
    addInto(tally, lens, { id: tx.id, currency: tx.currency, on: tx.date }, tx.amountCents);
  }
  return tally;
}

// funding rows are standard-typed, but the shared pot is not spending: the category family excludes them
const countable = (tx: TxView): boolean =>
  tx.deleted === 0 && tx.pending !== 1 && tx.txType === 'expense' && mainCatOf(tx.catId) !== 'funding';

function coveredIds(catalog: CatalogLookup, catId: string): Set<string> {
  return new Set([catId, ...catalog.childrenOf(catId).map((child) => child.id)]);
}

// every main brings its subs, ones created later too (resolved live); a sub stands for itself;
// null or an empty pick means every expense
export function scopeIds(catalog: CatalogLookup, catIds: readonly string[] | null | undefined): Set<string> | null {
  if (!catIds || catIds.length === 0) return null;
  const ids = new Set<string>();
  for (const catId of catIds) for (const id of coveredIds(catalog, catId)) ids.add(id);
  return ids;
}

/** #531: the built-in card's chosen accounts that still exist; with none left it reads every account again rather than
 *  nothing. Accounts not loaded yet (undefined) keep the choice, so the card never flashes every account first */
export function chosenAccountIds(chosen: readonly string[] | null | undefined, accounts: readonly { id: string }[] | undefined): string[] | null {
  if (!chosen || chosen.length === 0) return null;
  if (!accounts) return [...chosen];
  const live = new Set(accounts.map((account) => account.id));
  const kept = chosen.filter((id) => live.has(id));
  return kept.length > 0 ? kept : null;
}

// #211: container parts, per-part spreads and the row's `cats` count toward their actual category
// the settled `reimbursed` value is not spending, nor is a part with a type of its own (it pays off a loan, moves or saves
// money): the overview and the budgets count the same parts
function* scopedSlices(tx: TxView, ids: ReadonlySet<string> | null): Generator<{ catId: string; cents: number }> {
  // a partitionless row settles via its links alone — net keeps it honest
  if (!tx.cats?.length && !tx.splits?.length) {
    const catId = tx.catId ?? '';
    if (!ids || ids.has(catId)) yield { catId, cents: Math.abs(netAmountCents(tx)) };
    return;
  }
  for (const view of txSliceViews(tx)) {
    if (view.catId === REIMBURSED_ID || view.effType !== 'expense') continue;
    const catId = view.catId ?? '';
    if (!ids || ids.has(catId)) yield { catId, cents: Math.abs(view.amountCents) };
  }
}

function txContribution(tx: TxView, ids: ReadonlySet<string> | null): number {
  let sum = 0;
  for (const slice of scopedSlices(tx, ids)) sum += slice.cents;
  return sum;
}

export interface BreakdownRow {
  /** '' for an uncategorized slice */
  catId: string;
  cents: number;
}

export function scopedBreakdown(
  txs: readonly TxView[],
  period: Period,
  ids: ReadonlySet<string> | null,
  inSpace: InSpaceAt,
): BreakdownRow[] {
  const sums = new Map<string, number>();
  for (const tx of txs) {
    if (!countable(tx) || tx.date < period.start || tx.date > period.end) continue;
    for (const slice of scopedSlices(tx, ids)) {
      const cents = slice.cents > 0 ? inSpace(slice.cents, tx.currency, tx.date) : null;
      if (cents !== null) sums.set(slice.catId, (sums.get(slice.catId) ?? 0) + cents);
    }
  }
  return [...sums].map(([catId, cents]) => ({ catId, cents })).sort((a, b) => b.cents - a.cents);
}

export const scopedContribution = (tx: TxView, ids: ReadonlySet<string> | null): number =>
  countable(tx) ? txContribution(tx, ids) : 0;

export function expenseSeries(
  txs: readonly TxView[],
  periods: readonly Period[],
  ids: ReadonlySet<string> | null,
  inSpace: InSpaceAt,
): number[] {
  return periods.map((period) => {
    let sum = 0;
    for (const tx of txs) {
      if (countable(tx) && tx.date >= period.start && tx.date <= period.end) sum += inSpace(txContribution(tx, ids), tx.currency, tx.date) ?? 0;
    }
    return sum;
  });
}

export type EstimateLens = Readonly<{ currency: string; inSpace: InSpaceAt }>;

/** the amount went into a sum converted from another currency than the space's (one without a rate is left out of
 *  the sum, so it marks nothing) */
const converted = (cents: number, tx: TxView, lens: EstimateLens): boolean => {
  const own = namedCurrency(tx.currency);
  return cents !== 0 && own !== '' && own !== namedCurrency(lens.currency) && lens.inSpace(cents, tx.currency, tx.date) !== null;
};

const countedIn = (tx: TxView, period: Period): boolean => countable(tx) && tx.date >= period.start && tx.date <= period.end;

/** per period: its sum holds a converted payment */
export function estimatedPeriods(txs: readonly TxView[], periods: readonly Period[], ids: ReadonlySet<string> | null, lens: EstimateLens): boolean[] {
  return periods.map((period) => txs.some((tx) => countedIn(tx, period) && converted(txContribution(tx, ids), tx, lens)));
}

/** the categories of a period's breakdown whose sum holds a converted payment */
export function estimatedCats(txs: readonly TxView[], period: Period, ids: ReadonlySet<string> | null, lens: EstimateLens): Set<string> {
  const marked = new Set<string>();
  for (const tx of txs) {
    if (!countedIn(tx, period)) continue;
    for (const slice of scopedSlices(tx, ids)) if (slice.cents > 0 && converted(slice.cents, tx, lens)) marked.add(slice.catId);
  }
  return marked;
}

/** the day of a period from which its running sum holds a converted payment; null while it holds none */
export function estimatedSinceDay(txs: readonly TxView[], period: Period, ids: ReadonlySet<string> | null, lens: EstimateLens): number | null {
  let first: number | null = null;
  for (const tx of txs) {
    if (!countedIn(tx, period) || !converted(txContribution(tx, ids), tx, lens)) continue;
    const day = dayIndexOf(tx.date, period);
    if (first === null || day < first) first = day;
  }
  return first;
}

export function categorySeries(
  txs: readonly TxView[],
  periods: readonly Period[],
  catalog: CatalogLookup,
  inSpace: InSpaceAt,
  catId?: string,
): number[] {
  return expenseSeries(txs, periods, catId ? coveredIds(catalog, catId) : null, inSpace);
}

/** the mean of the FINISHED periods that saw spending — the dashed reference line */
export function finishedAverage(values: readonly number[]): number {
  const done = values.slice(0, -1).filter((value) => value > 0);
  return done.length ? Math.round(done.reduce((a, b) => a + b, 0) / done.length) : 0;
}

/** ISO dates parse as UTC midnights — day diffs come out exact */
const dayDiff = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export const periodDays = (period: Period): number => dayDiff(period.start, period.end) + 1;

/** the 0-based day-of-period of a date (negative or past the end when outside) */
export const dayIndexOf = (date: string, period: Period): number => dayDiff(period.start, date);

export function cumulativeByDay(txs: readonly TxView[], period: Period, ids: ReadonlySet<string> | null, inSpace: InSpaceAt): number[] {
  const perDay = new Array<number>(periodDays(period)).fill(0);
  for (const tx of txs) {
    if (!countable(tx) || tx.date < period.start || tx.date > period.end) continue;
    perDay[dayIndexOf(tx.date, period)] += inSpace(txContribution(tx, ids), tx.currency, tx.date) ?? 0;
  }
  let running = 0;
  const out: number[] = [];
  for (const cents of perDay) {
    running += cents;
    out.push(running);
  }
  return out;
}

/** what a cumulative series had reached by a day-of-period — a shorter
 *  period is read at its last day, a day before the first reads zero */
export function reachedBy(cumulative: readonly number[], dayIndex: number): number {
  const at = Math.min(dayIndex, cumulative.length - 1);
  return at < 0 ? 0 : cumulative[at];
}

export interface CashflowPoint {
  incomeCents: number;
  expenseCents: number;
  netCents: number;
}

/** what a credit brought in: the part that settled a reimbursement already lowered the spending it paid back (the
 *  overview's rule: that credit is no income) */
const earnedCents = (tx: TxView): number =>
  tx.amountCents - txSliceViews(tx).reduce((sum, view) => sum + (view.catId === REIMBURSED_ID ? view.amountCents : 0), 0);

/** income vs expense per period (gross income, net expenses) */
export function cashflowSeries(txs: readonly TxView[], periods: readonly Period[], inSpace: InSpaceAt): CashflowPoint[] {
  return periods.map((period) => {
    let income = 0;
    let expense = 0;
    for (const tx of txs) {
      if (tx.deleted !== 0 || tx.pending === 1 || tx.date < period.start || tx.date > period.end) continue;
      if (mainCatOf(tx.catId) === 'funding') continue; // the pot is not cashflow
      if (tx.txType === 'income') income += inSpace(earnedCents(tx), tx.currency, tx.date) ?? 0;
      else if (tx.txType === 'expense') expense += inSpace(Math.abs(netAmountCents(tx)), tx.currency, tx.date) ?? 0;
    }
    return { incomeCents: income, expenseCents: expense, netCents: income - expense };
  });
}

export interface NetWorthPoint {
  date: string;
  cents: number;
}

// balance(t) = balanceNow − Σ amounts of its transactions after t; an account without transactions is a flat line
// (honest for savings/brokerage rows that only carry a balance)
export function netWorthSeries(
  accounts: readonly (Pick<AccountRow, 'id' | 'balanceCents' | 'archived' | 'deleted'> & Partial<Pick<AccountRow, 'currency'>>)[],
  txs: readonly TxView[],
  dates: readonly string[],
  inSpace: InSpaceAt,
): NetWorthPoint[] {
  const live = accounts.filter((account) => account.deleted === 0 && account.archived !== 1);
  const nowCents = live.reduce((sum, account) => sum + (inSpace(knownCents(account.balanceCents), account.currency, 'latest') ?? 0), 0);
  const accountIds = new Set(live.map((account) => account.id));
  const movements = txs
    .filter((tx) => tx.deleted === 0 && tx.pending !== 1 && accountIds.has(tx.accountId))
    .map((tx) => ({ date: tx.date, cents: inSpace(tx.amountCents, tx.currency, tx.date) ?? 0 }));
  return dates.map((date) => {
    const after = movements.reduce((sum, m) => (m.date > date ? sum + m.cents : sum), 0);
    return { date, cents: nowCents - after };
  });
}

export interface DailyPoint {
  date: string;
  cents: number;
}

type LiquidAccount = Pick<AccountRow, 'id' | 'type' | 'balanceCents' | 'archived' | 'deleted'> & Partial<Pick<AccountRow, 'currency'>>;

/** the accounts a balance line adds: the cash ones, or those a custom graph (#531) names, whatever their type */
export const cashAccounts = <A extends LiquidAccount>(accounts: readonly A[], picked: readonly string[] | null): A[] =>
  accounts.filter((account) => (picked ? picked.includes(account.id) : LIQUID_TYPES.has(account.type)));

/** the live accounts whose balance a balance figure leaves out for want of a rate; one that states no balance adds
 *  nothing and is not missing one */
export function balancesLeftOut(
  accounts: readonly (Pick<AccountRow, 'id' | 'balanceCents' | 'archived' | 'deleted'> & Partial<Pick<AccountRow, 'currency'>>)[],
  inSpace: InSpaceAt,
): string[] {
  return accounts
    .filter((account) => account.deleted === 0 && account.archived !== 1 && knownCents(account.balanceCents) !== 0)
    .filter((account) => inSpace(knownCents(account.balanceCents), account.currency, 'latest') === null)
    .map((account) => account.id);
}

/** whether a balance figure adds a live account's balance at a rate: its ≈, whatever the window's payments say */
export function balancesEstimated(
  accounts: readonly (Pick<AccountRow, 'balanceCents' | 'archived' | 'deleted'> & Partial<Pick<AccountRow, 'currency'>>)[],
  lens: SpaceLens,
): boolean {
  return accounts.some((account) => {
    const cents = knownCents(account.balanceCents);
    if (account.deleted !== 0 || account.archived === 1 || cents === 0 || !account.currency) return false;
    return inLens(lens, cents, account.currency, 'latest').kind === 'estimated';
  });
}

// the shared pot is not among LIQUID_TYPES; pending rows stay out
export function dailyBalanceSeries(
  accounts: readonly LiquidAccount[],
  txs: readonly TxView[],
  from: string,
  to: string,
  picked: readonly string[] | null,
  inSpace: InSpaceAt,
): DailyPoint[] {
  const live = cashAccounts(accounts, picked).filter((account) => account.deleted === 0 && account.archived !== 1);
  const nowCents = live.reduce((sum, account) => sum + (inSpace(knownCents(account.balanceCents), account.currency, 'latest') ?? 0), 0);
  const accountIds = new Set(live.map((account) => account.id));
  const perDay = new Map<string, number>();
  let beyond = 0; // movements after the window — already "after" every day in it
  for (const tx of txs) {
    if (tx.deleted !== 0 || tx.pending === 1 || !accountIds.has(tx.accountId)) continue;
    const cents = inSpace(tx.amountCents, tx.currency, tx.date) ?? 0;
    if (tx.date > to) beyond += cents;
    else perDay.set(tx.date, (perDay.get(tx.date) ?? 0) + cents);
  }
  const out: DailyPoint[] = [];
  let after = beyond;
  // walk backwards: a day's own movements are "after" the day before it
  for (let date = to; date >= from; date = addDays(date, -1)) {
    out.push({ date, cents: nowCents - after });
    after += perDay.get(date) ?? 0;
  }
  return out.reverse();
}

export interface IncomeSpike {
  date: string;
  /** the display title (the user's rename wins over the bank's name) */
  merchant: string;
  cents: number;
}

/** a day's income marks the graph from 500 of the space's currency up */
export const incomeSpikeFloor = (currency: string | undefined): number => minorOfMajor(500, currency);

/** the largest credit of the day names it; income rows only, so a shuffle between own accounts never reads as salary */
export function incomeSpikes(txs: readonly TxView[], from: string, to: string, minCents: number, inSpace: InSpaceAt): IncomeSpike[] {
  const byDay = new Map<string, IncomeSpike>();
  for (const tx of txs) {
    if (tx.deleted !== 0 || tx.pending === 1 || tx.txType !== 'income' || tx.date < from || tx.date > to) continue;
    const cents = inSpace(earnedCents(tx), tx.currency, tx.date) ?? 0;
    if (cents < minCents) continue;
    const prev = byDay.get(tx.date);
    if (!prev || cents > prev.cents) {
      byDay.set(tx.date, { date: tx.date, merchant: tx.titleOverride?.trim() || tx.merchant, cents });
    }
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export interface BalanceRange {
  low: number;
  high: number;
  lowDate: string;
  highDate: string;
}

const foldRange = (range: BalanceRange | null, point: DailyPoint): BalanceRange => {
  if (!range) return { low: point.cents, high: point.cents, lowDate: point.date, highDate: point.date };
  if (point.cents < range.low) return { ...range, low: point.cents, lowDate: point.date };
  if (point.cents > range.high) return { ...range, high: point.cents, highDate: point.date };
  return range;
};

export function periodBalanceRange(daily: readonly DailyPoint[], periods: readonly Period[]): (BalanceRange | null)[] {
  return periods.map((period) => {
    let range: BalanceRange | null = null;
    for (const point of daily) {
      if (point.date >= period.start && point.date <= period.end) range = foldRange(range, point);
    }
    return range;
  });
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export interface ProjectionPoint {
  date: string;
  cents: number;
}

const recurringIsIncome = (rec: Pick<RecurringRow, 'catId'>): boolean => mainCatOf(rec.catId) === 'income';

// nothing beyond the active recurring rows and the next payday is guessed; a payday is skipped when an income recurring
// already lands that day, so the salary is never counted twice. A cost walks at the newest rate in the space's
// currency; one without a rate is left out and counted
function recurringDeltas(
  recurrings: readonly RecurringRow[],
  from: string,
  to: string,
  inSpace: InSpaceAt,
): { deltas: Map<string, number>; incomeDays: Set<string>; notCounted: number } {
  const deltas = new Map<string, number>();
  const incomeDays = new Set<string>();
  let notCounted = 0;
  for (const rec of recurrings) {
    if (rec.deleted !== 0 || rec.active !== 1) continue;
    const walk = costWalk(rec, from, to, inSpace);
    if (!walk) {
      notCounted += 1;
      continue;
    }
    for (const date of walk.dates) {
      deltas.set(date, (deltas.get(date) ?? 0) + walk.cents);
      if (walk.income) incomeDays.add(date);
    }
  }
  return { deltas, incomeDays, notCounted };
}

/** a cost's days in the window and its signed amount in the space's currency; null where it is due and has no rate */
function costWalk(rec: RecurringRow, from: string, to: string, inSpace: InSpaceAt): { dates: string[]; cents: number; income: boolean } | null {
  const dates = occurrencesBetween(rec, from, to);
  if (dates.length === 0) return { dates, cents: 0, income: false };
  const amount = inSpace(Math.abs(rec.amountCents), rec.currency, 'latest');
  if (amount === null) return null;
  const income = recurringIsIncome(rec);
  return { dates, cents: income ? amount : -amount, income };
}

/** the recurring costs the expected path leaves out for want of a rate */
export const projectionNotCounted = (recurrings: readonly RecurringRow[], today: string, periodEnd: string, inSpace: InSpaceAt): number =>
  periodEnd <= today ? 0 : recurringDeltas(recurrings, addDays(today, 1), periodEnd, inSpace).notCounted;

// a recurring cost carries no account of its own: it counts where its latest linked payment landed;
// one never paid belongs to no picked set (#531)
export function recurringsOnAccounts(recurrings: readonly RecurringRow[], txs: readonly TxView[], accountIds: readonly string[]): RecurringRow[] {
  const latest = new Map<string, TxView>();
  for (const tx of txs) {
    if (tx.deleted !== 0 || !tx.recurringId) continue;
    const prev = latest.get(tx.recurringId);
    if (!prev || tx.date > prev.date) latest.set(tx.recurringId, tx);
  }
  return recurrings.filter((rec) => {
    const paid = latest.get(rec.id);
    return paid !== undefined && accountIds.includes(paid.accountId);
  });
}

export function balanceProjection(
  todayCents: number,
  today: string,
  periodEnd: string,
  recurrings: readonly RecurringRow[],
  payday: PaydayInfo | null,
  inSpace: InSpaceAt,
): ProjectionPoint[] {
  const out: ProjectionPoint[] = [{ date: today, cents: todayCents }];
  if (periodEnd <= today) return out;
  const from = addDays(today, 1);
  const { deltas, incomeDays } = recurringDeltas(recurrings, from, periodEnd, inSpace);
  if (payday && payday.date >= from && payday.date <= periodEnd && !incomeDays.has(payday.date)) {
    deltas.set(payday.date, (deltas.get(payday.date) ?? 0) + payday.amountCents);
  }
  let running = todayCents;
  for (const date of [...deltas.keys()].sort((a, b) => a.localeCompare(b))) {
    running += deltas.get(date) ?? 0;
    out.push({ date, cents: running });
  }
  if (out.at(-1)?.date !== periodEnd) out.push({ date: periodEnd, cents: running });
  return out;
}


// a period not starting on the 1st (a periodDay, a weekly rhythm) is named by its START date ("21 Sep")
// periods on the 1st read as a month
export function trendLabels(periods: readonly Period[], periodType: SpacePeriodType, periodDay: number, locale: string): string[] {
  const n = periods.length;
  return periods.map((period, i) =>
    i === 0 || i === n - 1 || i === Math.floor(n / 2) ? periodLabel(period, periodType, periodDay, locale) : '',
  );
}

export function periodLabel(period: Period, periodType: SpacePeriodType, periodDay: number, locale: string): string {
  const byStart = periodType === 'week' || periodType === 'biweekly' || periodDay !== 1;
  return localDate(period.start).toLocaleDateString(locale, byStart ? { day: 'numeric', month: 'short' } : { month: 'short' });
}
