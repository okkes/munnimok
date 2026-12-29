import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { EntityName, GraphRow } from '@/db/types';
import { ALL_EXPENSES_SET } from '@/domain/graphs';
import { movedTicks, newTicks, tickWrites } from '@/domain/tickSet';
import type { PickChange, TickWrites } from '@/domain/tickSet';

// the only writer of Trends' graphs: a graph is a row, each of its ticks a field (domain/tickSet)

export interface GraphParts {
  fields: Pick<GraphRow, 'name' | 'skipGoalSpending' | 'luxury'>;
  /** per set the ticked members; null = everything */
  picks: Readonly<Record<string, readonly string[] | null>>;
}

export interface GraphSave {
  /** absent = a new graph */
  id?: string;
  chart: GraphRow['chart'];
  draft: GraphParts;
  /** the graph as it stood under the person's changes; null = a new one */
  base: GraphParts | null;
  /** per set the members the person could tick */
  offered: Readonly<Record<string, readonly string[]>>;
  /** the subs a ticked main category stands for */
  partsOf?: NonNullable<PickChange['partsOf']>;
}

/** fields one change carries at most: well under what the server takes */
const FIELDS_PER_WRITE = 150;

export function fieldPieces<T>(entries: readonly (readonly [string, T])[]): Record<string, T>[] {
  const out: Record<string, T>[] = [];
  for (let at = 0; at < entries.length; at += FIELDS_PER_WRITE) out.push(Object.fromEntries(entries.slice(at, at + FIELDS_PER_WRITE)));
  return out;
}

async function writeTicks(repo: Repo, entity: EntityName, spaceId: string, entityId: string, { now, held }: TickWrites): Promise<void> {
  const behind = [...held].flatMap(([hlc, fields]) => fieldPieces(Object.entries(fields)).map((part) => ({ entity, entityId, fields: part, hlc })));
  await repo.upsertStamped(spaceId, behind);
  for (const fields of fieldPieces(Object.entries(now))) await repo.upsert(entity, spaceId, entityId, fields as never);
}

async function nextPlace(store: StorageBackend, spaceId: string): Promise<number> {
  const rows = await store.bySpace('graph', spaceId);
  return rows.reduce((next, row) => (row.deleted === 0 ? Math.max(next, row.place + 1) : next), 0);
}

async function newGraph(store: StorageBackend, spaceId: string, { chart, draft }: GraphSave): Promise<TickWrites> {
  const ticks = Object.entries(draft.picks).map(([set, picked]) => newTicks(set, picked));
  return { now: Object.assign({ chart, place: await nextPlace(store, spaceId), ...draft.fields }, ...ticks), held: new Map() };
}

function changesOf(row: GraphRow, base: GraphParts, { draft, offered, partsOf }: GraphSave): TickWrites {
  const was = base.fields as Record<string, unknown>;
  const all: TickWrites = { now: Object.fromEntries(Object.entries(draft.fields).filter(([field, value]) => value !== was[field])), held: new Map() };
  for (const [set, picked] of Object.entries(draft.picks)) {
    const { now, held } = tickWrites(row, set, { base: base.picks[set], draft: picked, offered: offered[set] ?? [], partsOf });
    Object.assign(all.now, now);
    for (const [stamp, fields] of held) all.held.set(stamp, { ...all.held.get(stamp), ...fields });
  }
  return all;
}

/** writes a new graph whole, and of a stored one only what the person changed */
export function saveGraph(repo: Repo, spaceId: string, save: GraphSave): Promise<{ id: string; added: boolean }> {
  return repo.atomic(async (tx) => {
    const id = save.id ?? repo.newId();
    const row = await tx.store.get('graph', id);
    const writes = row && save.base ? changesOf(row, save.base, save) : await newGraph(tx.store, spaceId, save);
    await writeTicks(tx, 'graph', spaceId, id, writes);
    return { id, added: !row };
  });
}

/** #531: the accounts the built-in "All expenses" card reads */
export function saveAllExpensesAccounts(repo: Repo, spaceId: string, change: PickChange): Promise<void> {
  return repo.atomic(async (tx) => {
    const space = await tx.store.get('space', spaceId);
    if (space) await writeTicks(tx, 'space', spaceId, spaceId, tickWrites(space, ALL_EXPENSES_SET, change));
  });
}

/** an account or a category that became another one: every graph that ticks it ticks the other */
export async function moveGraphTicks(store: StorageBackend, repo: Repo, spaceId: string, set: string, moves: ReadonlyMap<string, string>): Promise<number> {
  let touched = 0;
  for (const graph of await store.bySpace('graph', spaceId)) {
    const fields = graph.deleted === 0 ? movedTicks(graph, set, moves) : {};
    if (Object.keys(fields).length === 0) continue;
    await repo.upsert('graph', spaceId, graph.id, fields);
    touched += 1;
  }
  return touched;
}
