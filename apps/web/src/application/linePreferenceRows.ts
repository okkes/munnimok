import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { CatMoves } from '@/domain/categoryMoves';
import { correctionRowId, linePreferences } from '@/domain/linePreferences';
import type { LineCorrection, LinePreferences } from '@/domain/linePreferences';

// kept without anything of the page: the service worker's fill pass files by these too

export async function linePreferencesOf(store: Pick<StorageBackend, 'bySpace'>, spaceId: string): Promise<LinePreferences> {
  return linePreferences(await store.bySpace('linePreference', spaceId));
}

/** what a person corrected, kept for the space: synced to its members, seen by no other space. Joins the caller's set */
export async function rememberCorrections(repo: Repo, spaceId: string, corrections: readonly LineCorrection[]): Promise<void> {
  for (const correction of corrections) await repo.upsert('linePreference', spaceId, correctionRowId(spaceId, correction), { ...correction });
}

/** a merged category's preferences follow it, as everything filed under it does */
export async function moveLinePreferences(store: StorageBackend, repo: Repo, spaceId: string, moves: CatMoves): Promise<number> {
  let touched = 0;
  for (const row of await store.bySpace('linePreference', spaceId)) {
    const to = row.deleted === 0 ? moves.get(row.catId) : undefined;
    if (!to) continue;
    await repo.upsert('linePreference', spaceId, row.id, { catId: to });
    touched += 1;
  }
  return touched;
}
