import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { settleTickSets, tickSetWrites } from '@/domain/tickSetsFold';
import { foldSpaces } from './rowFold';

/** Moves the picks a space row kept as whole lists into sets of ticks: every start, before the first screen, on any copy.
 *  `confirmed`: the copy holds what the server holds, and what an older list brought back is settled too */
export const foldTickSets = (store: StorageBackend, repo: Repo, { confirmed }: { confirmed: boolean }): Promise<number> =>
  foldSpaces(store, repo, { fold: tickSetWrites, settle: settleTickSets, confirmed });
