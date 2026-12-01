import { useMemo } from 'react';
import { useItemMemory } from '@/application/receiptLinks';
import { useReceiptConverter } from '@/application/receiptMatching';
import type { ReceiptOps } from '@/application/receipts';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { receiptLinkId } from '@/domain/feedIds';
import { receiptFiling } from '@/domain/receiptCats';
import { inOtherCurrency } from '@/domain/storeReceipts';
import { withCats } from '@/domain/reviewDraft';
import type { ReviewDraft } from '@/domain/reviewDraft';
import type { ReceiptPick, ReceiptRow } from '@/db/types';
import type { Catalog } from '@/features/categories/useCategories';

export interface ReceiptFiled {
  draft: ReviewDraft;
  picks: ReceiptPick[];
  receiptId: string;
}

/** #567: a receipt saying the card's own amount files it by its lines; a hand-staged category and "no receipt" outrank it.
 *  #712: one in another currency says it through its day's rate */
export function useReceiptFiled(
  tx: { amountCents: number; currency?: string } | undefined,
  base: ReviewDraft | null,
  staged: ReviewDraft | null,
  receipt: Pick<ReceiptRow, 'id' | 'totalCents' | 'items' | 'currency' | 'date'> | null,
  cats: Catalog,
): ReceiptFiled | null {
  const memory = useItemMemory();
  const convert = useReceiptConverter(receipt && inOtherCurrency(receipt, tx?.currency) ? [receipt.date] : []);
  return useMemo(() => {
    if (!tx || !base || staged || !receipt) return null;
    const known = (catId: string) => catId !== UNCATEGORIZED_ID && cats.byId(catId).id === catId;
    const filing = receiptFiling({ ...base, amountCents: tx.amountCents, currency: tx.currency }, receipt, memory, known, convert);
    return filing ? { draft: withCats(base, filing.cats), picks: filing.picks, receiptId: receipt.id } : null;
  }, [tx, base, staged, receipt, memory, cats, convert]);
}

/** the lines the categories came from stay with the receipt: the sheet reopens on them, the next receipt learns from them */
export async function keepFiledPicks(
  ops: Pick<ReceiptOps, 'setPicks'>,
  spaceId: string,
  txId: string,
  filed: ReceiptFiled | null,
  attached: { receiptId?: string; linkId?: string },
): Promise<void> {
  if (!filed) return;
  const held = attached.receiptId === filed.receiptId ? attached.linkId : undefined;
  await ops.setPicks(held ?? receiptLinkId(spaceId, filed.receiptId), txId, filed.picks);
}
