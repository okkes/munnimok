import { accountFolds, spaceAccountLinks } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { TransactionRow, TxMetaRow } from '@/db/types';
import { txMetaId } from '@/domain/feedIds';

/** what a space says of a payment, as the join reads it off the overlay */
const WORD_KEYS = [
  'catId', 'cats', 'splits', 'notes', 'titleOverride', 'reimbursements', 'linkedAccountId', 'transferPeerId', 'recurringId', 'eventId', 'splitRef', 'loanCounted', 'autoFill', 'needsReview',
] as const satisfies readonly (keyof TransactionRow & keyof TxMetaRow)[];

function underWord(raw: TransactionRow, spaceId: string, word: TxMetaRow | undefined): SpaceTx {
  const live = word?.deleted === 0 ? word : undefined;
  const said = Object.fromEntries(WORD_KEYS.map((key) => [key, live?.[key]]));
  return { ...raw, ...said, needsReview: live?.needsReview ?? 1, spaceId, feedSpaceId: raw.spaceId } as SpaceTx;
}

/** the payment as it is stored now, read as this space reads it; the type a view derives is left out */
export async function txAsStored(store: StorageBackend, spaceId: string, txId: string): Promise<SpaceTx | undefined> {
  const raw = await store.get('transaction', txId);
  if (!raw) return undefined;
  if (raw.spaceId === spaceId) return { ...raw } as SpaceTx;
  const folds = await accountFolds(store, await spaceAccountLinks(store, spaceId));
  const seen = underWord(raw, spaceId, await store.get('txMeta', txMetaId(spaceId, txId)));
  return { ...seen, accountId: folds.get(raw.accountId) ?? raw.accountId };
}
