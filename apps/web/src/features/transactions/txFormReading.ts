import type { SpaceAccount } from '@/db/joined';
import type { AccountRow, TransactionRow, TxSplitCat, TxType } from '@/db/types';
import type { Catalog } from '@/domain/catalog';
import { UNCATEGORIZED_ID, isMovementCat, specialCatType } from '@/domain/categories';
import { canCountInBalance } from '@/domain/entryMatch';
import { countsOnAccount } from '@/domain/manualBalance';
import { turnedFiling } from '@/domain/turnedFiling';
import type { TurnedFiling } from '@/domain/turnedFiling';
import { accountStamp, counterGoesWith, familyForCounter, movementCatOn } from '@/domain/txType';
import { localToday } from '@/application/recurring';
import { amountProblem } from '@/lib/amountProblem';
import { fieldCents } from '@/lib/money';
import type { Lang } from '@/i18n';

/** what the transaction form holds that decides whether it can be saved and as what */
export interface TxFormEntry {
  amount: string;
  isExpense: boolean;
  merchant: string;
  date: string;
  accountId: string | null;
  catId: string;
  /** #684: the category follows the counterparty and the sign until the person picks one */
  catFromCounter: boolean;
  /** the spread the category is the largest of; null = one category */
  cats: TxSplitCat[] | null;
  adjustment: boolean;
  linkedAccountId: string | null;
  /** that counterparty was set on another device after the category was confirmed here */
  counterElsewhere: string | null;
}

/** what the form's entry is read against */
export interface TxFormFacts {
  row: TransactionRow | undefined;
  accounts: readonly SpaceAccount[] | undefined;
  /** the accounts a hand entry may be put on */
  writable: readonly SpaceAccount[];
  counterAccounts: readonly SpaceAccount[] | undefined;
  cats: Pick<Catalog, 'byId'>;
  historyStartDate: string | undefined;
  /** #269: the typed number is the balance to land on, not the transaction's value */
  adjustTarget: boolean;
  lang: Lang;
}

/** the single real manual account picks itself; the #348 cash wallet is a choice that must not break that self-pick */
const soleAccountId = (writable: readonly AccountRow[]): string | null => {
  const real = writable.filter((a) => !a.defaultFor);
  if (real.length === 1) return real[0].id;
  if (real.length === 0 && writable.length === 1) return writable[0].id;
  return null;
};

function bankEntryFacts(account: AccountRow | undefined, date: string): { onBank: boolean; futureOnBank: boolean; canCount: boolean } {
  if (!account || account.source === 'manual') return { onBank: false, futureOnBank: false, canCount: false };
  return { onBank: true, futureOnBank: !!date && date > localToday(), canCount: canCountInBalance(date, account) };
}

// #815: the other side may be an account of the person that this space does not show: named, with nothing booked on it
function counterSides(all: readonly SpaceAccount[] | undefined, linkedAccountId: string | null) {
  const linked = all?.find((a) => a.id === linkedAccountId);
  return { linkedAccount: linked, bookedCounter: linked?.outside ? undefined : linked };
}

/** #684: the category a counterparty and the sign mean on this account; null while the counterparty's row is not there yet */
function counterCat(ledger: AccountRow['type'] | undefined, linked: Pick<AccountRow, 'type'> | undefined, isExpense: boolean): string | null {
  if (!linked) return null;
  return movementCatOn(ledger, linked.type, isExpense ? -1 : 1);
}

/** #834: the counterparty set elsewhere that the category confirmed here cannot have. Nothing is said while the accounts are
 *  still to load; one this device does not hold goes with a movement alone */
function conflictingCounter(entry: TxFormEntry, facts: TxFormFacts, ledger: AccountRow['type'] | undefined, linked: SpaceAccount | undefined): string | undefined {
  const id = entry.counterElsewhere;
  if (!id || !facts.counterAccounts) return undefined;
  if (entry.adjustment || (entry.cats?.length ?? 0) > 1) return id;
  const direction = entry.isExpense ? 'debit' : 'credit';
  const goes = linked ? counterGoesWith(entry.catId, ledger, linked.type, direction) : isMovementCat(entry.catId);
  return goes ? undefined : id;
}

/** the money runs another way than it is stored, it stands on another account, or it is filed anew */
const filingMoved = (row: TransactionRow | undefined, entry: TxFormEntry, accountId: string | null): boolean =>
  !row || entry.isExpense !== (row.amountCents < 0) || accountId !== row.accountId || entry.catId !== (row.catId ?? UNCATEGORIZED_ID);

/** What the entry is filed as on the side and the account it has now. Worked out and never kept: turned back, it is what
 *  the person picked. A payment left as stored is not judged, and a split's parts carry the categories themselves */
function filingNow(
  entry: TxFormEntry,
  facts: TxFormFacts,
  on: { accountId: string | null; account: SpaceAccount | undefined; linked: SpaceAccount | undefined },
): TurnedFiling<TxSplitCat[] | null> {
  const { account, linked } = on;
  const catId = (entry.catFromCounter ? counterCat(account?.type, linked, entry.isExpense) : null) ?? entry.catId;
  const asIs = { catId, cats: entry.cats };
  // an account whose row is still to load says nothing yet about its ledger
  const unread = !!on.accountId && !account;
  if (entry.adjustment || unread || facts.row?.splits?.length || !filingMoved(facts.row, entry, on.accountId)) return asIs;
  return turnedFiling(
    { ...asIs, counterId: entry.linkedAccountId },
    {
      ledger: account?.type,
      direction: entry.isExpense ? 'debit' : 'credit',
      typeOf: (id) => (id === linked?.id ? linked.type : undefined),
      catOf: (id) => {
        const cat = facts.cats.byId(id);
        return cat.id === id ? cat : undefined;
      },
    },
  );
}

// #309: adjustments carry no counterparty, and the debt family keeps its bare story:
// the unassigned-payments bucket collects loan rows until a real loan claims them
const movementCounterMissing = (adjustment: boolean, catId: string | null, linkedAccountId: string | null): boolean =>
  !adjustment && !!catId && isMovementCat(catId) && specialCatType(catId) !== 'debtPayment' && !linkedAccountId;

/** #133: the same derivation order as the choke: adjustment > stamp > diamond category > counterparty > sign */
function formEffectiveType(
  adjustment: boolean,
  ownStamp: TxType | undefined,
  catId: string,
  linkedAccount: AccountRow | undefined,
  isExpense: boolean,
): TxType {
  if (adjustment) return 'adjustment';
  const linkedType = linkedAccount ? familyForCounter(linkedAccount.type) : undefined;
  return ownStamp ?? specialCatType(catId) ?? linkedType ?? (isExpense ? 'expense' : 'income');
}

/** such a row would vanish behind the display gate once saved, so a truthy return blocks save (arc 5) */
const blockingStartDate = (historyStartDate: string | undefined, date: string): string | undefined =>
  historyStartDate && date && date < historyStartDate ? historyStartDate : undefined;

/** an edited row's own amount is taken back out: it is replaced, so the balance it changes is the one without it */
function balanceWithout(account: AccountRow | undefined, row: TransactionRow | undefined): number {
  const held = account?.balanceCents ?? 0;
  if (!account || row?.accountId !== account.id) return held;
  // a row from before a hand-kept account's opening is no part of its balance: there is nothing to take out
  return account.source === 'manual' && !countsOnAccount({ ...account, openingDate: account.openingDate ?? undefined }, row) ? held : held - row.amountCents;
}

/** #619: a correction that names the balance to land on is the one amount that may be 0 */
const landsOnBalance = (adjustment: boolean, adjustTarget: boolean): boolean => adjustment && adjustTarget;

function signedManualCents(lands: boolean, cents: number, adjustBase: number, isExpense: boolean): number {
  const typed = isExpense ? -Math.abs(cents) : Math.abs(cents);
  return lands ? typed - adjustBase : typed;
}

/** The form's entry read against the row and the accounts as they stand: the screen shows this reading and the save
 *  judges by it, so what is written is what the same rules allow. */
export function readForm(entry: TxFormEntry, facts: TxFormFacts) {
  const { row, writable, adjustTarget } = facts;
  const { adjustment, date, isExpense, linkedAccountId } = entry;
  // the account that picks itself is a hand-kept one: a bank account is a choice, never a default
  const accountId = entry.accountId ?? soleAccountId(writable.filter((a) => a.source === 'manual'));
  const account = writable.find((a) => a.id === accountId);
  const bank = bankEntryFacts(account, date);
  // the entry's own currency until the accounts are read, so an edited amount is never shown in a currency it then leaves
  const currency = facts.accounts?.find((a) => a.id === accountId)?.currency ?? row?.currency ?? 'EUR';
  const cents = fieldCents(entry.amount, currency, facts.lang);
  const { linkedAccount, bookedCounter } = counterSides(facts.counterAccounts, linkedAccountId);
  const counterConflict = conflictingCounter(entry, facts, account?.type, linkedAccount);
  // the counterparty's row may load after the form opened: the category is derived, never stored ahead of it. One that
  // is still to be decided on says nothing about it
  const filed = counterConflict ? { ...entry, linkedAccountId: null } : entry;
  const { catId, cats, lost } = filingNow(filed, facts, { accountId, account, linked: counterConflict ? undefined : linkedAccount });
  // R1: a stamped account types its rows; R3: a special category pulls its type onto a standard row;
  // R2: a tracked counterparty = plain transfer
  const ownStamp = accountStamp(account?.type);
  const zeroCounts = landsOnBalance(adjustment, adjustTarget);
  const amountWrong = amountProblem(entry.amount, { currency, lang: facts.lang, allows: (typed) => zeroCounts || typed !== 0 });
  const adjustBase = balanceWithout(account, row);
  const signed = signedManualCents(zeroCounts, cents ?? 0, adjustBase, isExpense);
  const adjustDelta = adjustment && !amountWrong ? signed : null;
  const adjustNoop = adjustTarget && adjustDelta === 0;
  // a split's parts name their own counterparties
  const counterMissing = !row?.splits?.length && movementCounterMissing(adjustment, catId, linkedAccountId);
  const startGateBlocking = blockingStartDate(facts.historyStartDate, date);
  const whole = !!entry.merchant.trim() && !amountWrong && !!accountId && !!date;
  return {
    ...bank,
    accountId,
    account,
    currency,
    cents,
    signed,
    linkedAccount,
    bookedCounter,
    catId,
    cats,
    lostCatId: lost,
    ownStamp,
    effectiveType: formEffectiveType(adjustment, ownStamp, catId, linkedAccount, isExpense),
    amountWrong,
    adjustBase,
    adjustDelta,
    adjustNoop,
    counterMissing,
    counterConflict,
    startGateBlocking,
    valid: whole && !counterConflict && lost === undefined && !counterMissing && !startGateBlocking && !bank.futureOnBank && !adjustNoop,
  };
}

export type TxFormReading = ReturnType<typeof readForm>;
