import type { StorageBackend } from '@/db/backend';
import { rowProblems } from '@/db/invariants';
import { Repo } from '@/db/repo';
import type { SpaceRow } from '@/db/types';
import type { FoldWrite } from '@/domain/rowFold';
import { HlcClock } from '@/sync/hlc';

/** a space this identity only reads moves on this device alone: the members who may write it, and the server, send the
 *  same changes. Every stamp is given, so that Repo's clock is never asked */
const writerFor = (store: StorageBackend, repo: Repo, spaceId: string): Repo =>
  repo.canWrite(spaceId) ? repo : new Repo(store, new HlcClock('fold'), { trackOutbox: false });

export interface SpaceFold {
  /** what a space row in the old shape writes */
  fold: (space: SpaceRow) => FoldWrite[];
  /** what an older list brought back goes again */
  settle: (space: SpaceRow) => FoldWrite[] | Promise<FoldWrite[]>;
  /** the copy holds what the server holds: only then it settles */
  confirmed: boolean;
}

/** every space row of this device through one fold; the number of changes that did something */
export async function foldSpaces(store: StorageBackend, repo: Repo, { fold, settle, confirmed }: SpaceFold): Promise<number> {
  let changed = 0;
  const write = async (spaceId: string, writes: readonly FoldWrite[]) => {
    changed += await writerFor(store, repo, spaceId).upsertStamped(spaceId, writes);
  };
  for (const space of await store.allRows('space')) {
    // a row the store would refuse as written is left for the server's change to reach it
    if (space.deleted !== 0 || rowProblems('space', { ...space }).length > 0) continue;
    await write(space.id, fold(space));
    if (!confirmed) continue;
    const now = await store.get('space', space.id);
    if (now) await write(space.id, await settle(now));
  }
  return changed;
}
