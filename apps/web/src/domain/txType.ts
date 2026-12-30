import { autoSubFor, isMovementCat, specialCatType, stampMovementSub } from './categories';
import type { AccountType, TxType } from '@/db/types';

// special accounts stamp every row's type (R1); credit is NOT stamped: its feed rows are purchases,
// its top-up legs stay transfers
export function accountStamp(accountType: AccountType | undefined): TxType | undefined {
  switch (accountType) {
    case 'savings':
      return 'saving';
    case 'mortgage':
    case 'loan':
      return 'debtPayment';
    case 'brokerage':
      return 'investment';
    default:
      return undefined;
  }
}

// R2: a row linked to ANY tracked counter-account is a TRANSFER; the special meaning lives on the counter leg,
// stamped by its own type
export function typeForLinkedAccount(accountType: AccountType): TxType {
  // #152: money to the shared funding pot is funding; the category family follows the counterparty
  return accountType === 'funding' ? 'funding' : 'transfer';
}

// #133: movement category, counterparty account type and money sign are the same fact;
// this is the family a counter account of this type means
export function familyForCounter(accountType: AccountType): TxType {
  return accountStamp(accountType) ?? typeForLinkedAccount(accountType);
}

// the ONE category an unstamped row files for a counter of this type (cash: the ATM pair, else the family's sign-picked sub)
export function movementCatFor(accountType: AccountType, amountCents: number): string {
  if (accountType === 'cash') return amountCents < 0 ? 'cashWithdraw' : 'cashDeposit';
  const sub = autoSubFor(familyForCounter(accountType), amountCents);
  return sub ?? (amountCents < 0 ? 'transferOut' : 'transferIn');
}

/** the category of a movement on this ledger with a counter of this type: a stamped ledger's own pair, whoever the other
 *  side is, else what the counter's kind means */
export const movementCatOn = (ledger: AccountType | undefined, counterType: AccountType, amountCents: number): string => {
  const stamp = accountStamp(ledger);
  return (stamp ? stampMovementSub(stamp, amountCents) : undefined) ?? movementCatFor(counterType, amountCents);
};

export type Direction = 'debit' | 'credit';
type Counters = readonly AccountType[];

const HOLDS_MONEY: Counters = ['checking', 'cash', 'savings', 'brokerage'];
// a pot is filled from, and emptied to, any account that holds money, a card's credit among them; never a debt. A funding
// pot stays out: named from a pot's own ledger it would count as funded nowhere
const POT_COUNTERS: Counters = [...HOLDS_MONEY, 'credit'];
// a loan is paid from any of those, and a new loan can pay off an old one
const LOAN_COUNTERS: Counters = [...POT_COUNTERS, 'loan', 'mortgage'];
// #218: a credit card can take a debt payment too: the one kind in two families (transfer is the default)
const OWED: Counters = ['loan', 'mortgage', 'credit'];
// #574: a cash counter is the ATM pair's alone: "Transfer out" to the wallet only repeated "Cash withdraw"
const PAYMENT_ACCOUNTS: Counters = ['checking', 'credit'];
// #857: a shared pot is an account attached as one, or simply the account the money lands on in the other space
const SHARED_POT: Counters = ['funding', ...HOLDS_MONEY];
// the bank charges these itself: no account of the person stands on the other side
const NOBODY: Counters = [];

const REGULAR_OUT: Readonly<Record<string, Counters>> = {
  savingDeposit: ['savings'],
  loanRepayment: OWED,
  investContribution: ['brokerage'],
  fundingOut: SHARED_POT,
  transferOut: PAYMENT_ACCOUNTS,
  cashWithdraw: ['cash'],
};
const REGULAR_IN: Readonly<Record<string, Counters>> = {
  savingWithdraw: ['savings'],
  debtBorrowed: OWED,
  investWithdraw: ['brokerage'],
  fundingIn: SHARED_POT,
  transferIn: PAYMENT_ACCOUNTS,
  cashDeposit: ['cash'],
};

/** THE counterparty table (#133, #861): the account a payment is on, the way its money runs, the special category it is
 *  filed as, and the kinds of account that may stand on the other side. A category without a cell is not offered there.
 *  Interest and fees exist only on the pot's own ledger, which reads a movement from the pot's side */
const COUNTER_TABLE = {
  regular: { debit: REGULAR_OUT, credit: REGULAR_IN },
  // a card is both a regular account and a debt (it is unstamped, so purchases stay expenses). Money that comes from a
  // loan is borrowed, so a repayment never names one
  card: {
    debit: { ...REGULAR_OUT, debtBorrowed: POT_COUNTERS, debtInterest: NOBODY, debtFees: NOBODY },
    credit: { ...REGULAR_IN, loanRepayment: POT_COUNTERS },
  },
  savings: {
    debit: { savingWithdraw: POT_COUNTERS, savingFees: POT_COUNTERS },
    credit: { savingDeposit: POT_COUNTERS, savingInterest: POT_COUNTERS },
  },
  loan: {
    debit: { debtBorrowed: LOAN_COUNTERS, debtInterest: LOAN_COUNTERS, debtFees: LOAN_COUNTERS },
    credit: { loanRepayment: LOAN_COUNTERS },
  },
  // #252: Bought and Sold stand here alone, next to the movement pair and the value stories
  brokerage: {
    debit: { investWithdraw: POT_COUNTERS, investBuy: POT_COUNTERS, investFees: POT_COUNTERS },
    credit: { investContribution: POT_COUNTERS, investSell: POT_COUNTERS, investDividend: POT_COUNTERS },
  },
} satisfies Record<string, Record<Direction, Readonly<Record<string, Counters>>>>;

function tableRowOf(ledger: AccountType | undefined): keyof typeof COUNTER_TABLE {
  switch (ledger) {
    case 'credit':
      return 'card';
    case 'savings':
    case 'brokerage':
    case 'loan':
      return ledger;
    case 'mortgage':
      return 'loan';
    default:
      return 'regular';
  }
}

const cellsOn = (ledger: AccountType | undefined, direction: Direction): Readonly<Record<string, Counters | undefined>> =>
  COUNTER_TABLE[tableRowOf(ledger)][direction];

/** the special categories a payment may be filed as on this account and side */
export const allowedSpecialCats = (ledger: AccountType | undefined, direction: Direction): ReadonlySet<string> =>
  new Set(Object.keys(cellsOn(ledger, direction)));

// the special categories that are each other's other side; interest, dividend and fees have none
const PAIRS: readonly (readonly [string, string])[] = [
  ['savingDeposit', 'savingWithdraw'],
  ['loanRepayment', 'debtBorrowed'],
  ['investContribution', 'investWithdraw'],
  ['investBuy', 'investSell'],
  ['fundingOut', 'fundingIn'],
  ['transferOut', 'transferIn'],
  ['cashWithdraw', 'cashDeposit'],
];
const INVERSE: ReadonlyMap<string, string> = new Map(PAIRS.flatMap(([a, b]) => [[a, b], [b, a]] as const));

/** the category as these choices allow it: itself, its other side, or null */
export function sideIn(catId: string, allowed: ReadonlySet<string>): string | null {
  if (allowed.has(catId)) return catId;
  const inverse = INVERSE.get(catId);
  return inverse && allowed.has(inverse) ? inverse : null;
}

// #564: a category obeys the picker's matrix: a wrong-side special becomes its other side here, else null
export const fitToMatrix = (catId: string, sourceType: AccountType | undefined, direction: Direction): string | null =>
  specialCatType(catId) ? sideIn(catId, allowedSpecialCats(sourceType, direction)) : catId;

/** The account types that may stand on the other side of a payment on `ledger`, its money running `direction`, filed as
 *  `catId`: the one answer for every ask and every check. undefined = any account: no category says a kind yet. A
 *  category stored for the other direction asks as its other side does */
export function counterTypesFor(catId: string | undefined, ledger: AccountType | undefined, direction: Direction): Counters | undefined {
  const cells = cellsOn(ledger, direction);
  const family = specialCatType(catId);
  const cell = catId && family ? cells[fitToMatrix(catId, ledger, direction) ?? ''] : undefined;
  if (cell) return cell;
  // whatever else such a row is filed as, naming a counterparty makes it this ledger's movement
  if (accountStamp(ledger)) return [...new Set(Object.values(cells).flatMap((types) => types ?? []))];
  return family && cells[autoSubFor(family, direction === 'debit' ? -1 : 1) ?? ''];
}

/** #218: with a counterparty standing, the categories narrow to what it can mean on this ledger; on a pot's or a loan's
 *  own ledger that is its movement, also for a counterparty an ask would no longer offer */
export function movementCatsForCounter(counterType: AccountType, direction: Direction, ledger: AccountType | undefined): ReadonlySet<string> {
  const cells = Object.entries(cellsOn(ledger, direction)).filter(([catId]) => isMovementCat(catId));
  const fitting = accountStamp(ledger) ? cells : cells.filter(([, types]) => types?.includes(counterType));
  return new Set(fitting.map(([catId]) => catId));
}

/** a payment filed so may have an account of this kind on its other side; an ordinary category has none */
export const counterGoesWith = (catId: string | undefined, ledger: AccountType | undefined, counterType: AccountType, direction: Direction): boolean =>
  !!specialCatType(catId) && (counterTypesFor(catId, ledger, direction)?.includes(counterType) ?? false);

/** what a payment is filed as once its counterparty is picked: a movement that account can stand for stays as filed (a
 *  card paid off is "Repaid" or a transfer), any other category gives way to what the account's kind means */
export function pickedCounterCat(filed: string | undefined, ledger: AccountType | undefined, counterType: AccountType, amountCents: number): string {
  const direction = amountCents < 0 ? 'debit' : 'credit';
  if (filed && movementCatsForCounter(counterType, direction, ledger).has(filed)) return filed;
  return movementCatOn(ledger, counterType, amountCents);
}

export function categoryConflictsWithType(catTxTypes: TxType[], txType: TxType): boolean {
  return catTxTypes.length > 0 && !catTxTypes.includes(txType);
}

// money leaving a savings account was taken out of it: the sign-picked pair of an unstamped leg would say "set aside"
function familySubFor(nextType: TxType, amountCents: number | undefined, ownStamp: TxType | undefined): string | undefined {
  if (amountCents === undefined) return undefined;
  return (ownStamp ? stampMovementSub(ownStamp, amountCents) : undefined) ?? autoSubFor(nextType, amountCents);
}

// nextType is the family the counter's kind means (nothing stores it); a conflicting category falls back to
// uncategorized + review, except with the sign known: the family's locked sub is truthful and needsReview stays untouched
export function applyTypeChange(options: {
  nextType: TxType;
  linkedAccountId: string | null;
  currentCatId: string | undefined;
  catTxTypes: TxType[];
  amountCents?: number;
  /** the row's own ledger (a savings, loan or brokerage account): its movement reads from the pot's side */
  ownStamp?: TxType;
}): { linkedAccountId?: string; catId?: string; needsReview?: 0 | 1 } {
  const conflict = categoryConflictsWithType(options.catTxTypes, options.nextType);
  const familySub = familySubFor(options.nextType, options.amountCents, options.ownStamp);
  const placeholder = !options.currentCatId || options.currentCatId === 'uncategorized';
  if (familySub && (conflict || placeholder)) {
    return { linkedAccountId: options.linkedAccountId ?? undefined, catId: familySub };
  }
  return {
    linkedAccountId: options.linkedAccountId ?? undefined,
    ...(conflict ? { catId: 'uncategorized', needsReview: 1 as const } : {}),
  };
}
