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

// #133: the special cats a row may pick by its account type and side; Interest/Fees exist only on the pot's own
// ledger, where the matrix runs sign-inverted
export function allowedSpecialCats(sourceType: AccountType | undefined, direction: 'debit' | 'credit'): ReadonlySet<string> {
  // a credit card is both a regular account and a debt: its ledger takes both families' cells (it is unstamped,
  // so purchases stay expenses)
  if (sourceType === 'credit') {
    return new Set([...allowedSpecialCats('loan', direction), ...allowedSpecialCats(undefined, direction)]);
  }
  const out = direction === 'debit';
  switch (sourceType === undefined ? undefined : accountStamp(sourceType)) {
    case 'saving':
      return new Set(out ? ['savingWithdraw', 'savingFees'] : ['savingDeposit', 'savingInterest']);
    case 'debtPayment':
      return new Set(out ? ['debtBorrowed', 'debtInterest', 'debtFees'] : ['loanRepayment']);
    case 'investment':
      // #252: the brokerage's own ledger adds Bought (-) and Sold (+) next to the movement pair and value stories
      return new Set(out ? ['investWithdraw', 'investBuy', 'investFees'] : ['investContribution', 'investSell', 'investDividend']);
    default:
      // #252: bank/cash/credit rows see only the movement pair (Invested/Withdrawn), never Bought/Sold
      return new Set(
        out
          ? ['savingDeposit', 'loanRepayment', 'investContribution', 'fundingOut', 'transferOut', 'cashWithdraw']
          : ['savingWithdraw', 'debtBorrowed', 'investWithdraw', 'fundingIn', 'transferIn', 'cashDeposit'],
      );
  }
}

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
export const fitToMatrix = (catId: string, sourceType: AccountType | undefined, direction: 'debit' | 'credit'): string | null =>
  specialCatType(catId) ? sideIn(catId, allowedSpecialCats(sourceType, direction)) : catId;

/** the account types a movement family's counterparty may offer on a regular account: the bijection read the other way */
export function counterTypesForFamily(family: TxType): readonly AccountType[] | undefined {
  switch (family) {
    case 'saving':
      return ['savings'];
    case 'debtPayment':
      // #218: a credit card can take a debt payment too: the one counter kind in TWO families (transfer is the default)
      return ['loan', 'mortgage', 'credit'];
    case 'investment':
      return ['brokerage'];
    case 'funding':
      return ['funding'];
    case 'transfer':
      // #574: a cash counter is the ATM pair's alone: "Transfer out" to the wallet only repeated "Cash withdraw"
      return ['checking', 'credit'];
    default:
      return undefined;
  }
}

/** #339: account types that can be SOME family's counterparty; drives the pick-by-counter chips */
export const COUNTERABLE_ACCOUNT_TYPES: ReadonlySet<AccountType> = new Set([
  'savings',
  'loan',
  'mortgage',
  'credit',
  'brokerage',
  'funding',
  'checking',
  'cash',
]);

// a pot is filled from, and emptied to, any account that holds money; never a debt. A funding pot stays out: named from
// a stamped ledger it would count as funded nowhere
const POT_COUNTERS: readonly AccountType[] = ['checking', 'cash', 'credit', 'savings', 'brokerage'];
// a debt is paid from any of those, and a new loan can pay off an old one
const DEBT_COUNTERS: readonly AccountType[] = [...POT_COUNTERS, 'loan', 'mortgage'];

/** On a stamped ledger the counterparty is where the money came from or went to, so the ledger decides and not the
 *  category: "Set aside" there does not point at a pot, it stands on one */
function ledgerCounters(ledger: AccountType | undefined): readonly AccountType[] | undefined {
  const stamp = accountStamp(ledger);
  if (!stamp) return undefined;
  return stamp === 'debtPayment' ? DEBT_COUNTERS : POT_COUNTERS;
}

/** The account types an ask may list for a payment filed `catId` on a `ledger` of this type; undefined = every account
 *  (no category that means a kind yet). Whatever a stamped ledger's row is filed as, naming a counterparty makes it that
 *  ledger's movement, so its list is the same for all of them */
export function counterTypesFor(catId: string | undefined, ledger: AccountType | undefined): readonly AccountType[] | undefined {
  const own = ledgerCounters(ledger);
  if (own) return own;
  if (catId === 'cashWithdraw' || catId === 'cashDeposit') return ['cash'];
  const family = specialCatType(catId);
  return family ? counterTypesForFamily(family) : undefined;
}

/** #218: with a counterparty standing, the categories narrow to what it can mean on this ledger (a credit card: two; on
 *  a stamped ledger its own movement, also for a counterparty an ask would no longer offer) */
export function movementCatsForCounter(counterType: AccountType, direction: 'debit' | 'credit', ledger: AccountType | undefined): ReadonlySet<string> {
  if (ledgerCounters(ledger)) return new Set([...allowedSpecialCats(ledger, direction)].filter(isMovementCat));
  const cell = allowedSpecialCats(undefined, direction);
  return new Set([...cell].filter((catId) => counterTypesFor(catId, ledger)?.includes(counterType)));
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
