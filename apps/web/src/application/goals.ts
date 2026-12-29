import { useMemo } from 'react';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import type { Repo } from '@/db/repo';
import { GOAL_POOL_SET, cashOutSet, goalsAllocated, poolAccounts } from '@/domain/goals';
import { localToday } from './recurring';
import { logRowActivity } from './activity';
import { pickSpaceMembers } from './ticks';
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
      const cashOut = { date: localToday(), txIds: [...txIds], ...(purchaseTxIds.length > 0 ? { purchaseTxIds: [...purchaseTxIds] } : {}) };
      await repo.upsert('goal', spaceId, goal.id, { archived: 1, cashOut });
      void logRowActivity(store, repo, spaceId, 'goal', goal.id, 'goalCashOut', goal.name);
    },
    namePurchases: async (goal, purchaseTxIds) => {
      if (!goal.cashOut) return;
      await repo.upsert('goal', spaceId, goal.id, { cashOut: { date: goal.cashOut.date, txIds: [...goal.cashOut.txIds], purchaseTxIds: [...purchaseTxIds] } });
      void logRowActivity(store, repo, spaceId, 'goal', goal.id, 'goalPurchase', goal.name);
    },
    undoCashOut: async (goal) => {
      await repo.upsert('goal', spaceId, goal.id, { archived: 0, cashOut: null });
      void logRowActivity(store, repo, spaceId, 'goal', goal.id, 'goalCashOutUndo', goal.name);
    },
  };
}
