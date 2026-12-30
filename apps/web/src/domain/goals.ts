import type { AccountRow, GoalContributionRow, GoalRow, SpacePeriodType, SpaceRow, TxView } from '@/db/types';
import { mainCatOf } from './categories';
import { contributionCents } from './overview';
import { inPeriod, nextPeriod, periodHistory } from './periods';
import type { Period } from './periods';
import { addDays } from './recurring';
import { addInto, emptyTally } from './spaceLens';
import type { SpaceLens, Tally } from './spaceLens';
import { countsIn, tickFields, tickedIn } from './tickSet';
import { txSliceViews } from './txSlices';

// the savings balance is the only truth: withdrawals can push unallocated negative; the app flags it, the user rebalances

/** on the space row: the savings accounts that feed the goals */
export const GOAL_POOL_SET = 'goalPool';

/** on a cashed-out goal: the rows that took its money out of savings, and what that money bought */
export const PAID_BY_SET = 'paidBy';
export const BOUGHT_SET = 'bought';

// #455: what spent a goal: the transactions stay ordinary rows; the overview keeps them (and their pair's other leg)
// out of the period's saving and shows them as cashed out
export interface GoalCashOut {
  date: string;
  txIds: string[];
  purchaseTxIds: string[];
}

/** null = not cashed out, whatever payment another device still ticks meanwhile */
export const cashOutOf = (goal: Pick<GoalRow, 'cashedOut'>): GoalCashOut | null =>
  goal.cashedOut ? { date: goal.cashedOut, txIds: tickedIn(goal, PAID_BY_SET), purchaseTxIds: tickedIn(goal, BOUGHT_SET) } : null;

/** a cash-out as a goal keeps it */
export const cashOutFields = (date: string, txIds: readonly string[], purchaseTxIds: readonly string[] = []): Partial<GoalRow> => ({
  cashedOut: date,
  ...tickFields(PAID_BY_SET, txIds),
  ...tickFields(BOUGHT_SET, purchaseTxIds),
});

type PoolSpace = Partial<Pick<SpaceRow, 'goalPool' | `goalPool/${string}`>> | null | undefined;

/** #368: manual, linked and imported savings accounts alike; the space's own pick narrows them, no pick = all */
export function poolAccounts<A extends Pick<AccountRow, 'id' | 'type' | 'deleted' | 'archived'>>(accounts: readonly A[], space: PoolSpace): A[] {
  return accounts.filter((a) => a.deleted === 0 && a.type === 'savings' && a.archived !== 1 && countsIn(space, GOAL_POOL_SET, a.id, true));
}

/** the pool in the lens currency at the newest rate; a balance without a rate is left out and named */
export function savingsTotal(accounts: readonly AccountRow[], lens: SpaceLens, space?: PoolSpace): Tally {
  const tally = emptyTally();
  for (const a of poolAccounts(accounts, space)) addInto(tally, lens, { id: a.id, currency: a.currency, on: 'latest' }, a.balanceCents);
  return tally;
}

/** a goal holds the sum of its contribution rows: two devices funding at once add up, where the stored total is a
 *  snapshot one of them would overwrite */
export function goalsAllocated<G extends Pick<GoalRow, 'id' | 'allocatedCents'>>(
  goals: readonly G[],
  contributions: readonly Pick<GoalContributionRow, 'goalId' | 'amountCents'>[],
): G[] {
  const allocated = new Map<string, number>();
  for (const c of contributions) allocated.set(c.goalId, (allocated.get(c.goalId) ?? 0) + c.amountCents);
  return goals.map((g) => ({ ...g, allocatedCents: allocated.get(g.id) ?? 0 }));
}

export interface GoalOverview {
  savedCents: number;
  allocatedCents: number;
  /** may be negative — that's the rebalance signal */
  unallocatedCents: number;
  /** a savings balance in another currency is in the pool, converted */
  estimated: boolean;
  /** savings accounts in another currency without a rate, left out of the pool */
  missing: string[];
}

export function goalOverview(goals: readonly GoalRow[], accounts: readonly AccountRow[], lens: SpaceLens, space?: PoolSpace): GoalOverview {
  const saved = savingsTotal(accounts, lens, space);
  const allocatedCents = goals
    .filter((g) => g.deleted === 0 && g.archived !== 1)
    .reduce((sum, g) => sum + g.allocatedCents, 0);
  return { savedCents: saved.cents, allocatedCents, unallocatedCents: saved.cents - allocatedCents, estimated: saved.estimated, missing: saved.missing };
}

/** whole months from `today` until the goal's deadline (min 1); null undated */
export function monthsLeft(goal: Pick<GoalRow, 'targetDate'>, today: string): number | null {
  if (!goal.targetDate) return null;
  const [ty, tm] = goal.targetDate.split('-').map(Number);
  const [ny, nm] = today.split('-').map(Number);
  return Math.max(1, (ty - ny) * 12 + (tm - nm));
}

/** the rhythm a pace is counted in: the space's own period; monthly from the 1st while the space is not known yet */
export type PaceSpace = Pick<SpaceRow, 'periodType' | 'periodDay'> | null | undefined;

const parseLocal = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
};

// counts this period and the one holding the deadline, both: a goal due next period is two chances, not one lump
// null undated
export function periodsLeft(space: PaceSpace, targetDate: string | null | undefined, today: string): number | null {
  if (!targetDate) return null;
  const type = space?.periodType ?? 'month';
  const day = space?.periodDay ?? 1;
  let period = periodHistory(type, day, 1, parseLocal(today))[0];
  let count = 1;
  while (period.end < targetDate && count < 1200) {
    period = nextPeriod(type, day, parseLocal(period.end));
    count += 1;
  }
  return count;
}

/** cents per period needed to reach the target by its date; 0 when reached; null undated */
export function paceCentsPerPeriod(goal: GoalRow, space: PaceSpace, today: string): number | null {
  const periods = periodsLeft(space, goal.targetDate, today);
  if (periods === null) return null;
  return Math.max(0, Math.ceil((goal.targetCents - goal.allocatedCents) / periods));
}

export function periodUnitKey(
  periodType: SpacePeriodType | undefined,
): 'goals.unitMonth' | 'goals.unitWeek' | 'goals.unitBiweekly' | 'goals.unitPeriod' {
  switch (periodType) {
    case 'week':
      return 'goals.unitWeek';
    case 'biweekly':
      return 'goals.unitBiweekly';
    case 'custom':
      return 'goals.unitPeriod';
    default:
      return 'goals.unitMonth';
  }
}

export const goalProgress = (goal: GoalRow): number =>
  goal.targetCents > 0 ? Math.min(1, goal.allocatedCents / goal.targetCents) : 0;

type CashOutGoal = Pick<GoalRow, 'id' | 'deleted' | 'cashedOut'>;

/** both legs of a cashed-out pair stay out of their period's saving: spending saved money on its goal is no setback */
export function cashOutSet(goals: readonly CashOutGoal[], txs: readonly Pick<TxView, 'id' | 'transferPeerId'>[]): Set<string> {
  const marked = new Set(goals.filter((g) => g.deleted === 0).flatMap((g) => cashOutOf(g)?.txIds ?? []));
  const out = new Set(marked);
  for (const tx of txs) {
    if (marked.has(tx.id) && tx.transferPeerId) out.add(tx.transferPeerId);
    if (tx.transferPeerId && marked.has(tx.transferPeerId)) out.add(tx.id);
  }
  return out;
}

type CashOutTx = Pick<TxView, 'id' | 'amountCents' | 'deleted' | 'date' | 'currency'>;

/** each row at its own day's rate */
export function cashOutCents(goal: CashOutGoal, txs: readonly CashOutTx[], lens: SpaceLens): Tally {
  const ids = new Set(cashOutOf(goal)?.txIds ?? []);
  const tally = emptyTally();
  for (const tx of txs) {
    if (tx.deleted === 0 && ids.has(tx.id)) addInto(tally, lens, { id: tx.id, currency: tx.currency, on: tx.date }, Math.abs(tx.amountCents));
  }
  return tally;
}

export function goalCashOutsIn<G extends CashOutGoal>(
  goals: readonly G[],
  txs: readonly CashOutTx[],
  period: Period,
  lens: SpaceLens,
): ({ goal: G } & Tally)[] {
  const out: ({ goal: G } & Tally)[] = [];
  for (const goal of goals) {
    if (goal.deleted !== 0 || !goal.cashedOut) continue;
    const spent = cashOutCents(goal, txs.filter((tx) => inPeriod(tx.date, period)), lens);
    if (spent.cents > 0 || spent.missing.length > 0) out.push({ goal, ...spent });
  }
  return out.sort((a, b) => b.cents - a.cents);
}

// an archived goal holds nothing, so the pool gains what it held; below zero = more left than goal and free savings held
export function poolAfterCashOut(
  goal: Pick<GoalRow, 'allocatedCents' | 'archived'>,
  goals: readonly GoalRow[],
  accounts: readonly AccountRow[],
  lens: SpaceLens,
  space?: PoolSpace,
): Tally {
  const pool = goalOverview(goals, accounts, lens, space);
  return { cents: pool.unallocatedCents + (goal.archived === 1 ? 0 : goal.allocatedCents), estimated: pool.estimated, missing: pool.missing };
}

export function goalPaidTxs(goals: readonly CashOutGoal[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const goal of goals) {
    const cashOut = goal.deleted === 0 ? cashOutOf(goal) : null;
    if (!cashOut) continue;
    for (const id of [...cashOut.txIds, ...cashOut.purchaseTxIds]) out.set(id, goal.id);
  }
  return out;
}

/** how far back the picker looks for the money that paid for a goal */
const CASH_OUT_DAYS = 400;

/** the cash-out picker's rows, newest first: one leg per pair; reserved rows wait for their booked twin */
export function cashOutCandidates<T extends TxView>(
  txs: readonly T[],
  accounts: readonly AccountRow[],
  space: PoolSpace,
  goals: readonly CashOutGoal[],
  today: string,
): T[] {
  const pool = new Set(poolAccounts(accounts, space).map((a) => a.id));
  const taken = cashOutSet(goals, txs);
  const since = addDays(today, -CASH_OUT_DAYS);
  const accountsById = new Map(accounts.map((a) => [a.id, a]));
  // a fee is the bank's, never a purchase
  const isFee = (tx: T) => txSliceViews(tx).some((v) => v.catId === 'savingFees');
  const live = txs.filter(
    (tx) => tx.deleted === 0 && tx.pending !== 1 && tx.date >= since && tx.date <= today && !taken.has(tx.id) && !isFee(tx),
  );
  const fromPool = live.filter((tx) => pool.has(tx.accountId) && tx.amountCents < 0);
  const poolIds = new Set(fromPool.map((tx) => tx.id));
  const pairedWithPool = (tx: T) =>
    (!!tx.transferPeerId && poolIds.has(tx.transferPeerId)) || fromPool.some((p) => p.transferPeerId === tx.id);
  // the other side of a withdrawal: never a savings account's own row (an unticked one is not the goals' money)
  const withdrawals = live.filter(
    (tx) =>
      accountsById.get(tx.accountId)?.type !== 'savings' &&
      txSliceViews(tx).some((v) => mainCatOf(v.catId) === 'saving') &&
      contributionCents('saving', tx, accountsById) < 0 &&
      !pairedWithPool(tx),
  );
  return [...fromPool, ...withdrawals].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** the cash-out's second pick: booked spending outside the pool that no other goal names; `forGoalId` keeps its own picks */
export function purchaseCandidates<T extends TxView>(
  txs: readonly T[],
  accounts: readonly AccountRow[],
  space: PoolSpace,
  goals: readonly CashOutGoal[],
  today: string,
  forGoalId?: string,
): T[] {
  const pool = new Set(poolAccounts(accounts, space).map((a) => a.id));
  const paid = goalPaidTxs(goals);
  const since = addDays(today, -CASH_OUT_DAYS);
  const free = (tx: T) => {
    const owner = paid.get(tx.id);
    return owner === undefined || owner === forGoalId;
  };
  return txs
    .filter(
      (tx) =>
        tx.deleted === 0 &&
        tx.pending !== 1 &&
        tx.date >= since &&
        tx.date <= today &&
        tx.amountCents < 0 &&
        !pool.has(tx.accountId) &&
        free(tx) &&
        txSliceViews(tx).some((v) => v.effType === 'expense' && !v.linkedAccountId),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}
