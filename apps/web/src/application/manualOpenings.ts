import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { openingMove } from '@/domain/manualBalance';
import { isLiability } from '@/features/accounts/accountTypes';

// a hand-kept account moves from its stored total to an opening once, as the server's ManualOpeningFold does: the same
// change under the same id and stamp, so whichever writer comes second changes nothing and a later write always wins.
// It runs before anything that adds rows to such an account, or a fresh row would be read as part of the old total

/** writes the opening of every hand-kept account that has none yet; returns how many it wrote */
export async function moveManualOpenings(store: StorageBackend, repo: Repo): Promise<number> {
  const pending = (await store.allRows('account')).filter((a) => a.deleted === 0 && a.source === 'manual' && (a.openingCents ?? null) === null);
  if (pending.length === 0) return 0;
  const rows = await store.allRows('transaction');
  let moved = 0;
  for (const account of pending) {
    const move = openingMove(account, isLiability(account.type), rows);
    moved += await repo.upsertStamped(account.spaceId, [
      { entity: 'account', entityId: account.id, fields: move.fields, hlc: move.hlc, opId: move.opId },
    ]);
  }
  return moved;
}

