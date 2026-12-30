import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { EntityName } from '@/db/types';
import { memberListWrites, settleMemberLists } from '@/domain/memberListsFold';
import { foldRows, foldSpaces } from './rowFold';

/** few rows each: read at every start */
const FEW: readonly EntityName[] = ['plan', 'eventSplit', 'goal'];

/** a store can hold tens of thousands of these. None in the old shape comes in once they moved: the server takes no
 *  change from a build that writes it, and its own rows come moved, or followed by the change that moves them */
const MANY: readonly EntityName[] = ['transaction', 'receiptLink'];
/** kept in the store itself, so a backup file an older build wrote opens without it, and its rows move like any other */
export const MOVED_KEY = 'memberListsMoved';

/** what of MANY still has to be read on this start; settled once, on the first copy the server confirmed */
async function manyToRead(store: StorageBackend, confirmed: boolean): Promise<readonly EntityName[]> {
  const moved = (await store.metaGet(MOVED_KEY))?.value;
  return moved === 'settled' || (moved === 'held' && !confirmed) ? [] : MANY;
}

/** Moves the lists of independent answers a row kept whole to a field per member, before the first screen and on any
 *  copy. `confirmed`: the copy holds what the server holds, and what an older list brought back is settled too */
export async function foldMemberLists(store: StorageBackend, repo: Repo, { confirmed }: { confirmed: boolean }): Promise<number> {
  let changed = await foldSpaces(store, repo, { fold: (space) => memberListWrites('space', space), settle: (space) => settleMemberLists('space', space), confirmed });
  const many = await manyToRead(store, confirmed);
  for (const entity of [...FEW, ...many]) {
    changed += await foldRows(store, repo, entity, { fold: (row) => memberListWrites(entity, row), settle: (row) => settleMemberLists(entity, row), confirmed });
  }
  if (many.length > 0) await store.metaPut(MOVED_KEY, confirmed ? 'settled' : 'held');
  return changed;
}
