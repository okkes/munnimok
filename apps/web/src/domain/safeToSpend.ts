import type { AccountRow, AccountType, RecurringRow, SpaceRow, SpendSetAside, TxView } from '@/db/types';
import { knownCents } from '@/lib/money';
import { namedCurrency } from './currency';
import { debtPaymentCadence, isDebtTracked } from './debts';
import { periodAt, periodLengthDays } from './planning';
import type { Period } from './periods';
import { addDays, cycleMonths, occurrencesBetween, recurringCurrency } from './recurring';
import { inLens } from './spaceLens';
import type { SpaceLens } from './spaceLens';
import { countsIn, tickedIn } from './tickSet';
import { txSliceViews } from './txSlices';

// #541: the balances of the accounts spent from, minus the hard facts (recurring costs and loan payments due before
// the period ends), minus the plan's set-asides picked to stay untouched; unpicked set-asides do not zero the number

/** a credit card pays like a checking account (#532) */
export const SPEND_TYPES: ReadonlySet<AccountType> = new Set<AccountType>(['checking', 'cash', 'savings', 'credit']);

const DEFAULT_TYPES: ReadonlySet<AccountType> = new Set<AccountType>(['checking', 'cash']);

/** the planner's set-asides on offer — recurring costs and debts are the hard facts already */
export const SET_ASIDE_KINDS: readonly SpendSetAside[] = ['goals', 'events', 'expenses', 'budgets', 'ahead'];

/** on the space row: the set-asides that come off, a tick each */
export const SET_ASIDES_SET = 'setAsides';

type SpendAccount = Pick<AccountRow, 'id' | 'type' | 'deleted' | 'archived'>;
/** on the space row: the accounts it sums */
export const SPEND_ACCOUNTS_SET = 'spendAccounts';

type SpendSpace = Partial<Pick<SpaceRow, 'spendAccounts' | `spendAccounts/${string}`>> | null | undefined;

export const isSpendCandidate = (account: SpendAccount): boolean =>
  account.deleted === 0 && account.archived !== 1 && SPEND_TYPES.has(account.type);

export function isSpendAccount(account: SpendAccount, space: SpendSpace): boolean {
  return isSpendCandidate(account) && countsIn(space, SPEND_ACCOUNTS_SET, account.id, DEFAULT_TYPES.has(account.type));
}

/** a pick that equals the default follows it again, so an account added later joins by itself */
export function isDefaultSpendPick(ids: ReadonlySet<string>, accounts: readonly SpendAccount[]): boolean {
  const defaults = accounts.filter((a) => isSpendCandidate(a) && DEFAULT_TYPES.has(a.type));
  return ids.size === defaults.length && defaults.every((a) => ids.has(a.id));
}

export interface SpendDue {
  kind: 'recurring' | 'loan';
  id: string;
  name: string;
  dates: string[];
  cents: number;
}

type Cadence = Pick<RecurringRow, 'every' | 'everyN' | 'dueDay' | 'dueMonth' | 'since' | 'until'>;

const DAY_MS = 86_400_000;
const daysApart = (a: string, b: string): number => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

const addDay = (map: Map<string, string[]>, key: string, day: string) => {
  const days = map.get(key);
  if (days) days.push(day);
  else map.set(key, [day]);
};

// only a row's own links or its parts can point at a cost — the rest of the history is skipped unread
const mayPay = (tx: TxView): boolean => !!tx.recurringId || !!tx.linkedAccountId || !!tx.splits?.length;

function paidTowards(tx: TxView): { costs: Set<string>; accounts: Set<string> } {
  const costs = new Set<string>();
  const accounts = new Set<string>();
  for (const slice of txSliceViews(tx)) {
    if (slice.amountCents >= 0) continue;
    if (slice.recurringId) costs.add(slice.recurringId);
    if (slice.linkedAccountId) accounts.add(slice.linkedAccountId);
  }
  return { costs, accounts };
}

function paymentDays(txs: readonly TxView[], until: string): { byRecurring: Map<string, string[]>; byAccount: Map<string, string[]> } {
  const byRecurring = new Map<string, string[]>();
  const byAccount = new Map<string, string[]>();
  for (const tx of txs) {
    if (tx.deleted !== 0 || tx.date > until || !mayPay(tx)) continue;
    const { costs, accounts } = paidTowards(tx);
    for (const id of costs) addDay(byRecurring, id, tx.date);
    for (const id of accounts) addDay(byAccount, id, tx.date);
  }
  for (const days of [...byRecurring.values(), ...byAccount.values()]) days.sort((a, b) => a.localeCompare(b));
  return { byRecurring, byAccount };
}

// a payment pays the occurrence nearest its day, whatever period it books in and whatever it came to
// a past occurrence without a linked payment is not asked for again: an unlinked payment would count twice
function stillOpen(cadence: Cadence, amountCents: number, paidOn: readonly string[], period: Period, today: string): Pick<SpendDue, 'dates' | 'cents'> | null {
  if (amountCents <= 0) return null;
  const from = addDays(period.start, -Math.ceil(cycleMonths(cadence) * 31));
  const occurrences = occurrencesBetween(cadence, from, period.end);
  const covered = new Set<string>();
  for (const paid of paidOn) {
    if (paid < from) continue;
    let nearest: string | null = null;
    for (const date of occurrences) {
      // a tie goes to the later occurrence: paid ahead rather than paid late
      if (!covered.has(date) && (nearest === null || daysApart(paid, date) <= daysApart(paid, nearest))) nearest = date;
    }
    if (nearest) covered.add(nearest);
  }
  const dates = occurrences.filter((date) => date >= period.start && date >= today && !covered.has(date));
  return dates.length > 0 ? { dates, cents: dates.length * amountCents } : null;
}

function loanDues(
  accounts: readonly AccountRow[],
  spendIds: ReadonlySet<string>,
  paidByAccount: ReadonlyMap<string, readonly string[]>,
  period: Period,
  today: string,
): { dues: SpendDue[]; loanIds: Set<string> } {
  const dues: SpendDue[] = [];
  const loanIds = new Set<string>();
  for (const loan of accounts) {
    if (loan.deleted !== 0 || loan.archived === 1 || loan.defaultFor || !isDebtTracked(loan)) continue;
    const cadence = debtPaymentCadence(loan);
    if (!cadence) continue;
    loanIds.add(loan.id);
    if (spendIds.has(loan.id)) continue;
    const open = stillOpen(cadence, Math.abs(loan.paymentCents ?? 0), paidByAccount.get(loan.id) ?? [], period, today);
    if (open) dues.push({ kind: 'loan', id: loan.id, name: loan.name, ...open });
  }
  return { dues, loanIds };
}

function recurringDues(
  recurrings: readonly RecurringRow[],
  noDueIds: ReadonlySet<string>,
  paidByRecurring: ReadonlyMap<string, readonly string[]>,
  period: Period,
  today: string,
): SpendDue[] {
  const dues: SpendDue[] = [];
  for (const rec of recurrings) {
    if (rec.deleted !== 0 || rec.active !== 1) continue;
    if (rec.linkedAccountId && noDueIds.has(rec.linkedAccountId)) continue;
    const open = stillOpen(rec, Math.abs(rec.amountCents), paidByRecurring.get(rec.id) ?? [], period, today);
    if (open) dues.push({ kind: 'recurring', id: rec.id, name: rec.name, ...open });
  }
  return dues;
}

// a loan among the picked accounts is no due (its balance counts, paying it moves money between them), nor is a
// recurring transfer to one; a recurring cost linked to a loan with a plan is that loan's payment, listed once
export function spendDues(input: {
  accounts: readonly AccountRow[];
  recurrings: readonly RecurringRow[];
  txs: readonly TxView[];
  spendIds: ReadonlySet<string>;
  period: Period;
  today: string;
}): SpendDue[] {
  const { period, today, spendIds } = input;
  const paid = paymentDays(input.txs, period.end);
  const loans = loanDues(input.accounts, spendIds, paid.byAccount, period, today);
  const noDueIds = new Set([...spendIds, ...loans.loanIds]);
  const dues = [...loans.dues, ...recurringDues(input.recurrings, noDueIds, paid.byRecurring, period, today)];
  return dues.sort((a, b) => a.dates[0].localeCompare(b.dates[0]) || a.name.localeCompare(b.name));
}

export interface SpendSetAsideLine {
  kind: SpendSetAside;
  cents: number;
  picked: boolean;
}

export interface SafeToSpend {
  period: Period;
  /** the days left in the period, today counted */
  days: number;
  /** the accounts spent from, balances in the ledger currency */
  accounts: AccountRow[];
  balanceCents: number;
  dues: SpendDue[];
  dueCents: number;
  /** every set-aside on offer while the space plans; none without a plan */
  setAsides: SpendSetAsideLine[];
  setAsideCents: number;
  cents: number;
  perDayCents: number;
  /** a balance or a payment in another currency is in the figure, converted */
  estimated: boolean;
  /** accounts in another currency without a rate, left out of the figure */
  missing: string[];
}

/** null when a figure of its own currency has no rate; an amount the bank does not state stays what it is */
function amountInLens(cents: number | undefined, currency: string, lens: SpaceLens): number | undefined | null {
  if (cents === undefined || !Number.isFinite(cents) || cents === 0) return cents;
  const out = inLens(lens, cents, currency, 'latest');
  return out.kind === 'noRate' ? null : out.cents;
}

/** an account's balance and payment in the lens currency at the newest rate; null without a rate */
function accountInLens(account: AccountRow, lens: SpaceLens): AccountRow | null {
  if (!namedCurrency(account.currency) || account.currency === lens.currency) return account;
  const balance = amountInLens(account.balanceCents, account.currency, lens);
  const payment = amountInLens(account.paymentCents, account.currency, lens);
  if (balance === null || payment === null) return null;
  return { ...account, balanceCents: balance ?? account.balanceCents, ...(payment === undefined ? {} : { paymentCents: payment }) };
}

/** a recurring cost's amount in the lens currency at the newest rate (a cost that names no currency is in the space's,
 *  which the lens is); null without a rate */
function recurringInLens(rec: RecurringRow, lens: SpaceLens): { rec: RecurringRow; converted: boolean } | null {
  const currency = recurringCurrency(rec, lens.currency);
  if (currency === lens.currency) return { rec, converted: false };
  const amountCents = amountInLens(rec.amountCents, currency, lens);
  return amountCents == null ? null : { rec: { ...rec, amountCents }, converted: true };
}

/** the live costs in the lens currency, the ones without a rate apart, and the ids of those that were converted */
function costsInLens(recurrings: readonly RecurringRow[], lens: SpaceLens): { priced: RecurringRow[]; unpriced: RecurringRow[]; converted: string[] } {
  const out = { priced: [] as RecurringRow[], unpriced: [] as RecurringRow[], converted: [] as string[] };
  for (const own of recurrings) {
    if (own.deleted !== 0 || own.active !== 1) continue;
    const lensed = recurringInLens(own, lens);
    if (lensed === null) {
      out.unpriced.push(own);
      continue;
    }
    out.priced.push(lensed.rec);
    if (lensed.converted) out.converted.push(own.id);
  }
  return out;
}

/** null when the space has no account money is spent from at all — nothing honest to say */
export function safeToSpend(input: {
  /** the space's accounts, each in its own currency */
  accounts: readonly AccountRow[];
  /** the ledger currency every balance and payment is converted into */
  lens: SpaceLens;
  space: Pick<SpaceRow, 'periodType' | 'periodDay' | 'spendAccounts' | `spendAccounts/${string}` | `setAsides/${string}`>;
  recurrings: readonly RecurringRow[];
  txs: readonly TxView[];
  /** what the plan holds per set-aside; null while the space plans nothing */
  held: Readonly<Record<SpendSetAside, number>> | null;
  today: string;
}): SafeToSpend | null {
  if (!input.accounts.some(isSpendCandidate)) return null;
  const period = periodAt(input.space, input.today);
  const inLedger = input.accounts.map((a) => ({ own: a, lensed: accountInLens(a, input.lens) }));
  const missing = inLedger
    .filter(({ own, lensed }) => lensed === null && (isSpendAccount(own, input.space) || (own.deleted === 0 && isDebtTracked(own))))
    .map(({ own }) => own.id);
  const counted = inLedger.flatMap(({ lensed }) => (lensed ? [lensed] : []));
  const accounts = counted.filter((a) => isSpendAccount(a, input.space));
  const balanceCents = accounts.reduce((sum, a) => sum + knownCents(a.balanceCents), 0);
  const costs = costsInLens(input.recurrings, input.lens);
  const spendIds = new Set(accounts.map((a) => a.id));
  const dues = spendDues({ ...input, recurrings: costs.priced, accounts: counted, spendIds, period });
  // a cost without a rate is named only when it would have come off
  const unpricedDues = spendDues({ ...input, recurrings: costs.unpriced, accounts: counted, spendIds, period });
  missing.push(...unpricedDues.filter((due) => due.kind === 'recurring').map((due) => due.id));
  const foreign = new Set([...counted.filter((a) => namedCurrency(a.currency) && a.currency !== input.lens.currency).map((a) => a.id), ...costs.converted]);
  const estimated = accounts.some((a) => foreign.has(a.id)) || dues.some((due) => foreign.has(due.id));
  const dueCents = dues.reduce((sum, due) => sum + due.cents, 0);
  const chosen = new Set(tickedIn(input.space, SET_ASIDES_SET));
  const held = input.held;
  const setAsides = held ? SET_ASIDE_KINDS.map((kind) => ({ kind, cents: Math.max(0, held[kind]), picked: chosen.has(kind) })) : [];
  const setAsideCents = setAsides.reduce((sum, line) => sum + (line.picked ? line.cents : 0), 0);
  const cents = balanceCents - dueCents - setAsideCents;
  const days = periodLengthDays({ start: input.today, end: period.end });
  return { period, days, accounts, balanceCents, dues, dueCents, setAsides, setAsideCents, cents, perDayCents: Math.floor(cents / days), estimated, missing };
}
