import type { SpaceTx } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { TransactionRow } from '@/db/types';
import { isKeptEntry } from '@/domain/feedIds';
import { holdOf } from '@/domain/reimbursement';
import type { NamedLinks, ReimbursementHold } from '@/domain/reimbursement';

// Every space says for itself which money paid which expense back, on its own rows and in its words about others'. The
// direction of a payment is one fact for all of them, so all of their links are asked

/** each space's links, as far as this device holds them */
async function linksBySpace(store: StorageBackend): Promise<Map<string, NamedLinks[]>> {
  const spaces = new Map<string, NamedLinks[]>();
  // nobody can take a link off in a space that is gone
  const gone = new Set((await store.allRows('space')).filter((space) => space.deleted !== 0).map((space) => space.id));
  const put = (spaceId: string, raw: TransactionRow, reimbursements: TransactionRow['reimbursements']) => {
    if (!reimbursements?.length || gone.has(spaceId)) return;
    spaces.set(spaceId, [...(spaces.get(spaceId) ?? []), { id: raw.id, currency: raw.currency, reimbursements }]);
  };
  for (const raw of await store.allRows('transaction')) if (raw.deleted === 0) put(raw.spaceId, raw, raw.reimbursements);
  for (const word of await store.allRows('txMeta')) {
    if (word.deleted !== 0 || !word.reimbursements?.length) continue;
    const raw = await store.get('transaction', word.txId);
    if (raw?.deleted === 0) put(word.spaceId, raw, word.reimbursements);
  }
  return spaces;
}

/** what the reimbursements linked to a payment hold it to, as the expense and as the money that pays back */
export async function reimbursementHold(store: StorageBackend, tx: Pick<TransactionRow, 'id' | 'currency'>): Promise<ReimbursementHold> {
  return holdOf(tx, await linksBySpace(store));
}

/** the payment whose links stand in the way when `tx` is turned around: itself, or a row that would turn along */
export interface TurnHeld {
  txId: string;
  hold: ReimbursementHold;
}

export async function turnHeldBy(store: StorageBackend, tx: SpaceTx): Promise<TurnHeld | null> {
  const spaces = await linksBySpace(store);
  if (spaces.size === 0) return null;
  const peers = [tx.transferPeerId, ...(tx.splits ?? []).map((part) => part.transferPeerId)].filter((id): id is string => !!id);
  const along = await store.getMany('transaction', peers);
  for (const row of [tx, ...along.filter((peer) => peer.deleted === 0 && (isKeptEntry(peer) || peer.transferPeerId === tx.id))]) {
    const hold = holdOf(row, spaces);
    if (hold.links > 0) return { txId: row.id, hold };
  }
  return null;
}
