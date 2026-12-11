import type { LineCat, ReceiptItem, ReceiptPick, TxSplit, TxSplitCat, TxType } from '@/db/types';
import { isOtherSub } from './catalog';
import type { Cat, Catalog } from './catalog';
import { LOCKED_MAIN_IDS, REIMBURSED_ID, UNCATEGORIZED_ID, specialCatType } from './categories';
import { lineCatOf } from './receiptLineCats';
import { inOtherCurrency, receiptAsk, settles } from './storeReceipts';
import type { ConvertOnDay } from './storeReceipts';
import { largestRemainder } from './txSlices';

type LineCats = Readonly<Record<string, LineCat>>;

export interface ReceiptLine {
  /** the line's place among the receipt's items: two identical lines are two lines */
  index: number;
  name: string;
  printedCents: number;
  /** what was paid for it: its own discount and its share of the receipt's discount lines taken off */
  paidCents: number;
}

/** a discount the shop states on a line is that line's alone */
const ownCents = (item: ReceiptItem): number => Math.max(0, item.totalCents + Math.min(0, item.discountCents ?? 0));

// floor, then a cent each to the largest remainders, ties to the earlier line. Whole numbers throughout: a float's
// remainder can rank an exact tie against the earlier line
function shareOut(weights: readonly number[], target: number): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const shares = weights.map((weight) => Math.floor((weight * target) / total));
  const rests = weights.map((weight, at) => weight * target - shares[at] * total);
  let left = target - shares.reduce((sum, share) => sum + share, 0);
  for (const at of [...weights.keys()].sort((a, b) => rests[b] - rests[a] || a - b)) {
    if (left <= 0) break;
    shares[at] += 1;
    left -= 1;
  }
  return shares;
}

/** takes up to `cents` off the lines at `at`, by what is left of each; answers what it took */
function takeOff(left: number[], at: readonly number[], cents: number): number {
  const take = Math.min(cents, at.reduce((sum, line) => sum + left[line], 0));
  if (take <= 0) return 0;
  const shares = shareOut(at.map((line) => left[line]), take);
  at.forEach((line, n) => {
    left[line] -= shares[n];
  });
  return take;
}

interface Cost {
  item: ReceiptItem;
  index: number;
}

// deposits come back and fees are no goods, so a discount lowers the products; only a receipt without any product
// left spreads it over what remains
function takersOf(costs: readonly Cost[], left: readonly number[]): number[] {
  const products = costs.flatMap(({ item }, at) => (!item.kind && left[at] > 0 ? [at] : []));
  return products.length > 0 ? products : costs.flatMap((_, at) => (left[at] > 0 ? [at] : []));
}

/** the product lines a discount line names, when the reader could tell and the line is still the one it was told about */
function namedTargets(receipt: { items: readonly ReceiptItem[]; lineCats?: LineCats }, index: number, costs: readonly Cost[], takers: readonly number[]): number[] {
  const { kind } = receipt.items[index];
  // a deposit or fee handed back (returned bottles) lowers what was paid, not what any one product cost
  if (kind === 'deposit' || kind === 'fee') return [];
  const off = lineCatOf(receipt, index)?.off;
  if (!Array.isArray(off)) return [];
  const named = new Set(off);
  return takers.filter((at) => named.has(costs[at].index));
}

// a discount is no line: it comes off the others so the paid values add up to what the receipt charged. What a
// discount cannot take from the products it names it takes from the whole receipt, and no line goes below nothing
export function receiptLines(items: readonly ReceiptItem[] | undefined, lineCats?: LineCats): ReceiptLine[] {
  const all = items ?? [];
  const costs = all.flatMap((item, index) => (item.totalCents > 0 ? [{ item, index }] : []));
  if (costs.length === 0) return [];
  const left = costs.map(({ item }) => ownCents(item));
  const takers = takersOf(costs, left);
  let wide = 0;
  all.forEach((item, index) => {
    if (item.totalCents >= 0) return;
    const targets = namedTargets({ items: all, lineCats }, index, costs, takers);
    wide += -item.totalCents - takeOff(left, targets, -item.totalCents);
  });
  const rest = wide - takeOff(left, takers, wide);
  const others = costs.flatMap((_, at) => (takers.includes(at) ? [] : [at]));
  takeOff(left, others, rest);
  return costs.map(({ item, index }, at) => ({ index, name: item.name, printedCents: item.totalCents, paidCents: left[at] }));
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

export interface ReceiptBalance {
  /** paid on the lines filed under a category */
  categorised: number;
  /** paid on the lines under none: what stays with the payment's own category */
  uncategorised: number;
  /** of the two, what deposits and fees hold */
  deposits: number;
  fees: number;
  /** what came off the printed prices: discounts stated on a line and the receipt's own discount lines */
  discounts: number;
  /** what the lines add up to as printed, each with its own discount */
  sum: number;
  /** what was paid on the lines is that sum, nothing lost or made up, and the sum is the receipt's total */
  ok: boolean;
}

/** `chosen`: the category each line is filed under in a space (absent = the reader's answers as they stand) */
export function receiptBalance(
  receipt: { totalCents: number; items?: readonly ReceiptItem[]; lineCats?: LineCats },
  chosen?: ReadonlyMap<number, string>,
): ReceiptBalance {
  const balance = { categorised: 0, uncategorised: 0, deposits: 0, fees: 0, discounts: 0 };
  for (const line of receiptLines(receipt.items, receipt.lineCats)) {
    const { kind } = (receipt.items ?? [])[line.index];
    const catId = chosen ? chosen.get(line.index) : lineCatOf(receipt, line.index)?.k;
    balance[catId ? 'categorised' : 'uncategorised'] += line.paidCents;
    if (kind === 'deposit') balance.deposits += line.paidCents;
    if (kind === 'fee') balance.fees += line.paidCents;
    balance.discounts += line.printedCents - line.paidCents;
  }
  const sum = (receipt.items ?? []).reduce((total, item) => total + item.totalCents + (item.discountCents ?? 0), 0);
  const ok = balance.categorised + balance.uncategorised === sum && Math.abs(sum - receipt.totalCents) <= ADD_UP_TOLERANCE_CENTS;
  return { ...balance, sum, ok };
}

// #642: "not checked" reaches the app as reconciled false in two cases — the party's lines miss its stated total, or it
// stated no total and the sum of the lines stands in for it. Only the first is something to tell: the lines themselves say which
export function linesDisagree(receipt: { reconciled?: boolean; totalCents: number; items?: readonly ReceiptItem[]; lineCats?: LineCats }): boolean {
  if (receipt.reconciled !== false || !receipt.items?.length) return false;
  return Math.abs(receiptBalance(receipt).sum - receipt.totalCents) > ADD_UP_TOLERANCE_CENTS;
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

// a main as a whole is its catch-all — what pickers file and rows show as the main itself — so the reader gets it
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

/** bumped when what the reader is told about its list changes: every "none fits" said before is then asked again */
const READER_LIST_VERSION = 1;

function hash32(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

const saidOf = (cat: Cat): string => (cat.custom ? `${cat.id}:${cat.name ?? ''}` : cat.id);

// built-in categories count by id alone, so devices in other languages agree on the key; the person's own by their
// name too, since a renamed one reads as another category to the reader. A fixed order: a locale's would split devices
export function readerListKey(entries: readonly ReaderEntry[]): string {
  const said = entries.map((entry) => `${entry.id}=${entry.path.map(saidOf).join('/')}`);
  said.sort((a, b) => (a < b ? -1 : Number(a > b)));
  return hash32([READER_LIST_VERSION, ...said].join('\n'));
}

/** a receipt's answers per line name ('' = none fits) and the lists every '' was said for */
interface KeptAnswers {
  itemCats?: Readonly<Record<string, string>>;
  itemCatsFor?: readonly string[];
}

const saidNone = (cats: Readonly<Record<string, string>>, key: string): boolean => Object.hasOwn(cats, key) && cats[key] === '';

/** the answers that stand for this list: every category, and "none fits" only where it was said for it */
export function answersFor(receipt: KeptAnswers, listKey: string): [string, string][] {
  const holds = receipt.itemCatsFor?.includes(listKey) ?? false;
  return Object.entries(receipt.itemCats ?? {}).filter(([, catId]) => catId !== '' || holds);
}

/** enough for the spaces a person moves between, each with lists of its own */
const MAX_LISTS = 4;

/** a receipt's answers with what was found for this list; a "none fits" of another list not said again goes, so it is asked again */
export function answersWith(receipt: KeptAnswers, found: Readonly<Record<string, string>>, listKey: string): { itemCats: Record<string, string>; itemCatsFor: string[] } {
  const before = receipt.itemCats ?? {};
  // a "none fits" new to the receipt was said for this list alone
  const fresh = Object.entries(found).some(([key, catId]) => catId === '' && !saidNone(before, key));
  const lists = fresh ? [] : (receipt.itemCatsFor ?? []).filter((key) => key !== listKey);
  return { itemCats: { ...Object.fromEntries(answersFor(receipt, listKey)), ...found }, itemCatsFor: [listKey, ...lists].slice(0, MAX_LISTS) };
}

/** a product line without a category of its own: a discount, a deposit or a fee is never one to categorise */
const openProduct = (item: ReceiptItem): boolean => !item.kind && !item.catId && item.totalCents > 0;

/** the product lines of a receipt to ask a category for: nobody asked yet, or "none fits" was said for another list */
export function uncategorisedNames(receipt: KeptAnswers & { items?: readonly ReceiptItem[] }, listKey: string): string[] {
  const standing = new Set(answersFor(receipt, listKey).map(([key]) => key));
  return (receipt.items ?? []).filter((item) => openProduct(item) && !standing.has(itemKey(item.name))).map((item) => item.name);
}

/** the product lines the reader found no category for in this list — asking again would not change them */
export function noneFitLines(receipt: KeptAnswers & { items?: readonly ReceiptItem[] }, listKey: string): number {
  const none = new Set(answersFor(receipt, listKey).flatMap(([key, catId]) => (catId === '' ? [key] : [])));
  return (receipt.items ?? []).filter((item) => openProduct(item) && none.has(itemKey(item.name))).length;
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
  /** which lines each discount belongs to, as the reader said */
  lineCats?: LineCats;
  /** absent = the payment's own */
  currency?: string;
  /** the day whose rate a receipt in another currency is compared by */
  date?: string;
}

/** the receipt's lines in the payment's money, when the receipt says the payment's amount — to the cent, or through
 *  its day's rate inside the band the matcher allows */
function linesForPayment(receipt: FilingReceipt, currency: string | undefined, netCents: number, convert?: ConvertOnDay): ReceiptLine[] | null {
  if (!inOtherCurrency(receipt, currency)) return receipt.totalCents === netCents ? receiptLines(receipt.items, receipt.lineCats) : null;
  const ask = receipt.date ? receiptAsk({ ...receipt, date: receipt.date }, currency, convert) : null;
  return settles(ask, netCents) ? linesInPayment(receiptLines(receipt.items, receipt.lineCats), receipt.totalCents, netCents) : null;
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
