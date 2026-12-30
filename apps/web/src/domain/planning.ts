import type {
  AccountRow,
  BudgetRow,
  EventRow,
  GoalContributionRow,
  GoalRow,
  PlanSegmentKind,
  PlanSubjectRow,
  RecurringRow,
  SpacePeriodType,
  SpaceRow,
  TxView,
} from '@/db/types';
import { compareHlc } from '@/sync/hlc';
import { knownCents } from '@/lib/money';
import { budgetFamily, budgetPeriodAt, cycleIndex } from './budgets';
import type { BudgetPeriodOpts } from './budgets';
import { LOCKED_MAIN_IDS, REIMBURSED_ID } from './categories';
import { debtPaymentCadence, hasNoFixedPayment, isDebtTracked, loanRemainingCents, nextDebtPaymentDate } from './debts';
import { eventBudgetIn, isEventMoney } from './events';
import { nextDueDate, occurrencesBetween, previousDueDate, recurringCurrency } from './recurring';
import { nextPeriod, periodHistory } from './periods';
import type { Period } from './periods';
import { sumIn } from './fx';
import type { Money } from './fx';
import { countsIn, valuesIn } from './tickSet';
import { inLens } from './spaceLens';
import type { SpaceLens } from './spaceLens';
import { txSliceViews } from './txSlices';
import type { TxSliceView } from './txSlices';
import { bornAtMs } from './userState';

// the pool (the ticked accounts' balances) is handed out to subjects, one plan per space and period (#128)
// only money that is there counts, expected income never does

/** overTarget (#517): spent past the target, the funding still covers it */
export type SubjectStatus = 'neutral' | 'underfunded' | 'funded' | 'overTarget' | 'overspent' | 'snoozed' | 'settled';

/** the default order of the segments: what must be paid comes first */
export const SEGMENT_ORDER: readonly PlanSegmentKind[] = ['recurring', 'debts', 'expenses', 'budgets', 'events', 'goals'];

/** a mirrored segment's subjects have no funding obligation of their own: budgets are a ceiling, not a wish */
export const OPTIONAL_SEGMENTS: ReadonlySet<PlanSegmentKind> = new Set(['budgets']);

/** #494: the money a plan gives Unplanned rows for its period only, an amount per row (domain/tickSet) */
export const ONE_OFF_SET = 'oneOff';

/** by the row's key (`category:<mainId>`, `recurring:<id>`, `debt:<id>`, `goal:<id>` or `event:<id>`), its amount */
export const oneOffsOf = (plan: object | null | undefined): Map<string, number> => valuesIn<number>(plan, ONE_OFF_SET);

export type PeriodSpace = Pick<SpaceRow, 'periodType' | 'periodDay'>;

/** deterministic: the actual plan and the sandbox of one period converge across devices */
export const planId = (spaceId: string, kind: 'actual' | 'sandbox', periodStart: string): string =>
  `plan:${spaceId}:${kind}:${periodStart}`;

/** deterministic: adding the same budget twice is one subject */
export const mirroredSubjectId = (planId: string, segment: PlanSegmentKind, sourceId: string): string =>
  `psub:${planId}:${segment}:${sourceId}`;

const parseLocal = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
};

const DAY_MS = 86_400_000;

export const periodLengthDays = (period: Period): number =>
  Math.round((Date.parse(period.end) - Date.parse(period.start)) / DAY_MS) + 1;

export function periodAt(space: PeriodSpace, date: string): Period {
  return periodHistory(space.periodType, space.periodDay, 1, parseLocal(date))[0];
}

const periodAfter = (space: PeriodSpace, period: Period): Period => nextPeriod(space.periodType, space.periodDay, parseLocal(period.end));

export function periodsAhead(space: PeriodSpace, count: number, now = new Date()): Period[] {
  const out: Period[] = [];
  let period = periodHistory(space.periodType, space.periodDay, 1, now)[0];
  for (let i = 0; i < count; i += 1) {
    period = periodAfter(space, period);
    out.push(period);
  }
  return out;
}

/** counts both ends: a bill due inside `from` is one period away, so all of it is due now */
export function periodsUntil(space: PeriodSpace, from: Period, date: string, cap = 120): number {
  let count = 1;
  let period = from;
  while (period.end < date && count < cap) {
    period = periodAfter(space, period);
    count += 1;
  }
  return count;
}

/** three months of resilience (user ruling): 12 weeks, 6 fortnights, 3 months, otherwise 1 */
export function aheadSuggested(periodType: SpacePeriodType): number {
  switch (periodType) {
    case 'week':
      return 12;
    case 'biweekly':
      return 6;
    case 'month':
      return 3;
    default:
      return 1;
  }
}

/** the account types whose balances are money to give a job — savings belong to the goals */
export const POOL_TYPES: ReadonlySet<AccountRow['type']> = new Set(['checking', 'cash']);

type PoolAccount = Pick<AccountRow, 'id' | 'type' | 'deleted' | 'archived' | 'balanceCents' | 'currency'>;

/** a figure in the plan's money */
export interface PlanTotal {
  cents: number;
  /** an amount converted from another currency is part of it */
  estimated: boolean;
  /** amounts left out for want of a rate */
  notCounted: number;
}
/** on the space row: the accounts that make the pool */
export const PLAN_POOL_SET = 'planPool';

type PoolSpace = Partial<Pick<SpaceRow, 'planPool' | `planPool/${string}`>> | null | undefined;

/** the picked accounts, else every checking and cash account — the space's cash wallet included (#348, #546) */
export function planPoolAccounts<A extends PoolAccount>(accounts: readonly A[], space: PoolSpace): A[] {
  return accounts.filter((a) => a.deleted === 0 && a.archived !== 1 && countsIn(space, PLAN_POOL_SET, a.id, POOL_TYPES.has(a.type)));
}

/** each balance at the newest rate; an account without one is left out and counted */
export function poolTotal(accounts: readonly PoolAccount[], space: PoolSpace, lens: SpaceLens): PlanTotal {
  const items = planPoolAccounts(accounts, space).map((a) => ({ money: { cents: knownCents(a.balanceCents), currency: a.currency }, on: 'latest' }));
  const sum = sumIn(items, lens.currency, lens.book);
  return { cents: sum.cents, estimated: sum.estimated, notCounted: sum.missing.length };
}

export const poolCents = (accounts: readonly PoolAccount[], space: PoolSpace, lens: SpaceLens): number => poolTotal(accounts, space, lens).cents;

interface CatalogLookup {
  byId: (id: string | undefined) => { id: string; parentId?: string };
  childrenOf: (id: string) => { id: string }[];
}

export function subjectFamily(
  subject: Pick<PlanSubjectRow, 'catIds' | 'excludeCatIds'>,
  catalog: CatalogLookup,
): Set<string> {
  const excluded = new Set(subject.excludeCatIds ?? []);
  const family = new Set<string>();
  for (const id of subject.catIds ?? []) {
    family.add(id);
    for (const child of catalog.childrenOf(id)) if (!excluded.has(child.id)) family.add(child.id);
  }
  for (const id of excluded) family.delete(id);
  return family;
}

export interface Reservation {
  subjectId: string;
  name: string;
  segment: 'expenses' | 'budgets';
}

/** when a subject came into the plan: the `planId` stamp, which only an add writes — removed and re-added is a newcomer */
export const subjectBirth = (subject: Pick<PlanSubjectRow, 'fieldVersions'>): string => subject.fieldVersions?.planId ?? '';

/** oldest first — the order in which subjects claim their categories (#535) */
export const byBirth = <S extends Pick<PlanSubjectRow, 'id' | 'fieldVersions'>>(subjects: readonly S[]): S[] =>
  [...subjects].sort((a, b) => compareHlc(subjectBirth(a), subjectBirth(b)) || a.id.localeCompare(b.id));

function reservationOf(
  subject: PlanSubjectRow,
  budgetsById: ReadonlyMap<string, Pick<BudgetRow, 'catIds' | 'name'>>,
  catalog: CatalogLookup,
): { ids: Iterable<string>; claim: Reservation } | null {
  if (subject.segment === 'expenses') {
    return { ids: subjectFamily(subject, catalog), claim: { subjectId: subject.id, name: subject.name, segment: 'expenses' } };
  }
  const budget = subject.segment === 'budgets' && subject.sourceId ? budgetsById.get(subject.sourceId) : undefined;
  if (!budget) return null;
  return { ids: budgetFamily(budget.catIds, catalog), claim: { subjectId: subject.id, name: budget.name, segment: 'budgets' } };
}

// expense and budget subjects reserve their categories exclusively between them; other segments reserve nothing
// first come keeps its place (#535): the later subject is blocked on a shared category and counts none of its spending
export function categoryReservations(
  subjects: readonly PlanSubjectRow[],
  budgetsById: ReadonlyMap<string, Pick<BudgetRow, 'catIds' | 'name'>>,
  catalog: CatalogLookup,
): Map<string, Reservation> {
  const out = new Map<string, Reservation>();
  for (const subject of byBirth(subjects)) {
    if (subject.deleted !== 0) continue;
    const reserved = reservationOf(subject, budgetsById, catalog);
    if (!reserved) continue;
    for (const id of reserved.ids) if (!out.has(id)) out.set(id, reserved.claim);
  }
  return out;
}

export interface Overlap {
  holder: Reservation;
  catIds: string[];
}

export function overlapsOf(subjectId: string, family: ReadonlySet<string>, reservations: ReadonlyMap<string, Reservation>): Overlap[] {
  const byHolder = new Map<string, Overlap>();
  for (const [catId, holder] of reservationConflicts(family, reservations, subjectId)) {
    const entry = byHolder.get(holder.subjectId) ?? { holder, catIds: [] };
    entry.catIds.push(catId);
    byHolder.set(holder.subjectId, entry);
  }
  return [...byHolder.values()];
}

export function reservationConflicts(
  family: ReadonlySet<string>,
  reservations: ReadonlyMap<string, Reservation>,
  exceptSubjectId?: string,
): Map<string, Reservation> {
  const out = new Map<string, Reservation>();
  for (const id of family) {
    const holder = reservations.get(id);
    if (holder && holder.subjectId !== exceptSubjectId) out.set(id, holder);
  }
  return out;
}

const inPeriod = (date: string, period: Period): boolean => date >= period.start && date <= period.end;

export interface SliceOwners {
  /** live recurring costs, stopped ones included */
  recurringIds: ReadonlySet<string>;
  /** tracked debts outside the pool, archived ones included */
  loanIds: ReadonlySet<string>;
  /** live events, archived ones included */
  eventIds: ReadonlySet<string>;
  /** the pool's own accounts (#532): money moved to one of them never left the pool */
  poolIds: ReadonlySet<string>;
  /** #455: the rows a cashed-out goal answers for, by the goal's id */
  goalByTx?: ReadonlyMap<string, string>;
}

export type SliceOwner =
  | { kind: 'debt'; id: string }
  | { kind: 'recurring'; id: string }
  | { kind: 'goal'; id: string }
  | { kind: 'event'; id: string }
  | { kind: 'category'; catId: string };

// one owner per slice, so nothing is counted twice: loan, recurring, event (#504), category
// money moved to an own account (the pool's #532, savings) left nothing behind
// #455: what a cashed-out goal bought is the goal's
export function sliceOwner(slice: TxSliceView, owners: SliceOwners, txId?: string): SliceOwner | null {
  const linked = slice.linkedAccountId;
  if (linked && owners.poolIds.has(linked)) return null;
  if (linked && owners.loanIds.has(linked)) return slice.amountCents < 0 ? { kind: 'debt', id: linked } : null;
  if (slice.recurringId && owners.recurringIds.has(slice.recurringId)) return { kind: 'recurring', id: slice.recurringId };
  if (linked) return null;
  return spendingOwner(slice, owners, txId);
}

function spendingOwner(slice: TxSliceView, owners: SliceOwners, txId: string | undefined): SliceOwner | null {
  const goalId = txId ? owners.goalByTx?.get(txId) : undefined;
  // the settled part of a paid-back expense is bookkeeping on both rows: a goal's or event's total leaves it out too
  const settled = slice.catId === REIMBURSED_ID;
  if (goalId && slice.effType === 'expense') return settled ? null : { kind: 'goal', id: goalId };
  if (slice.eventId && owners.eventIds.has(slice.eventId) && isEventMoney(slice.effType)) {
    return settled ? null : { kind: 'event', id: slice.eventId };
  }
  return slice.effType === 'expense' ? { kind: 'category', catId: slice.catId ?? '' } : null;
}

/** an expense slice's spending (a refund takes off); a split's parts count as magnitudes */
const spentOf = (slice: TxSliceView): number => (slice.fromParts ? Math.abs(slice.amountCents) : -slice.amountCents);

/** event money (#448): an expense is spending, any other money that came in for it takes off */
const eventNetOf = (slice: TxSliceView): number => (slice.effType === 'expense' ? spentOf(slice) : -slice.amountCents);

export interface PeriodLedger {
  /** category spending, signed: a refund takes off */
  byCategory: ReadonlyMap<string, number>;
  byRecurring: ReadonlyMap<string, number>;
  byDebt: ReadonlyMap<string, number>;
  /** what an event cost net of what came in for it, never below zero */
  byEvent: ReadonlyMap<string, number>;
  /** #455: what a cashed-out goal bought, signed like category spending; no subject or Unplanned row counts it */
  byGoal: ReadonlyMap<string, number>;
  /** the owners (`ownerKey`) whose figure holds a payment converted from another currency */
  estimated: ReadonlySet<string>;
  /** payments left out of every figure for want of a rate */
  notCounted: number;
}

export const ownerKey = (owner: SliceOwner): string => (owner.kind === 'category' ? `category:${owner.catId}` : `${owner.kind}:${owner.id}`);

const addTo = (map: Map<string, number>, key: string, cents: number) => map.set(key, (map.get(key) ?? 0) + cents);

/** a slice in the plan's money at its payment's own date; null without a rate */
function sliceInPlan(slice: TxSliceView, tx: Pick<TxView, 'currency' | 'date'>, lens: SpaceLens): { slice: TxSliceView; estimated: boolean } | null {
  if (slice.amountCents === 0) return { slice, estimated: false };
  const out = inLens(lens, slice.amountCents, tx.currency, tx.date);
  if (out.kind === 'noRate') return null;
  return { slice: { ...slice, amountCents: out.cents }, estimated: out.kind === 'estimated' };
}

interface LedgerSums {
  byCategory: Map<string, number>;
  byRecurring: Map<string, number>;
  byDebt: Map<string, number>;
  eventNet: Map<string, number>;
  byGoal: Map<string, number>;
}

function addOwned(sums: LedgerSums, owner: SliceOwner, slice: TxSliceView): void {
  switch (owner.kind) {
    case 'category':
      addTo(sums.byCategory, owner.catId, spentOf(slice));
      break;
    case 'recurring':
      addTo(sums.byRecurring, owner.id, Math.abs(slice.amountCents));
      break;
    case 'debt':
      addTo(sums.byDebt, owner.id, Math.abs(slice.amountCents));
      break;
    case 'event':
      addTo(sums.eventNet, owner.id, eventNetOf(slice));
      break;
    default:
      addTo(sums.byGoal, owner.id, spentOf(slice));
  }
}

interface LedgerMarks {
  estimated: Set<string>;
  leftOut: Set<string>;
}

/** one payment's owned slices into the sums, each in the plan's money; a slice without a rate leaves its payment out */
function addPayment(sums: LedgerSums, marks: LedgerMarks, tx: TxView, owners: SliceOwners, lens: SpaceLens): void {
  for (const raw of txSliceViews(tx)) {
    const owner = sliceOwner(raw, owners, tx.id);
    if (!owner) continue;
    const seen = sliceInPlan(raw, tx, lens);
    if (!seen) {
      marks.leftOut.add(tx.id);
      continue;
    }
    if (seen.estimated) marks.estimated.add(ownerKey(owner));
    addOwned(sums, owner, seen.slice);
  }
}

export function periodLedger(txs: readonly TxView[], period: Period, owners: SliceOwners, lens: SpaceLens): PeriodLedger {
  const sums: LedgerSums = { byCategory: new Map(), byRecurring: new Map(), byDebt: new Map(), eventNet: new Map(), byGoal: new Map() };
  const marks: LedgerMarks = { estimated: new Set(), leftOut: new Set() };
  for (const tx of txs) {
    if (tx.deleted === 0 && inPeriod(tx.date, period)) addPayment(sums, marks, tx, owners, lens);
  }
  const byEvent = new Map([...sums.eventNet].map(([id, net]): [string, number] => [id, Math.max(0, net)]));
  return { byCategory: sums.byCategory, byRecurring: sums.byRecurring, byDebt: sums.byDebt, byEvent, byGoal: sums.byGoal, estimated: marks.estimated, notCounted: marks.leftOut.size };
}

/** a payment without a rate adds nothing to what an event cost before; `estimated` where a converted payment is in it */
export function eventNetBefore(txs: readonly TxView[], eventId: string, before: string, owners: SliceOwners, lens: SpaceLens): { cents: number; estimated: boolean } {
  let net = 0;
  let estimated = false;
  for (const tx of txs) {
    if (tx.deleted !== 0 || tx.date >= before) continue;
    for (const slice of txSliceViews(tx)) {
      const owner = sliceOwner(slice, owners, tx.id);
      const seen = owner?.kind === 'event' && owner.id === eventId ? sliceInPlan(slice, tx, lens) : null;
      if (!seen) continue;
      net += eventNetOf(seen.slice);
      estimated ||= seen.estimated;
    }
  }
  return { cents: Math.max(0, net), estimated };
}

/** how many earlier payments of these events their cost before a day leaves out: a plan that shows such an event says so */
export function eventsLeftOutBefore(txs: readonly TxView[], eventIds: ReadonlySet<string>, before: string, owners: SliceOwners, lens: SpaceLens): number {
  if (eventIds.size === 0) return 0;
  const unseen = (tx: TxView): boolean =>
    txSliceViews(tx).some((slice) => {
      const owner = sliceOwner(slice, owners, tx.id);
      return owner?.kind === 'event' && eventIds.has(owner.id) && sliceInPlan(slice, tx, lens) === null;
    });
  return txs.filter((tx) => tx.deleted === 0 && tx.date < before && unseen(tx)).length;
}

/** what a set of categories spent in a ledger, the blocked ones left out (they answer to an older subject) */
export function familySpentCents(family: ReadonlySet<string>, ledger: PeriodLedger, blocked?: ReadonlySet<string>): number {
  let total = 0;
  for (const id of family) if (!blocked?.has(id)) total += ledger.byCategory.get(id) ?? 0;
  return total;
}

/** money a row of the Unplanned segment holds for this period only (#494) — the model fills it in from the plan's one-offs */
interface UnplannedFunding {
  fundedCents?: number;
  /** what it spent holds a payment converted from another currency (absent = no) */
  estimated?: boolean;
}

/** only where it is so: a row all in the plan's own currency carries no mark */
const markedRow = <R extends UnplannedFunding>(row: R, estimated: boolean): R => (estimated ? { ...row, estimated: true } : row);

export interface UnplannedMain extends UnplannedFunding {
  kind: 'category';
  mainId: string;
  cents: number;
  subs: { catId: string; cents: number }[];
}

export interface UnplannedRecurring extends UnplannedFunding {
  kind: 'recurring';
  sourceId: string;
  name: string;
  icon?: string;
  cents: number;
}

export interface UnplannedDebt extends UnplannedFunding {
  kind: 'debt';
  sourceId: string;
  name: string;
  color?: string;
  cents: number;
}

export interface UnplannedEvent extends UnplannedFunding {
  kind: 'event';
  sourceId: string;
  name: string;
  icon?: string;
  color?: string;
  cents: number;
}

export interface UnplannedGoal extends UnplannedFunding {
  kind: 'goal';
  sourceId: string;
  name: string;
  icon?: string;
  color?: string;
  cents: number;
}

// each slice has one owner (sliceOwner): the source wins over the category, so "Plan it" adds the mirrored subject
export type UnplannedRow = UnplannedMain | UnplannedRecurring | UnplannedDebt | UnplannedEvent | UnplannedGoal;

export const unplannedKey = (row: Pick<UnplannedMain, 'kind' | 'mainId'> | Pick<Exclude<UnplannedRow, UnplannedMain>, 'kind' | 'sourceId'>): string =>
  `${row.kind}:${row.kind === 'category' ? row.mainId : row.sourceId}`;

// category spending no expense or budget subject answers for; locked families and uncategorised rows are not spending here
export function unplannedByCategory(ledger: PeriodLedger, covered: ReadonlySet<string>, catalog: CatalogLookup): UnplannedMain[] {
  const byMain = new Map<string, Map<string, number>>();
  for (const [catId, spent] of ledger.byCategory) {
    if (!catId || covered.has(catId)) continue;
    const cat = catalog.byId(catId);
    const mainId = cat.parentId ?? cat.id;
    if (LOCKED_MAIN_IDS.has(mainId)) continue;
    const subs = byMain.get(mainId) ?? new Map<string, number>();
    subs.set(catId, (subs.get(catId) ?? 0) + spent);
    byMain.set(mainId, subs);
  }
  return [...byMain]
    .map(([mainId, subs]) =>
      markedRow<UnplannedMain>(
        {
          kind: 'category',
          mainId,
          cents: [...subs.values()].reduce((sum, v) => sum + v, 0),
          subs: [...subs].map(([catId, cents]) => ({ catId, cents })).sort((a, b) => b.cents - a.cents),
        },
        [...subs.keys()].some((catId) => ledger.estimated.has(ownerKey({ kind: 'category', catId }))),
      ),
    )
    .filter((main) => main.cents > 0)
    .sort((a, b) => b.cents - a.cents);
}

// the same sets the subjects read, so a source never drops out of "already spent" when its subject goes
export interface UnplannedSources {
  /** live recurring costs, stopped ones included */
  recurrings: readonly RecurringRow[];
  /** tracked debts outside the pool, archived ones included */
  loans: readonly AccountRow[];
  /** live events, archived ones included */
  events: readonly EventRow[];
  /** live goals, archived ones included */
  goals: readonly GoalRow[];
  contributions: readonly GoalContributionRow[];
}

const mirroredIds = (subjects: readonly PlanSubjectRow[], segment: PlanSegmentKind): Set<string> =>
  new Set(subjects.filter((s) => s.deleted === 0 && s.segment === segment && s.sourceId).map((s) => s.sourceId!));

const byCents = <R extends { cents: number }>(rows: R[]): R[] => rows.filter((r) => r.cents > 0).sort((a, b) => b.cents - a.cents);

type UnplannedSource = UnplannedRecurring | UnplannedDebt | UnplannedEvent | UnplannedGoal;

export function unplannedSources(
  subjects: readonly PlanSubjectRow[],
  sources: UnplannedSources,
  ledger: PeriodLedger,
  period: Period,
): UnplannedSource[] {
  const held = (segment: PlanSegmentKind) => mirroredIds(subjects, segment);
  const converted = (kind: 'recurring' | 'debt' | 'event', id: string) => ledger.estimated.has(ownerKey({ kind, id }));
  const recurringHeld = held('recurring');
  const recurring = byCents(
    sources.recurrings
      .filter((r) => r.deleted === 0 && !recurringHeld.has(r.id))
      .map((r) => markedRow<UnplannedRecurring>({ kind: 'recurring', sourceId: r.id, name: r.name, icon: r.icon, cents: ledger.byRecurring.get(r.id) ?? 0 }, converted('recurring', r.id))),
  );
  const debtHeld = held('debts');
  const debts = byCents(
    sources.loans
      .filter((a) => a.deleted === 0 && !debtHeld.has(a.id))
      .map((a) => markedRow<UnplannedDebt>({ kind: 'debt', sourceId: a.id, name: a.name, color: a.color, cents: ledger.byDebt.get(a.id) ?? 0 }, converted('debt', a.id))),
  );
  const eventHeld = held('events');
  const events = byCents(
    sources.events
      .filter((e) => e.deleted === 0 && !eventHeld.has(e.id))
      .map((e) => markedRow<UnplannedEvent>({ kind: 'event', sourceId: e.id, name: e.name, icon: e.icon, color: e.color, cents: ledger.byEvent.get(e.id) ?? 0 }, converted('event', e.id))),
  );
  const goalHeld = held('goals');
  const goals = byCents(
    sources.goals
      .filter((g) => g.deleted === 0 && !goalHeld.has(g.id))
      .map((g): UnplannedGoal => ({ kind: 'goal', sourceId: g.id, name: g.name, icon: g.icon, color: g.color, cents: goalRealizedCents(g.id, sources.contributions, period) })),
  );
  return [...recurring, ...debts, ...events, ...goals];
}

// the plan's own reading order: what must be paid first (recurring, loans), then categories, then events and goals
export function unplannedRows(
  subjects: readonly PlanSubjectRow[],
  sources: UnplannedSources,
  ledger: PeriodLedger,
  period: Period,
  covered: ReadonlySet<string>,
  catalog: CatalogLookup,
): UnplannedRow[] {
  const mirrored = unplannedSources(subjects, sources, ledger, period);
  const first = mirrored.filter((r) => r.kind === 'recurring' || r.kind === 'debt');
  const last = mirrored.filter((r) => r.kind === 'event' || r.kind === 'goal');
  return [...first, ...unplannedByCategory(ledger, covered, catalog), ...last];
}

const goalHeldBefore = (goalId: string, contributions: readonly GoalContributionRow[], period: Period): number =>
  contributions.filter((c) => c.deleted === 0 && c.goalId === goalId && c.date < period.start).reduce((sum, c) => sum + c.amountCents, 0);

export function goalRealizedCents(goalId: string, contributions: readonly GoalContributionRow[], period: Period): number {
  return contributions
    .filter((c) => c.deleted === 0 && c.goalId === goalId && c.amountCents > 0 && inPeriod(c.date, period))
    .reduce((sum, c) => sum + c.amountCents, 0);
}

// share: the length a shorter period takes its part of (30.44 is the average month); shortest: no calendar month is under
// 28 days, so a monthly plan's period always holds a monthly budget whole
const BUDGET_CYCLES: Record<BudgetRow['every'], { share: number; shortest: number } | null> = {
  week: { share: 7, shortest: 7 },
  '2weeks': { share: 14, shortest: 14 },
  month: { share: 30.44, shortest: 28 },
  period: null,
};

export function budgetTargetCents(budget: BudgetRow, period: Period, opts: BudgetPeriodOpts = {}): { cents: number; cycles: number } {
  const cycle = BUDGET_CYCLES[budget.every];
  const days = periodLengthDays(period);
  if (cycle === null) return { cents: budget.amountCents, cycles: 1 };
  if (days < cycle.shortest) {
    return { cents: Math.round((budget.amountCents * days) / cycle.share), cycles: 1 };
  }
  let cycles = 0;
  const first = cycleIndex(budget, period.start, opts);
  for (let index = first; index < first + 64; index += 1) {
    const start = budgetPeriodAt(budget, index, opts).start;
    if (start > period.end) break;
    if (start >= period.start) cycles += 1;
  }
  cycles = Math.max(1, cycles);
  return { cents: budget.amountCents * cycles, cycles };
}

export function spreadTargetCents(amountCents: number, carriedCents: number, periodsLeft: number): number {
  const left = Math.max(1, periodsLeft);
  return Math.max(0, Math.round((amountCents - carriedCents) / left));
}

const RECURRING_CYCLE_DAYS: Record<RecurringRow['every'], number> = { week: 7, month: 30.44, year: 365.25 };

// #557: a cost not due every period (a yearly bill in a monthly plan) is set aside to be spent later, so its unspent
// leftover stays with the period; a cost due every period hands it back
export const isLongCadence = (rec: Pick<RecurringRow, 'every' | 'everyN'>, period: Period): boolean =>
  RECURRING_CYCLE_DAYS[rec.every] * Math.max(1, rec.everyN ?? 1) > periodLengthDays(period) + 3;

type PlannedCost = Pick<RecurringRow, 'active' | 'amountCents' | 'currency' | 'every' | 'everyN' | 'dueDay' | 'dueMonth' | 'since' | 'until'>;

/** an amount kept in another currency, in the plan's money at the newest rate; null without a rate */
export function inPlanMoney(money: Money, lens: SpaceLens): { cents: number; estimated: boolean } | null {
  const out = inLens(lens, money.cents, money.currency, 'latest');
  return out.kind === 'noRate' ? null : { cents: out.cents, estimated: out.kind === 'estimated' };
}

/** a cost's amount in its own currency */
const costMoney = (rec: Pick<RecurringRow, 'amountCents' | 'currency'>, lens: SpaceLens): Money => ({ cents: Math.abs(rec.amountCents), currency: recurringCurrency(rec, lens.currency) });

const marked = (aside: SetAside, estimated: boolean): SetAside => (estimated ? { ...aside, estimated: true } : aside);

export function recurringDueFrom(rec: Pick<PlannedCost, 'active' | 'every' | 'everyN' | 'dueDay' | 'dueMonth' | 'since' | 'until'>, period: Period): string | null {
  return nextDueDate(rec, period.start);
}

// #692: two ways to set money aside for something that is paid in a later period — a yearly bill, a quarterly loan
// payment, a goal with a date, an event still to come.
// spread: what is still to save over the periods left — whatever is held so far, the rest lands evenly.
// catchUp: an even share per period counted from where the saving began — a period that starts late asks for
//          everything the earlier periods would have set aside, the ones after it for one share each.
export type PlanPace = 'spread' | 'catchUp';

/** the choice is the plan's own: it rides on the subject, and a carry-over hands it to the next period's plan */
export const paceOf = (subject: Pick<PlanSubjectRow, 'pace'>): PlanPace => (subject.pace === 'catchUp' ? 'catchUp' : 'spread');

export interface CostCycle {
  /** the periods the saving runs over, through the one the money leaves in */
  periods: number;
  /** this period's place in them, from 1 */
  periodNo: number;
  /** the periods until the money leaves, this one included */
  periodsLeft: number;
  /** the amount over the cycle's periods */
  evenCents: number;
}

// a cycle is never shorter than what is left of it (a period type changed halfway, a cadence anchored anew)
const cycleOf = (periodsLeft: number, wholePeriods: number, amountCents: number): CostCycle => {
  const periods = Math.max(periodsLeft, wholePeriods);
  return { periods, periodNo: periods - periodsLeft + 1, periodsLeft, evenCents: Math.round(amountCents / periods) };
};

/** what a subject is saving toward, and where the period stands on the way there */
export interface SetAside {
  /** the bill, the payment, the goal's target, what the event still costs */
  amountCents: number;
  /** what is held toward it before this period's own funding */
  heldCents: number;
  /** the day the money leaves */
  due: string;
  cycle: CostCycle;
  /** a goal's even share rounds up: never a cent short on the day */
  roundUp?: boolean;
  /** the amount was converted from the source's own currency */
  estimated?: boolean;
}

/** this period's share on top of what is held */
export function paceShareCents(aside: Pick<SetAside, 'amountCents' | 'heldCents' | 'cycle' | 'roundUp'>, pace: PlanPace): number {
  const { amountCents, heldCents, cycle } = aside;
  const open = Math.max(0, amountCents - heldCents);
  if (pace === 'catchUp') return Math.min(open, Math.max(0, Math.round((amountCents * cycle.periodNo) / cycle.periods) - heldCents));
  return aside.roundUp ? Math.ceil(open / Math.max(1, cycle.periodsLeft)) : spreadTargetCents(amountCents, heldCents, cycle.periodsLeft);
}

type Cadence = Pick<RecurringRow, 'every' | 'everyN' | 'dueDay'>;

/** the periods of one payment's cycle: from the one after its previous due date through the one it is due in */
const paymentCycle = (cadence: Cadence, space: PeriodSpace, period: Period, due: string, amountCents: number): CostCycle =>
  cycleOf(periodsUntil(space, period, due), periodsUntil(space, periodAt(space, previousDueDate(cadence, due)), due) - 1, amountCents);

/** a cost's next payment as something to save toward, in the plan's money; null while nothing is due any more or
 *  where the cost's currency has no rate */
export function recurringSetAside(rec: PlannedCost, space: PeriodSpace, period: Period, carriedCents: number, lens: SpaceLens): SetAside | null {
  const due = recurringDueFrom(rec, period);
  const seen = inPlanMoney(costMoney(rec, lens), lens);
  if (!due || !seen) return null;
  return marked({ amountCents: seen.cents, heldCents: carriedCents, due, cycle: paymentCycle(rec, space, period, due, seen.cents) }, seen.estimated);
}

/** where a period stands in the cycle of a cost's next payment; null while nothing is due any more */
export const costCycle = (rec: PlannedCost, space: PeriodSpace, period: Period, lens: SpaceLens): CostCycle | null =>
  recurringSetAside(rec, space, period, 0, lens)?.cycle ?? null;

/** this period's share on top of what earlier periods set aside and never spent; null where the cost's currency has
 *  no rate, so nothing is asked as if it were the plan's money */
export function recurringTargetCents(rec: PlannedCost, space: PeriodSpace, period: Period, carriedCents: number, lens: SpaceLens, pace: PlanPace = 'spread'): number | null {
  const seen = inPlanMoney(costMoney(rec, lens), lens);
  if (!seen) return null;
  // a cost due more than once inside the period (weekly in a monthly plan) wants every occurrence, not one
  const occurrences = rec.active === 1 ? occurrencesBetween(rec, period.start, period.end).length : 0;
  if (occurrences > 1) return Math.max(0, occurrences * seen.cents - carriedCents);
  const aside = recurringSetAside(rec, space, period, carriedCents, lens);
  return aside ? paceShareCents(aside, pace) : spreadTargetCents(seen.cents, carriedCents, 1);
}

/** `currency` absent: a shape kept in the plan's own */
type LoanPayment = Pick<AccountRow, 'paymentCents' | 'paymentEvery' | 'paymentEveryN' | 'paymentDay'> & { currency?: string };

const paymentMoney = (loan: LoanPayment, lens: SpaceLens): Money => ({ cents: Math.abs(loan.paymentCents ?? 0), currency: loan.currency ?? lens.currency });

/** a loan's next payment as something to save toward, in the plan's money; null without a payment, a day it is due on
 *  or a rate for the loan's currency */
export function debtSetAside(loan: LoanPayment, space: PeriodSpace, period: Period, carriedCents: number, lens: SpaceLens): SetAside | null {
  const cadence = debtPaymentCadence(loan);
  const due = cadence ? nextDueDate(cadence, period.start) : null;
  const seen = loan.paymentCents ? inPlanMoney(paymentMoney(loan, lens), lens) : null;
  if (!cadence || !due || !seen) return null;
  return marked({ amountCents: seen.cents, heldCents: carriedCents, due, cycle: paymentCycle(cadence, space, period, due, seen.cents) }, seen.estimated);
}

/** null where the loan's currency has no rate */
export function debtTargetCents(loan: LoanPayment, space: PeriodSpace, period: Period, carriedCents: number, lens: SpaceLens, pace: PlanPace = 'spread'): number | null {
  if (!loan.paymentCents) return 0;
  const seen = inPlanMoney(paymentMoney(loan, lens), lens);
  if (!seen) return null;
  const aside = debtSetAside(loan, space, period, carriedCents, lens);
  return aside ? paceShareCents(aside, pace) : spreadTargetCents(seen.cents, carriedCents, 1);
}

/** a payment that is not due inside the period: what is set aside for it stays with it into the next (#692) */
export const debtDueLater = (loan: LoanPayment, period: Period): boolean => {
  const due = nextDebtPaymentDate(loan, period.start);
  return !!due && due > period.end;
};

/** a clock from before munni is no birthday (the server's floor stamp reads as 1970) */
const EARLIEST_BIRTH_MS = Date.UTC(2020, 0, 1);

/** the day a goal or an event was made: where saving for it could have begun */
function bornOn(row: { fieldVersions?: Record<string, string> }): string | null {
  const at = bornAtMs(row.fieldVersions);
  if (at < EARLIEST_BIRTH_MS) return null;
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

/** the periods from the one a goal or event was made in through the one its money leaves in */
function ownCycle(row: { fieldVersions?: Record<string, string> }, space: PeriodSpace, period: Period, due: string, amountCents: number): CostCycle {
  const left = periodsUntil(space, period, due);
  const born = bornOn(row);
  return cycleOf(left, born ? periodsUntil(space, periodAt(space, born), due) : left, amountCents);
}

type DatedGoal = Pick<GoalRow, 'targetCents' | 'targetDate'> & { fieldVersions?: Record<string, string> };

/** a goal with a date as something to save toward; `heldCents` is what it holds when the period begins */
export function goalSetAside(goal: DatedGoal, heldCents: number, space: PeriodSpace, period: Period): SetAside | null {
  if (!goal.targetDate) return null;
  return { amountCents: goal.targetCents, heldCents, due: goal.targetDate, cycle: ownCycle(goal, space, period, goal.targetDate, goal.targetCents), roundUp: true };
}

export function goalTargetCents(goal: DatedGoal & Pick<GoalRow, 'allocatedCents'>, space: PeriodSpace, period: Period, pace: PlanPace = 'spread'): number | null {
  const aside = goalSetAside(goal, goal.allocatedCents, space, period);
  return aside ? paceShareCents(aside, pace) : null;
}

/** an event's first and last day; an event with one date is that one day, an undated one has neither */
const eventSpan = (event: Pick<EventRow, 'from' | 'to'>): { start: string; end: string } | null => {
  const start = event.from ?? event.to;
  const end = event.to ?? event.from;
  return start && end ? { start, end } : null;
};

/** #504: an event is past for a period once it ended before the period starts; an undated event never is */
export const isEventPast = (event: Pick<EventRow, 'from' | 'to'>, period: Period): boolean => {
  const span = eventSpan(event);
  return !!span && span.end < period.start;
};

/** the event takes place (in part) inside the period — or has no date, so it could be any time */
export const eventInPeriod = (event: Pick<EventRow, 'from' | 'to'>, period: Period): boolean => {
  const span = eventSpan(event);
  return !span || (span.start <= period.end && span.end >= period.start);
};

type PlannedEvent = Pick<EventRow, 'from' | 'to' | 'budgetCents' | 'budgetCurrency'> & { fieldVersions?: Record<string, string> };

interface EventTotal {
  /** in the plan's money; null without a figure or without a rate */
  cents: number | null;
  estimated: boolean;
  /** the estimate in its own currency, which has no rate into the plan's */
  noRate: Money | null;
}

/** the person's own total (typed in the plan's money), else the estimate through `eventBudgetIn` */
export function eventTotalIn(event: PlannedEvent, ownTotalCents: number | null | undefined, lens: SpaceLens): EventTotal {
  if (ownTotalCents !== null && ownTotalCents !== undefined) return { cents: ownTotalCents, estimated: false, noRate: null };
  const seen = eventBudgetIn(event, lens.currency, lens.book);
  // an estimate of nought is a figure all the same
  if (!seen) return { cents: event.budgetCents ?? null, estimated: false, noRate: null };
  if (seen.cents === null) return { cents: null, estimated: false, noRate: seen.own };
  return { cents: seen.cents, estimated: seen.estimated, noRate: null };
}

/** an event still to come as something to save toward: the person's own total, else the estimate, less what it cost
 *  already; null for an undated event, one without a figure or one whose estimate has no rate */
export function eventSetAside(
  event: PlannedEvent,
  ownTotalCents: number | null | undefined,
  space: PeriodSpace,
  period: Period,
  carriedCents: number,
  spentBeforeCents: number,
  lens: SpaceLens,
): SetAside | null {
  const total = eventTotalIn(event, ownTotalCents, lens);
  const span = eventSpan(event);
  if (total.cents === null || !span) return null;
  const amountCents = Math.max(0, total.cents - spentBeforeCents);
  return marked({ amountCents, heldCents: carriedCents, due: span.start, cycle: ownCycle(event, space, period, span.start, amountCents) }, total.estimated);
}

// #504: the person's own total, else the estimate; what it cost before and what was set aside come off, the rest
// is set aside over the periods until it starts; undated, all of it is due now
export function eventTargetCents(
  event: PlannedEvent,
  ownTotalCents: number | null | undefined,
  frame: { space: PeriodSpace; period: Period; lens: SpaceLens },
  carriedCents: number,
  spentBeforeCents: number,
  pace: PlanPace = 'spread',
): number | null {
  const total = eventTotalIn(event, ownTotalCents, frame.lens).cents;
  if (total === null) return null;
  const aside = eventSetAside(event, ownTotalCents, frame.space, frame.period, carriedCents, spentBeforeCents, frame.lens);
  return aside ? paceShareCents(aside, pace) : spreadTargetCents(Math.max(0, total - spentBeforeCents), carriedCents, 1);
}

export interface PaceOffer {
  pace: PlanPace;
  /** what this period asks for on top of what is held */
  nowCents: number;
  /** what each period after it asks for, once this one is funded as asked */
  laterCents: number;
}

/** the two ways side by side, for money that leaves in a later period; null where there is nothing to choose (it
 *  leaves in this period, so all of it is wanted now) */
export function paceOffers(aside: SetAside | null): PaceOffer[] | null {
  if (!aside || aside.cycle.periodsLeft <= 1) return null;
  const spread = paceShareCents(aside, 'spread');
  const catchUp = paceShareCents(aside, 'catchUp');
  // the next period's ask once this one is funded: one even share on pace, less where the subject is ahead of it
  const next = { ...aside, heldCents: aside.heldCents + catchUp, cycle: { ...aside.cycle, periodNo: aside.cycle.periodNo + 1 } };
  return [
    { pace: 'spread', nowCents: spread, laterCents: spread },
    { pace: 'catchUp', nowCents: catchUp, laterCents: paceShareCents(next, 'catchUp') },
  ];
}

/** on pace: both ways ask for the same money this period and after it, so there is nothing to choose between;
 *  a cent apart is the two roundings, not a choice */
export const sameOffers = (offers: readonly PaceOffer[]): boolean =>
  offers.every((offer) => Math.abs(offer.nowCents - offers[0].nowCents) <= 1 && Math.abs(offer.laterCents - offers[0].laterCents) <= 1);

/** the target a subject would have on the other way, built like its measured one: this period's share plus what
 *  earlier periods carried in */
export const offerTargetCents = (view: Pick<SubjectView, 'carriedCents'>, offer: Pick<PaceOffer, 'nowCents'>): number =>
  withCarried(offer.nowCents, view.carriedCents) ?? 0;

// settled (#557: an ahead period earlier funding covers) wins; overspent (more left than funded) is red
// past target but funded: green with orange stripes (#517); budgets are green from nought (a ceiling)
// a skipped subject is green by decree
export function subjectStatus(
  segment: PlanSegmentKind,
  targetCents: number | null,
  fundedCents: number,
  realizedCents: number,
  snoozed: boolean,
  settled = false,
): SubjectStatus {
  if (settled) return 'settled';
  if (snoozed) return 'snoozed';
  if (realizedCents > fundedCents) return 'overspent';
  if (targetCents !== null && targetCents > 0 && realizedCents > targetCents) return 'overTarget';
  if (OPTIONAL_SEGMENTS.has(segment)) return 'funded';
  if (targetCents !== null && targetCents > 0) return fundedCents >= targetCents ? 'funded' : 'underfunded';
  return fundedCents > 0 ? 'funded' : 'neutral';
}

export interface SubjectView {
  subject: PlanSubjectRow;
  /** what the subject should hold by the end of the period: this period's share on top of what rolled over */
  targetCents: number | null;
  /** what it holds: the period's own funding (the row's `fundedCents`) and what rolled over, never below zero */
  fundedCents: number;
  realizedCents: number;
  /** #557: what earlier periods set aside and never spent (costs and loan payments due later, events, goals); part of
   *  funded and target */
  carriedCents: number;
  /** #692: what it is saving toward when its money leaves on a known day; null where there is none */
  setAside: SetAside | null;
  /** #557: ahead only — the funding before it already pays the loan, reaches the goal or covers the event */
  settledAhead: boolean;
  cycles: number;
  status: SubjectStatus;
  /** the source row is gone (a deleted budget, loan, goal or recurring cost) */
  orphaned: boolean;
  /** money leaves this period: an occurrence, goal date or event inside it, every expense, budget, loan payment */
  dueThisPeriod: boolean;
  /** #535: older subjects holding some of this one's categories — their spending is counted there, not here */
  overlaps: Overlap[];
  /** #532: a debt whose account is in the money pool — paying it moves money inside the pool, so nothing to plan */
  inPool: boolean;
  /** the target holds an amount converted from the source's own currency (`subjectView` always says; absent = no) */
  targetEstimated?: boolean;
  /** what was spent holds a payment converted from another currency (absent = no) */
  realizedEstimated?: boolean;
  /** the source's amount in its own currency, which has no rate into the plan's: no target is asked and nothing is
   *  compared with it (absent = every amount has one) */
  noRate?: Money | null;
}

export const canSkipPeriod = (view: Pick<SubjectView, 'subject' | 'dueThisPeriod'>): boolean =>
  view.subject.segment !== 'expenses' && view.subject.segment !== 'budgets' && !view.dueThisPeriod;

export interface SubjectContext {
  space: PeriodSpace & Pick<SpaceRow, 'weekStart'>;
  /** the plan's money is the space's currency: every amount of another currency reaches it through these rates */
  lens: SpaceLens;
  period: Period;
  ledger: PeriodLedger;
  catalog: CatalogLookup;
  budgetsById: ReadonlyMap<string, BudgetRow>;
  recurringsById: ReadonlyMap<string, RecurringRow>;
  /** every tracked debt the space sees, the pool's own included (#532) */
  loansById: ReadonlyMap<string, AccountRow>;
  eventsById: ReadonlyMap<string, EventRow>;
  goalsById: ReadonlyMap<string, GoalRow>;
  contributions: readonly GoalContributionRow[];
  poolIds: ReadonlySet<string>;
  /** what the event cost in earlier periods, and whether a converted payment is in it */
  eventSpentBefore: (eventId: string) => { cents: number; estimated: boolean };
  /** per source id: what earlier periods set aside and never spent — only the sources that keep it (#557) */
  carriedBySource: ReadonlyMap<string, number>;
  /** the period lies after the current one: nothing happened in it yet, and funding before it can settle a subject (#557) */
  ahead?: boolean;
  /** ahead: what the periods before it, from the current one on, hold for a loan and have not paid yet */
  debtFundedBefore?: (loanId: string) => number;
  budgetOpts: BudgetPeriodOpts;
}

const NO_OVERLAPS: Overlap[] = [];

function categoryShare(
  subject: PlanSubjectRow,
  family: ReadonlySet<string>,
  ctx: SubjectContext,
  reservations: ReadonlyMap<string, Reservation> | undefined,
): { realized: number; overlaps: Overlap[]; realizedEstimated: boolean } {
  const overlaps = reservations ? overlapsOf(subject.id, family, reservations) : NO_OVERLAPS;
  const blocked = new Set(overlaps.flatMap((o) => o.catIds));
  const realizedEstimated = [...family].some((catId) => !blocked.has(catId) && ctx.ledger.estimated.has(ownerKey({ kind: 'category', catId })));
  return { realized: familySpentCents(family, ctx.ledger, blocked), overlaps, realizedEstimated };
}

/** a source's spending holds a payment converted from another currency; categories answer through `categoryShare` */
function sourceSpentEstimated(subject: PlanSubjectRow, ledger: PeriodLedger): boolean {
  const id = subject.sourceId ?? '';
  if (subject.segment === 'recurring') return ledger.estimated.has(ownerKey({ kind: 'recurring', id }));
  if (subject.segment === 'debts') return ledger.estimated.has(ownerKey({ kind: 'debt', id }));
  if (subject.segment === 'events') return ledger.estimated.has(ownerKey({ kind: 'event', id }));
  return false;
}

interface Measured {
  target: number | null;
  realized: number;
  cycles?: number;
  dueThisPeriod?: boolean;
  overlaps?: Overlap[];
  inPool?: boolean;
  settled?: boolean;
  setAside?: SetAside | null;
  /** the target holds a converted amount */
  estimated?: boolean;
  realizedEstimated?: boolean;
  noRate?: Money | null;
}

const withCarried = (share: number | null, carried: number): number | null => (share === null ? null : share + carried);

type Measure = (subject: PlanSubjectRow, ctx: SubjectContext, carried: number, reservations: ReadonlyMap<string, Reservation> | undefined) => Measured | null;

const source = <T>(byId: ReadonlyMap<string, T>, subject: PlanSubjectRow): T | undefined => byId.get(subject.sourceId ?? '');

/** ahead (#557): what is still owed, in the plan's money, less what the periods before this one hold for it; null
 *  where the loan's currency has no rate, so the two are never set against each other */
function debtOpenAhead(loan: AccountRow, lens: SpaceLens, fundedBefore: (loanId: string) => number): number | null {
  const owed = inPlanMoney({ cents: loanRemainingCents(loan), currency: loan.currency }, lens);
  return owed ? Math.max(0, owed.cents - fundedBefore(loan.id)) : null;
}

const MEASURE: Record<PlanSegmentKind, Measure> = {
  expenses: (subject, ctx, _carried, reservations) => ({
    target: subject.targetCents ?? 0,
    ...categoryShare(subject, subjectFamily(subject, ctx.catalog), ctx, reservations),
  }),
  budgets: (subject, ctx, _carried, reservations) => {
    const budget = source(ctx.budgetsById, subject);
    if (!budget) return null;
    const scaled = budgetTargetCents(budget, ctx.period, ctx.budgetOpts);
    return { target: scaled.cents, cycles: scaled.cycles, ...categoryShare(subject, budgetFamily(budget.catIds, ctx.catalog), ctx, reservations) };
  },
  recurring: (subject, ctx, carried) => {
    const rec = source(ctx.recurringsById, subject);
    if (!rec) return null;
    const realized = ctx.ledger.byRecurring.get(rec.id) ?? 0;
    const dueThisPeriod = rec.active === 1 && occurrencesBetween(rec, ctx.period.start, ctx.period.end).length > 0;
    const own = costMoney(rec, ctx.lens);
    const seen = inPlanMoney(own, ctx.lens);
    if (!seen) return { target: null, realized, dueThisPeriod, noRate: own };
    return {
      target: withCarried(recurringTargetCents(rec, ctx.space, ctx.period, carried, ctx.lens, paceOf(subject)), carried),
      realized,
      dueThisPeriod,
      setAside: recurringSetAside(rec, ctx.space, ctx.period, carried, ctx.lens),
      estimated: seen.estimated,
    };
  },
  debts: (subject, ctx, carried) => {
    const loan = source(ctx.loansById, subject);
    if (!loan) return null;
    const inPool = ctx.poolIds.has(loan.id);
    const realized = ctx.ledger.byDebt.get(loan.id) ?? 0;
    // #683: paid back whenever asks for nothing; the plan funds it by hand, with no target to read as €0
    if (!inPool && hasNoFixedPayment(loan)) return { target: null, realized, inPool };
    const dueThisPeriod = !debtDueLater(loan, ctx.period);
    if (inPool) return { target: carried, realized, inPool, setAside: null, dueThisPeriod };
    const own = paymentMoney(loan, ctx.lens);
    const seen = inPlanMoney(own, ctx.lens);
    if (!seen) return { target: null, realized, inPool, dueThisPeriod, noRate: own };
    const share = debtTargetCents(loan, ctx.space, ctx.period, carried, ctx.lens, paceOf(subject)) ?? 0;
    const setAside = debtSetAside(loan, ctx.space, ctx.period, carried, ctx.lens);
    const open = ctx.ahead && ctx.debtFundedBefore && share !== 0 ? debtOpenAhead(loan, ctx.lens, ctx.debtFundedBefore) : null;
    const base = { realized, inPool, setAside, dueThisPeriod, estimated: seen.estimated };
    if (open === null) return { ...base, target: share + carried };
    return { ...base, target: Math.min(share, open) + carried, settled: open === 0 };
  },
  events: (subject, ctx, carried) => {
    const event = source(ctx.eventsById, subject);
    if (!event) return null;
    const realized = ctx.ledger.byEvent.get(event.id) ?? 0;
    const dueThisPeriod = eventInPeriod(event, ctx.period);
    const total = eventTotalIn(event, subject.targetCents, ctx.lens);
    if (total.noRate) return { target: null, realized, dueThisPeriod, noRate: total.noRate };
    const spentBefore = ctx.eventSpentBefore(event.id);
    const share = eventTargetCents(event, subject.targetCents, ctx, carried, spentBefore.cents, paceOf(subject));
    return {
      setAside: eventSetAside(event, subject.targetCents, ctx.space, ctx.period, carried, spentBefore.cents, ctx.lens),
      target: withCarried(share, carried),
      realized,
      dueThisPeriod,
      // #557 (user 2026-11-11): a fully funded event that is still to come needs nothing ahead
      settled: ctx.ahead === true && share === 0 && carried > 0 && !isEventPast(event, ctx.period),
      // what it cost before comes off the total: a converted payment there is in the target too
      estimated: total.estimated || (spentBefore.estimated && spentBefore.cents > 0),
    };
  },
  goals: (subject, ctx, carried) => {
    const goal = source(ctx.goalsById, subject);
    if (!goal) return null;
    // from what the goal held when the period began: a target that shrinks with the period's own contributions reads them as past it;
    // what the plan set aside for it and has not moved to savings yet counts as on its way (#557)
    const heldBefore = goalHeldBefore(goal.id, ctx.contributions, ctx.period);
    const share = goalTargetCents({ ...goal, allocatedCents: heldBefore + carried }, ctx.space, ctx.period, paceOf(subject));
    return {
      setAside: goalSetAside(goal, heldBefore + carried, ctx.space, ctx.period),
      target: withCarried(share, carried),
      realized: goalRealizedCents(goal.id, ctx.contributions, ctx.period),
      dueThisPeriod: !!goal.targetDate && goal.targetDate <= ctx.period.end,
      settled: ctx.ahead === true && carried > 0 && heldBefore + carried >= goal.targetCents,
    };
  },
};

/** a segment this build does not know (a newer device's) reads as nothing to say */
const UNKNOWN: Measured = { target: null, realized: 0 };

// `reservations` decides which overlapping categories count: a later subject counts none of an older one's (#535)
export function subjectView(subject: PlanSubjectRow, ctx: SubjectContext, reservations?: ReadonlyMap<string, Reservation>): SubjectView {
  const carried = ctx.carriedBySource.get(subject.sourceId ?? '') ?? 0;
  // the row holds the period's own funding — below zero once rolled-over money was taken away again
  const funded = Math.max(0, subject.fundedCents + carried);
  const measure = MEASURE[subject.segment] as Measure | undefined;
  const measured = measure ? measure(subject, ctx, carried, reservations) : UNKNOWN;
  const m = measured ?? UNKNOWN;
  return {
    subject,
    targetCents: m.target,
    fundedCents: funded,
    realizedCents: m.realized,
    carriedCents: carried,
    setAside: m.setAside ?? null,
    cycles: m.cycles ?? 1,
    status: subjectStatus(subject.segment, m.target, funded, m.realized, subject.snoozed === 1, m.settled),
    settledAhead: m.settled ?? false,
    orphaned: measured === null,
    dueThisPeriod: m.dueThisPeriod ?? true,
    overlaps: m.overlaps ?? NO_OVERLAPS,
    inPool: m.inPool ?? false,
    targetEstimated: m.estimated ?? false,
    realizedEstimated: m.realizedEstimated ?? sourceSpentEstimated(subject, ctx.ledger),
    noRate: m.noRate ?? null,
  };
}

export const shortfallCents = (view: Pick<SubjectView, 'targetCents' | 'fundedCents'>): number =>
  view.targetCents === null ? 0 : Math.max(0, view.targetCents - view.fundedCents);

export interface PlanBarParts {
  /** spent out of what was funded */
  spentCents: number;
  /** funded and still there */
  leftCents: number;
  /** spent beyond the funding */
  overCents: number;
  /** the part of the target neither funding nor spending reaches */
  gapCents: number;
  /** of the spent part: what lies past the target while the funding still covers it (#517) */
  pastTargetCents: number;
  /** of what is still there: what was funded beyond the target (#692) */
  aboveCents: number;
}

// #691: one subject's money in the parts its bar draws; a period of net refunds reads as nothing spent
export function planBarParts(view: Pick<SubjectView, 'targetCents' | 'fundedCents' | 'realizedCents'>): PlanBarParts {
  const funded = Math.max(0, view.fundedCents);
  const realized = Math.max(0, view.realizedCents);
  const target = Math.max(0, view.targetCents ?? 0);
  const spent = Math.min(realized, funded);
  return {
    spentCents: spent,
    leftCents: funded - spent,
    overCents: realized - spent,
    gapCents: Math.max(0, target - Math.max(funded, realized)),
    pastTargetCents: target > 0 ? Math.max(0, spent - target) : 0,
    aboveCents: target > 0 ? Math.max(0, funded - Math.max(target, spent)) : 0,
  };
}

/** funded money not yet spent — what can be taken away without going red */
export const slackCents = (view: Pick<SubjectView, 'fundedCents' | 'realizedCents'>): number =>
  Math.max(0, view.fundedCents - view.realizedCents);

// period's own share and funding (#557): rolled-over money is no funding ahead, a settled subject asks for none
// nothing mandatory to fund counts for nothing
export function planFundedFraction(views: readonly Pick<SubjectView, 'subject' | 'targetCents' | 'fundedCents' | 'carriedCents'>[]): number {
  let need = 0;
  let got = 0;
  for (const view of views) {
    if (OPTIONAL_SEGMENTS.has(view.subject.segment) || view.subject.snoozed === 1) continue;
    const share = (view.targetCents ?? 0) - view.carriedCents;
    if (share <= 0) continue;
    need += share;
    got += Math.min(share, Math.max(0, view.fundedCents - view.carriedCents));
  }
  return need > 0 ? got / need : 0;
}

/** the circle's colour as it fills: nothing, a month, two, three or more (user ruling) */
export function aheadColor(count: number): 'grey' | 'green' | 'orange' | 'red' {
  if (count < 1) return 'grey';
  if (count < 2) return 'green';
  if (count < 3) return 'orange';
  return 'red';
}

export interface TargetEstimate {
  lastCents: number | null;
  averageCents: number | null;
}

/** what a family cost in the previous period and on average — the past periods' ledgers newest last, the current one excluded */
export function estimateTarget(family: ReadonlySet<string>, pastLedgers: readonly PeriodLedger[]): TargetEstimate {
  if (pastLedgers.length === 0) return { lastCents: null, averageCents: null };
  const spent = pastLedgers.map((ledger) => familySpentCents(family, ledger));
  return {
    lastCents: spent.at(-1) ?? null,
    averageCents: Math.round(spent.reduce((sum, v) => sum + v, 0) / spent.length),
  };
}

export interface CoverCandidates {
  picks: SubjectView[];
  all: SubjectView[];
}

// picks: subjects already past their target (nothing planned is lost) and budgets (a ceiling), most slack first
export function coverCandidates(views: readonly SubjectView[], forSubjectId: string): CoverCandidates {
  const all = views
    .filter((v) => v.subject.id !== forSubjectId && v.subject.deleted === 0 && slackCents(v) > 0)
    .sort((a, b) => slackCents(b) - slackCents(a));
  const generous = (v: SubjectView) =>
    OPTIONAL_SEGMENTS.has(v.subject.segment) || (v.targetCents !== null && v.fundedCents > v.targetCents) || v.subject.snoozed === 1;
  const picks = all.filter(generous).slice(0, 3);
  return { picks: picks.length > 0 ? picks : all.slice(0, 3), all };
}

export function fillInOrder(views: readonly SubjectView[], availableCents: number): Map<string, number> {
  const out = new Map<string, number>();
  let left = Math.max(0, availableCents);
  for (const view of views) {
    if (view.subject.snoozed === 1) continue;
    const need = shortfallCents(view);
    if (need <= 0 || left <= 0) continue;
    const give = Math.min(need, left);
    out.set(view.subject.id, give);
    left -= give;
  }
  return out;
}

export interface SubjectShape {
  segment: PlanSegmentKind;
  order: number;
  name: string;
  icon?: string;
  color?: string;
  catIds?: string[];
  excludeCatIds?: string[];
  targetCents?: number;
  sourceId?: string;
  /** #692: how it is set aside — the choice goes where the subject is copied to */
  pace?: 'catchUp';
}

export const subjectShape = (subject: PlanSubjectRow): SubjectShape => ({
  segment: subject.segment,
  order: subject.order,
  name: subject.name,
  icon: subject.icon,
  color: subject.color,
  catIds: subject.catIds ? [...subject.catIds].sort((a, b) => a.localeCompare(b)) : undefined,
  excludeCatIds: subject.excludeCatIds?.length ? [...subject.excludeCatIds].sort((a, b) => a.localeCompare(b)) : undefined,
  targetCents: subject.targetCents,
  sourceId: subject.sourceId,
  pace: subject.pace === 'catchUp' ? 'catchUp' : undefined,
});

export interface RelevanceSources {
  recurringsById: ReadonlyMap<string, Pick<RecurringRow, 'active' | 'until'>>;
  loansById: ReadonlyMap<string, Pick<AccountRow, 'archived' | 'balanceCents'>>;
  budgetsById: ReadonlyMap<string, Pick<BudgetRow, 'active'>>;
  eventsById: ReadonlyMap<string, Pick<EventRow, 'from' | 'to' | 'archived'>>;
  goalsById: ReadonlyMap<string, Pick<GoalRow, 'archived' | 'allocatedCents' | 'targetCents'>>;
  poolIds: ReadonlySet<string>;
}

// stays behind: an event over before it starts (#504), a debt paid off, archived or in the pool, a goal reached or archived,
// a stopped or ended cost, a budget switched off, a gone source; an expense subject always goes along
export function stillRelevant(shape: Pick<SubjectShape, 'segment' | 'sourceId'>, period: Period, sources: RelevanceSources): boolean {
  const id = shape.sourceId ?? '';
  switch (shape.segment) {
    case 'recurring': {
      const rec = sources.recurringsById.get(id);
      return !!rec && rec.active === 1 && (!rec.until || rec.until >= period.start);
    }
    case 'debts': {
      const loan = sources.loansById.get(id);
      return !!loan && loan.archived !== 1 && !sources.poolIds.has(id) && loanRemainingCents(loan) > 0;
    }
    case 'budgets':
      return sources.budgetsById.get(id)?.active === 1;
    case 'events': {
      const event = sources.eventsById.get(id);
      return !!event && event.archived !== 1 && !isEventPast(event, period);
    }
    case 'goals': {
      const goal = sources.goalsById.get(id);
      return !!goal && goal.archived !== 1 && goal.allocatedCents < goal.targetCents;
    }
    default:
      return true;
  }
}

const signature = (shape: SubjectShape): string =>
  [
    shape.segment,
    shape.sourceId ?? '',
    (shape.catIds ?? []).join(','),
    (shape.excludeCatIds ?? []).join(','),
    shape.targetCents ?? '',
    shape.segment === 'expenses' ? shape.name : '',
  ].join('|');

export function sameSubjects(a: readonly PlanSubjectRow[], b: readonly PlanSubjectRow[]): boolean {
  const live = (rows: readonly PlanSubjectRow[]) =>
    rows
      .filter((r) => r.deleted === 0)
      .map((r) => signature(subjectShape(r)))
      .sort((x, y) => x.localeCompare(y));
  const left = live(a);
  const right = live(b);
  return left.length === right.length && left.every((s, i) => s === right[i]);
}

export interface BlueprintSources {
  catalog: CatalogLookup & { all: { id: string }[] };
  budgetIds: ReadonlySet<string>;
  recurringIds: ReadonlySet<string>;
  loanIds: ReadonlySet<string>;
  eventIds: ReadonlySet<string>;
  goalIds: ReadonlySet<string>;
}

export function brokenSubjects(subjects: readonly PlanSubjectRow[], sources: BlueprintSources): PlanSubjectRow[] {
  const known = new Set(sources.catalog.all.map((c) => c.id));
  return subjects.filter((s) => {
    if (s.deleted !== 0) return false;
    switch (s.segment) {
      case 'expenses':
        return (s.catIds ?? []).some((id) => !known.has(id));
      case 'budgets':
        return !sources.budgetIds.has(s.sourceId ?? '');
      case 'recurring':
        return !sources.recurringIds.has(s.sourceId ?? '');
      case 'debts':
        return !sources.loanIds.has(s.sourceId ?? '');
      case 'events':
        return !sources.eventIds.has(s.sourceId ?? '');
      case 'goals':
        return !sources.goalIds.has(s.sourceId ?? '');
      default:
        return false;
    }
  });
}

export interface RecommendInput {
  catalog: CatalogLookup & { parents: { id: string; icon?: string; color?: string }[] };
  nameOf: (catId: string) => string;
  /** the past periods' ledgers, newest last, the current one excluded */
  pastLedgers: readonly PeriodLedger[];
  budgets: readonly BudgetRow[];
  recurrings: readonly RecurringRow[];
  accounts: readonly AccountRow[];
  /** the money pool's accounts: a card in the pool is no debt to plan (#532) */
  poolIds?: ReadonlySet<string>;
  events?: readonly EventRow[];
  goals: readonly GoalRow[];
  /** what the person earns per period, when it can be told (the recurring income or the period's income); null = unknown */
  incomeCents: number | null;
  space: PeriodSpace;
  /** the plan's money: the income is typed in it, and every cost or loan of another currency reaches it through it */
  lens: SpaceLens;
  period: Period;
}

const plannableLoan = (a: AccountRow, poolIds: ReadonlySet<string> | undefined): boolean =>
  a.deleted === 0 && a.archived !== 1 && isDebtTracked(a) && !poolIds?.has(a.id);

// nothing is funded, the person looks first; goals come in only when the income leaves room after everything else
export function recommendSubjects(input: RecommendInput): SubjectShape[] {
  const out: SubjectShape[] = [];
  const budgets = input.budgets.filter((b) => b.deleted === 0 && b.active === 1);
  const reserved = new Set(budgets.flatMap((b) => [...budgetFamily(b.catIds, input.catalog)]));
  const loans = input.accounts.filter((a) => plannableLoan(a, input.poolIds));

  let order = 0;
  for (const rec of input.recurrings.filter((r) => r.deleted === 0 && r.active === 1)) {
    out.push({ segment: 'recurring', order: order++, name: rec.name, icon: rec.icon, sourceId: rec.id });
  }
  order = 0;
  for (const loan of loans) {
    out.push({ segment: 'debts', order: order++, name: loan.name, sourceId: loan.id });
  }
  order = 0;
  let planned = 0;
  for (const parent of input.catalog.parents) {
    const family = subjectFamily({ catIds: [parent.id] }, input.catalog);
    if ([...family].some((id) => reserved.has(id))) continue;
    const estimate = estimateTarget(family, input.pastLedgers);
    const last = estimate.lastCents ?? 0;
    const average = estimate.averageCents ?? 0;
    if (last <= 0 && average <= 0) continue;
    const target = Math.round((last + average) / 2);
    planned += target;
    out.push({ segment: 'expenses', order: order++, name: input.nameOf(parent.id), icon: parent.icon, color: parent.color, catIds: [parent.id], targetCents: target });
  }
  order = 0;
  for (const budget of budgets) {
    planned += budgetTargetCents(budget, input.period).cents;
    out.push({ segment: 'budgets', order: order++, name: budget.name, icon: budget.icon, sourceId: budget.id });
  }
  order = 0;
  for (const event of (input.events ?? []).filter((e) => e.deleted === 0 && e.archived !== 1 && !!e.budgetCents && !isEventPast(e, input.period))) {
    planned += eventTargetCents(event, null, input, 0, 0) ?? 0;
    out.push({ segment: 'events', order: order++, name: event.name, icon: event.icon, color: event.color, sourceId: event.id });
  }
  const committed =
    planned +
    // a cost or loan without a rate asks nothing here: it is never added as if it were the plan's money
    input.recurrings.filter((r) => r.deleted === 0 && r.active === 1).reduce((sum, r) => sum + (recurringTargetCents(r, input.space, input.period, 0, input.lens) ?? 0), 0) +
    loans.reduce((sum, a) => sum + (debtTargetCents(a, input.space, input.period, 0, input.lens) ?? 0), 0);
  if (input.incomeCents !== null && input.incomeCents > committed) {
    order = 0;
    for (const goal of input.goals.filter((g) => g.deleted === 0 && g.archived !== 1)) {
      out.push({ segment: 'goals', order: order++, name: goal.name, icon: goal.icon, color: goal.color, sourceId: goal.id });
    }
  }
  return out;
}
