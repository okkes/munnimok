import { useMemo } from 'react';
import { useReceiptConverter } from '@/application/receiptMatching';
import type { ReceiptOps } from '@/application/receipts';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { receiptLinkId } from '@/domain/feedIds';
import { receiptsFiling } from '@/domain/receiptCats';
import { inOtherCurrency } from '@/domain/storeReceipts';
import { withCats } from '@/domain/reviewDraft';
import type { ReviewDraft } from '@/domain/reviewDraft';
import type { ReceiptPick, ReceiptRow } from '@/db/types';
import type { Catalog } from '@/features/categories/useCategories';

/** the lines of one receipt the card was filed by */
export interface FiledSet {
  receiptId: string;
  picks: ReceiptPick[];
}

export interface ReceiptFiled {
  draft: ReviewDraft;
  /** #806: one set per receipt the lines came from */
  sets: FiledSet[];
}

type FilingRow = Pick<ReceiptRow, 'id' | 'totalCents' | 'items' | 'lineCats' | 'currency' | 'date'>;

/** #567: a receipt saying the card's own amount files it by its lines; a hand-staged category and "no receipt" outrank it.
 *  #712: one in another currency says it through its day's rate. #806: several receipts that together say it */
export function useReceiptFiled(
  tx: { amountCents: number; currency?: string } | undefined,
  base: ReviewDraft | null,
  staged: ReviewDraft | null,
  receipts: readonly FilingRow[],
  cats: Catalog,
): ReceiptFiled | null {
  const convert = useReceiptConverter(receipts.filter((receipt) => inOtherCurrency(receipt, tx?.currency)).map((receipt) => receipt.date));
  return useMemo(() => {
    if (!tx || !base || staged || receipts.length === 0) return null;
    const known = (catId: string) => catId !== UNCATEGORIZED_ID && cats.byId(catId).id === catId;
    const filing = receiptsFiling({ ...base, amountCents: tx.amountCents, currency: tx.currency }, receipts, known, convert);
    return filing ? { draft: withCats(base, filing.cats), sets: receipts.map((receipt, at) => ({ receiptId: receipt.id, picks: filing.picks[at] })) } : null;
  }, [tx, base, staged, receipts, cats, convert]);
}

/** the lines the categories came from stay with each receipt: the sheet reopens on them */
export async function keepFiledPicks(
  ops: Pick<ReceiptOps, 'setPicks'>,
  spaceId: string,
  txId: string,
  filed: ReceiptFiled | null,
  attached: readonly { receiptId: string; linkId?: string }[],
): Promise<void> {
  for (const set of filed?.sets ?? []) {
    const held = attached.find((one) => one.receiptId === set.receiptId)?.linkId;
    await ops.setPicks(held ?? receiptLinkId(spaceId, set.receiptId), txId, set.picks);
  }
}
