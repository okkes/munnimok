import type { StorageBackend } from '@/db/backend';
import { rowProblems } from '@/db/invariants';
import { Repo } from '@/db/repo';
import type { EntityName, EntityRowMap } from '@/db/types';
import type { FoldWrite } from '@/domain/rowFold';
import { HlcClock } from '@/sync/hlc';

/** a space this identity only reads moves on this device alone: the members who may write it, and the server, send the
 *  same changes. Every stamp is given, so that Repo's clock is never asked */
const writerFor = (store: StorageBackend, repo: Repo, spaceId: string): Repo =>
  repo.canWrite(spaceId) ? repo : new Repo(store, new HlcClock('fold'), { trackOutbox: false });

export interface RowsFold<Row> {
  /** what a row in the old shape writes */
  fold: (row: Row) => FoldWrite[];
  /** what an older list brought back goes again */
  settle: (row: Row) => FoldWrite[] | Promise<FoldWrite[]>;
  /** the copy holds what the server holds: only then it settles */
  confirmed: boolean;
}

/** every row of a kind on this device through one fold; the number of changes that did something */
export async function foldRows<E extends EntityName>(store: StorageBackend, repo: Repo, entity: E, { fold, settle, confirmed }: RowsFold<EntityRowMap[E]>): Promise<number> {
  let changed = 0;
  const write = async (row: EntityRowMap[E], writes: readonly FoldWrite[]) => {
    // a row the store would refuse as written is left for the server's change to reach it
    if (writes.length === 0 || rowProblems(entity, { ...row }).length > 0) return;
    const spaceId = 'spaceId' in row ? row.spaceId : row.id;
    changed += await writerFor(store, repo, spaceId).upsertStamped(spaceId, writes);
  };
  for (const row of await store.allRows(entity)) {
    await write(row, fold(row));
    if (!confirmed) continue;
    const now = await store.get(entity, row.id);
    if (now) await write(now, await settle(now));
  }
  return changed;
}

/** the space rows themselves; a space that is gone stays as it is */
export const foldSpaces = (store: StorageBackend, repo: Repo, { fold, settle, confirmed }: RowsFold<EntityRowMap['space']>): Promise<number> =>
  foldRows(store, repo, 'space', {
    fold: (space) => (space.deleted === 0 ? fold(space) : []),
    settle: (space) => (space.deleted === 0 ? settle(space) : []),
    confirmed,
  });
