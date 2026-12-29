import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { CategoryRow, ReceiptRow, SpaceRow } from '@/db/types';
import { MAINS_OFF_SET } from '@/domain/catalog';
import {
  GROCERY_MAIN_ID,
  GROCERY_MAIN_NAMES,
  GROCERY_OTHER_ID,
  GROCERY_SUB_BY_NAME,
  MERGED_BUILTINS,
  movedIds,
  movedLineCats,
  movedPicks,
  movedStory,
  normCatName,
} from '@/domain/categoryMoves';
import type { CatMoves } from '@/domain/categoryMoves';
import { importOpId } from '@/domain/feedIds';
import { CATS_SET } from '@/domain/graphs';
import { movedTicks } from '@/domain/tickSet';
import { moveGraphTicks } from './graphs';
import { moveLinePreferences } from './linePreferenceRows';
import { myReceiptFeeds } from './storeFeed';

/** the spaces this identity may write, and the feeds its own receipts live in (#648; a feed has no space row) */
async function writableSpaceIds(store: StorageBackend, repo: Repo): Promise<string[]> {
  const ids = new Set((await store.allRows('space')).filter((s) => s.deleted === 0).map((s) => s.id));
  for (const feed of await myReceiptFeeds(store)) ids.add(feed);
  return [...ids].filter((id) => repo.canWrite(id));
}

async function moveTransactions(store: StorageBackend, repo: Repo, spaceId: string, moves: CatMoves): Promise<number> {
  let touched = 0;
  for (const tx of await store.bySpace('transaction', spaceId)) {
    const story = tx.deleted === 0 ? movedStory(tx, moves) : null;
    if (!story) continue;
    await repo.upsert('transaction', spaceId, tx.id, story);
    touched += 1;
  }
  for (const meta of await store.bySpace('txMeta', spaceId)) {
    const story = meta.deleted === 0 ? movedStory(meta, moves) : null;
    if (!story) continue;
    await repo.upsert('txMeta', spaceId, meta.id, story);
    touched += 1;
  }
  return touched;
}

async function moveRecurrings(store: StorageBackend, repo: Repo, spaceId: string, moves: CatMoves): Promise<number> {
  let touched = 0;
  for (const rec of await store.bySpace('recurring', spaceId)) {
    if (rec.deleted !== 0 || !rec.catId || !moves.has(rec.catId)) continue;
    await repo.upsert('recurring', spaceId, rec.id, { catId: moves.get(rec.catId) });
    touched += 1;
  }
  return touched;
}

async function moveBudgets(store: StorageBackend, repo: Repo, spaceId: string, moves: CatMoves): Promise<number> {
  let touched = 0;
  for (const budget of await store.bySpace('budget', spaceId)) {
    const catIds = budget.deleted === 0 ? movedIds(budget.catIds, moves) : null;
    if (!catIds) continue;
    await repo.upsert('budget', spaceId, budget.id, { catIds });
    touched += 1;
  }
  return touched;
}

async function moveSubjects(store: StorageBackend, repo: Repo, spaceId: string, moves: CatMoves): Promise<number> {
  let touched = 0;
  for (const subject of await store.bySpace('planSubject', spaceId)) {
    if (subject.deleted !== 0) continue;
    const catIds = movedIds(subject.catIds, moves);
    const excludeCatIds = movedIds(subject.excludeCatIds, moves);
    if (!catIds && !excludeCatIds) continue;
    await repo.upsert('planSubject', spaceId, subject.id, { ...(catIds ? { catIds } : {}), ...(excludeCatIds ? { excludeCatIds } : {}) });
    touched += 1;
  }
  return touched;
}

async function moveReceipts(store: StorageBackend, repo: Repo, spaceId: string, moves: CatMoves): Promise<number> {
  let touched = 0;
  for (const link of await store.bySpace('receiptLink', spaceId)) {
    if (link.deleted !== 0) continue;
    const picks = movedPicks(link.picks, moves);
    if (!picks) continue;
    await repo.upsert('receiptLink', spaceId, link.id, { picks });
    touched += 1;
  }
  for (const receipt of (await store.bySpace('receipt', spaceId)).filter((row) => row.deleted === 0)) {
    const write = lineCatsMove(receipt, moves);
    if (write) touched += await repo.upsertStamped(spaceId, [write]);
  }
  return touched;
}

// the server's CategoryMoves writes this very op (its id, right behind the answers it replaces): whoever comes second
// changes nothing, and an answer the reader gives later wins over both
function lineCatsMove(receipt: ReceiptRow, moves: CatMoves): Parameters<Repo['upsertStamped']>[1][number] | null {
  const stamp = receipt.fieldVersions.lineCats;
  const lineCats = movedLineCats(receipt.lineCats, moves);
  if (!stamp || !lineCats) return null;
  return {
    entity: 'receipt',
    entityId: receipt.id,
    fields: { lineCats },
    hlc: `${stamp}~`,
    opId: importOpId(`repair:category-moves:${receipt.spaceId}:receipt:${receipt.id}:lineCats`),
  };
}

async function moveSpaceRow(store: StorageBackend, repo: Repo, spaceId: string, moves: CatMoves): Promise<number> {
  const space = await store.get('space', spaceId);
  if (space?.deleted !== 0) return 0;
  const ticks = movedTicks(space, MAINS_OFF_SET, moves);
  if (Object.keys(ticks).length === 0) return 0;
  await repo.upsert('space', spaceId, spaceId, ticks as Partial<SpaceRow>);
  return 1;
}

/** every stored mention of a moved category in one space follows it; amounts and everything else stay as they are */
export async function moveCategoriesInSpace(store: StorageBackend, repo: Repo, spaceId: string, moves: CatMoves): Promise<number> {
  if (moves.size === 0 || !repo.canWrite(spaceId)) return 0;
  return (
    (await moveTransactions(store, repo, spaceId, moves)) +
    (await moveRecurrings(store, repo, spaceId, moves)) +
    (await moveBudgets(store, repo, spaceId, moves)) +
    (await moveSubjects(store, repo, spaceId, moves)) +
    (await moveReceipts(store, repo, spaceId, moves)) +
    (await moveLinePreferences(store, repo, spaceId, moves)) +
    (await moveSpaceRow(store, repo, spaceId, moves)) +
    (await moveGraphTicks(store, repo, spaceId, CATS_SET, moves))
  );
}

async function moveEverywhere(store: StorageBackend, repo: Repo, moves: CatMoves): Promise<number> {
  let touched = 0;
  for (const spaceId of await writableSpaceIds(store, repo)) touched += await moveCategoriesInSpace(store, repo, spaceId, moves);
  return touched;
}

/** where a person's own Groceries tree goes: the main and every sub the catalog names; the rest stays theirs */
export function groceryFold(main: CategoryRow, subs: readonly CategoryRow[]): { moves: Map<string, string>; kept: CategoryRow[] } {
  const moves = new Map<string, string>([[main.id, GROCERY_MAIN_ID]]);
  const kept: CategoryRow[] = [];
  for (const sub of subs) {
    const target = sub.isOther === 1 ? GROCERY_OTHER_ID : GROCERY_SUB_BY_NAME.get(normCatName(sub.name));
    if (target) moves.set(sub.id, target);
    else kept.push(sub);
  }
  return { moves, kept };
}

// #653: a main a person made for groceries before the catalog had one becomes the catalog's — told by its name; what was
// filed under it and under the subs the catalog names follows, a sub it has no name for stays the person's own under the
// catalog's main. The custom rows go last, so a pass cut short finds the main again and goes on
export async function foldOwnGroceries(store: StorageBackend, repo: Repo): Promise<number> {
  const rows = (await store.allRows('category')).filter((c) => c.deleted === 0);
  const mains = rows.filter(
    (c) => c.isParent === 1 && c.txType === 'expense' && GROCERY_MAIN_NAMES.has(normCatName(c.name)) && repo.canWrite(c.spaceId),
  );
  let touched = 0;
  for (const main of mains) {
    const subs = rows.filter((c) => c.parentId === main.id);
    const { moves, kept } = groceryFold(main, subs);
    for (const sub of kept) await repo.upsert('category', sub.spaceId, sub.id, { parentId: GROCERY_MAIN_ID });
    touched += await moveEverywhere(store, repo, moves);
    for (const sub of subs) if (moves.has(sub.id)) await repo.remove('category', sub.spaceId, sub.id);
    await repo.remove('category', main.spaceId, main.id);
    touched += 1;
  }
  return touched;
}

// every start, once the device holds what the server holds (a copy that is behind would move rows another device
// already moved or refiled): the merged built-ins a device still names, then the person's own Groceries tree.
// The server moves the merged built-ins once for everybody; this is for what a device wrote before it updated
export async function applyCategoryMoves(store: StorageBackend, repo: Repo): Promise<number> {
  return (await moveEverywhere(store, repo, MERGED_BUILTINS)) + (await foldOwnGroceries(store, repo));
}
