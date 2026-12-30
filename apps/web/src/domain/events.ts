import type { EventRow, TxType, TxView } from '@/db/types';
import { convert } from './fx';
import type { Money, RateBook } from './fx';
import { REIMBURSED_ID } from './categories';
import { addInto, emptyTally, inLens } from './spaceLens';
import type { SpaceLens, Tally } from './spaceLens';
import type { InSpaceAt } from './trends';
import { txSliceViews } from './txSlices';
import type { TxSliceView } from './txSlices';

/** the payments the person said to ignore when munni compares an event with a Splitser event: ticks on the row that links
 *  the two (domain/tickSet) */
export const IGNORED_SET = 'ignored';

/** the views of ONE row stay in that row's currency: for a single payment's own figures, never for a sum of rows */
export const OWN_CURRENCY: InSpaceAt = (cents) => cents;

/** an event's budget as set (`own`) and in the viewer's currency (`cents`): through the latest rate where the two differ,
 *  marked as worked out; null where no rate is known, so nothing is compared with it. A budget that names no currency
 *  is in the viewer's, as it always was read */
export function eventBudgetIn(
  event: Pick<EventRow, 'budgetCents' | 'budgetCurrency'>,
  viewer: string,
  book: RateBook,
): { own: Money; cents: number | null; estimated: boolean } | null {
  if (!event.budgetCents) return null;
  const own = { cents: event.budgetCents, currency: event.budgetCurrency ?? viewer };
  const seen = convert(own, viewer, 'latest', book);
  if (seen.kind === 'noRate') return { own, cents: null, estimated: false };
  return { own, cents: seen.cents, estimated: seen.kind === 'estimated' };
}

/** what an event can hold (#447/#448): costs and money in; movements between own accounts are never its money */
export const isEventMoney = (type: TxType): boolean => type === 'expense' || type === 'income' || type === 'funding';

export type MoneyFormat = (cents: number, currency: string, opts?: { sign?: boolean }) => string;

/** `netCents` is spent minus received: a plain cost stays plain, a surplus shows with a plus (#448) */
export const eventNetText = (netCents: number, currency: string, fmt: MoneyFormat): string =>
  netCents < 0 ? fmt(-netCents, currency, { sign: true }) : fmt(netCents, currency);

/** never the settled value (#493): counting it made an event spend and receive the same money twice.
 *  Each amount in the space's currency at its own day, the money Home and Trends sum; one without a rate is left out */
function eventViews(tx: TxView, eventId: string, inSpace: InSpaceAt): TxSliceView[] {
  if (tx.deleted !== 0) return [];
  return txSliceViews(tx)
    .filter((view) => view.eventId === eventId && isEventMoney(view.effType) && view.catId !== REIMBURSED_ID)
    .flatMap((view) => {
      const cents = inSpace(view.amountCents, tx.currency, tx.date);
      return cents === null ? [] : [{ ...view, amountCents: cents }];
    });
}

/** the expense views in the lens's currency, each marked when its amount was worked out at a rate; one without a rate
 *  is left out, as the totals leave it out */
function expenseViewsIn(tx: TxView, eventId: string, lens: SpaceLens): { view: TxSliceView; estimated: boolean }[] {
  return eventViews(tx, eventId, OWN_CURRENCY)
    .filter((view) => view.effType === 'expense')
    .flatMap((view) => {
      if (!tx.currency) return [{ view, estimated: false }];
      const out = inLens(lens, view.amountCents, tx.currency, tx.date);
      if (out.kind === 'noRate') return [];
      return [{ view: { ...view, amountCents: out.cents }, estimated: out.kind === 'estimated' && out.cents !== 0 }];
    });
}

const viewSpent = (view: TxSliceView): number => (view.fromParts ? Math.abs(view.amountCents) : -view.amountCents);

export interface EventTotals {
  /** positive cents spent inside the event (expenses; refunds reduce) */
  spentCents: number;
  /** positive cents that came in for the event: reimbursements, contributions, any other credit */
  receivedCents: number;
  /** spent minus received - what the event cost; negative while it is in surplus */
  netCents: number;
}

// #448: an event holds what came in too; non-expense event money is received when a credit, spent when not
export function eventTotals(txs: readonly TxView[], eventId: string, inSpace: InSpaceAt): EventTotals {
  let spentCents = 0;
  let receivedCents = 0;
  for (const tx of txs) {
    for (const view of eventViews(tx, eventId, inSpace)) {
      if (view.effType === 'expense') spentCents += viewSpent(view);
      else if (view.amountCents > 0) receivedCents += view.amountCents;
      else spentCents += -view.amountCents;
    }
  }
  return { spentCents, receivedCents, netCents: spentCents - receivedCents };
}

export const eventSpentCents = (txs: readonly TxView[], eventId: string, inSpace: InSpaceAt): number => eventTotals(txs, eventId, inSpace).spentCents;

/** which of the event's own figures, spent and received, hold an amount worked out at a rate: their ≈ */
export function eventFlowsEstimated(txs: readonly TxView[], eventId: string, lens: SpaceLens): { spent: boolean; received: boolean } {
  const flows = { spent: false, received: false };
  for (const tx of txs) {
    if (!tx.currency || inLens(lens, tx.amountCents, tx.currency, tx.date).kind !== 'estimated') continue;
    const own = eventTotals([tx], eventId, OWN_CURRENCY);
    flows.spent ||= own.spentCents !== 0;
    flows.received ||= own.receivedCents !== 0;
  }
  return flows;
}

/** what the event's rows converted and could not: the totals' ≈ and their "not counted" line */
export function eventTally(txs: readonly TxView[], eventId: string, lens: SpaceLens): Tally {
  const tally = emptyTally();
  for (const tx of txs) {
    const own = eventViews(tx, eventId, OWN_CURRENCY).reduce((sum, view) => sum + Math.abs(view.amountCents), 0);
    addInto(tally, lens, { id: tx.id, currency: tx.currency, on: tx.date }, own);
  }
  return tally;
}

interface CatalogLookup {
  byId: (id: string | undefined) => { id: string; parentId?: string };
}

/** a breakdown row: `estimated` where it holds an amount worked out at a rate, for its ≈ */
export interface EventCategoryTotal {
  catId: string;
  totalCents: number;
  estimated: boolean;
}

function spentBy(txs: readonly TxView[], eventId: string, lens: SpaceLens, keyOf: (catId: string | undefined) => string | null): EventCategoryTotal[] {
  const totals = new Map<string, EventCategoryTotal>();
  for (const tx of txs) {
    for (const { view, estimated } of expenseViewsIn(tx, eventId, lens)) {
      const catId = keyOf(view.catId);
      if (catId === null) continue;
      const row = totals.get(catId) ?? { catId, totalCents: 0, estimated: false };
      row.totalCents += viewSpent(view);
      row.estimated ||= estimated;
      totals.set(catId, row);
    }
  }
  const rows = [...totals.values()];
  rows.sort((a, b) => b.totalCents - a.totalCents);
  return rows;
}

export function eventCategoryBreakdown(txs: readonly TxView[], eventId: string, catalog: CatalogLookup, lens: SpaceLens): EventCategoryTotal[] {
  return spentBy(txs, eventId, lens, (catId) => {
    const cat = catalog.byId(catId);
    return cat.parentId ?? cat.id;
  });
}

export function eventSubcategoryBreakdown(txs: readonly TxView[], eventId: string, catalog: CatalogLookup, mainCatId: string, lens: SpaceLens): EventCategoryTotal[] {
  return spentBy(txs, eventId, lens, (catId) => {
    const cat = catalog.byId(catId);
    return (cat.parentId ?? cat.id) === mainCatId ? cat.id : null;
  });
}

/** a category picked from the breakdown is matched per entry, as the breakdown counts: a split's stand-in category is one
 *  of several */
export function eventTxInCategory(tx: TxView, eventId: string, catalog: CatalogLookup, mainCatId: string, subCatId?: string | null): boolean {
  return eventViews(tx, eventId, OWN_CURRENCY).some((view) => {
    const cat = catalog.byId(view.catId);
    return subCatId ? cat.id === subCatId : (cat.parentId ?? cat.id) === mainCatId;
  });
}

export function eventPerDayCents(totalCents: number, from?: string, to?: string): number | null {
  if (!from || !to || to < from) return null;
  const days = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000) + 1;
  return Math.round(totalCents / days);
}

/** money received included (#447), own-account movements never */
export function suggestableTxs<T extends TxView>(txs: readonly T[], eventId: string, from?: string, to?: string): T[] {
  if (!from || !to) return [];
  return txs.filter(
    (tx) => tx.deleted === 0 && !tx.eventId && isEventMoney(tx.txType) && tx.date >= from && tx.date <= to && tx.eventId !== eventId,
  );
}
