import type { TransactionRow } from '@/db/types';
import { knownCents } from '@/lib/money';

// a hand-kept account's balance is never stored as a running total: two devices moving one stored number each from the
// copy they hold keep only one move, so the balance is the declared opening plus the account's own rows

/** what the person declared: the balance at the start of `openingDate`; no date = before every row */
export interface ManualOpening {
  id: string;
  openingCents: number;
  openingDate?: string;
}

export type BalanceRow = Pick<TransactionRow, 'id' | 'accountId' | 'date' | 'amountCents' | 'deleted'> &
  Partial<Pick<TransactionRow, 'replacedBy' | 'linkedAccountId' | 'transferPeerId' | 'splits' | 'adjustment'>>;

// a row on the opening day counts: a correction typed on the day the account was made is dated that day too.
// A payment on another account that names this one counts through its leg on this account, never by itself
const counts = (account: Pick<ManualOpening, 'id' | 'openingDate'>, row: BalanceRow): boolean =>
  row.deleted === 0 && !row.replacedBy && row.accountId === account.id && (!account.openingDate || row.date >= account.openingDate);

const countedCents = (account: Pick<ManualOpening, 'id' | 'openingDate'>, rows: readonly BalanceRow[]): number =>
  rows.reduce((sum, row) => (counts(account, row) ? sum + row.amountCents : sum), 0);

/** the balance of a hand-kept account; `rows` may hold any account's rows */
export function manualBalanceCents(account: ManualOpening, rows: readonly BalanceRow[]): number {
  return knownCents(account.openingCents) + countedCents(account, rows);
}

/** the opening under which the account's rows add up to the balance it shows today, so a move to this model changes no
 *  balance anybody sees */
export function openingToKeep(
  account: Pick<ManualOpening, 'id' | 'openingDate'>,
  rows: readonly BalanceRow[],
  balanceCents: number | undefined,
): number {
  return knownCents(balanceCents) - countedCents(account, rows);
}
