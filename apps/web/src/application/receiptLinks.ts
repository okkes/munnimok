import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { receiptLinkId } from '@/domain/feedIds';
import { REJECTED_SET, attachedFields } from '@/domain/receiptLink';
import { tickFields } from '@/domain/tickSet';
import { deleteReceipt } from './receiptFiles';
import { isLinkedTo, isSpaceOwn, linkedReceipts, linkedTxIds, naming, proposedFor, shownReceipt } from './receiptLinkRows';
import type { ReceiptRef } from './receiptLinkRows';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import type { LinkedReceipt, ReceiptLinkRow, ReceiptPick, ReceiptRow, ShownReceipt } from '@/db/types';

export {
  attachReceiptTo,
  includedFeeds,
  isLinkedTo,
  isSpaceOwn,
  joinReceipt,
  linkedReceipts,
  linkedTxIds,
  proposedFor,
  receiptsInSpace,
  shownReceipt,
  writeReceiptLink,
} from './receiptLinkRows';
export type { ReceiptRef } from './receiptLinkRows';

// #648: a receiptLink names a receipt and holds what the space decided about it; the receipt is read where it lives —
// a feed the space includes, or the space itself — and a link whose receipt is not there shows nothing

/** in the same write as the link's own change: a receipt taken off a payment is never offered there again (#496) */
const rejecting = (txIds: readonly string[]) => tickFields(REJECTED_SET, txIds);

// the space's own receipt goes with its last payment; a receipt from a feed stays unattached and remembers the
// rejected transactions, so neither the matcher nor a picker offers it there again (#496)
export async function releaseLink(repo: Repo, spaceId: string, link: ReceiptLinkRow, txIds: readonly string[]): Promise<void> {
  if (isSpaceOwn(link)) {
    await repo.remove('receiptLink', spaceId, link.id);
    await deleteReceipt(repo, { id: link.receiptId, spaceId });
    return;
  }
  await repo.upsert('receiptLink', spaceId, link.id, {
    ...attachedFields(link, []),
    proposedTxId: null as never,
    auto: 0,
    ...rejecting(txIds),
  });
}

// the first remaining transaction leads when the leading one leaves; the last one leaving releases the link;
// the transaction it left is remembered as rejected (#496)
export async function detachReceiptFrom(repo: Repo, spaceId: string, link: ReceiptLinkRow, txId: string): Promise<void> {
  const linked = linkedTxIds(link);
  if (!linked.includes(txId)) return;
  const rest = linked.filter((other) => other !== txId);
  if (rest.length === 0) {
    await releaseLink(repo, spaceId, link, [txId]);
    return;
  }
  await repo.upsert('receiptLink', spaceId, link.id, {
    ...attachedFields(link, rest),
    ...(isSpaceOwn(link) ? {} : rejecting([txId])),
  });
}

/** `held`: the link's row where there is one, a removed one too: a proposal proves nothing yet */
const proposalFields = (receipt: ReceiptRef, proposedTxId: string, held: ReceiptLinkRow | undefined) => ({
  ...naming(receipt),
  ...attachedFields(held, []),
  auto: 0 as const,
  proposedTxId,
});

// #367: the best candidate was already reviewed, so the receipt asks: `proposedTxId` and on no payment,
// listed under "Matches to check" until a human decides
export async function writeProposedLink(repo: Repo, spaceId: string, receipt: ReceiptRef, proposedTxId: string): Promise<string> {
  const id = receiptLinkId(spaceId, receipt.id);
  await repo.upsert('receiptLink', spaceId, id, proposalFields(receipt, proposedTxId, await repo.store.get('receiptLink', id)));
  return id;
}

/** a pass's proposals, committed together (#554) */
export async function writeProposedLinks(repo: Repo, spaceId: string, proposals: readonly { receipt: ReceiptRef; txId: string }[]): Promise<void> {
  const linkIdOf = (receipt: ReceiptRef) => receiptLinkId(spaceId, receipt.id);
  const held = new Map((await repo.store.getMany('receiptLink', proposals.map(({ receipt }) => linkIdOf(receipt)))).map((link) => [link.id, link]));
  await repo.upsertMany(
    'receiptLink',
    proposals.map(({ receipt, txId }) => ({ spaceId, entityId: linkIdOf(receipt), fields: proposalFields(receipt, txId, held.get(linkIdOf(receipt))) })),
  );
}

export async function acceptProposal(repo: Repo, spaceId: string, link: ReceiptLinkRow): Promise<void> {
  if (!link.proposedTxId) return;
  const now = (await repo.store.get('receiptLink', link.id)) ?? link;
  await repo.upsert('receiptLink', spaceId, link.id, { ...attachedFields(now, [link.proposedTxId, ...linkedTxIds(now)]), proposedTxId: null as never, auto: 0 });
}

/** the human disagrees: that transaction is never proposed for this receipt again */
export async function rejectProposal(repo: Repo, spaceId: string, link: ReceiptLinkRow): Promise<void> {
  if (!link.proposedTxId) return;
  await repo.upsert('receiptLink', spaceId, link.id, { proposedTxId: null as never, ...rejecting([link.proposedTxId]) });
}

export function useProposedMatches(): LinkedReceipt[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(store, async () => (await spaceReceipts(store, spaceId)).filter((l) => !!proposedFor(l)), [spaceId]);
}

export async function spaceReceipts(store: StorageBackend, spaceId: string): Promise<LinkedReceipt[]> {
  return linkedReceipts(store, await store.bySpace('receiptLink', spaceId));
}

export function useSpaceReceipts(): LinkedReceipt[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(store, async () => spaceReceipts(store, spaceId), [spaceId]);
}

export type ReceiptKind = 'link' | 'global';

export interface ReceiptEntry {
  /** 'link' = seen from a space that has decided something about it; 'global' = the receipt alone */
  kind: ReceiptKind;
  data: ShownReceipt;
  /** the receiptLink row id (kind 'link' — the unlink target) */
  linkId?: string;
  txId?: string;
  txIds?: string[];
  picks?: Record<string, ReceiptPick[]>;
}

export const linkAsEntry = (link: LinkedReceipt): ReceiptEntry => ({
  kind: 'link',
  data: link.receipt,
  linkId: link.id,
  txId: link.txId,
  txIds: linkedTxIds(link),
  picks: link.picks,
});

export const globalAsEntry = (row: ReceiptRow): ReceiptEntry => ({ kind: 'global', data: shownReceipt(row) });

/** #806: every receipt a payment holds, the oldest receipt first, then by id, so the order never moves */
export async function txReceiptEntries(store: StorageBackend, spaceId: string, txId: string): Promise<ReceiptEntry[]> {
  const links = (await store.bySpace('receiptLink', spaceId)).filter((l) => l.deleted === 0 && isLinkedTo(l, txId));
  const joined = await linkedReceipts(store, links);
  joined.sort((a, b) => a.date.localeCompare(b.date) || a.receiptId.localeCompare(b.receiptId));
  return joined.map(linkAsEntry);
}

export function useTxReceiptEntries(txId: string | undefined): ReceiptEntry[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(store, async () => (txId ? txReceiptEntries(store, spaceId, txId) : []), [spaceId, txId]);
}

/** #648: how many payments lose their receipt when these receipts go — across every space this device holds */
export async function paymentsHolding(store: StorageBackend, holds: (link: ReceiptLinkRow) => boolean): Promise<number> {
  const held = new Set<string>();
  for (const link of await store.allRows('receiptLink')) {
    if (link.deleted === 0 && holds(link)) for (const txId of linkedTxIds(link)) held.add(`${link.spaceId}:${txId}`);
  }
  return held.size;
}

/** the links to these receipts go with them, in every space this identity may write: nothing of a receipt stays behind */
export async function removeLinksTo(repo: Repo, holds: (link: ReceiptLinkRow) => boolean): Promise<void> {
  const upkeep = repo.upkeep();
  for (const link of await repo.store.allRows('receiptLink')) {
    if (link.deleted === 0 && holds(link)) await upkeep.remove('receiptLink', link.spaceId, link.id);
  }
}
