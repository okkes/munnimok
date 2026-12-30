import type { AccountRow, TransactionRow } from '@/db/types';
import { CARD_MATCH_DAYS, daysApart, fitsMatch, matchRows, titleLikeness } from './rowMatch';
import { isTicked } from './tickSet';

export { titleLikeness } from './rowMatch';

// #547: "your entry" is a hand-typed transaction on an account the bank or a statement fills: it counts until the bank's own
// transaction arrives, then links to it; nothing here reads or writes storage

/** on an entry: the bank rows it was taken apart from, a tick each (domain/tickSet) */
export const NOT_BANK_SET = 'notBank';

type Entry = Pick<TransactionRow, 'id' | 'accountId' | 'date' | 'amountCents' | 'merchant' | 'titleOverride' | 'bankTxId' | 'deleted'>;
type BankTx = Pick<TransactionRow, 'id' | 'accountId' | 'date' | 'amountCents' | 'merchant' | 'description' | 'deleted'>;

/** the bank's date may lie this many days from the entry's for the pair to be offered */
export const SUGGEST_DAYS = 7;
/** an offered pair may differ this share in amount (a tip, a rounded exchange rate) */
export const SUGGEST_AMOUNT_SHARE = 0.02;
/** a balance dated this many days past an entry has clearly passed it */
export const PASSED_DAYS = 2;

const DAY_MS = 86_400_000;
const daysAfter = (later: string, earlier: string): number => Math.round((Date.parse(later) - Date.parse(earlier)) / DAY_MS);

const titleOf = (entry: Entry): string => entry.titleOverride || entry.merchant;
const bankTitle = (bank: BankTx): string => `${bank.merchant} ${bank.description ?? ''}`;
const sameWay = (a: number, b: number): boolean => a < 0 === b < 0;
const refused = (entry: Entry, bank: BankTx): boolean => isTicked(entry, NOT_BANK_SET, bank.id);

/** what the shared matcher would take for one payment: linked without asking when nothing else fits as well */
export const fitsExactly = (entry: Entry, bank: BankTx, wide = false): boolean => entry.accountId === bank.accountId && fitsMatch(entry, bank, wide);

/** a wider fit, only ever offered: within a week (two on an ING card) and within 2 % of the amount */
export const fitsLoosely = (entry: Entry, bank: BankTx, wide = false): boolean =>
  entry.accountId === bank.accountId &&
  sameWay(entry.amountCents, bank.amountCents) &&
  daysApart(entry.date, bank.date) <= (wide ? CARD_MATCH_DAYS : SUGGEST_DAYS) &&
  Math.abs(entry.amountCents - bank.amountCents) <= Math.abs(entry.amountCents) * SUGGEST_AMOUNT_SHARE;

/** lower is closer: the days apart first, the title only to decide between rows as near */
const distance = (entry: Entry, bank: BankTx): number => daysApart(entry.date, bank.date) * 10 + (1 - titleLikeness(titleOf(entry), bankTitle(bank)));

// the shared matcher pairs them: where two rows fit an entry equally well, or two entries the same row, nothing is linked
// and the person picks; `taken` are bank rows already linked; a pair a person took apart is never made again
export function autoLinks(
  entries: readonly Entry[],
  bankRows: readonly BankTx[],
  taken: ReadonlySet<string>,
  wide?: (row: Entry | BankTx) => boolean,
): Map<string, string> {
  const free = entries.filter((entry) => entry.deleted === 0 && !entry.bankTxId);
  const open = bankRows.filter((bank) => bank.deleted === 0 && !taken.has(bank.id));
  const { pairs } = matchRows(free, open, { wide, allowed: (entry, bank) => entry.accountId === bank.accountId && !refused(entry, bank) });
  return new Map(pairs.map((pair) => [pair.left.id, pair.right.id]));
}

export function linkCandidates<B extends BankTx>(entry: Entry, bankRows: readonly B[], taken: ReadonlySet<string>, wide?: (row: B) => boolean): B[] {
  const exact = (bank: B) => fitsExactly(entry, bank, wide?.(bank));
  return bankRows
    .filter((bank) => bank.deleted === 0 && !taken.has(bank.id) && (exact(bank) || fitsLoosely(entry, bank, wide?.(bank))))
    .sort((a, b) => Number(exact(b)) - Number(exact(a)) || distance(entry, a) - distance(entry, b));
}

// the "count it in the balance" tick starts on for an entry dated on/after the bank's balance;
// an older one is in the bank's number already
export const canCountInBalance = (date: string, account: Pick<AccountRow, 'balanceAsOf'>): boolean =>
  !account.balanceAsOf || date >= account.balanceAsOf;

// counts until the bank books it (a reserved amount is not in the bank's balance yet) or the balance has clearly passed it
export function countsInBalance(
  entry: Pick<TransactionRow, 'date' | 'inBalance'>,
  account: Pick<AccountRow, 'balanceAsOf'>,
  linked: Pick<TransactionRow, 'pending'> | null | undefined,
): boolean {
  if (entry.inBalance !== 1) return false;
  if (linked && linked.pending !== 1) return false;
  return !account.balanceAsOf || daysAfter(account.balanceAsOf, entry.date) <= PASSED_DAYS;
}

/** typed through the form (`enteredAt`) on a bank/statement account, never an imported row */
export const isEntry = (
  row: Pick<TransactionRow, 'enteredAt' | 'importRef' | 'importBatchId'>,
  account: Pick<AccountRow, 'source'> | undefined,
): boolean => !!account && account.source !== 'manual' && !!row.enteredAt && !row.importRef && !row.importBatchId;
