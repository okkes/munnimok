import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { saveAllExpensesAccounts, saveGraph } from '@/application/graphs';
import type { GraphParts } from '@/application/graphs';
import { allExpensesAccounts, cashflowGraphs, recurringGraphs, spendingGraphs } from '@/domain/graphs';
import type { CashflowGraph, RecurringGraph, TrendGraph } from '@/domain/graphs';

export interface SpaceGraphs {
  spending: TrendGraph[];
  cashflow: CashflowGraph[];
  recurring: RecurringGraph[];
  allExpenses: string[] | null;
}

/** what Trends reads of a space's graphs */
export async function graphsOf(store: StorageBackend, spaceId: string): Promise<SpaceGraphs> {
  const rows = await store.bySpace('graph', spaceId);
  return { spending: spendingGraphs(rows), cashflow: cashflowGraphs(rows), recurring: recurringGraphs(rows), allExpenses: allExpensesAccounts(await store.get('space', spaceId)) };
}

const PARTS = {
  spending: (g: TrendGraph): GraphParts => ({ fields: { name: g.name, skipGoalSpending: g.skipGoalSpending ? 1 : 0 }, picks: { cats: g.catIds, accounts: g.accountIds ?? null } }),
  cashflow: (g: CashflowGraph): GraphParts => ({ fields: { name: g.name }, picks: { accounts: g.accountIds } }),
  recurring: (g: RecurringGraph): GraphParts => ({ fields: { name: g.name, luxury: g.luxury ?? null }, picks: { kinds: g.kinds ?? null, cats: g.catIds ?? null } }),
};

/** a person makes the space's graphs look like these: only what differs from the stored ones is written */
export async function putGraphs(repo: Repo, spaceId: string, wanted: Partial<SpaceGraphs>, offered: Record<string, readonly string[]> = {}): Promise<void> {
  const stored = await graphsOf(repo.store, spaceId);
  for (const chart of ['spending', 'cashflow', 'recurring'] as const) {
    const parts = PARTS[chart] as (graph: SpaceGraphs[typeof chart][number]) => GraphParts;
    for (const graph of wanted[chart] ?? []) {
      const base = stored[chart].find((held) => held.id === graph.id);
      await saveGraph(repo, spaceId, { id: graph.id, chart, draft: parts(graph), base: base ? parts(base) : null, offered });
    }
  }
  if (wanted.allExpenses !== undefined) {
    await saveAllExpensesAccounts(repo, spaceId, { base: stored.allExpenses, draft: wanted.allExpenses, offered: offered.accounts ?? [] });
  }
}
