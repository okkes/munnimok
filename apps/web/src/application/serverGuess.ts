import type { StorageBackend } from '@/db/backend';
import type { SpaceTx } from '@/db/joined';
import type { TxMetaRow } from '@/db/types';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { txMetaId } from '@/domain/feedIds';
import { encodeHlc } from '@/sync/hlc';

/** the server fills in the category of a fetched payment under the stamp that loses to every other (its ServerHlc.Floor):
 *  no person and no device ever writes one. A fold that moved such a category put "~" behind it */
const SERVER_FLOOR = encodeHlc({ wallMs: 0, counter: 0, deviceId: 'server' });

/** the category of this payment is the server's keyword guess, and nobody has said anything about it since */
export function isServerGuess(meta: TxMetaRow | undefined): boolean {
  if (meta?.deleted !== 0 || !meta.catId || meta.catId === UNCATEGORIZED_ID) return false;
  if (meta.cats?.length || meta.splits?.length) return false;
  return meta.fieldVersions.catId?.split('~')[0] === SERVER_FLOOR;
}

/** which of these payments still wear the server's guess */
export async function serverGuessed(store: StorageBackend, spaceId: string, txs: readonly SpaceTx[]): Promise<ReadonlySet<string>> {
  const fetched = txs.filter((tx) => !!tx.feedSpaceId);
  if (fetched.length === 0) return new Set();
  const metas = await store.getMany('txMeta', fetched.map((tx) => txMetaId(spaceId, tx.id)));
  return new Set(metas.filter(isServerGuess).map((meta) => meta.txId));
}
