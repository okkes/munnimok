import type { FigureSure, LineCat, ReceiptItem, ReceiptPick, TxSplit, TxSplitCat, TxType } from '@/db/types';
import { isOtherSub } from './catalog';
import type { Catalog } from './catalog';
import { REIMBURSED_ID, UNCATEGORIZED_ID, specialCatType } from './categories';
import { lineCatOf } from './receiptLineCats';
import type { LineCatsOf } from './receiptLineCats';
import { preferredCat } from './linePreferences';
import type { LineReading, ShopOf } from './linePreferences';
import { inOtherCurrency, receiptAsk, settles } from './storeReceipts';
import type { ConvertOnDay } from './storeReceipts';
import { largestRemainder } from './splits';
import { exactSum } from './exactSum';
import type { SumPart } from './exactSum';

type LineCats = Readonly<Record<string, LineCat>>;

export interface ReceiptLine {
  /** the line's place among the receipt's items: two identical lines are two lines */
  index: number;
  name: string;
  printedCents: number;
  /** what it cost after its own discount, before the receipt's discount lines */
  ownCents: number;
  /** what was paid for it: its own discount and its share of the receipt's discount lines taken off */
  paidCents: number;
  /** a whole count of pieces above one: some of them may ship, and be charged, apart */
  pieces?: number;
  productId?: string;
}

type PricedItem = ReceiptItem & { totalCents: number };

/** #797: a line whose price is not known is kept for its name; it neither costs nor takes off anything here */
const priced = (item: ReceiptItem): item is PricedItem => typeof item.totalCents === 'number';

/** a discount the shop states on a line is that line's alone */
const afterOwnDiscount = (item: PricedItem): number => Math.max(0, item.totalCents + Math.min(0, item.discountCents ?? 0));

// a weighed or measured quantity is one thing: 0.75 kg never ships as pieces
const piecesOf = (item: ReceiptItem): number | undefined =>
  !item.unit && typeof item.qty === 'number' && Number.isInteger(item.qty) && item.qty > 1 ? item.qty : undefined;

/** takes up to `cents` off the lines at `at`, by what is left of each; answers what it took */
function takeOff(left: number[], at: readonly number[], cents: number): number {
  const take = Math.min(cents, at.reduce((sum, line) => sum + left[line], 0));
  if (take <= 0) return 0;
  const weights = at.map((line) => left[line]);
  const shares = largestRemainder(weights, weights.reduce((sum, weight) => sum + weight, 0), take);
  at.forEach((line, n) => {
    left[line] -= shares[n];
  });
  return take;
}

interface Cost {
  item: PricedItem;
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
  const costs = all.flatMap((item, index) => (priced(item) && item.totalCents > 0 ? [{ item, index }] : []));
  if (costs.length === 0) return [];
  const left = costs.map(({ item }) => afterOwnDiscount(item));
  const takers = takersOf(costs, left);
  let wide = 0;
  all.forEach((item, index) => {
    if (!priced(item) || item.totalCents >= 0) return;
    const targets = namedTargets({ items: all, lineCats }, index, costs, takers);
    wide += -item.totalCents - takeOff(left, targets, -item.totalCents);
  });
  const rest = wide - takeOff(left, takers, wide);
  const others = costs.flatMap((_, at) => (takers.includes(at) ? [] : [at]));
  takeOff(left, others, rest);
  return costs.map(({ item, index }, at) => {
    const line: ReceiptLine = { index, name: item.name, printedCents: item.totalCents, ownCents: afterOwnDiscount(item), paidCents: left[at] };
    const pieces = piecesOf(item);
    if (pieces !== undefined) line.pieces = pieces;
    if (item.productId) line.productId = item.productId;
    return line;
  });
}

/** a line whose price is not known, offered by its name for an amount a person types; a discount of no known size
 *  takes nothing to file */
export interface UnpricedLine {
  index: number;
  name: string;
}

export const unpricedLines = (items: readonly ReceiptItem[] | undefined): UnpricedLine[] =>
  (items ?? []).flatMap((item, index) => (!priced(item) && item.kind !== 'discount' ? [{ index, name: item.name }] : []));

// #712: a receipt in another currency than its payment is carried over in proportion — what its lines leave of the
// receipt they leave of the payment too, so the parts and the rest add up to the payment to the cent
// a total not known (null) carries them over in proportion to the lines alone
export function linesInPayment(lines: readonly ReceiptLine[], receiptCents: number | null, paymentCents: number): ReceiptLine[] {
  const named = lines.reduce((sum, line) => sum + line.paidCents, 0);
  const base = receiptCents !== null && receiptCents > 0 ? receiptCents : named;
  if (base <= 0) return [...lines];
  const paid = largestRemainder([...lines.map((line) => line.paidCents), Math.max(0, base - named)], base, paymentCents);
  return lines.map((line, at) => ({
    ...line,
    paidCents: paid[at],
    printedCents: paid[at] + Math.round(((line.printedCents - line.paidCents) * paymentCents) / base),
    ownCents: paid[at] + Math.round(((line.ownCents - line.paidCents) * paymentCents) / base),
  }));
}

export interface LineAmount {
  index: number;
  /** what the line files on this payment */
  cents: number;
  /** files less than was paid for it */
  lowered: boolean;
  /** no part of this payment: munni is certain of it, or the person took it out */
  scratched: boolean;
}

/** fits: the lines add up to no more than the payment. certain: only one choice of lines makes the payment exactly.
 *  unclear: none or several do. chosen: the person said which lines are out */
export type FitNote = 'fits' | 'certain' | 'unclear' | 'chosen';

export interface LineFit {
  lines: LineAmount[];
  /** what the lines add up to beyond the payment: all of them, or those the person left in */
  overCents: number;
  /** the receipt's lines add up to more than the payment: lines can be taken out */
  over: boolean;
  note: FitNote;
}

const sumOf = (cents: readonly number[]): number => cents.reduce((sum, each) => sum + each, 0);

/** every line its share of `whole`, to the cent */
const sharesOf = (cents: readonly number[], whole: number): number[] => {
  const sum = sumOf(cents);
  return sum > 0 ? largestRemainder(cents, sum, whole) : cents.map(() => 0);
};

/** a line worth nothing on the receipt is never part of a payment's search, and never struck */
const free = (line: ReceiptLine): boolean => line.paidCents <= 0;

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

// two lines of one product at one price are interchangeable: choosing either is one answer, not two
const sameProduct = (a: ReceiptLine, b: ReceiptLine): boolean =>
  (a.productId !== undefined && a.productId === b.productId) || sameName(a.name, b.name);

interface Fold extends SumPart {
  /** places in the lines, top first: the upper ones are taken first */
  at: number[];
  /** pieces per line: 1 = whole lines */
  pieces: number;
}

function foldsOf(lines: readonly ReceiptLine[], amountOf: (line: ReceiptLine) => number): Fold[] {
  const folds: Fold[] = [];
  lines.forEach((line, at) => {
    const cents = amountOf(line);
    if (free(line) || cents <= 0) return;
    const pieces = line.pieces !== undefined && cents % line.pieces === 0 ? line.pieces : 1;
    const unit = cents / pieces;
    const fold = folds.find((f) => f.cents === unit && f.pieces === pieces && sameProduct(lines[f.at[0]], line));
    if (fold) {
      fold.at.push(at);
      fold.most += pieces;
    } else folds.push({ cents: unit, most: pieces, at: [at], pieces });
  });
  return folds;
}

/** by place in the lines: how many of its pieces a line is in the payment for (a whole line is all its pieces) */
function takenOf(lines: readonly ReceiptLine[], folds: readonly Fold[], counts: readonly number[]): number[] {
  const taken = lines.map(() => 0);
  folds.forEach((fold, n) => {
    let left = counts[n];
    for (const at of fold.at) {
      const take = Math.min(left, fold.pieces);
      left -= take;
      taken[at] = fold.pieces === 1 ? take * (lines[at].pieces ?? 1) : take;
    }
  });
  return taken;
}

interface Reading {
  amountOf: (line: ReceiptLine) => number;
  target: number;
  /** what the chosen lines carry between them: a discount that came off this payment */
  carry: number;
}

interface Answer {
  /** by place in the lines, as `takenOf` */
  taken: number[];
  cents: number[];
}

/** none: no choice makes the target; unclear: several do, or the search is beyond its bounds */
function answerOf(lines: readonly ReceiptLine[], reading: Reading): Answer | 'none' | 'unclear' {
  const folds = foldsOf(lines, reading.amountOf);
  const found = exactSum(folds, reading.target);
  if (found === null || found.ways === 2) return 'unclear';
  if (found.ways === 0) return 'none';
  const taken = takenOf(lines, folds, found.counts);
  const base = lines.map((line, at) => (reading.amountOf(line) * taken[at]) / (line.pieces ?? 1));
  const carried = reading.carry > 0 ? sharesOf(base, reading.carry) : base.map(() => 0);
  return { taken, cents: base.map((cents, at) => cents - carried[at]) };
}

// #808, the owner: strike lines only when one choice of them makes the payment to the cent. A receipt-wide discount
// came off a shipment nobody names, so it is read three ways: none of it here, all of it here, or spread as on the receipt
function certainAnswer(lines: readonly ReceiptLine[], whole: number): Answer | null {
  const discount = sumOf(lines.map((line) => line.ownCents)) - sumOf(lines.map((line) => line.paidCents));
  const readings: Reading[] = [{ amountOf: (line) => line.ownCents, target: whole, carry: 0 }];
  if (discount > 0) {
    readings.push(
      { amountOf: (line) => line.ownCents, target: whole + discount, carry: discount },
      { amountOf: (line) => line.paidCents, target: whole, carry: 0 },
    );
  }
  let only: Answer | null = null;
  for (const reading of readings) {
    const found = answerOf(lines, reading);
    if (found === 'unclear') return null;
    if (found === 'none') continue;
    if (only && only.taken.join() !== found.taken.join()) return null;
    only ??= found;
  }
  return only;
}

interface Fitted {
  cents: number[];
  struck: ReadonlySet<number>;
  overCents: number;
  note: FitNote;
}

function chosenFit(lines: readonly ReceiptLine[], whole: number, out: ReadonlySet<number>): Fitted {
  const kept = lines.map((line) => (out.has(line.index) ? 0 : line.paidCents));
  const sum = sumOf(kept);
  const struck = new Set(lines.filter((line) => out.has(line.index) && !free(line)).map((line) => line.index));
  return { cents: sum <= whole ? kept : sharesOf(kept, whole), struck, overCents: Math.max(0, sum - whole), note: 'chosen' };
}

function readFit(lines: readonly ReceiptLine[], whole: number, overCents: number): Fitted {
  const answer = certainAnswer(lines, whole);
  if (!answer) return { cents: sharesOf(lines.map((line) => line.paidCents), whole), struck: new Set(), overCents, note: 'unclear' };
  const struck = new Set(lines.filter((line, at) => answer.taken[at] === 0 && !free(line)).map((line) => line.index));
  return { cents: answer.cents, struck, overCents, note: 'certain' };
}

/** a line's amount is never typed: it is what was paid for it, fitted to the payment. `netCents` is what the payment
 *  has to file, `settledCents` what of it was paid back; `out` the lines the person took out, null while munni reads
 *  them. The lines never add up to more than `netCents` */
export function lineAmounts(lines: readonly ReceiptLine[], netCents: number, settledCents: number, out: ReadonlySet<number> | null): LineFit {
  const paid = lines.map((line) => line.paidCents);
  const whole = netCents + settledCents;
  const receiptOver = sumOf(paid) - whole;
  let fit: Fitted = { cents: paid, struck: new Set(), overCents: 0, note: 'fits' };
  if (receiptOver > 0) fit = out ? chosenFit(lines, whole, out) : readFit(lines, whole, receiptOver);
  // money paid back is a part of the whole shop: every line keeps its share of what is yours
  const cents = settledCents > 0 ? largestRemainder([...fit.cents, whole - sumOf(fit.cents)], whole, netCents) : fit.cents;
  return {
    lines: lines.map((line, at) => {
      const scratched = fit.struck.has(line.index);
      return { index: line.index, cents: scratched ? 0 : cents[at], lowered: !scratched && cents[at] < line.paidCents, scratched };
    }),
    overCents: fit.overCents,
    over: receiptOver > 0,
    note: fit.note,
  };
}

/** reopened on stored picks: munni's reading stands where it still gives what each pick filed; otherwise the person
 *  changed the lines, and those without a pick were out */
export function reopenedOut(lines: readonly ReceiptLine[], picks: readonly ReceiptPick[], fit: LineFit): ReadonlySet<number> | null {
  if (!fit.over) return null;
  const filed = new Map(picks.map((pick) => [pick.line, pick.amountCents]));
  if (fit.lines.every((line) => !filed.has(line.index) || (!line.scratched && filed.get(line.index) === line.cents))) return null;
  return new Set(lines.filter((line) => !free(line) && !filed.has(line.index)).map((line) => line.index));
}

/** #718, the owner's rule: what no line claims joins the Other of the one main every filed line belongs to; lines of
 *  several mains, or a main without an Other, leave it Uncategorized for the person to settle on the transaction */
export function leftoverCat(picks: readonly Pick<ReceiptPick, 'catId'>[], cats: Pick<Catalog, 'byId' | 'childrenOf'>): string {
  const mains = new Set(
    picks.map((pick) => {
      const cat = cats.byId(pick.catId);
      return cat.parentId ?? cat.id;
    }),
  );
  if (mains.size !== 1) return UNCATEGORIZED_ID;
  const [main] = mains;
  return cats.childrenOf(main).find(isOtherSub)?.id ?? UNCATEGORIZED_ID;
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
  receipt: { totalCents: number | null; items?: readonly ReceiptItem[]; lineCats?: LineCats },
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
  const sum = (receipt.items ?? []).filter(priced).reduce((total, item) => total + item.totalCents + (item.discountCents ?? 0), 0);
  const ok = balance.categorised + balance.uncategorised === sum && receipt.totalCents !== null && Math.abs(sum - receipt.totalCents) <= ADD_UP_TOLERANCE_CENTS;
  return { ...balance, sum, ok };
}

// #642: "not checked" reaches the app as reconciled false in two cases — the party's lines miss its stated total, or it
// stated no total and the sum of the lines stands in for it. Only the first is something to tell: the lines themselves say which.
// #797: a total worked out or not known, or a line without its price, was never checked: there is nothing to tell
export function linesDisagree(receipt: {
  reconciled?: boolean;
  totalCents: number | null;
  totalSure?: FigureSure;
  items?: readonly ReceiptItem[];
  lineCats?: LineCats;
}): boolean {
  const { totalCents } = receipt;
  if (receipt.reconciled !== false || !receipt.items?.length || totalCents === null || receipt.totalSure === 'est') return false;
  if (!receipt.items.every(priced)) return false;
  return Math.abs(receiptBalance(receipt).sum - totalCents) > ADD_UP_TOLERANCE_CENTS;
}

// a line's suggestion is what a person of this space corrected such a line to, else what the reader said of this
// receipt's line. What was filed without a correction says nothing, nor does a category the space does not hold
export function suggestedCat(receipt: LineCatsOf & ShopOf, index: number, reading: LineReading): string | undefined {
  const item = receipt.items?.[index];
  const preferred = item && preferredCat(receipt, item, reading);
  if (preferred) return preferred;
  const said = lineCatOf(receipt, index);
  return said?.s === 'cat' && said.k && reading.known(said.k) ? said.k : undefined;
}

/** `lines` are the items' own unless they were carried over into another currency */
export function suggestedPicks(
  receipt: LineCatsOf & ShopOf,
  reading: LineReading,
  lines: readonly ReceiptLine[] = receiptLines(receipt.items, receipt.lineCats),
): ReceiptPick[] {
  const picks: ReceiptPick[] = [];
  for (const line of lines) {
    const catId = suggestedCat(receipt, line.index, reading);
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

export interface FilingReceipt extends ShopOf {
  /** null = not known: such a receipt files nothing by itself */
  totalCents: number | null;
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
  if (receipt.totalCents === null) return null;
  if (!inOtherCurrency(receipt, currency)) return receipt.totalCents === netCents ? receiptLines(receipt.items, receipt.lineCats) : null;
  const ask = receipt.date ? receiptAsk({ ...receipt, date: receipt.date }, currency, convert) : null;
  return settles(ask, netCents) ? linesInPayment(receiptLines(receipt.items, receipt.lineCats), receipt.totalCents, netCents) : null;
}

/** a payment with a story of its own (parts, spread, counterparty, money paid back) is left alone */
const fileable = (payment: FilingPayment): boolean =>
  payment.amountCents < 0 && payment.txType === 'expense' && !payment.cats?.length && !payment.splits?.length && !payment.linkedAccountId;

/** the payment's categories from the picks: lines nobody can name need the payment's own category */
function filingOf(payment: FilingPayment, picks: readonly ReceiptPick[]): TxSplitCat[] | null {
  const netCents = Math.abs(payment.amountCents);
  const rest = netCents - picksTotal(picks);
  if (picks.length === 0 || rest < 0) return null;
  const { restCatId } = txMoneyOf(payment);
  if (rest > 0 && restCatId === UNCATEGORIZED_ID) return null;
  const cats = picksSpread(picks, netCents, restCatId);
  return cats.length === 1 && cats[0].catId === payment.catId ? null : cats;
}

// #567: a receipt stating the payment's own amount files it by its lines
export function receiptFiling(
  payment: FilingPayment,
  receipt: FilingReceipt | null | undefined,
  reading: LineReading,
  convert?: ConvertOnDay,
): { cats: TxSplitCat[]; picks: ReceiptPick[] } | null {
  if (!receipt || !fileable(payment)) return null;
  const lines = linesForPayment(receipt, payment.currency, Math.abs(payment.amountCents), convert);
  if (!lines) return null;
  const picks = suggestedPicks(receipt, reading, lines);
  const cats = filingOf(payment, picks);
  return cats ? { cats, picks } : null;
}

// #806: several receipts file the payment when together they state its amount to the cent, every one in its own
// currency; one receipt keeps its own rule, a rate included
export function receiptsFiling(
  payment: FilingPayment,
  receipts: readonly FilingReceipt[],
  reading: LineReading,
  convert?: ConvertOnDay,
): { cats: TxSplitCat[]; picks: ReceiptPick[][] } | null {
  if (receipts.length <= 1) {
    const one = receiptFiling(payment, receipts[0], reading, convert);
    return one ? { cats: one.cats, picks: [one.picks] } : null;
  }
  if (!fileable(payment) || receipts.some((receipt) => receipt.totalCents === null || inOtherCurrency(receipt, payment.currency))) return null;
  if (sumOf(receipts.map((receipt) => receipt.totalCents ?? 0)) !== Math.abs(payment.amountCents)) return null;
  const picks = receipts.map((receipt) => suggestedPicks(receipt, reading));
  const cats = filingOf(payment, picks.flat());
  return cats ? { cats, picks } : null;
}

// stored picks stand while the categories hold at least what each pick placed; a change by hand makes them history
export function picksStand(
  picks: readonly ReceiptPick[] | undefined,
  items: readonly ReceiptItem[] | undefined,
  held: ReadonlyMap<string, number>,
): boolean {
  return picksStandAll([{ picks, items }], held);
}

const namesItsLines = (picks: readonly ReceiptPick[], items: readonly ReceiptItem[] | undefined): boolean => {
  const lines = new Set([...receiptLines(items), ...unpricedLines(items)].map((line) => line.index));
  return picks.every((pick) => lines.has(pick.line));
};

/** #806: the picks of every receipt on one payment stand together: each names lines its receipt still has, and the
 *  payment's categories hold what all of them placed */
export function picksStandAll(
  sets: readonly { picks: readonly ReceiptPick[] | undefined; items: readonly ReceiptItem[] | undefined }[],
  held: ReadonlyMap<string, number>,
): boolean {
  if (!sets.some((set) => set.picks?.length)) return false;
  if (!sets.every((set) => namesItsLines(set.picks ?? [], set.items))) return false;
  const placed = new Map<string, number>();
  for (const pick of sets.flatMap((set) => set.picks ?? [])) placed.set(pick.catId, (placed.get(pick.catId) ?? 0) + pick.amountCents);
  return [...placed].every(([catId, cents]) => (held.get(catId) ?? 0) >= cents);
}
