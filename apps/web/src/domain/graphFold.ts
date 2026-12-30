import type { GraphRow, SpaceRow } from '@/db/types';
import { importOpId } from './feedIds';
import { ACCOUNTS_SET, ALL_EXPENSES_SET, CATS_SET, KINDS_SET } from './graphs';
import { behind, hasMoved, isFolded, leftTicks, listStamp, texts } from './rowFold';
import type { FoldWrite } from './rowFold';
import { newTicks } from './tickSet';

// Builds before kept Trends' graphs as whole lists on the space row. Each graph becomes a row, each of its ticks a field.
// The server's GraphRowsFold writes the very same changes, with the same ids and stamps (right behind the list they
// replace), so whichever comes second changes nothing and a later write wins over both

export const OLD_LISTS = { spending: 'trendGraphs', cashflow: 'cashflowGraphs', recurring: 'recurringGraphs' } as const;
const OLD_ALL_EXPENSES = 'allExpensesAccountIds';
/** a graph's fields in one change; the server cuts them at the same place */
const PIECE = 150;

type Chart = GraphRow['chart'];
type Old = Record<string, unknown>;

const PARTS: Readonly<Record<Chart, (old: Old) => Record<string, unknown>>> = {
  spending: (old) => ({
    skipGoalSpending: old.skipGoalSpending === true ? 1 : 0,
    ...newTicks(CATS_SET, texts(old.catIds) ?? []),
    ...newTicks(ACCOUNTS_SET, texts(old.accountIds)),
  }),
  cashflow: (old) => newTicks(ACCOUNTS_SET, texts(old.accountIds) ?? []),
  recurring: (old) => ({
    luxury: old.luxury === 'only' || old.luxury === 'without' ? old.luxury : null,
    ...newTicks(KINDS_SET, texts(old.kinds)),
    ...newTicks(CATS_SET, texts(old.catIds)),
  }),
};

function graphWrites(space: SpaceRow, chart: Chart, graph: Old & { id: string }, place: number, hlc: string): FoldWrite[] {
  const fields = Object.entries({ chart, name: typeof graph.name === 'string' ? graph.name : '', place, ...PARTS[chart](graph) });
  const writes: FoldWrite[] = [];
  for (let at = 0; at < fields.length; at += PIECE) {
    const opId = importOpId(`fold:graph-rows:${space.id}:${chart}:${graph.id}:${writes.length}:${hlc}`);
    writes.push({ entity: 'graph', entityId: graph.id, fields: Object.fromEntries(fields.slice(at, at + PIECE)), hlc, opId });
  }
  return writes;
}

const spaceWrite = (space: SpaceRow, field: string, fields: Record<string, unknown>, hlc: string): FoldWrite => ({
  entity: 'space',
  entityId: space.id,
  fields: { [field]: null, ...fields },
  hlc,
  opId: importOpId(`fold:graph-rows:${space.id}:${field}:${hlc}`),
});

function listWrites(space: SpaceRow, chart: Chart): FoldWrite[] {
  const field = OLD_LISTS[chart];
  const list = (space as unknown as Old)[field];
  const stamp = space.fieldVersions[field];
  if (!stamp || !Array.isArray(list)) return [];
  const hlc = behind(stamp);
  const seen = new Set<string>();
  const graphs = (list as (Old | null)[]).flatMap((graph, place) => {
    const id = graph?.id;
    if (!graph || typeof id !== 'string' || id === '' || seen.has(id)) return [];
    seen.add(id);
    return graphWrites(space, chart, { ...graph, id }, place, hlc);
  });
  return [...graphs, spaceWrite(space, field, {}, hlc)];
}

/** null was a choice there ("every account"), so its own stamp says whether it moved, not its value */
function allExpensesWrites(space: SpaceRow): FoldWrite[] {
  const stamp = space.fieldVersions[OLD_ALL_EXPENSES];
  if (!stamp || hasMoved(space, OLD_ALL_EXPENSES, ALL_EXPENSES_SET)) return [];
  const picked = texts((space as unknown as Old)[OLD_ALL_EXPENSES]);
  return [spaceWrite(space, OLD_ALL_EXPENSES, newTicks(ALL_EXPENSES_SET, picked), behind(stamp))];
}

/** what a space row in the old shape writes; nothing for one in the new shape */
export const foldWrites = (space: SpaceRow): FoldWrite[] => [
  ...listWrites(space, 'spending'),
  ...listWrites(space, 'cashflow'),
  ...listWrites(space, 'recurring'),
  ...allExpensesWrites(space),
];

/**
 * A device that was behind made its rows from an older list: a graph or a tick the newest one no longer had came back
 * with it. The space row names the newest list, so what an older one alone left goes again; what a person ticked in the
 * new shape stands. Only for a copy that holds everything the server does.
 */
export function settleWrites(space: SpaceRow, graphs: readonly GraphRow[]): FoldWrite[] {
  const writes: FoldWrite[] = [];
  const settle = (entity: 'space' | 'graph', row: SpaceRow | GraphRow, sets: readonly string[], newest: string) => {
    const fields = leftTicks(row, sets, newest);
    if (Object.keys(fields).length > 0) writes.push({ entity, entityId: row.id, fields, hlc: listStamp(newest) });
  };
  for (const graph of graphs) {
    const newest = space.fieldVersions[OLD_LISTS[graph.chart]];
    const made = graph.fieldVersions.chart;
    if (graph.deleted !== 0 || !isFolded(newest) || !isFolded(made)) continue;
    if (made < newest) writes.push({ entity: 'graph', entityId: graph.id, fields: {}, hlc: listStamp(newest), deleted: true });
    else settle('graph', graph, [ACCOUNTS_SET, CATS_SET, KINDS_SET], newest);
  }
  const newest = space.fieldVersions[OLD_ALL_EXPENSES];
  if (isFolded(newest)) settle('space', space, [ALL_EXPENSES_SET], newest);
  return writes;
}
