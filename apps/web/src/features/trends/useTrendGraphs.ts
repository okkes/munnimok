import { useData } from '@/app/data';
import { logActivity } from '@/application/activity';
import type { RecurringKind, SpaceRow } from '@/db/types';
import type { LuxuryScope } from '@/domain/recurring';

export type TrendGraph = NonNullable<SpaceRow['trendGraphs']>[number];
export type CashflowGraph = NonNullable<SpaceRow['cashflowGraphs']>[number];
export type RecurringGraph = NonNullable<SpaceRow['recurringGraphs']>[number];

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

export interface CashflowGraphDraft {
  id?: string;
  name: string;
  accountIds: string[];
}

/** #690: null reads everything — both kinds, luxury or not, every category */
export interface RecurringGraphDraft {
  id?: string;
  name: string;
  kinds: RecurringKind[] | null;
  luxury: LuxuryScope | null;
  catIds: string[] | null;
}

export interface GraphOps<D> {
  save: (draft: D) => Promise<string>;
  remove: (id: string) => Promise<void>;
}

function withGraph<G extends { id: string }>(current: readonly G[], row: G): G[] {
  if (!current.some((graph) => graph.id === row.id)) return [...current, row];
  return current.map((graph) => (graph.id === row.id ? row : graph));
}

type GraphField = 'trendGraphs' | 'recurringGraphs' | 'cashflowGraphs';
type GraphOf<F extends GraphField> = NonNullable<SpaceRow[F]>[number];

// the custom graphs live on the space row as one list written whole through the Repo, so it syncs like homeBlocks;
// each write reads the row first: the render's copy dropped the first of two quick edits
function useGraphList<F extends GraphField, D extends { id?: string }>(field: F, build: (draft: D, id: string) => GraphOf<F>): GraphOps<D> {
  const { store, repo, spaceId } = useData();
  const current = async (): Promise<GraphOf<F>[]> => ((await store.get('space', spaceId))?.[field] ?? []) as GraphOf<F>[];
  const write = (next: GraphOf<F>[]) => repo.upsert('space', spaceId, spaceId, { [field]: next });
  return {
    save: async (draft) => {
      const id = draft.id ?? repo.newId();
      const row = build(draft, id);
      const list = await current();
      const exists = list.some((graph) => graph.id === id);
      await write(withGraph(list, row));
      void logActivity(store, repo, spaceId, exists ? 'trendGraphEdit' : 'trendGraphAdd', row.name);
      return id;
    },
    remove: async (id) => {
      const list = await current();
      const gone = list.find((graph) => graph.id === id);
      await write(list.filter((graph) => graph.id !== id));
      void logActivity(store, repo, spaceId, 'trendGraphRemove', gone?.name);
    },
  };
}

export function useTrendGraphOps(): GraphOps<TrendGraphDraft> {
  // every account is the absence of a list — accounts added later join by themselves
  return useGraphList('trendGraphs', (draft: TrendGraphDraft, id): TrendGraph => ({
    id,
    name: draft.name.trim(),
    catIds: [...draft.catIds],
    ...(draft.accountIds ? { accountIds: [...draft.accountIds] } : {}),
    ...(draft.skipGoalSpending ? { skipGoalSpending: true } : {}),
  }));
}

/** #531: the built-in card's accounts, a field of its own on the space row; logged as an edit of that card by its name */
export function useAllExpensesOps(): { setAccounts: (ids: readonly string[] | null, name: string) => Promise<void> } {
  const { store, repo, spaceId } = useData();
  return {
    setAccounts: async (ids, name) => {
      // every account is the absence of a list — accounts added later join by themselves
      await repo.upsert('space', spaceId, spaceId, { allExpensesAccountIds: ids ? [...ids] : null });
      void logActivity(store, repo, spaceId, 'trendGraphEdit', name);
    },
  };
}

export function useRecurringGraphOps(): GraphOps<RecurringGraphDraft> {
  // what reads everything is left out: a kind or a category that comes later joins by itself
  return useGraphList('recurringGraphs', (draft: RecurringGraphDraft, id): RecurringGraph => ({
    id,
    name: draft.name.trim(),
    ...(draft.kinds ? { kinds: [...draft.kinds] } : {}),
    ...(draft.luxury ? { luxury: draft.luxury } : {}),
    ...(draft.catIds ? { catIds: [...draft.catIds] } : {}),
  }));
}

export function useCashflowGraphOps(): GraphOps<CashflowGraphDraft> {
  return useGraphList('cashflowGraphs', (draft: CashflowGraphDraft, id): CashflowGraph => ({
    id,
    name: draft.name.trim(),
    accountIds: [...draft.accountIds],
  }));
}
