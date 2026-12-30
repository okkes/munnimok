import { receiptLinkId } from '@/domain/feedIds';
import { answeredItems } from '@/domain/receiptLineCats';
import { REJECTED_SET } from '@/domain/receiptLink';
import { offeredByItself } from '@/domain/storeReceipts';
import { tickedIn } from '@/domain/tickSet';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import type { LinkedReceipt, ReceiptLinkRow, ReceiptRow, ShownReceipt, StoreConnLinkRow } from '@/db/types';

// #802: a space's receipt links read and written with nothing of the page in them, so the service worker's fill pass
// uses the very same steps as the screens

/** the first attachment is `txId`, the others `alsoTxIds`; deduped, empties dropped; no `txId` = attached to nothing */
export function linkedTxIds(link: Pick<ReceiptLinkRow, 'txId' | 'alsoTxIds'>): string[] {
  if (!link.txId) return [];
  return [...new Set([link.txId, ...(link.alsoTxIds ?? [])].filter((id) => !!id))];
}

export const isLinkedTo = (link: Pick<ReceiptLinkRow, 'txId' | 'alsoTxIds'>, txId: string): boolean => linkedTxIds(link).includes(txId);

/** a receipt the space made itself (a photo taken on a payment): it lives and dies with the space's use of it */
export const isSpaceOwn = (link: Pick<ReceiptLinkRow, 'spaceId' | 'feedSpaceId'>): boolean => link.feedSpaceId === link.spaceId;

/** which receipt, by where it lives */
export type ReceiptRef = Pick<ReceiptRow, 'id' | 'spaceId'>;

/** what a link says about which receipt it is; written with every first write, never changed */
export const naming = (receipt: ReceiptRef) => ({ receiptId: receipt.id, feedSpaceId: receipt.spaceId });

/** the feeds a space reads (a connection's receipts, a person's scans), each with the row the space keeps for it */
export async function includedFeeds(store: StorageBackend, spaceId: string): Promise<Map<string, StoreConnLinkRow>> {
  const feeds = new Map<string, StoreConnLinkRow>();
  for (const link of await store.bySpace('storeConnLink', spaceId)) {
    if (link.deleted === 0 && link.feedSpaceId) feeds.set(link.feedSpaceId, link);
  }
  return feeds;
}

/** a receipt as it is shown and filed by: each line carries the reader's key for it, the same in every space (what a
 *  space makes of the key is its own catalogue's business); in memory only, never written back */
export function shownReceipt(receipt: ReceiptRow): ShownReceipt {
  const items = answeredItems(receipt);
  return items === receipt.items ? receipt : { ...receipt, items: items && [...items] };
}

/** every receipt a space may put on a payment: its own and those of the feeds it reads; newest first */
export async function receiptsInSpace(store: StorageBackend, spaceId: string): Promise<ShownReceipt[]> {
  const rows = await store.bySpace('receipt', spaceId);
  for (const feedId of (await includedFeeds(store, spaceId)).keys()) rows.push(...(await store.bySpace('receipt', feedId)));
  return rows.filter((row) => row.deleted === 0).map(shownReceipt).sort((a, b) => b.date.localeCompare(a.date));
}

export async function writeReceiptLink(
  repo: Repo,
  spaceId: string,
  receipt: ReceiptRef,
  txId: string | undefined,
  auto: boolean,
): Promise<string> {
  const id = receiptLinkId(spaceId, receipt.id);
  await repo.upsert('receiptLink', spaceId, id, {
    ...naming(receipt),
    txId: txId ?? (null as never), // explicit null clears a stale link
    // a tombstone revived by this write would keep the attachments it had: a fresh link proves one transaction
    alsoTxIds: null as never,
    auto: auto ? 1 : 0,
    proposedTxId: null as never, // an attachment settles any open proposal
  });
  return id;
}

/** `txId` stays the first attachment, further ones ride `alsoTxIds`; already attached = no-op */
export async function attachReceiptTo(repo: Repo, spaceId: string, receipt: ReceiptRef, txId: string): Promise<string> {
  const id = receiptLinkId(spaceId, receipt.id);
  const link = await repo.store.get('receiptLink', id);
  if (link?.deleted !== 0 || !link.txId) return writeReceiptLink(repo, spaceId, receipt, txId, false);
  if (isLinkedTo(link, txId)) return id;
  await repo.upsert('receiptLink', spaceId, id, {
    alsoTxIds: [...linkedTxIds(link).filter((other) => other !== link.txId), txId],
    auto: 0,
    proposedTxId: null as never,
  });
  return id;
}

export const joinReceipt = (link: ReceiptLinkRow, stored: ReceiptRow, receipt = shownReceipt(stored)): LinkedReceipt => ({
  ...link,
  source: receipt.source,
  instanceId: receipt.instanceId,
  date: receipt.date,
  totalCents: receipt.totalCents,
  ...(receipt.totalSure ? { totalSure: receipt.totalSure } : {}),
  merchant: receipt.merchant,
  items: receipt.items,
  lineCats: receipt.lineCats,
  reconciled: receipt.reconciled,
  currency: receipt.currency,
  imageId: receipt.imageId,
  moreImageIds: receipt.moreImageIds,
  payment: receipt.payment,
  documents: receipt.documents,
  receipt,
});

/** the payment a receipt asks about: none once it is on a payment, or once its order is cancelled — the question is then
 *  left in the row, and stands again if the shop takes the cancellation back */
export const proposedFor = (link: LinkedReceipt): string | undefined =>
  link.txId || !offeredByItself(link.receipt) ? undefined : (link.proposedTxId ?? undefined);

/** the links of a space with the receipts they name, newest first; a link whose receipt is gone (or not here yet) is left out */
export async function linkedReceipts(store: StorageBackend, links: readonly ReceiptLinkRow[]): Promise<LinkedReceipt[]> {
  const live = links.filter((link) => link.deleted === 0 && !!link.receiptId);
  if (live.length === 0) return [];
  const receipts = new Map((await store.getMany('receipt', [...new Set(live.map((link) => link.receiptId))])).map((receipt) => [receipt.id, receipt]));
  const joined = live.flatMap((link) => {
    const receipt = receipts.get(link.receiptId);
    return receipt?.deleted === 0 ? [joinReceipt(link, receipt)] : [];
  });
  joined.sort((a, b) => b.date.localeCompare(a.date));
  return joined;
}

async function linkFacts(
  store: StorageBackend,
  spaceId: string,
): Promise<{ attachedTo: Map<string, string[]>; rejectedFor: Map<string, string[]>; heldTxIds: Set<string> }> {
  const attachedTo = new Map<string, string[]>();
  const rejectedFor = new Map<string, string[]>();
  const heldTxIds = new Set<string>();
  for (const link of await store.bySpace('receiptLink', spaceId)) {
    if (link.deleted !== 0) continue;
    const held = linkedTxIds(link);
    for (const txId of held) heldTxIds.add(txId);
    if (held.length > 0) attachedTo.set(link.receiptId, held);
    const rejected = tickedIn(link, REJECTED_SET);
    if (rejected.length > 0) rejectedFor.set(link.receiptId, rejected);
  }
  return { attachedTo, rejectedFor, heldTxIds };
}

/** a receipt attached elsewhere is still on offer and says where it is */
export interface AttachableReceipts {
  rows: ReceiptRow[];
  /** the transactions each receipt is attached to in this space, by receipt id — absent = not attached */
  attachedTo: Map<string, string[]>;
  /** #496: the transactions each receipt was taken off or turned down for — never suggested there again */
  rejectedFor: Map<string, string[]>;
  heldTxIds: Set<string>;
}

/** #565: the same inventory outside a screen — the review's suggestion pass reads it when rows land */
export async function attachableReceiptsOf(store: StorageBackend, spaceId: string): Promise<AttachableReceipts> {
  return { rows: await receiptsInSpace(store, spaceId), ...(await linkFacts(store, spaceId)) };
}

