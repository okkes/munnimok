import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { TransactionRow, TxMetaRow } from '@/db/types';
import { legacyMintId, mintId, txMetaId } from '@/domain/feedIds';
import { compareHlc } from '@/sync/hlc';
import { DELETED_FIELD } from '@/sync/merge';
import { moveRowsLeftBehind } from './mergedRows';
import { goneWrite, moveWrites } from './receiptFeeds';

// the entry munni makes on a hand-kept account for a payment is one movement of money. Its id names the payment and the
// account, so two devices that each name another account for one payment make two entries, and only one of them is the
// one the payment names. What nobody names any more is taken away here, on a copy the server confirmed

const ENVELOPE = new Set(['id', 'spaceId', 'fieldVersions', 'deleted']);

type Holder = Pick<TransactionRow | TxMetaRow, 'deleted' | 'fieldVersions' | 'transferPeerId' | 'splits'>;

const newestStamp = (stamps: Readonly<Record<string, string>>): string =>
  Object.entries(stamps)
    .filter(([name]) => name !== DELETED_FIELD)
    .reduce((max, [, stamp]) => (compareHlc(stamp, max) > 0 ? stamp : max), '');

// an entry from before ids named the account that lives on beside the entry under the id of its own: a change reached
// the old row after it had moved, or it was ended and made again. What it holds newer moves over and it ends, written
// as the server's SharedMintFold moves an entry, so the server and every device make the same change of it
async function foldOldEntries(store: StorageBackend, repo: Repo, rows: readonly TransactionRow[]): Promise<number> {
  let folded = 0;
  for (const old of rows) {
    if (old.deleted !== 0 || !old.transferPeerId || old.id !== legacyMintId(old.transferPeerId)) continue;
    const own = await store.get('transaction', mintId(old.transferPeerId, old.accountId));
    if (own?.spaceId !== old.spaceId) continue;
    const values = Object.fromEntries(Object.entries(old).filter(([name]) => !ENVELOPE.has(name)));
    await repo.upsertStamped(old.spaceId, [
      ...moveWrites(old.spaceId, 'transaction', own.id, values, old.fieldVersions),
      goneWrite(old.spaceId, 'transaction', old.id, old.fieldVersions),
    ]);
    folded++;
  }
  return folded;
}

/** every row a payment's word, or one of its parts', names as its other side */
function namedPeers(holders: readonly Holder[]): Set<string> {
  const named = new Set<string>();
  for (const holder of holders) {
    if (holder.deleted !== 0) continue;
    if (holder.transferPeerId) named.add(holder.transferPeerId);
    for (const part of holder.splits ?? []) if (part.transferPeerId) named.add(part.transferPeerId);
  }
  return named;
}

/** when the space the entry was made for last said what the payment's (or the part's) other side is; undefined where
 *  that word is not on this device */
function lastWord(entry: TransactionRow, rows: ReadonlyMap<string, TransactionRow>, overlays: ReadonlyMap<string, TxMetaRow>): string | undefined {
  const spaceId = entry.mintedFor!;
  const sourceRef = entry.transferPeerId!;
  const holderOf = (txId: string): Holder | undefined => {
    const row = rows.get(txId);
    const holder = row?.spaceId === spaceId ? row : overlays.get(txMetaId(spaceId, txId));
    return holder?.deleted === 0 ? holder : undefined;
  };
  const whole = holderOf(sourceRef);
  if (whole) return whole.fieldVersions.transferPeerId;
  const cut = sourceRef.lastIndexOf(':');
  return cut < 0 ? undefined : holderOf(sourceRef.slice(0, cut))?.fieldVersions.splits;
}

// an entry nobody on this device names, whose space said something else about the payment after the entry's last
// change: two devices named an account each, or one took the account off without having seen the entry. An entry
// newer than that word waits, the word that names it may still be on its way
async function endUnnamedEntries(store: StorageBackend, repo: Repo, rows: readonly TransactionRow[]): Promise<number> {
  // an entry behind the bank's own row is named by that row's link: the payment names the bank's row
  const made = rows.filter((row) => row.deleted === 0 && !row.bankTxId && !!row.mintedFor && !!row.transferPeerId && row.id === mintId(row.transferPeerId, row.accountId));
  if (made.length === 0) return 0;
  const overlays = await store.allRows('txMeta');
  const named = namedPeers([...rows, ...overlays]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const overlayById = new Map(overlays.map((overlay) => [overlay.id, overlay]));
  let ended = 0;
  for (const entry of made) {
    if (named.has(entry.id)) continue;
    const said = lastWord(entry, byId, overlayById);
    if (!said || compareHlc(said, newestStamp(entry.fieldVersions)) <= 0) continue;
    await repo.derived().remove('transaction', entry.spaceId, entry.id);
    ended++;
  }
  return ended;
}

/** returns how many entries it ended, and how many rows a merge from before left behind it sent after their account */
export async function settleCounterEntries(store: StorageBackend, repo: Repo): Promise<number> {
  const moved = await moveRowsLeftBehind(store, repo);
  const folded = await foldOldEntries(store, repo, await store.allRows('transaction'));
  return moved + folded + (await endUnnamedEntries(store, repo, await store.allRows('transaction')));
}
