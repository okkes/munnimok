import type { GraphRow, RecurringKind, SpaceRow } from '@/db/types';
import type { LuxuryScope } from './recurring';
import { pickIn, tickedIn } from './tickSet';

// what a screen reads of the graphs in Trends; how their rows and sets are stored stays in here and in application/graphs

/** a graph over spending; no `accountIds` = every account, later ones too */
export interface TrendGraph {
  id: string;
  name: string;
  /** a main category covers its subs */
  catIds: string[];
  accountIds?: string[];
  /** #455: what goals bought stays out */
  skipGoalSpending?: boolean;
}

/** #531: a balance line over the accounts it names */
export interface CashflowGraph {
  id: string;
  name: string;
  accountIds: string[];
}

/** #690: the year chart over the recurring costs a graph leaves in; a part left out reads everything, later ones too
 *  ('' among `catIds` is a cost without a category) */
export interface RecurringGraph {
  id: string;
  name: string;
  kinds?: RecurringKind[];
  luxury?: LuxuryScope;
  catIds?: string[];
}

export const KINDS_SET = 'kinds';
export const CATS_SET = 'cats';
export const ACCOUNTS_SET = 'accounts';
/** #531: on the space row: the accounts the built-in "All expenses" card reads */
export const ALL_EXPENSES_SET = 'allExpenses';

const inOrder = (a: GraphRow, b: GraphRow): number => a.place - b.place || (a.id < b.id ? -1 : Number(a.id > b.id));

function ofChart(rows: readonly GraphRow[], chart: GraphRow['chart']): GraphRow[] {
  const graphs = rows.filter((row) => row.deleted === 0 && row.chart === chart);
  graphs.sort(inOrder);
  return graphs;
}

export const spendingGraphs = (rows: readonly GraphRow[]): TrendGraph[] =>
  ofChart(rows, 'spending').map((row) => {
    const accountIds = pickIn(row, ACCOUNTS_SET);
    return {
      id: row.id,
      name: row.name,
      catIds: tickedIn(row, CATS_SET),
      ...(accountIds ? { accountIds } : {}),
      ...(row.skipGoalSpending === 1 ? { skipGoalSpending: true } : {}),
    };
  });

export const cashflowGraphs = (rows: readonly GraphRow[]): CashflowGraph[] =>
  ofChart(rows, 'cashflow').map((row) => ({ id: row.id, name: row.name, accountIds: tickedIn(row, ACCOUNTS_SET) }));

export const recurringGraphs = (rows: readonly GraphRow[]): RecurringGraph[] =>
  ofChart(rows, 'recurring').map((row) => {
    const kinds = pickIn(row, KINDS_SET) as RecurringKind[] | null;
    const catIds = pickIn(row, CATS_SET);
    return {
      id: row.id,
      name: row.name,
      ...(kinds ? { kinds } : {}),
      ...(row.luxury ? { luxury: row.luxury } : {}),
      ...(catIds ? { catIds } : {}),
    };
  });

/** null = every account, later ones too */
export const allExpensesAccounts = (space: SpaceRow | undefined): string[] | null => (space ? pickIn(space, ALL_EXPENSES_SET) : null);
