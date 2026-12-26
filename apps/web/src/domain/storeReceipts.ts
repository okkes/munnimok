import { titleLikeness } from './entryMatch';
import { daysApart } from './rowMatch';
import { parseCents } from '@/lib/money';
import { minorOfMajor } from '@/domain/currency';
import type { FigureSure, ReceiptItem, ReceiptPayment, ReceiptRow, TxView } from '@/db/types';

/** merchant fingerprints keyed by connector provider id */
const STORE_MERCHANT: Partial<Record<string, RegExp>> = {
  ah: /albert\s*heijn|\bah\b/i,
  jumbo: /jumbo/i,
  lidl: /lidl/i,
  bol: /bol\.com|\bbol\b/i,
  coolblue: /coolblue/i,
  'mediamarkt-nl': /media\s*markt/i,
  // the card statement abbreviates it: "AMZN Mktp NL"
  'amazon-nl': /amazon|\bamzn\b/i,
};

/** admin-curated catalog patterns win over the bundled ones so matching improves without releases (R9) */
let catalogStorePatterns: Partial<Record<string, RegExp>> = {};

export function setCatalogStorePatterns(rules: readonly { id: string; patterns: string[] }[]): void {
  const next: Partial<Record<string, RegExp>> = {};
  // the document is whatever the operator published: a rule in another shape is skipped, it never stops the app's start
  const listed: typeof rules = Array.isArray(rules) ? rules : [];
  for (const rule of listed) {
    try {
      const parts = rule.patterns.map((p) => p.trim()).filter(Boolean);
      if (parts.length === 0) continue;
      next[rule.id] = new RegExp(parts.join('|'), 'i');
    } catch {
      // a broken operator pattern must never break matching
    }
  }
  catalogStorePatterns = next;
}

export interface MatchableReceipt {
  id: string;
  /** 'photo', or the connector provider id that fetched it */
  source: string;
  date: string;
  /** null = not known: such a receipt is never matched by its amount */
  totalCents: number | null;
  /** ISO; absent = the payment's it is matched with (see `receiptCurrency`) */
  currency?: string;
  payment?: ReceiptPayment;
  merchant?: string;
}

/** #797: a receipt's total as far as it is known; a photo kept before this kept 0 for "nobody gave an amount yet" */
export function knownTotal(receipt: { source: string; totalCents: number | null }): number | null {
  const cents = receipt.totalCents;
  // a row that came without the field at all is read as not known too
  if (typeof cents !== 'number') return null;
  return receipt.source === 'photo' && cents <= 0 ? null : cents;
}

/** the one rule for which receipts munni puts forward by itself: a cancelled order is no purchase, so it is listed and
 *  linked by hand alone. An order under way, refunded or in an unknown state is offered, and says so */
export const offeredByItself = (receipt: { orderState?: ReceiptRow['orderState'] }): boolean => receipt.orderState !== 'cancelled';

export type AccountTailOf = (tx: TxView) => string | undefined;

/** cents of one currency in another at a given day's rate; null when no rate is known */
export type ConvertOnDay = (cents: number, from: string, to: string, date: string) => number | null;

/** days between a receipt and the payment the matcher proposes it for */
export const MATCH_DAYS = 2;
// #712: a card payment abroad is booked at the bank's own rate, not the ECB reference, mostly with a surcharge on top
/** how far under the receipt's converted total its payment may lie: a bank rate a little kinder than the reference */
export const FOREIGN_UNDER = 0.02;
/** how far over it: the bank's margin on the rate plus a card surcharge */
export const FOREIGN_OVER = 0.05;

/** the one rule for the currency a receipt's figures are in: its own; a row that names none (older photos and scans) is
 *  in the payment it is on or is offered for, and one on no payment in the space's */
export const receiptCurrency = (receipt: { currency?: string }, paymentCurrency: string | undefined, spaceCurrency: string): string =>
  receipt.currency ?? paymentCurrency ?? spaceCurrency;

/** against the payment it is on or is offered for (`currency`): a receipt that names none is in that payment's */
export const inOtherCurrency = (receipt: { currency?: string }, currency: string | undefined): boolean =>
  !!receipt.currency && !!currency && receipt.currency !== currency;

/** the day whose rate a receipt is compared by against money in `currency`: none where it is in that currency, or not asked */
export const rateDaysOf = (receipt: { date: string; currency?: string } | null | undefined, currency: string | undefined, asked = true): string[] =>
  asked && receipt && inOtherCurrency(receipt, currency) ? [receipt.date] : [];

/** a receipt's total where it is in another currency than the payment: its lines are then carried over in proportion
 *  (null: in another currency with no total known, so in proportion to the lines themselves) */
export const foreignTotal = (receipt: { totalCents: number | null; currency?: string } | null | undefined, currency: string | undefined): number | null | undefined =>
  receipt && inOtherCurrency(receipt, currency) ? receipt.totalCents : undefined;

/** what a receipt asks of a payment in one currency: the amounts that may hold it, and its total in that currency */
export interface ReceiptAsk {
  cents: number;
  low: number;
  high: number;
  /** through the receipt day's rate: never to the cent, the band is all there is */
  converted: boolean;
}

/** null when the receipt's total is not known, or it is in another currency and no rate is known: it asks nothing it
 *  can be told by */
export function receiptAsk(receipt: Pick<MatchableReceipt, 'date' | 'totalCents' | 'currency'>, currency: string | undefined, convert?: ConvertOnDay): ReceiptAsk | null {
  const total = receipt.totalCents;
  // #797: found by its shop and day alone, and attached by hand
  if (typeof total !== 'number') return null;
  const from = receipt.currency;
  if (!from || !currency || from === currency) {
    // a till rounds: two hundredths of the major unit, at least the one minor unit a currency without decimals has
    const slack = Math.max(1, minorOfMajor(0.02, currency ?? from));
    return { cents: total, low: total - slack, high: total + slack, converted: false };
  }
  const cents = convert?.(total, from, currency, receipt.date) ?? null;
  if (cents === null || cents <= 0) return null;
  return { cents, low: Math.ceil(cents * (1 - FOREIGN_UNDER)), high: Math.floor(cents * (1 + FOREIGN_OVER)), converted: true };
}

/** the payment's cost is what the receipt says: to the cent in its own currency, inside the band through a rate */
export const settles = (ask: ReceiptAsk | null, costCents: number): boolean =>
  !!ask && (ask.converted ? costCents >= ask.low && costCents <= ask.high : costCents === ask.cents);

const within = (ask: ReceiptAsk | null, costCents: number): boolean => !!ask && costCents >= ask.low && costCents <= ask.high;

type AskIn = (currency: string | undefined) => ReceiptAsk | null;

/** one ask per currency the payments come in: a rate is looked up once per receipt, not once per payment */
function asksOf(receipt: MatchableReceipt, convert?: ConvertOnDay): AskIn {
  const memo = new Map<string, ReceiptAsk | null>();
  return (currency) => {
    const key = currency ?? '';
    let ask = memo.get(key);
    if (ask === undefined) {
      ask = receiptAsk(receipt, currency, convert);
      memo.set(key, ask);
    }
    return ask;
  };
}

const dayNumber = (date: string): number => Math.round(Date.parse(date) / 86_400_000);

type DatedPayment = Pick<TxView, 'date' | 'currency' | 'amountCents' | 'deleted'>;
type DatedReceipt = Pick<MatchableReceipt, 'date' | 'currency'>;

function outgoingCurrenciesByDay(payments: readonly DatedPayment[]): Map<number, Set<string>> {
  const byDay = new Map<number, Set<string>>();
  for (const tx of payments) {
    if (tx.deleted !== 0 || tx.amountCents >= 0 || !tx.currency) continue;
    const day = dayNumber(tx.date);
    byDay.set(day, (byDay.get(day) ?? new Set()).add(tx.currency));
  }
  return byDay;
}

function meetsOtherCurrency(receipt: DatedReceipt, byDay: ReadonlyMap<number, ReadonlySet<string>>, windowDays: number): boolean {
  const day = dayNumber(receipt.date);
  for (let offset = -windowDays; offset <= windowDays; offset++) {
    for (const currency of byDay.get(day + offset) ?? []) if (currency !== receipt.currency) return true;
  }
  return false;
}

/** the days of the receipts in another currency than a payment near them: only those need their day's rate */
export function foreignReceiptDays(receipts: readonly DatedReceipt[], payments: readonly DatedPayment[], windowDays: number): string[] {
  const foreign = receipts.filter((receipt) => !!receipt.currency);
  if (foreign.length === 0) return [];
  const byDay = outgoingCurrenciesByDay(payments);
  return [...new Set(foreign.filter((receipt) => meetsOtherCurrency(receipt, byDay, windowDays)).map((receipt) => receipt.date))];
}

// R5: when the receipt's account tail matches at least one candidate the others drop out;
// when none matches (store cards vs IBAN tails vary) nobody is excluded
function applyPaymentFilter(
  receipt: MatchableReceipt,
  candidates: TxView[],
  tailOf?: AccountTailOf,
): TxView[] {
  const tail = receipt.payment?.accountTail;
  if (!tail || !tailOf) return candidates;
  const hits = candidates.filter((tx) => tailOf(tx)?.endsWith(tail));
  return hits.length > 0 ? hits : candidates;
}

function candidatesBy(receipt: MatchableReceipt, txs: readonly TxView[], askIn: AskIn, tailOf?: AccountTailOf): TxView[] {
  const base = txs
    .filter(
      (tx) =>
        tx.deleted === 0 &&
        tx.txType === 'expense' &&
        within(askIn(tx.currency), -tx.amountCents) &&
        daysApart(tx.date, receipt.date) <= MATCH_DAYS,
    )
    .sort((a, b) => scoreOf(receipt, b, askIn) - scoreOf(receipt, a, askIn));
  return applyPaymentFilter(receipt, base, tailOf);
}

/** design rule: amount ± 2 cents (another currency: the rate band), date ± 2 days, merchant as tiebreaker */
export function matchCandidates(
  receipt: MatchableReceipt,
  txs: readonly TxView[],
  tailOf?: AccountTailOf,
  convert?: ConvertOnDay,
): TxView[] {
  return candidatesBy(receipt, txs, asksOf(receipt, convert), tailOf);
}

/** the payments of one currency, cheapest first, whose cost lies inside the ask */
function costsWithin(rows: readonly TxView[], ask: ReceiptAsk | null): TxView[] {
  if (!ask) return [];
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (-rows[mid].amountCents < ask.low) lo = mid + 1;
    else hi = mid;
  }
  const near: TxView[] = [];
  for (let at = lo; at < rows.length && -rows[at].amountCents <= ask.high; at++) near.push(rows[at]);
  return near;
}

// #554: a lookup by cost instead of walking every row (receipts x rows grew with every month of history);
// hands back exactly the rows matchCandidates' amount rule lets through, per currency the payments come in
export function expensesByCost(txs: readonly TxView[]): (receipt: MatchableReceipt, convert?: ConvertOnDay) => TxView[] {
  const byCurrency = new Map<string, TxView[]>();
  for (const tx of txs) {
    if (tx.deleted !== 0 || tx.txType !== 'expense') continue;
    const rows = byCurrency.get(tx.currency);
    if (rows) rows.push(tx);
    else byCurrency.set(tx.currency, [tx]);
  }
  for (const rows of byCurrency.values()) rows.sort((a, b) => b.amountCents - a.amountCents);
  return (receipt, convert) => [...byCurrency].flatMap(([currency, rows]) => costsWithin(rows, receiptAsk(receipt, currency, convert)));
}

type NamedReceipt = Pick<MatchableReceipt, 'source' | 'merchant'>;
type PaymentText = Pick<TxView, 'merchant' | 'description'>;

/** the fingerprint a receipt's shop goes by: its connector's, or for a photo the known shop its printed name reads as */
function fingerprintOf(receipt: NamedReceipt): RegExp | undefined {
  if (receipt.source !== 'photo') return catalogStorePatterns[receipt.source] ?? STORE_MERCHANT[receipt.source];
  if (!receipt.merchant) return undefined;
  const known = [...Object.values(catalogStorePatterns), ...Object.values(STORE_MERCHANT)];
  return known.find((pattern) => pattern?.test(receipt.merchant ?? ''));
}

/** the share of the shop's name the payment has to carry: one shared word ("van", "de") names nobody */
const NAME_SHARE = 0.5;

export type ReceiptParty = 'same' | 'unknown' | 'other';

// #650: whether the payment went to the receipt's shop, read from the bank's title and description.
// 'unknown' only where nothing names the shop (a photo nobody read): there the amount and the day speak alone (#567)
export function receiptParty(receipt: NamedReceipt, tx: PaymentText): ReceiptParty {
  const text = `${tx.merchant ?? ''} ${tx.description ?? ''}`;
  const fingerprint = fingerprintOf(receipt);
  if (fingerprint) return fingerprint.test(text) ? 'same' : 'other';
  if (receipt.merchant) return titleLikeness(receipt.merchant, text) >= NAME_SHARE ? 'same' : 'other';
  return receipt.source === 'photo' ? 'unknown' : 'other';
}

const merchantHit = (receipt: NamedReceipt, tx: PaymentText): boolean => receiptParty(receipt, tx) !== 'other';

/** how well a receipt fits a payment: the cents between them, the days between them, and whose shop it is */
export interface ReceiptFit {
  /** in the payment's currency; a receipt in another currency with no rate known is as far as can be */
  gapCents: number;
  days: number;
  party: ReceiptParty;
  /** the payment is what the receipt says (see `settles`) */
  fits: boolean;
  /** compared through the receipt day's rate */
  converted: boolean;
}

const UNKNOWN_GAP = Number.MAX_SAFE_INTEGER;

export const receiptFit = (
  receipt: NamedReceipt & Pick<MatchableReceipt, 'date' | 'totalCents' | 'currency'>,
  tx: PaymentText & Pick<TxView, 'date' | 'amountCents'> & { currency?: string },
  convert?: ConvertOnDay,
): ReceiptFit => {
  const ask = receiptAsk(receipt, tx.currency, convert);
  const cost = Math.abs(tx.amountCents);
  return {
    gapCents: ask ? Math.abs(ask.cents - cost) : UNKNOWN_GAP,
    days: daysApart(tx.date, receipt.date),
    party: receiptParty(receipt, tx),
    fits: settles(ask, cost),
    converted: !!ask?.converted,
  };
};

/** #806: the most receipts suggested together for one payment */
export const SET_MOST = 4;
// beyond this many of the shop's receipts around one payment, no set is suggested rather than searched for long
const SET_SEARCH_MOST = 40;

type SetReceipt = NamedReceipt & Pick<MatchableReceipt, 'id' | 'date' | 'totalCents' | 'currency'> & { totalSure?: FigureSure };

/** how many sets of 2 to SET_MOST of `totals` (ascending), from `from` on, make `left`; counted up to two */
function setsMaking(totals: readonly number[], from: number, left: number, taken: number[], found: number[][]): void {
  for (let at = from; at < totals.length && found.length < 2; at++) {
    if (totals[at] > left) return;
    const chosen = [...taken, at];
    if (totals[at] === left) {
      if (chosen.length >= 2) found.push(chosen);
    } else if (chosen.length < SET_MOST) setsMaking(totals, at + 1, left - totals[at], chosen, found);
  }
}

// #806: a shop that charges once for several invoices. Only a set munni cannot mistake is offered: the shop's own
// receipts, stated totals in the payment's currency, near its day, and no single receipt that is the payment by itself
export function receiptSetFor(
  tx: PaymentText & Pick<TxView, 'date' | 'amountCents'> & { currency?: string },
  open: readonly SetReceipt[],
  maxDays: number,
): string[] | null {
  const cost = Math.abs(tx.amountCents);
  const usable = open.flatMap((receipt) => {
    const total = knownTotal(receipt);
    const ok = total !== null && total > 0 && receipt.totalSure !== 'est' && !inOtherCurrency(receipt, tx.currency);
    return ok && daysApart(tx.date, receipt.date) <= maxDays && receiptParty(receipt, tx) === 'same' ? [{ id: receipt.id, total }] : [];
  });
  if (usable.length > SET_SEARCH_MOST || usable.some((receipt) => receipt.total === cost)) return null;
  usable.sort((a, b) => a.total - b.total);
  const found: number[][] = [];
  setsMaking(usable.map((receipt) => receipt.total), 0, cost, [], found);
  if (found.length !== 1) return null;
  const ids = new Set(found[0].map((at) => usable[at].id));
  return open.filter((receipt) => ids.has(receipt.id)).map((receipt) => receipt.id);
}

const PARTY_RANK: Record<ReceiptParty, number> = { same: 0, unknown: 1, other: 2 };

/** best first: the amount as the receipt says it — to the cent before through a rate, whose band is wide — then the
 *  shop, then how near the amount and the day are */
export const compareFits = (a: ReceiptFit, b: ReceiptFit): number =>
  Number(!a.fits) - Number(!b.fits) ||
  Number(a.fits && a.converted) - Number(b.fits && b.converted) ||
  PARTY_RANK[a.party] - PARTY_RANK[b.party] ||
  a.gapCents - b.gapCents ||
  a.days - b.days;

const isExact = (ask: ReceiptAsk | null, tx: TxView): boolean => !!ask && !ask.converted && -tx.amountCents === ask.cents;

function scoreOf(receipt: MatchableReceipt, tx: TxView, askIn: AskIn): number {
  const merchant = merchantHit(receipt, tx) ? 2 : 0;
  const exact = isExact(askIn(tx.currency), tx) ? 1 : 0;
  return merchant + exact + (2 - daysApart(tx.date, receipt.date)) * 0.1;
}

// auto-attach only a rung-1 SINGLE (exact amount, date within 2 days, merchant fingerprint); the rest stays for a manual
// pick. #712: through a rate only where no payment in the receipt's own currency is near, and then still one alone
export function bestMatch(
  receipt: MatchableReceipt,
  txs: readonly TxView[],
  takenTxIds: ReadonlySet<string>,
  tailOf?: AccountTailOf,
  convert?: ConvertOnDay,
): string | null {
  const askIn = asksOf(receipt, convert);
  const open = candidatesBy(receipt, txs, askIn, tailOf).filter((tx) => !takenTxIds.has(tx.id) && merchantHit(receipt, tx));
  const own = open.filter((tx) => !askIn(tx.currency)?.converted);
  const rung1 = own.length > 0 ? own.filter((tx) => isExact(askIn(tx.currency), tx)) : open;
  return rung1.length === 1 ? rung1[0].id : null;
}

export interface CandidateLadder {
  /** amount ±2c and date ±2d, best first (rungs 1–2) */
  primary: TxView[];
  /** rung 3 (same amount, any date) + rung 4 (latest expenses) behind "show more" */
  more: TxView[];
}

export function candidateLadder(receipt: MatchableReceipt, txs: readonly TxView[], convert?: ConvertOnDay): CandidateLadder {
  const askIn = asksOf(receipt, convert);
  const primary = candidatesBy(receipt, txs, askIn).slice(0, 8);
  const seen = new Set(primary.map((tx) => tx.id));
  const expenses = txs
    .filter((tx) => tx.deleted === 0 && tx.txType === 'expense' && !seen.has(tx.id))
    .sort((a, b) => b.date.localeCompare(a.date));
  const sameAmount = expenses.filter((tx) => settles(askIn(tx.currency), -tx.amountCents));
  const sameAmountIds = new Set(sameAmount.map((tx) => tx.id));
  const latest = expenses.filter((tx) => !sameAmountIds.has(tx.id));
  return { primary, more: [...sameAmount, ...latest].slice(0, 12) };
}

/** register noise a Dutch receipt prints around the products */
const OCR_SKIP = /totaal|subtotaal|bonus|korting|te betalen|pinnen|betaald|wisselgeld|btw|koopzegels|airmiles|spaar|statiegeld retour/i;
// input is a single OCR line hard-capped at 60 chars below, so the
// lazy group's backtracking is bounded — not super-linear in practice
const OCR_ITEM = /^(?:(\d{1,2})\s*[x×]\s*)?(.{2,40}?)\s+(\d{1,4}[.,]\d{2})\s*(-?)$/; // NOSONAR(S5852) bounded input

// a receipt that states no currency is a Dutch till's, in euro
export function parseReceiptText(text: string, currency = 'EUR'): ReceiptItem[] {
  const items: ReceiptItem[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim().slice(0, 60);
    if (!line || OCR_SKIP.test(line)) continue;
    const match = OCR_ITEM.exec(line);
    if (!match) continue;
    const [, qty, name, price, minus] = match;
    // the till's own language: its two decimals read the same in every one
    const cents = parseCents(price, currency, 'nl') ?? 0;
    if (cents <= 0) continue;
    // a Dutch register prints what it takes off with the minus behind the amount
    items.push({
      name: name.trim(),
      qty: qty ? Number.parseInt(qty, 10) : undefined,
      ...(minus ? { totalCents: -cents, kind: 'discount' as const } : { totalCents: cents }),
    });
  }
  return items;
}
