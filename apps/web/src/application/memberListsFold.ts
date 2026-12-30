import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { EntityName } from '@/db/types';
import { memberListWrites, settleMemberLists } from '@/domain/memberListsFold';
import { foldRows, foldSpaces } from './rowFold';

/** few rows each: read at every start */
const FEW: readonly EntityName[] = ['plan', 'eventSplit', 'goal'];

/** Moves the lists of independent answers a row kept whole to a field per member, before the first screen and on any
 *  copy. `confirmed`: the copy holds what the server holds, and what an older list brought back is settled too */
export async function foldMemberLists(store: StorageBackend, repo: Repo, { confirmed }: { confirmed: boolean }): Promise<number> {
  let changed = await foldSpaces(store, repo, { fold: (space) => memberListWrites('space', space), settle: (space) => settleMemberLists('space', space), confirmed });
  for (const entity of FEW) {
    changed += await foldRows(store, repo, entity, { fold: (row) => memberListWrites(entity, row), settle: (row) => settleMemberLists(entity, row), confirmed });
  }
  return changed;
}
