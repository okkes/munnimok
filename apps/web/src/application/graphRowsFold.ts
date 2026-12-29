import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { foldWrites, settleWrites } from '@/domain/graphFold';
import { foldSpaces } from './rowFold';

/**
 * Moves Trends' graphs off the space rows. Every start, before the first screen, on any copy: a list an older build
 * queued leaves with the rows it stands for. `confirmed`: the copy holds what the server holds, and what an older list
 * brought back is settled too.
 */
export const foldGraphRows = (store: StorageBackend, repo: Repo, { confirmed }: { confirmed: boolean }): Promise<number> =>
  foldSpaces(store, repo, { fold: foldWrites, settle: async (space) => settleWrites(space, await store.bySpace('graph', space.id)), confirmed });
