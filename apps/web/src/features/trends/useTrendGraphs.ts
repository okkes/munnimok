import { useData } from '@/app/data';
import { logActivity } from '@/application/activity';
import { saveAllExpensesAccounts, saveGraph } from '@/application/graphs';
import type { GraphParts } from '@/application/graphs';
import type { GraphRow, RecurringKind } from '@/db/types';
import { useQuery } from '@/db/useQuery';
import { ACCOUNTS_SET, CATS_SET, KINDS_SET } from '@/domain/graphs';
import type { LuxuryScope } from '@/domain/recurring';

export interface TrendGraphDraft {
  /** absent = a new graph */
  id?: string;
  name: string;
  catIds: string[];
  /** #531: the accounts it reads; null = every account */
  accountIds: string[] | null;
  /** #455: what cashed-out goals bought stays out */
  skipGoalSpending?: boolean;
}

/** #690: null reads everything — both kinds, luxury or not, every category */
export interface RecurringGraphDraft {
  id?: string;
  name: string;
  kinds: RecurringKind[] | null;
  luxury: LuxuryScope | null;
  catIds: string[] | null;
}

/** what a sheet hands over: only the difference between `base` and `draft` is written */
export interface GraphEdit<D> {
  draft: D;
  /** the graph as it was stored under the person's changes; null = a new one */
  base: D | null;
  /** the members they could tick, where a set can stand for everything */
  offered: { accounts?: readonly string[]; cats?: readonly string[]; kinds?: readonly string[] };
  /** the subs a ticked main category stands for */
  partsOf?: (catId: string) => readonly string[];
}

export interface GraphOps<D> {
  save: (edit: GraphEdit<D>) => Promise<string>;
  remove: (id: string) => Promise<void>;
}

const NO_ROWS: GraphRow[] = [];

/** every graph of the space, for each tab to take its own */
export function useGraphRows(): GraphRow[] {
  const { store, spaceId } = useData();
  return useQuery(store, async () => store.bySpace('graph', spaceId), [spaceId], NO_ROWS);
}

const spendingParts = (draft: TrendGraphDraft): GraphParts => ({
  fields: { name: draft.name.trim(), skipGoalSpending: draft.skipGoalSpending ? 1 : 0 },
  picks: { [CATS_SET]: draft.catIds, [ACCOUNTS_SET]: draft.accountIds },
});

const cashflowParts = (draft: TrendGraphDraft): GraphParts => ({
  fields: { name: draft.name.trim() },
  picks: { [ACCOUNTS_SET]: draft.accountIds ?? [] },
});

const recurringParts = (draft: RecurringGraphDraft): GraphParts => ({
  fields: { name: draft.name.trim(), luxury: draft.luxury },
  picks: { [KINDS_SET]: draft.kinds, [CATS_SET]: draft.catIds },
});

function useGraphOps<D extends { id?: string; name: string }>(chart: GraphRow['chart'], partsOfDraft: (draft: D) => GraphParts): GraphOps<D> {
  const { store, repo, spaceId } = useData();
  return {
    save: async ({ draft, base, offered, partsOf }) => {
      const parts = partsOfDraft(draft);
      const { id, added } = await saveGraph(repo, spaceId, { id: draft.id, chart, draft: parts, base: base && partsOfDraft(base), offered: { ...offered }, partsOf });
      void logActivity(store, repo, spaceId, added ? 'trendGraphAdd' : 'trendGraphEdit', parts.fields.name);
      return id;
    },
    remove: async (id) => {
      const gone = await store.get('graph', id);
      await repo.remove('graph', spaceId, id);
      void logActivity(store, repo, spaceId, 'trendGraphRemove', gone?.name);
    },
  };
}

export const useTrendGraphOps = (): GraphOps<TrendGraphDraft> => useGraphOps('spending', spendingParts);
export const useCashflowGraphOps = (): GraphOps<TrendGraphDraft> => useGraphOps('cashflow', cashflowParts);
export const useRecurringGraphOps = (): GraphOps<RecurringGraphDraft> => useGraphOps('recurring', recurringParts);

/** #531: the built-in card's accounts, a set of its own on the space row; logged as an edit of that card by its name */
export function useAllExpensesOps(): { setAccounts: (edit: GraphEdit<TrendGraphDraft>, name: string) => Promise<void> } {
  const { store, repo, spaceId } = useData();
  return {
    setAccounts: async ({ draft, base, offered }, name) => {
      await saveAllExpensesAccounts(repo, spaceId, { base: base?.accountIds ?? null, draft: draft.accountIds, offered: offered.accounts ?? [] });
      void logActivity(store, repo, spaceId, 'trendGraphEdit', name);
    },
  };
}
