import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { knownCents } from '@/lib/money';

/** a hand entry moves only a hand-kept account's balance: a bank or a statement states its own, so adding a row there
 *  and taking it away again must both leave it alone */
export const movesStoredBalance = (account: { source: string }): boolean => account.source === 'manual';

/** Moves a hand-kept account's stored balance, from the row as it stands now and under the account's own space: an
 *  account of a feed is only linked into the space on screen, and written there its row would move and show twice. */
export async function moveStoredBalance(
  store: Pick<StorageBackend, 'get'>,
  repo: Pick<Repo, 'upsert'>,
  accountId: string,
  deltaCents: number,
): Promise<void> {
  if (deltaCents === 0) return;
  const fresh = await store.get('account', accountId);
  if (fresh?.deleted !== 0) return;
  await repo.upsert('account', fresh.spaceId, fresh.id, { balanceCents: knownCents(fresh.balanceCents) + deltaCents });
}
