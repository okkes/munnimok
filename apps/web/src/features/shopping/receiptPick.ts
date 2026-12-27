import { localDate } from '@/domain/periods';
import type { AttachableReceipts } from '@/application/connections';
import type { ReceiptRow } from '@/db/types';
import type { SpaceTx } from '@/db/joined';
import { compareFits, knownTotal, offeredByItself, receiptAsk, receiptFit } from '@/domain/storeReceipts';
import type { ConvertOnDay } from '@/domain/storeReceipts';
import { LOCALES } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import { partyName } from '@/features/connectors/logos';
import { fmtCents } from '@/lib/money';
import { txTitle } from '@/lib/text';

// neutral module: the review's helpers and the detail's section both import it without a cycle through the components

/** what a receipt is told by against a payment */
export type ReceiptTx = Pick<SpaceTx, 'date' | 'amountCents' | 'merchant' | 'description'> & Partial<Pick<SpaceTx, 'currency'>>;

// #650: the amount alone put another shop's receipt first when it happened to cost nearly the same
// #712: a receipt in another currency is ranked by its day's rate, never by its bare number
export function rankForTx(tx: ReceiptTx, receipts: readonly ReceiptRow[], convert?: ConvertOnDay): ReceiptRow[] {
  return receipts
    .map((receipt) => ({ receipt, fit: receiptFit(receipt, tx, convert) }))
    .sort((a, b) => compareFits(a.fit, b.fit))
    .map(({ receipt }) => receipt);
}

/** "1 item", "4 items" — as a receipt's row says it */
export const itemCount = (n: number, t: TFunc): string => `${n} ${t(n === 1 ? 'receipt.itemsOne' : 'receipt.items')}`;

/** how many receipts a picker suggests when nothing is attached (#542: "3 or something") */
export const SUGGESTION_LIMIT = 3;

/**
 * The unmatched receipts that could prove this transaction, best first —
 * never one attached anywhere in the space, the one a proposal already asks
 * about (`excludeId`), nor one the person took off or turned down for this
 * very transaction (#496), nor one munni never offers (`offeredByItself`).
 */
export function candidatesFor(
  tx: ReceiptTx & Pick<SpaceTx, 'id'>,
  inventory: AttachableReceipts | undefined,
  excludeId?: string,
  convert?: ConvertOnDay,
): ReceiptRow[] {
  if (!inventory) return [];
  const open = inventory.rows.filter(
    (row) => offeredByItself(row) && !inventory.attachedTo.has(row.id) && row.id !== excludeId && !inventory.rejectedFor.get(row.id)?.includes(tx.id),
  );
  return rankForTx(tx, open, convert);
}

/** the picker's suggestions: the attached receipts first and one more (#496), else the best three (#542) */
export function suggestionsFor(attached: readonly ReceiptRow[], candidates: readonly ReceiptRow[]): ReceiptRow[] {
  if (attached.length === 0) return candidates.slice(0, SUGGESTION_LIMIT);
  const held = new Set(attached.map((row) => row.id));
  return [...attached, ...candidates.filter((row) => !held.has(row.id)).slice(0, 1)];
}

/** #806: what the receipts come to in the payment's currency, one in another currency through its day's rate; null
 *  when one of them has no total known or no rate: never summed as nothing */
export function markedSum(rows: readonly ReceiptRow[], currency: string, convert: ConvertOnDay): number | null {
  let sum = 0;
  for (const row of rows) {
    const total = knownTotal(row);
    const ask = total === null ? null : receiptAsk({ date: row.date, totalCents: total, currency: row.currency }, currency, convert);
    if (!ask) return null;
    sum += ask.cents;
  }
  return sum;
}

/** why receipts have no sum: one of them states no total, or each does and one is in a currency without a rate */
export function markedGap(rows: readonly ReceiptRow[], currency: string, convert: ConvertOnDay): 'total' | 'rate' | null {
  if (rows.some((row) => knownTotal(row) === null)) return 'total';
  return markedSum(rows, currency, convert) === null ? 'rate' : null;
}

/** unknown here (another space's row) = nothing; the picker's note counts instead */
export function describeTxFor(
  txs: readonly SpaceTx[] | undefined,
  lang: Lang,
  currency: string,
): (txId: string) => string | undefined {
  return (txId) => {
    const tx = txs?.find((row) => row.id === txId);
    if (!tx) return undefined;
    const day = localDate(tx.date).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' });
    return `${day} · ${txTitle(tx)} · ${fmtCents(tx.amountCents, tx.currency || currency, lang)}`;
  };
}

export function attachedElsewhere(attachedTo: ReadonlyMap<string, readonly string[]> | undefined, txId: string): Map<string, string[]> {
  const elsewhere = new Map<string, string[]>();
  for (const [receiptId, txIds] of attachedTo ?? []) {
    const others = txIds.filter((id) => id !== txId);
    if (others.length > 0) elsewhere.set(receiptId, others);
  }
  return elsewhere;
}

const PHOTO = 'photo';

/** the name a receipt goes by in a list: its shop, and a picture no shop was read from the word for a photo (`photo`,
 *  in the language shown) */
export const receiptName = (receipt: Pick<ReceiptRow, 'merchant' | 'source'>, photo: string): string =>
  receipt.merchant ?? (receipt.source === PHOTO ? photo : partyName(receipt.source));

export function receiptParties(rows: readonly ReceiptRow[], photo: string): { source: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const row of rows) {
    // pictures come from any shop: the first one's shop would name them all
    if (!seen.has(row.source)) seen.set(row.source, row.source === PHOTO ? photo : receiptName(row, photo));
  }
  return [...seen].map(([source, label]) => ({ source, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/** merchant, item names and the amount's digits are all searchable (the Fetched receipts screen's rule) */
function receiptMatches(receipt: ReceiptRow, q: string, amountQ: string | null): boolean {
  const text = `${receipt.merchant ?? ''} ${partyName(receipt.source)} ${(receipt.items ?? []).map((i) => i.name).join(' ')}`.toLowerCase();
  if (text.includes(q)) return true;
  // a total not known holds no digits to find
  return !!amountQ && receipt.totalCents !== null && String(Math.abs(receipt.totalCents)).includes(amountQ);
}

export function receiptFilter(query: string, source: string | null): (row: ReceiptRow) => boolean {
  const q = query.trim().toLowerCase();
  const digits = q.replaceAll(/[\s.,€+-]/g, '');
  const amountQ = /^\d+$/.test(digits) && digits.length > 0 ? digits : null;
  return (row) => (source === null || row.source === source) && (!q || receiptMatches(row, q, amountQ));
}

export function filterReceipts(rows: readonly ReceiptRow[], query: string, source: string | null): ReceiptRow[] {
  return rows.filter(receiptFilter(query, source)).sort((a, b) => b.date.localeCompare(a.date));
}
