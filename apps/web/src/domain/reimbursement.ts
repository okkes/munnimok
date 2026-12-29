import type { TransactionRow, TxReimbursement, TxSplit, TxSplitCat } from '@/db/types';
import { EXPECTED_REIMBURSE_ID, RECEIVED_REIMBURSE_ID, REIMBURSED_ID, UNCATEGORIZED_ID, specialCatType } from '@/domain/categories';

// the expense owns the links; amounts are positive integers in minor units. A link holds the expense's side in the
// expense's currency (`amountCents`) and, only between two currencies, the credit's side in the credit's (`creditCents`).
// A link made before between two currencies holds one number whose currency nobody can know: its amounts are to confirm.

/** the currencies of the two payments a link stands between; the credit's is undefined when its row is not in sight */
export interface LinkEnds {
  expenseCurrency: string;
  creditCurrency: string | undefined;
}

const sameCurrency = (a: string, b: string): boolean => a.trim().toUpperCase() === b.trim().toUpperCase();

/** what this link takes from the expense, in the expense's currency; null = amounts to confirm */
export function linkExpenseCents(link: TxReimbursement, ends: LinkEnds): number | null {
  if (link.creditCents !== undefined || ends.creditCurrency === undefined) return link.amountCents;
  return sameCurrency(ends.expenseCurrency, ends.creditCurrency) ? link.amountCents : null;
}

/** what this link takes from the credit, in the credit's currency; null = amounts to confirm */
export function linkCreditCents(link: TxReimbursement, ends: LinkEnds): number | null {
  if (link.creditCents !== undefined) return link.creditCents;
  if (ends.creditCurrency === undefined) return link.amountCents;
  return sameCurrency(ends.expenseCurrency, ends.creditCurrency) ? link.amountCents : null;
}

/** the currency of a payment by its id, undefined when it is not in sight */
export type CurrencyOf = (txId: string) => string | undefined;

export function currencyIndex(rows: readonly Pick<TransactionRow, 'id' | 'currency'>[]): CurrencyOf {
  const byId = new Map(rows.map((row) => [row.id, row.currency]));
  return (txId) => byId.get(txId);
}

type ExpenseRow = Pick<TransactionRow, 'amountCents' | 'currency' | 'reimbursements'>;

const endsOf = (expense: Pick<TransactionRow, 'currency'>, link: TxReimbursement, currencyOf: CurrencyOf): LinkEnds => ({
  expenseCurrency: expense.currency,
  creditCurrency: link.creditCurrency ?? currencyOf(link.txId),
});

/** what came back against the expense, in its own currency; a link whose amounts are to confirm counts as nothing */
export function reimbursedCentsOf(expense: Pick<TransactionRow, 'currency' | 'reimbursements'>, currencyOf: CurrencyOf): number {
  return (expense.reimbursements ?? []).reduce((sum, link) => sum + (linkExpenseCents(link, endsOf(expense, link, currencyOf)) ?? 0), 0);
}

export function openCentsOf(expense: ExpenseRow, currencyOf: CurrencyOf): number {
  if (expense.amountCents >= 0) return 0;
  return Math.max(0, Math.abs(expense.amountCents) - reimbursedCentsOf(expense, currencyOf));
}

export function netCentsOf(expense: ExpenseRow, currencyOf: CurrencyOf): number {
  if (expense.amountCents >= 0) return expense.amountCents;
  return Math.min(0, expense.amountCents + reimbursedCentsOf(expense, currencyOf));
}

/** the links of an expense the person still has to give both amounts for */
export function linksToConfirm(expense: Pick<TransactionRow, 'currency' | 'reimbursements'>, currencyOf: CurrencyOf): TxReimbursement[] {
  return (expense.reimbursements ?? []).filter((link) => linkExpenseCents(link, endsOf(expense, link, currencyOf)) === null);
}

// The row-only readers below cannot see the credit's currency: an older link between two currencies reads as written.
// Every reader that has the space's rows uses the readers above.

export function totalReimbursedCents(tx: Pick<TransactionRow, 'reimbursements'>): number {
  return (tx.reimbursements ?? []).reduce((sum, r) => sum + r.amountCents, 0);
}

export function netAmountCents(tx: Pick<TransactionRow, 'amountCents' | 'reimbursements'>): number {
  if (tx.amountCents >= 0) return tx.amountCents;
  return Math.min(0, tx.amountCents + totalReimbursedCents(tx));
}

export function remainingCents(tx: Pick<TransactionRow, 'amountCents' | 'reimbursements'>): number {
  if (tx.amountCents >= 0) return 0;
  return Math.max(0, Math.abs(tx.amountCents) - totalReimbursedCents(tx));
}

/** what each side of a link may take */
export interface LinkSides {
  expenseCents: number;
  creditCents: number;
}

const NO_LINK: LinkSides = { expenseCents: 0, creditCents: 0 };

/** each side held to its own payment: the expense's to what it has open, the credit's to what it can still give. Across
 *  currencies a side cut back takes the other with it in proportion, rounded once, so the pair keeps the rate it was typed at */
export function clampLinkSides(requested: LinkSides, room: LinkSides, oneCurrency: boolean): LinkSides {
  if (Math.min(requested.expenseCents, requested.creditCents, room.expenseCents, room.creditCents) <= 0) return NO_LINK;
  if (oneCurrency) {
    const cents = Math.min(requested.expenseCents, room.expenseCents, room.creditCents);
    return { expenseCents: cents, creditCents: cents };
  }
  const expenseShare = room.expenseCents / requested.expenseCents;
  const creditShare = room.creditCents / requested.creditCents;
  if (expenseShare >= 1 && creditShare >= 1) return { ...requested };
  const sides =
    expenseShare <= creditShare
      ? { expenseCents: room.expenseCents, creditCents: Math.min(room.creditCents, Math.round(requested.creditCents * expenseShare)) }
      : { expenseCents: Math.min(room.expenseCents, Math.round(requested.expenseCents * creditShare)), creditCents: room.creditCents };
  return sides.expenseCents > 0 && sides.creditCents > 0 ? sides : NO_LINK;
}

/** keyed per (credit, part, credit part): one credit can pay different parts back (#126); a zero amount removes it */
export function withLink(reimbursements: TxReimbursement[] | undefined, link: TxReimbursement): TxReimbursement[] {
  const rest = (reimbursements ?? []).filter((r) => r.txId !== link.txId || r.partId !== link.partId || r.creditPartId !== link.creditPartId);
  if (link.amountCents <= 0) return rest;
  const { partId, creditPartId, creditCents, creditCurrency, fx, ...core } = link;
  return [
    ...rest,
    {
      ...core,
      ...(partId ? { partId } : {}),
      ...(creditPartId ? { creditPartId } : {}),
      ...(creditCents === undefined ? {} : { creditCents, creditCurrency }),
      ...(fx ? { fx } : {}),
    },
  ];
}

/** the link as the person confirmed it: the same amounts, no estimate mark */
export function confirmedLink(link: TxReimbursement): TxReimbursement {
  const { fx, ...kept } = link;
  return fx ? kept : link;
}

/** the same link: one pair of payments, one part on each side */
export const sameLinkKey = (a: TxReimbursement, b: TxReimbursement): boolean =>
  a.txId === b.txId && a.partId === b.partId && a.creditPartId === b.creditPartId;

/** a second link of the same pair adds to the first; a link whose amounts were to confirm is answered by the next, not
 *  added to. The sum stays an estimate while any part of it is one */
export function mergedLink(prev: TxReimbursement | undefined, next: TxReimbursement, ends: LinkEnds): TxReimbursement {
  if (!prev || linkExpenseCents(prev, ends) === null) return next;
  const amountCents = prev.amountCents + next.amountCents;
  const fx = next.fx ?? prev.fx;
  if (next.creditCents === undefined) return { ...next, amountCents, ...(fx ? { fx } : {}) };
  const creditCents = (linkCreditCents(prev, ends) ?? 0) + next.creditCents;
  return { ...next, amountCents, creditCents, ...(fx ? { fx } : {}) };
}

/** the links moved onto a row of another size: the expense's sides are capped in order, a credit's side shrinks in the
 *  same proportion, rounded once; a link left with nothing on either side is dropped */
export function carriedLinks(links: readonly TxReimbursement[], targetAbs: number): TxReimbursement[] {
  let left = targetAbs;
  const out: TxReimbursement[] = [];
  for (const link of links) {
    const cents = Math.min(link.amountCents, left);
    if (cents <= 0) break;
    left -= cents;
    if (link.creditCents === undefined || cents === link.amountCents) {
      out.push({ ...link, amountCents: cents });
      continue;
    }
    const creditCents = Math.round((link.creditCents * cents) / link.amountCents);
    if (creditCents > 0) out.push({ ...link, amountCents: cents, creditCents });
  }
  return out;
}

/** a row as the credit side reads it: its currency tells each link's side; rows without one read as written */
type LinkRow = Pick<TransactionRow, 'reimbursements'> & Partial<Pick<TransactionRow, 'id' | 'currency'>>;

function creditSideSum(allTxs: readonly LinkRow[], creditId: string, counts: (link: TxReimbursement) => boolean): number {
  const creditCurrency = allTxs.find((row) => row.id === creditId)?.currency;
  let sum = 0;
  for (const tx of allTxs) {
    for (const link of tx.reimbursements ?? []) {
      if (link.txId !== creditId || !counts(link)) continue;
      const ends = { expenseCurrency: tx.currency ?? creditCurrency ?? '', creditCurrency };
      sum += linkCreditCents(link, ends) ?? 0;
    }
  }
  return sum;
}

/** derived: the expense rows own the links, the credit carries nothing itself; in the credit's own currency */
export function givenCents(allTxs: readonly LinkRow[], creditId: string): number {
  return creditSideSum(allTxs, creditId, () => true);
}

/** what the reimbursements linked to a payment hold it to: as the expense, what came back; as the money that came in,
 *  what it paid back; each in the payment's own currency, the most any one space says */
export interface ReimbursementHold {
  paidBackCents: number;
  givenCents: number;
  /** the links in either role, also those whose amounts are still to confirm */
  links: number;
}

export const NO_HOLD: ReimbursementHold = { paidBackCents: 0, givenCents: 0, links: 0 };

/** a payment as one space reads it, with the links that space gave it */
export type NamedLinks = Pick<TransactionRow, 'id' | 'currency'> & { reimbursements: readonly TxReimbursement[] };

/** THE rule for both sides of a reimbursement: a payment with a link in either role keeps its direction, since an expense
 *  turned into money in, or money in turned into an expense, would leave the other side counting it. The links go first,
 *  by hand: nothing here takes one away */
export function holdOf(tx: Pick<TransactionRow, 'id' | 'currency'>, spaces: ReadonlyMap<string, readonly NamedLinks[]>): ReimbursementHold {
  let hold = NO_HOLD;
  for (const rows of spaces.values()) {
    const own = rows.filter((row) => row.id === tx.id).flatMap((row) => row.reimbursements);
    const given = rows.flatMap((row) => row.reimbursements.filter((link) => link.txId === tx.id).map((link) => ({ link, expenseCurrency: row.currency })));
    hold = {
      paidBackCents: Math.max(hold.paidBackCents, totalReimbursedCents({ reimbursements: own })),
      givenCents: Math.max(hold.givenCents, given.reduce((sum, { link, expenseCurrency }) => sum + (linkCreditCents(link, { expenseCurrency, creditCurrency: tx.currency }) ?? 0), 0)),
      links: Math.max(hold.links, own.length + given.length),
    };
  }
  return hold;
}

/** what every credit of a list gave, each in its own currency: one pass where a list nets all its credits */
export function givenByCredit(rows: readonly Pick<TransactionRow, 'id' | 'currency' | 'reimbursements'>[]): Map<string, number> {
  const given = new Map<string, number>();
  const currencyOf = currencyIndex(rows);
  for (const row of rows) {
    for (const link of row.reimbursements ?? []) {
      given.set(link.txId, (given.get(link.txId) ?? 0) + (linkCreditCents(link, endsOf(row, link, currencyOf)) ?? 0));
    }
  }
  return given;
}

/** #197: only links naming the part explicitly; whole-credit links never count here */
export function creditPartGivenCents(allTxs: readonly LinkRow[], creditId: string, creditPartId: string): number {
  return creditSideSum(allTxs, creditId, (link) => link.creditPartId === creditPartId);
}

export function netCreditCents(tx: Pick<TransactionRow, 'amountCents'>, given: number): number {
  if (tx.amountCents <= 0) return tx.amountCents;
  return Math.max(0, tx.amountCents - given);
}

/** what a row is worth once its reimbursements count, as every list and the payment's page show it: an expense less
 *  what came back, a credit less what it paid back (`given`, derived from the expenses that name it) */
export function rowNetCents(tx: Pick<TransactionRow, 'amountCents' | 'reimbursements'>, given: number): number {
  return tx.amountCents > 0 ? netCreditCents(tx, given) : netAmountCents(tx);
}

/** consumed first by a settlement: the expected and received reimbursement subs */
export const REIMB_CAT_IDS = [EXPECTED_REIMBURSE_ID, RECEIVED_REIMBURSE_ID];

// settled value sits in an explicit `reimbursed` slice on both sides of a link; slices carry the gross attribution
// settling eats expected/received, uncategorized, then the largest slice (ties by name); unsettling frees onto uncategorized
// #228: a special category owning the row keeps it canonical: it holds the unsettled rest and gets freed value back
export function settledCats(
  tx: Pick<TransactionRow, 'amountCents' | 'catId' | 'cats'>,
  reimbursedCents: number,
  nameOf: (catId: string) => string,
): TxSplitCat[] {
  const primary = tx.catId ?? UNCATEGORIZED_ID;
  const grossAbs = Math.abs(tx.amountCents);
  const target = Math.min(Math.max(0, reimbursedCents), grossAbs);
  const real = (tx.cats ?? []).filter((c) => c.catId !== REIMBURSED_ID);
  const claimant = real.length <= 1 && specialCatType(real[0]?.catId ?? primary) ? (real[0]?.catId ?? primary) : undefined;
  if (claimant) {
    const rest = grossAbs - target;
    const canonical = [
      ...(rest > 0 ? [{ catId: claimant, amountCents: rest }] : []),
      ...(target > 0 ? [{ catId: REIMBURSED_ID, amountCents: target }] : []),
    ];
    return canonical.length > 0 ? canonical : [{ catId: claimant, amountCents: 0 }];
  }
  const seeded: TxSplitCat[] = tx.cats?.length
    ? tx.cats.map((c) => ({ catId: c.catId, amountCents: c.amountCents }))
    : [{ catId: primary, amountCents: grossAbs }];
  return settlePartition(seeded, primary, grossAbs, reimbursedCents, nameOf);
}

/** One category picked for a whole row or part that was partly paid back: the pick holds the rest, the paid-back slice
 *  keeps its amount. Fully paid back leaves no rest entry, as settledCats does. */
export function catsAroundSettled(amountCents: number, settledCents: number, catId: string): TxSplitCat[] {
  const rest = Math.max(0, Math.abs(amountCents) - settledCents);
  return [...(rest > 0 ? [{ catId, amountCents: rest }] : []), { catId: REIMBURSED_ID, amountCents: settledCents }];
}

function settlePartition<T extends { catId: string; amountCents: number }>(
  slices: (T | { catId: string; amountCents: number })[],
  primary: string,
  grossAbs: number,
  reimbursedCents: number,
  nameOf: (catId: string) => string,
): T[] {
  const target = Math.min(Math.max(0, reimbursedCents), grossAbs);
  let reimbursed = slices.find((s) => s.catId === REIMBURSED_ID);
  if (!reimbursed) {
    reimbursed = { catId: REIMBURSED_ID, amountCents: 0 };
    slices.push(reimbursed);
  }

  const delta = target - reimbursed.amountCents;
  if (delta < 0) {
    reimbursed.amountCents = target;
    const uncat = slices.find((s) => s.catId === UNCATEGORIZED_ID);
    if (uncat) uncat.amountCents += -delta;
    else slices.push({ catId: UNCATEGORIZED_ID, amountCents: -delta });
  } else if (delta > 0) {
    consumeIntoReimbursed(slices, reimbursed, delta, nameOf);
  }

  const kept = slices.filter((s) => s.amountCents > 0);
  return (kept.length > 0 ? kept : [{ catId: primary, amountCents: 0 }]) as T[];
}

type FlatSlice = { catId: string; amountCents: number };
function consumeIntoReimbursed(slices: FlatSlice[], reimbursed: FlatSlice, delta: number, nameOf: (catId: string) => string): void {
  const takeFrom = (slice: FlatSlice | undefined) => {
    if (!slice || delta <= 0) return;
    const taken = Math.min(slice.amountCents, delta);
    slice.amountCents -= taken;
    reimbursed.amountCents += taken;
    delta -= taken;
  };
  for (const id of REIMB_CAT_IDS) takeFrom(slices.find((s) => s.catId === id));
  takeFrom(slices.find((s) => s.catId === UNCATEGORIZED_ID));
  while (delta > 0) {
    const candidates = slices.filter((s) => s.amountCents > 0 && s.catId !== REIMBURSED_ID);
    if (candidates.length === 0) break;
    candidates.sort((a, b) => b.amountCents - a.amountCents || nameOf(a.catId).localeCompare(nameOf(b.catId)));
    takeFrom(candidates[0]);
  }
}

export function creditRemainingCents(tx: Pick<TransactionRow, 'amountCents'>, given: number): number {
  return Math.max(0, tx.amountCents - given);
}

// #228: a split's settle bookkeeping lives in the part's own `cats`, never on the container

export function reimbursedInCats(cats: readonly TxSplitCat[] | undefined): number {
  return (cats ?? []).filter((c) => c.catId === REIMBURSED_ID).reduce((sum, c) => sum + c.amountCents, 0);
}

/** the compat-shadow rule: the largest entry represents the partition */
const largestEntry = (entries: readonly TxSplitCat[]): TxSplitCat =>
  entries.reduce((a, b) => (b.amountCents > a.amountCents ? b : a), entries[0]);

/** positive magnitude: the container's sign gives the direction */
export function partNetCents(part: Pick<TxSplit, 'amountCents' | 'cats'>): number {
  return Math.max(0, Math.abs(part.amountCents) - reimbursedInCats(part.cats));
}

/** same rules as a whole row; an untouched bare part stays bare */
function settledPart(part: TxSplit, settled: number, nameOf: (catId: string) => string): TxSplit {
  if (settled <= 0 && !part.cats?.some((c) => c.catId === REIMBURSED_ID)) return part;
  const next = settledCats({ amountCents: part.amountCents, catId: part.catId, cats: part.cats }, settled, nameOf);
  const real = next.filter((c) => c.catId !== REIMBURSED_ID);
  if (next.length === 1 && real.length === 1) return { ...part, catId: real[0].catId, cats: undefined };
  return { ...part, cats: next, ...(real.length ? { catId: largestEntry(real).catId } : {}) };
}

/** #228: each part settles inside its own `cats`; part amounts still sum to the container's gross */
export function settleContainerParts(
  tx: Pick<TransactionRow, 'amountCents' | 'splits'>,
  centsByPartId: ReadonlyMap<string, number>,
  nameOf: (catId: string) => string,
): TxSplit[] {
  return (tx.splits ?? []).map((part) => settledPart({ ...part }, part.id ? (centsByPartId.get(part.id) ?? 0) : 0, nameOf));
}

export function isReimbContainer(tx: Pick<TransactionRow, 'splits'>): boolean {
  return (tx.splits ?? []).length > 1;
}

export interface ReimbSettlePatch {
  catId?: string;
  cats?: TxSplitCat[] | null;
  splits?: TxSplit[] | null;
}

/** the ONE builder the write hook and the every-boot normalizer share, so they cannot drift */
export function reimbSettleFields(
  tx: Pick<TransactionRow, 'amountCents' | 'catId' | 'cats' | 'splits'>,
  totalCents: number,
  centsByPartId: ReadonlyMap<string, number>,
  nameOf: (catId: string) => string,
): ReimbSettlePatch {
  if (isReimbContainer(tx)) return { splits: settleContainerParts(tx, centsByPartId, nameOf) };
  const next = settledCats(tx, totalCents, nameOf);
  const real = next.filter((c) => c.catId !== REIMBURSED_ID);
  if (next.length === 1 && real.length === 1) {
    return { catId: real[0].catId, cats: null };
  }
  return {
    cats: next,
    ...(real.length ? { catId: largestEntry(real).catId } : {}),
  };
}

/** container-level cents (a link made before the row was split) land on the largest open part; `centsOf` reads the
 *  side the row stands on */
export function reimbCentsByPart(
  links: readonly TxReimbursement[],
  key: 'partId' | 'creditPartId',
  splits: readonly TxSplit[] | undefined,
  centsOf: (link: TxReimbursement) => number,
): Map<string, number> {
  const map = new Map<string, number>();
  let loose = 0;
  for (const link of links) {
    const id = link[key];
    if (id) map.set(id, (map.get(id) ?? 0) + centsOf(link));
    else loose += centsOf(link);
  }
  if (loose > 0) {
    const target = largestOpenPartId(splits, map);
    if (target) map.set(target, (map.get(target) ?? 0) + loose);
  }
  return map;
}

/** #235: loose cents land on a part expecting reimbursement, then an uncategorized one, then the largest */
const partPreference = (part: TxSplit): number => {
  const holds = (pred: (catId: string) => boolean): boolean =>
    part.cats?.length ? part.cats.some((c) => pred(c.catId) && c.amountCents > 0) : pred(part.catId);
  if (holds((id) => REIMB_CAT_IDS.includes(id))) return 0;
  if (holds((id) => id === UNCATEGORIZED_ID)) return 1;
  return 2;
};

/** ties by array order, so both devices pick the same part */
export function largestOpenPartId(
  splits: readonly TxSplit[] | undefined,
  centsByPartId: ReadonlyMap<string, number>,
): string | undefined {
  let best: { id: string; open: number; pref: number } | undefined;
  for (const part of splits ?? []) {
    if (!part.id) continue;
    const open = part.amountCents - (centsByPartId.get(part.id) ?? 0);
    const pref = open > 0 ? partPreference(part) : 3;
    if (!best || pref < best.pref || (pref === best.pref && open > best.open)) best = { id: part.id, open, pref };
  }
  return best?.id;
}

/** waiting = an expected/received slice with value left (#211); a container answers through its parts (#228) */
export function hasUnsettledReimbursement(tx: Pick<TransactionRow, 'amountCents' | 'catId' | 'cats' | 'splits'>): boolean {
  const waiting = (catId: string, cents: number) => REIMB_CAT_IDS.includes(catId) && cents > 0;
  if (tx.splits?.length) {
    return tx.splits.some(
      (part) =>
        (part.cats?.length ? false : waiting(part.catId, part.amountCents)) ||
        part.cats?.some((c) => waiting(c.catId, c.amountCents)),
    );
  }
  if (tx.cats?.length) return tx.cats.some((c) => waiting(c.catId, c.amountCents));
  return !!tx.catId && REIMB_CAT_IDS.includes(tx.catId) && tx.amountCents !== 0;
}
