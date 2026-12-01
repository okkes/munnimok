import type { LinkedReceipt, ReceiptRow } from '@/db/types';
import { compareFits, receiptFit } from '@/domain/storeReceipts';
import type { ConvertOnDay, MatchableReceipt, ReceiptFit } from '@/domain/storeReceipts';
import type { ReceiptTx } from '@/features/shopping/receiptPick';

// auto: best match by itself (a standing proposal first, else a fitting unlinked receipt)
// picked: the person's choice; none: the person said no receipt
export type ReceiptStage = { kind: 'auto' } | { kind: 'picked'; receipt: ReceiptRow } | { kind: 'none' };

export const AUTO_STAGE: ReceiptStage = { kind: 'auto' };

/** days either side of the payment a receipt of its shop may still be its proof (an order is charged when it ships) */
export const AUTO_DAYS = 14;
/** where nothing names the shop the day has to speak for it */
export const AUTO_DAYS_UNNAMED = 2;

/** #712: what a receipt in another currency is told by — its day's rate, and the other payments of the space near it */
export interface ForeignMoney {
  convert: ConvertOnDay;
  /** the space's payments, not holding a receipt, whose amount the receipt's converted total could hold */
  paymentsNear: (receipt: MatchableReceipt) => readonly (ReceiptTx & { id: string })[];
}

const autoFits = (fit: ReceiptFit): boolean => fit.fits && fit.party !== 'other' && fit.days <= (fit.party === 'same' ? AUTO_DAYS : AUTO_DAYS_UNNAMED);

/** a rate band is wide: a second payment it holds as well makes the receipt the person's to place */
const anotherPaymentFits = (receipt: ReceiptRow, tx: ReceiptTx & { id?: string }, foreign: ForeignMoney): boolean =>
  foreign.paymentsNear(receipt).some((other) => other.id !== tx.id && autoFits(receiptFit(receipt, other, foreign.convert)));

// #650: picked for the person only when nothing argues against it — money that went out, the amount to the cent, the shop
// the payment names (a photo nobody named: the day), and no second receipt fitting as well. Anything looser is theirs to pick.
// #712: a receipt in another currency only through its day's rate, and only as the one receipt and the one payment that fit
export function autoReceiptFor(tx: ReceiptTx & { id?: string }, candidates: readonly ReceiptRow[], foreign?: ForeignMoney): ReceiptRow | null {
  if (tx.amountCents >= 0) return null;
  const fits = candidates
    .map((receipt) => ({ receipt, fit: receiptFit(receipt, tx, foreign?.convert) }))
    .filter(({ fit }) => autoFits(fit))
    .sort((a, b) => compareFits(a.fit, b.fit));
  const [best, second] = fits;
  if (!best) return null;
  if (best.fit.converted) return !second && !!foreign && !anotherPaymentFits(best.receipt, tx, foreign) ? best.receipt : null;
  if (second && compareFits(best.fit, second.fit) === 0) return null;
  return best.receipt;
}

export function markedReceiptId(stage: ReceiptStage, attachedId: string | null | undefined, autoId: string | null | undefined): string | null {
  if (stage.kind === 'picked') return stage.receipt.id;
  if (stage.kind === 'none') return null;
  return attachedId ?? autoId ?? null;
}

/** the receipt the transaction holds once the card is confirmed as it stands — the one whose lines may file it (#567) */
export function cardReceipt(
  stage: ReceiptStage,
  attached: ReceiptRow | null | undefined,
  proposal: LinkedReceipt | undefined,
  auto: ReceiptRow | null,
): Pick<ReceiptRow, 'id' | 'totalCents' | 'items' | 'currency' | 'date'> | null {
  if (stage.kind === 'none') return null;
  if (stage.kind === 'picked') return stage.receipt;
  if (attached) return attached;
  if (proposal) return proposal.receipt;
  return auto;
}

export type ReceiptSettlement =
  | { kind: 'keep' }
  | { kind: 'accept'; proposal: LinkedReceipt }
  | { kind: 'reject'; proposal: LinkedReceipt }
  | { kind: 'pick'; receipt: ReceiptRow | null; reject?: LinkedReceipt };

// #496: an attached receipt can be changed on the card: another pick replaces it, "no receipt" lets it go
// a passed-over proposal is rejected
export function receiptSettlement(
  stage: ReceiptStage,
  attached: ReceiptRow | null | undefined,
  proposal: LinkedReceipt | undefined,
  auto: ReceiptRow | null,
): ReceiptSettlement {
  if (attached) {
    if (stage.kind === 'picked' && stage.receipt.id !== attached.id) return { kind: 'pick', receipt: stage.receipt };
    return stage.kind === 'none' ? { kind: 'pick', receipt: null } : { kind: 'keep' };
  }
  if (stage.kind === 'picked') {
    if (proposal?.receiptId === stage.receipt.id) return { kind: 'accept', proposal };
    return { kind: 'pick', receipt: stage.receipt, reject: proposal };
  }
  if (stage.kind === 'none') return proposal ? { kind: 'reject', proposal } : { kind: 'keep' };
  if (proposal) return { kind: 'accept', proposal };
  return auto ? { kind: 'pick', receipt: auto } : { kind: 'keep' };
}
