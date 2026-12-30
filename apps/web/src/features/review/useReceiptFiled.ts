import { useMemo } from 'react';
import { useReceiptConverter } from '@/application/receiptMatching';
import type { ReceiptOps } from '@/application/receipts';
import { receiptLinkId } from '@/domain/feedIds';
import type { LineCorrection } from '@/domain/linePreferences';
import { receiptsFiling } from '@/domain/receiptCats';
import { inOtherCurrency } from '@/domain/storeReceipts';
import { withCats } from '@/domain/reviewDraft';
import type { ReviewDraft } from '@/domain/reviewDraft';
import type { ReceiptPick, ReceiptRow } from '@/db/types';
import type { Catalog } from '@/features/categories/useCategories';
import { useLineReading } from '@/features/shopping/useLineReading';

/** the lines of one receipt the card was filed by */
export interface FiledSet {
  receiptId: string;
  picks: ReceiptPick[];
}

export interface ReceiptFiled {
  draft: ReviewDraft;
  /** #806: one set per receipt the lines came from */
  sets: FiledSet[];
  /** the lines the person put elsewhere than suggested: remembered for the space once the card is confirmed */
  corrections: LineCorrection[];
}

type FilingRow = Pick<ReceiptRow, 'id' | 'totalCents' | 'items' | 'lineCats' | 'currency' | 'date' | 'merchant' | 'source'>;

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
  const reading = useLineReading(cats);
  return useMemo(() => {
    if (!tx || !base || staged || receipts.length === 0 || !reading) return null;
    const filing = receiptsFiling({ ...base, amountCents: tx.amountCents, currency: tx.currency }, receipts, reading, convert);
    return filing ? { draft: withCats(base, filing.cats), sets: receipts.map((receipt, at) => ({ receiptId: receipt.id, picks: filing.picks[at] })), corrections: [] } : null;
  }, [tx, base, staged, receipts, reading, convert]);
}

/** the lines the categories came from stay with each receipt: the sheet reopens on them. What the person corrected among
 *  them stays with the space */
export async function keepFiledPicks(
  ops: Pick<ReceiptOps, 'setPicks' | 'rememberCorrections'>,
  spaceId: string,
  txId: string,
  filed: ReceiptFiled | null,
  attached: readonly { receiptId: string; linkId?: string }[],
): Promise<void> {
  for (const set of filed?.sets ?? []) {
    const held = attached.find((one) => one.receiptId === set.receiptId)?.linkId;
    await ops.setPicks(held ?? receiptLinkId(spaceId, set.receiptId), txId, set.picks);
  }
  if (filed && filed.corrections.length > 0) await ops.rememberCorrections(filed.corrections);
}
