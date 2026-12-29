import type { StorageBackend } from '@/db/backend';
import { rowProblems } from '@/db/invariants';
import { Repo } from '@/db/repo';
import { foldWrites, settleWrites } from '@/domain/graphFold';
import type { FoldWrite } from '@/domain/graphFold';
import { HlcClock } from '@/sync/hlc';

/** a space this identity only reads moves on this device alone: the members who may write it, and the server, send the
 *  same changes. Every stamp is given, so that Repo's clock is never asked */
const writerFor = (store: StorageBackend, repo: Repo, spaceId: string): Repo =>
  repo.canWrite(spaceId) ? repo : new Repo(store, new HlcClock('fold'), { trackOutbox: false });

/**
 * Moves Trends' graphs off the space rows. Every start, before the first screen, on any copy: a list an older build
 * queued leaves with the rows it stands for. `confirmed`: the copy holds what the server holds, and what an older list
 * brought back is settled too.
 */
export async function foldGraphRows(store: StorageBackend, repo: Repo, { confirmed }: { confirmed: boolean }): Promise<number> {
  let changed = 0;
  const write = async (spaceId: string, writes: readonly FoldWrite[]) => {
    changed += await writerFor(store, repo, spaceId).upsertStamped(spaceId, writes);
  };
  for (const space of await store.allRows('space')) {
    // a row the store would refuse as written is left for the server's change to reach it
    if (space.deleted !== 0 || rowProblems('space', { ...space }).length > 0) continue;
    await write(space.id, foldWrites(space));
    if (!confirmed) continue;
    const now = await store.get('space', space.id);
    if (now) await write(space.id, settleWrites(now, await store.bySpace('graph', space.id)));
  }
  return changed;
}
