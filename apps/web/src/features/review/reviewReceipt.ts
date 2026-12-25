import type { LinkedReceipt, ReceiptRow } from '@/db/types';
import { compareFits, receiptFit } from '@/domain/storeReceipts';
import type { ConvertOnDay, MatchableReceipt, ReceiptFit } from '@/domain/storeReceipts';
import type { ReceiptTx } from '@/features/shopping/receiptPick';

// auto: best match by itself (a standing proposal first, else a fitting unlinked receipt)
// picked: the person's choice (#806: one receipt or several); none: the person said no receipt
export type ReceiptStage = { kind: 'auto' } | { kind: 'picked'; receipts: ReceiptRow[] } | { kind: 'none' };

/** what the sheet hands back, staged in the order the payment holds its receipts (oldest first, then by id), so the
 *  lines read the same before and after the Confirm; an empty set is "no receipt" */
export const stageOf = (receipts: ReceiptRow[]): ReceiptStage =>
  receipts.length > 0
    ? { kind: 'picked', receipts: [...receipts].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) }
    : { kind: 'none' };

const sameSet = (a: readonly { id: string }[], b: readonly { id: string }[]): boolean =>
  a.length === b.length && a.every((row) => b.some((other) => other.id === row.id));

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

export function markedReceiptIds(stage: ReceiptStage, attachedIds: readonly string[], autoId: string | null | undefined): string[] {
  if (stage.kind === 'picked') return stage.receipts.map((receipt) => receipt.id);
  if (stage.kind === 'none') return [];
  if (attachedIds.length > 0) return [...attachedIds];
  return autoId ? [autoId] : [];
}

/** what the card's sheet opens with: the receipts held lead, else a set munni suggests together, marked in the sheet alone */
export function sheetMarks(
  stage: ReceiptStage,
  attached: readonly ReceiptRow[],
  auto: ReceiptRow | null,
  together: readonly string[],
  candidates: readonly ReceiptRow[],
): { leading: ReceiptRow[]; marked: string[] } {
  const leading = attached.length > 0 ? [...attached] : candidates.filter((row) => together.includes(row.id));
  const marked = stage.kind === 'auto' && together.length > 0 ? [...together] : markedReceiptIds(stage, attached.map((row) => row.id), auto?.id);
  return { leading, marked };
}

/** the receipts the transaction holds once the card is confirmed as it stands — those whose lines may file it (#567) */
export function cardReceipts(
  stage: ReceiptStage,
  attached: readonly ReceiptRow[],
  proposal: LinkedReceipt | undefined,
  auto: ReceiptRow | null,
): ReceiptRow[] {
  if (stage.kind === 'none') return [];
  if (stage.kind === 'picked') return stage.receipts;
  if (attached.length > 0) return [...attached];
  if (proposal) return [proposal.receipt];
  return auto ? [auto] : [];
}

export type ReceiptSettlement =
  | { kind: 'keep' }
  | { kind: 'accept'; proposal: LinkedReceipt }
  | { kind: 'reject'; proposal: LinkedReceipt }
  | { kind: 'pick'; receipts: ReceiptRow[]; reject?: LinkedReceipt };

// #496: the attached receipts can be changed on the card: a pick of others replaces them, "no receipt" lets them go
// a passed-over proposal is rejected
function settleHeld(stage: ReceiptStage, attached: readonly ReceiptRow[]): ReceiptSettlement {
  if (stage.kind === 'picked' && !sameSet(stage.receipts, attached)) return { kind: 'pick', receipts: stage.receipts };
  return stage.kind === 'none' ? { kind: 'pick', receipts: [] } : { kind: 'keep' };
}

function settlePicked(receipts: ReceiptRow[], proposal: LinkedReceipt | undefined): ReceiptSettlement {
  if (!proposal) return { kind: 'pick', receipts };
  if (receipts.length === 1 && receipts[0].id === proposal.receiptId) return { kind: 'accept', proposal };
  return receipts.some((receipt) => receipt.id === proposal.receiptId) ? { kind: 'pick', receipts } : { kind: 'pick', receipts, reject: proposal };
}

export function receiptSettlement(
  stage: ReceiptStage,
  attached: readonly ReceiptRow[],
  proposal: LinkedReceipt | undefined,
  auto: ReceiptRow | null,
): ReceiptSettlement {
  if (attached.length > 0) return settleHeld(stage, attached);
  if (stage.kind === 'picked') return settlePicked(stage.receipts, proposal);
  if (stage.kind === 'none') return proposal ? { kind: 'reject', proposal } : { kind: 'keep' };
  if (proposal) return { kind: 'accept', proposal };
  return auto ? { kind: 'pick', receipts: [auto] } : { kind: 'keep' };
}
