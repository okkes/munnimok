import type { StorageBackend } from '@/db/backend';
import type { ReceiptRow } from '@/db/types';
import { findDuplicate } from '@/domain/receiptDuplicates';
import type { Duplicate, KeptReceipt, ReceiptFacts } from '@/domain/receiptDuplicates';
import { includedFeeds } from './receiptLinks';

/** #726: the same file kept twice is the same picture after the app's own downscale, byte for byte */
export async function pictureHash(dataUrl: string | undefined): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (!dataUrl || !subtle) return undefined;
  const digest = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(dataUrl)));
  return `sha256:${Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** a receipt already kept with this very picture */
export async function samePicture(store: StorageBackend, hash: string | undefined): Promise<ReceiptRow | undefined> {
  if (!hash) return undefined;
  return (await store.allRows('receipt')).find((row) => row.deleted === 0 && row.pictureHash === hash);
}

export const factsOf = (row: ReceiptRow): ReceiptFacts => ({
  merchant: row.merchant,
  date: row.date,
  time: row.time,
  number: row.number,
  totalCents: row.totalCents,
  currency: row.currency,
  reconciled: row.reconciled,
  items: row.items,
});

export interface KeptRow extends KeptReceipt {
  row: ReceiptRow;
}

/** what a reading of `receipt` is a second copy of. A receipt on payments here is only compared with receipts this space
 *  can put on them; one on no payment with every receipt this device holds */
export async function findDuplicateOf(
  store: StorageBackend,
  spaceId: string,
  receipt: Pick<ReceiptRow, 'id'>,
  fresh: ReceiptFacts,
  onPayments: boolean,
): Promise<Duplicate<KeptRow> | null> {
  const spaces = new Set((await store.allRows('space')).filter((space) => space.deleted === 0).map((space) => space.id));
  const readable = onPayments ? await includedFeeds(store, spaceId) : null;
  const kept: KeptRow[] = [];
  for (const row of await store.allRows('receipt')) {
    if (row.deleted !== 0 || row.id === receipt.id) continue;
    if (readable && row.spaceId !== spaceId && !readable.has(row.spaceId)) continue;
    // a photo taken on a payment keeps that payment's bank text and booking day: a reading never writes them (#567)
    kept.push({ ...factsOf(row), id: row.id, source: row.source, standIn: row.source === 'photo' && spaces.has(row.spaceId), row });
  }
  return findDuplicate(fresh, kept);
}
