import type { ReceiptItem, ReceiptPick, TxSplit, TxSplitCat, TxType } from '@/db/types';
import { isOtherSub } from './catalog';
import type { Cat, Catalog } from './catalog';
import { LOCKED_MAIN_IDS, REIMBURSED_ID, UNCATEGORIZED_ID, specialCatType } from './categories';
import { inOtherCurrency, receiptAsk, settles } from './storeReceipts';
import type { ConvertOnDay } from './storeReceipts';
import { largestRemainder } from './txSlices';

export interface ReceiptLine {
  /** the line's place among the receipt's items: two identical lines are two lines */
  index: number;
  name: string;
  printedCents: number;
  /** what was paid for it: the receipt's discounts taken off in proportion */
  paidCents: number;
}

// #567: a discount is no line, it comes off the others by size so the paid values add up to what the receipt charged
export function receiptLines(items: readonly ReceiptItem[] | undefined): ReceiptLine[] {
  const all = items ?? [];
  // a discount the shop states on a line is that line's alone; the receipt's own discount lines are everyone's
  const costs = all
    .map((item, index) => ({ item, index, own: Math.max(0, item.totalCents + Math.min(0, item.discountCents ?? 0)) }))
    .filter(({ item }) => item.totalCents > 0);
  if (costs.length === 0) return [];
  const owed = costs.reduce((sum, { own }) => sum + own, 0);
  const off = Math.min(
    owed,
    all.reduce((sum, item) => sum - Math.min(0, item.totalCents), 0),
  );
  const paid = owed > 0 ? largestRemainder(costs.map(({ own }) => own), owed, owed - off) : costs.map(() => 0);
  return costs.map(({ item, index }, at) => ({ index, name: item.name, printedCents: item.totalCents, paidCents: paid[at] }));
}

// #712: a receipt in another currency than its payment is carried over in proportion — what its lines leave of the
// receipt they leave of the payment too, so the parts and the rest add up to the payment to the cent
export function linesInPayment(lines: readonly ReceiptLine[], receiptCents: number, paymentCents: number): ReceiptLine[] {
  const named = lines.reduce((sum, line) => sum + line.paidCents, 0);
  const base = receiptCents > 0 ? receiptCents : named;
  if (base <= 0) return [...lines];
  const paid = largestRemainder([...lines.map((line) => line.paidCents), Math.max(0, base - named)], base, paymentCents);
  return lines.map((line, at) => ({
    ...line,
    paidCents: paid[at],
    printedCents: paid[at] + Math.round(((line.printedCents - line.paidCents) * paymentCents) / base),
  }));
}

/** a cent, for a shop's own rounding */
const ADD_UP_TOLERANCE_CENTS = 1;

// #642: "not checked" reaches the app as reconciled false in two cases — the party's lines miss its stated total, or it
// stated no total and the sum of the lines stands in for it. Only the first is something to tell: the lines themselves say which
export function linesDisagree(receipt: { reconciled?: boolean; totalCents: number; items?: readonly ReceiptItem[] }): boolean {
  if (receipt.reconciled !== false || !receipt.items?.length) return false;
  const sum = receipt.items.reduce((total, item) => total + item.totalCents + (item.discountCents ?? 0), 0);
  return Math.abs(sum - receipt.totalCents) > ADD_UP_TOLERANCE_CENTS;
}

/** the same product under one key, however the shop spaces or capitalises its name */
export const itemKey = (name: string): string => name.toLocaleLowerCase().replace(/\s+/g, ' ').trim();

export type ItemMemory = ReadonlyMap<string, string>;

/** what the space's receipts were filed as, line by line — the later receipt's say wins */
export function itemMemoryOf(links: readonly { date: string; items?: ReceiptItem[]; picks?: Record<string, ReceiptPick[]> }[]): ItemMemory {
  const memory = new Map<string, string>();
  for (const link of [...links].sort((a, b) => a.date.localeCompare(b.date))) {
    for (const picks of Object.values(link.picks ?? {})) {
      for (const pick of picks) {
        const item = link.items?.[pick.line];
        if (item) memory.set(itemKey(item.name), pick.catId);
      }
    }
  }
  return memory;
}

/** #648: a fetched receipt's lines as its owner had them categorised; a line's own category (a read photo) stands */
export function categorisedItems(receipt: { items?: ReceiptItem[]; itemCats?: Record<string, string> }): ReceiptItem[] | undefined {
  const cats = receipt.itemCats;
  if (!receipt.items || !cats) return receipt.items;
  return receipt.items.map((item) => {
    const catId = item.catId || item.kind ? undefined : cats[itemKey(item.name)];
    return catId ? { ...item, catId } : item;
  });
}

/** a category the reader may answer with, and the categories its name is made of: the main, then the sub */
export interface ReaderEntry {
  id: string;
  path: readonly Cat[];
}

// #724: a main as a whole is its catch-all — what pickers file and rows show as the main itself — so the reader gets it
// under the main's own name, never the main's id (no picker offers that one); a product is never munni's bookkeeping
export function readerCategories(cats: Pick<Catalog, 'parents' | 'childrenOf'>): ReaderEntry[] {
  const entries: ReaderEntry[] = [];
  for (const main of cats.parents.filter((parent) => parent.txTypes.includes('expense') && !LOCKED_MAIN_IDS.has(parent.id))) {
    const subs = cats.childrenOf(main.id);
    if (subs.length === 0) entries.push({ id: main.id, path: [main] });
    for (const whole of subs.filter(isOtherSub)) entries.push({ id: whole.id, path: [main] });
    for (const sub of subs.filter((cat) => !isOtherSub(cat))) entries.push({ id: sub.id, path: [main, sub] });
  }
  return entries;
}

/** the product lines of a receipt that nobody asked a category for yet */
export function uncategorisedNames(receipt: { items?: ReceiptItem[]; itemCats?: Record<string, string> }): string[] {
  const asked = receipt.itemCats ?? {};
  return (receipt.items ?? []).filter((item) => !item.kind && !item.catId && item.totalCents > 0 && !(itemKey(item.name) in asked)).map((item) => item.name);
}

/** #567: what the person chose before outranks the reader's guess; a category that is gone suggests nothing */
export function suggestedCat(item: Pick<ReceiptItem, 'name' | 'catId'>, memory: ItemMemory, known: (catId: string) => boolean): string | undefined {
  const remembered = memory.get(itemKey(item.name));
  if (remembered && known(remembered)) return remembered;
  return item.catId && known(item.catId) ? item.catId : undefined;
}

/** `lines` are the items' own unless they were carried over into another currency */
export function suggestedPicks(
  items: readonly ReceiptItem[] | undefined,
  memory: ItemMemory,
  known: (catId: string) => boolean,
  lines: readonly ReceiptLine[] = receiptLines(items),
): ReceiptPick[] {
  const picks: ReceiptPick[] = [];
  for (const line of lines) {
    const catId = suggestedCat((items ?? [])[line.index], memory, known);
    if (catId) picks.push({ line: line.index, catId, amountCents: line.paidCents });
  }
  return picks;
}

export const picksTotal = (picks: readonly ReceiptPick[]): number => picks.reduce((sum, pick) => sum + pick.amountCents, 0);

// picks beyond the transaction's money are the caller's to refuse
export function picksSpread(picks: readonly ReceiptPick[], netCents: number, restCatId: string): TxSplitCat[] {
  const byCat = new Map<string, number>();
  for (const pick of picks) byCat.set(pick.catId, (byCat.get(pick.catId) ?? 0) + pick.amountCents);
  const rest = netCents - picksTotal(picks);
  if (rest > 0) byCat.set(restCatId, (byCat.get(restCatId) ?? 0) + rest);
  return [...byCat].filter(([, cents]) => cents > 0).map(([catId, amountCents]) => ({ catId, amountCents }));
}

export interface TxMoney {
  /** the amount without what was paid back: the friends' €75 of a €100 shop is not yours to categorise */
  netCents: number;
  settledCents: number;
  held: ReadonlyMap<string, number>;
  /** where money no line claims stays: the transaction's own category, when it is an ordinary one */
  restCatId: string;
}

export function txMoneyOf(tx: { amountCents: number; catId?: string; cats?: readonly TxSplitCat[] }): TxMoney {
  const cats = tx.cats ?? [];
  const settledCents = cats.filter((c) => c.catId === REIMBURSED_ID).reduce((sum, c) => sum + c.amountCents, 0);
  const netCents = Math.max(0, Math.abs(tx.amountCents) - settledCents);
  const own = tx.catId && tx.catId !== REIMBURSED_ID && !specialCatType(tx.catId) ? tx.catId : UNCATEGORIZED_ID;
  const held = new Map<string, number>();
  const real = cats.filter((c) => c.catId !== REIMBURSED_ID);
  if (real.length === 0) held.set(own, netCents);
  for (const entry of real) held.set(entry.catId, (held.get(entry.catId) ?? 0) + entry.amountCents);
  return { netCents, settledCents, held, restCatId: own };
}

export interface FilingPayment {
  amountCents: number;
  currency?: string;
  txType: TxType;
  catId?: string;
  cats?: readonly TxSplitCat[];
  splits?: readonly TxSplit[];
  linkedAccountId?: string;
}

export interface FilingReceipt {
  totalCents: number;
  items?: readonly ReceiptItem[];
  /** absent = the payment's own */
  currency?: string;
  /** the day whose rate a receipt in another currency is compared by */
  date?: string;
}

/** the receipt's lines in the payment's money, when the receipt says the payment's amount — to the cent, or through
 *  its day's rate inside the band the matcher allows */
function linesForPayment(receipt: FilingReceipt, currency: string | undefined, netCents: number, convert?: ConvertOnDay): ReceiptLine[] | null {
  if (!inOtherCurrency(receipt, currency)) return receipt.totalCents === netCents ? receiptLines(receipt.items) : null;
  const ask = receipt.date ? receiptAsk({ ...receipt, date: receipt.date }, currency, convert) : null;
  return settles(ask, netCents) ? linesInPayment(receiptLines(receipt.items), receipt.totalCents, netCents) : null;
}

// #567: a receipt stating the payment's own amount files it by its lines; a payment with a story of its own
// (parts, spread, counterparty, money paid back) is left alone; lines nobody can name need the payment's own category
export function receiptFiling(
  payment: FilingPayment,
  receipt: FilingReceipt | null | undefined,
  memory: ItemMemory,
  known: (catId: string) => boolean,
  convert?: ConvertOnDay,
): { cats: TxSplitCat[]; picks: ReceiptPick[] } | null {
  if (!receipt || payment.amountCents >= 0 || payment.txType !== 'expense') return null;
  if (payment.cats?.length || payment.splits?.length || payment.linkedAccountId) return null;
  const netCents = Math.abs(payment.amountCents);
  const lines = linesForPayment(receipt, payment.currency, netCents, convert);
  if (!lines) return null;
  const picks = suggestedPicks(receipt.items, memory, known, lines);
  const rest = netCents - picksTotal(picks);
  if (picks.length === 0 || rest < 0) return null;
  const { restCatId } = txMoneyOf(payment);
  if (rest > 0 && restCatId === UNCATEGORIZED_ID) return null;
  const cats = picksSpread(picks, netCents, restCatId);
  if (cats.length === 1 && cats[0].catId === payment.catId) return null;
  return { cats, picks };
}

// stored picks stand while the categories hold at least what each pick placed; a change by hand makes them history
export function picksStand(
  picks: readonly ReceiptPick[] | undefined,
  items: readonly ReceiptItem[] | undefined,
  held: ReadonlyMap<string, number>,
): boolean {
  if (!picks?.length) return false;
  const lines = new Set(receiptLines(items).map((line) => line.index));
  if (picks.some((pick) => !lines.has(pick.line))) return false;
  const placed = new Map<string, number>();
  for (const pick of picks) placed.set(pick.catId, (placed.get(pick.catId) ?? 0) + pick.amountCents);
  return [...placed].every(([catId, cents]) => (held.get(catId) ?? 0) >= cents);
}
