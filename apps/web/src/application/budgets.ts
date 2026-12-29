import { useMemo } from 'react';
import { useRateBook } from './fxBook';
import { useData } from '@/app/data';
import { logActivity, logRowActivity } from './activity';
import { useQuery } from '@/db/useQuery';
import { useSpaceTransactions } from './transactions';
import { localToday } from './recurring';
import { budgetOptsFor, budgetStatus, sortByUrgency } from '@/domain/budgets';
import type { BudgetStatus } from '@/domain/budgets';
import { useCategories } from '@/features/categories/useCategories';
import type { BudgetRow } from '@/db/types';

export function useBudgets(): BudgetRow[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const rows = (await store.bySpace('budget', spaceId)).filter((b) => b.deleted === 0);
      rows.sort((a, b) => a.name.localeCompare(b.name));
      return rows;
    },
    [spaceId],
    undefined,
    `budgets:${spaceId}`, // #361: remount cache
  );
}

export function useBudgetStatuses(): BudgetStatus[] | undefined {
  const { store, spaceId } = useData();
  const budgets = useBudgets();
  const txs = useSpaceTransactions();
  const cats = useCategories();
  // the space's first weekday and period shape steer the cycles (#369, #370)
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId], undefined, `space:${spaceId}`);
  const book = useRateBook();
  return useMemo(() => {
    if (!budgets || !txs) return undefined;
    const today = localToday();
    const opts = budgetOptsFor(space);
    const lens = { currency: space?.currency ?? 'EUR', book };
    return sortByUrgency(budgets.filter((b) => b.active === 1).map((b) => budgetStatus(b, txs, cats, today, lens, opts)));
  }, [budgets, txs, cats, space, book]);
}

export interface BudgetOps {
  save: (id: string | null, fields: Partial<BudgetRow>) => Promise<string>;
  remove: (id: string) => Promise<void>;
}

export function useBudgetOps(): BudgetOps {
  const { store, repo, spaceId } = useData();
  return {
    save: async (id, fields) => {
      const rowId = id ?? repo.newId();
      await repo.upsert('budget', spaceId, rowId, fields);
      if (id) void logRowActivity(store, repo, spaceId, 'budget', rowId, 'budgetEdit', fields.name);
      else void logActivity(store, repo, spaceId, 'budgetAdd', fields.name);
      return rowId;
    },
    remove: async (id) => {
      await repo.remove('budget', spaceId, id);
      // a removed row keeps its name; the history never says "removed" of one that stayed
      await logRowActivity(store, repo, spaceId, 'budget', id, 'budgetRemove');
    },
  };
}
