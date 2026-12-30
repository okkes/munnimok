import { useMemo } from 'react';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import type { Repo } from '@/db/repo';
import { BOUGHT_SET, GOAL_POOL_SET, PAID_BY_SET, cashOutOf, cashOutSet, goalsAllocated, poolAccounts } from '@/domain/goals';
import { onlyTicks, tickWrites } from '@/domain/tickSet';
import type { TickWrites } from '@/domain/tickSet';
import { localToday } from './recurring';
import { logRowActivity } from './activity';
import { pickSpaceMembers, writeTicks } from './ticks';
import type { GoalRow, TxView } from '@/db/types';

/** #368: ticks or clears one savings account of the goals' pool: worked out on the row as it stands, so the second of
 *  two quick ticks sees the first */
export const toggleGoalPoolAccount = (repo: Repo, spaceId: string, accounts: Parameters<typeof poolAccounts>[0], accountId: string): Promise<void> =>
  pickSpaceMembers(repo, spaceId, GOAL_POOL_SET, (space) => {
    const base = poolAccounts(accounts, space).map((a) => a.id);
    return { base, draft: base.includes(accountId) ? base.filter((id) => id !== accountId) : [...base, accountId], ruled: false };
  });

// allocation is DERIVED from the contribution rows so concurrent funding on two devices converges by addition, not LWW;
// the stored allocatedCents is a display snapshot, never trusted
export function useGoals(): GoalRow[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const [allGoals, allContributions] = await Promise.all([
        store.bySpace('goal', spaceId),
        store.bySpace('goalContribution', spaceId),
      ]);
      const goals = goalsAllocated(
        allGoals.filter((g) => g.deleted === 0),
        allContributions.filter((c) => c.deleted === 0),
      );
      goals.sort((a, b) => (a.archived ?? 0) - (b.archived ?? 0) || a.name.localeCompare(b.name));
      return goals;
    },
    [spaceId],
    undefined,
    `goals:${spaceId}`, // #361: remount cache
  );
}

/** #455: the rows goals cashed out, both legs of a pair — the overview keeps them out of the saving */
export function useCashOutSet(txs: readonly TxView[] | undefined): ReadonlySet<string> {
  const goals = useGoals();
  return useMemo(() => cashOutSet(goals ?? [], txs ?? []), [goals, txs]);
}

/** a change of a goal's cash-out, worked out on the row as it stands and written whole */
const changeCashOut = (repo: Repo, spaceId: string, goalId: string, change: (row: GoalRow | undefined) => TickWrites): Promise<void> =>
  repo.atomic(async (set) => writeTicks(set, 'goal', spaceId, goalId, change(await set.store.get('goal', goalId))));

/** the goal spent today: paid by exactly these rows, and what they bought. A cash-out undone before leaves nothing in it */
export const cashOutGoal = (repo: Repo, spaceId: string, goalId: string, txIds: readonly string[], purchaseTxIds: readonly string[]): Promise<void> =>
  changeCashOut(repo, spaceId, goalId, (row) => ({
    now: { archived: 1, cashedOut: localToday(), ...onlyTicks(row, PAID_BY_SET, txIds), ...onlyTicks(row, BOUGHT_SET, purchaseTxIds) },
    held: new Map(),
  }));

/** `goal`: as it stood under the person's picks, so a purchase another device names meanwhile stays named */
export const nameGoalPurchases = (repo: Repo, spaceId: string, goal: GoalRow, purchaseTxIds: readonly string[]): Promise<void> =>
  changeCashOut(repo, spaceId, goal.id, (row) => tickWrites(row ?? goal, BOUGHT_SET, { base: cashOutOf(goal)?.purchaseTxIds ?? [], draft: purchaseTxIds, offered: [] }));

export const undoGoalCashOut = (repo: Repo, spaceId: string, goalId: string): Promise<void> =>
  changeCashOut(repo, spaceId, goalId, (row) => ({
    now: { archived: 0, cashedOut: null, ...onlyTicks(row, PAID_BY_SET, []), ...onlyTicks(row, BOUGHT_SET, []) },
    held: new Map(),
  }));

export interface GoalOps {
  save: (id: string | null, fields: Partial<GoalRow>) => Promise<string>;
  remove: (id: string) => Promise<void>;
  /** + funds, − withdraws back to unallocated */
  contribute: (goalId: string, amountCents: number, note?: string) => Promise<void>;
  /** #455: the paying rows leave their period's saving; archived goals hold no allocation, so the rest is back in the pool */
  cashOut: (goal: GoalRow, txIds: readonly string[], purchaseTxIds?: readonly string[]) => Promise<void>;
  namePurchases: (goal: GoalRow, purchaseTxIds: readonly string[]) => Promise<void>;
  undoCashOut: (goal: GoalRow) => Promise<void>;
}

export function useGoalOps(): GoalOps {
  const { store, repo, spaceId } = useData();
  return {
    save: async (id, fields) => {
      const rowId = id ?? repo.newId();
      await repo.upsert('goal', spaceId, rowId, fields);
      void logRowActivity(store, repo, spaceId, 'goal', rowId, id ? 'goalEdit' : 'goalAdd', fields.name);
      return rowId;
    },
    remove: async (id) => {
      await repo.remove('goal', spaceId, id);
      // a removed row keeps its name; the history never says "removed" of one that stayed
      await logRowActivity(store, repo, spaceId, 'goal', id, 'goalRemove');
    },
    contribute: async (goalId, amountCents, note) => {
      // one set: a contribution left behind by a save that failed would count twice after the next try
      await repo.atomic(async (set) => {
        await set.upsert('goalContribution', spaceId, set.newId(), {
          goalId,
          amountCents,
          date: localToday(),
          note,
        });
        // display snapshot only — the derived sum is the truth
        const contributions = (await set.store.bySpace('goalContribution', spaceId)).filter(
          (c) => c.deleted === 0 && c.goalId === goalId,
        );
        const total = contributions.reduce((sum, c) => sum + c.amountCents, 0);
        await set.upsert('goal', spaceId, goalId, { allocatedCents: total });
      });
      void logRowActivity(store, repo, spaceId, 'goal', goalId, 'goalEdit');
    },
    cashOut: async (goal, txIds, purchaseTxIds = []) => {
      await cashOutGoal(repo, spaceId, goal.id, txIds, purchaseTxIds);
      void logRowActivity(store, repo, spaceId, 'goal', goal.id, 'goalCashOut', goal.name);
    },
    namePurchases: async (goal, purchaseTxIds) => {
      if (!goal.cashedOut) return;
      await nameGoalPurchases(repo, spaceId, goal, purchaseTxIds);
      void logRowActivity(store, repo, spaceId, 'goal', goal.id, 'goalPurchase', goal.name);
    },
    undoCashOut: async (goal) => {
      await undoGoalCashOut(repo, spaceId, goal.id);
      void logRowActivity(store, repo, spaceId, 'goal', goal.id, 'goalCashOutUndo', goal.name);
    },
  };
}
