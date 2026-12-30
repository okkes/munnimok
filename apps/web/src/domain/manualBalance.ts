import type { TransactionRow } from '@/db/types';
import { namedCurrency } from '@/domain/currency';
import { importOpId } from '@/domain/feedIds';
import { knownCents } from '@/lib/money';
import { FLOOR_STAMP, STAMP_ROOM, behindStamp } from '@/sync/hlc';

// a hand-kept account's balance is never stored as a running total: two devices moving one stored number each from the
// copy they hold keep only one move, so the balance is the declared opening plus the account's own rows

/** what the person declared: the balance at the start of `openingDate`; no date = before every row */
export interface ManualOpening {
  id: string;
  openingCents: number;
  openingDate?: string;
  /** the account's currency: a row in another one is no part of its balance. Without it every row counts */
  currency?: string;
}

export type BalanceRow = Pick<TransactionRow, 'id' | 'accountId' | 'date' | 'amountCents' | 'deleted'> &
  Partial<Pick<TransactionRow, 'replacedBy' | 'linkedAccountId' | 'transferPeerId' | 'splits' | 'adjustment' | 'loanCounted' | 'currency'>>;

/** a row in the account's currency, or one of the two naming none: amounts of two currencies are never added as one */
export const inAccountCurrency = (account: { currency?: string | null }, row: { currency?: string | null }): boolean =>
  !namedCurrency(account.currency) || !namedCurrency(row.currency) || namedCurrency(row.currency) === namedCurrency(account.currency);

// a row on the opening day counts: a correction typed on the day the account was made is dated that day too. A row
// counted in by hand (a loan payment from before the known balance) counts whatever its date.
// A payment on another account that names this one counts through its leg on this account, never by itself
const counts = (account: Pick<ManualOpening, 'id' | 'openingDate'>, row: BalanceRow): boolean =>
  row.deleted === 0 &&
  !row.replacedBy &&
  row.accountId === account.id &&
  (row.loanCounted === 1 || !account.openingDate || row.date >= account.openingDate);

/** whether a row is part of what the account holds */
export const countsOnAccount = (account: Pick<ManualOpening, 'id' | 'openingDate' | 'currency'>, row: BalanceRow): boolean =>
  counts(account, row) && inAccountCurrency(account, row);

/** A correction is said of the balance that stands, so it counts after the opening whatever its day: a loan opens the
 *  day after its amount was stated, and a device in another time zone may be a day behind. It wears the mark of a row
 *  counted in by hand, so a row written before keeps the meaning it had. */
export const correctionMark = (account: { openingDate?: string | null }, date: string): { loanCounted?: 1 } =>
  account.openingDate && date < account.openingDate ? { loanCounted: 1 } : {};

// the move to an opening counts by this rule too, exactly as the server's fold does
const countedCents = (account: Pick<ManualOpening, 'id' | 'openingDate' | 'currency'>, rows: readonly BalanceRow[]): number =>
  rows.reduce((sum, row) => (countsOnAccount(account, row) ? sum + knownCents(row.amountCents) : sum), 0);

/** the balance of a hand-kept account; `rows` may hold any account's rows */
export function manualBalanceCents(account: ManualOpening, rows: readonly BalanceRow[]): number {
  return knownCents(account.openingCents) + countedCents(account, rows);
}

/** what a hand-kept account held at the end of `day` */
export function manualBalanceAt(account: ManualOpening, rows: readonly BalanceRow[], day: string): number {
  return manualBalanceCents(
    account,
    rows.filter((row) => row.date <= day),
  );
}

/** the day of the newest balance somebody stated for the account as a correction row */
export function newestCorrectionDay(account: Pick<ManualOpening, 'id' | 'openingDate'>, rows: readonly BalanceRow[]): string | undefined {
  let newest: string | undefined;
  for (const row of rows) {
    if (row.adjustment === 1 && counts(account, row) && (!newest || row.date > newest)) newest = row.date;
  }
  return newest;
}

/** the opening under which the account's rows add up to the balance it shows today, so a move to this model changes no
 *  balance anybody sees */
export function openingToKeep(
  account: Pick<ManualOpening, 'id' | 'openingDate' | 'currency'>,
  rows: readonly BalanceRow[],
  balanceCents: number | undefined,
): number {
  return knownCents(balanceCents) - countedCents(account, rows);
}

const dayAfter = (iso: string): string => {
  const day = new Date(`${iso}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
};

/** the stored model's cut-off as an opening date: an asset counted every row from its known date on, a loan only rows
 *  strictly after it */
export const openingDateOf = (account: { balanceAsOf?: string | null }, liability: boolean): string | undefined => {
  if (!account.balanceAsOf || !/^\d{4}-\d{2}-\d{2}$/.test(account.balanceAsOf)) return undefined;
  return liability ? dayAfter(account.balanceAsOf) : account.balanceAsOf;
};

export interface OpeningMove {
  opId: string;
  hlc: string;
  fields: { openingCents: number; openingDate?: string };
}

type StoredManual = { id: string; currency?: string | null; balanceCents?: number; balanceAsOf?: string | null; fieldVersions?: Record<string, string> };

/** the one change that moves a hand-kept account from its stored balance to an opening: the server and every device
 *  derive the same id and stamp from what they hold. The stamp sits right behind the stored balance's, so any later
 *  write wins; the counted rows' digest in it settles two writers that held different rows on one of them everywhere */
export function openingMove(account: StoredManual, liability: boolean, rows: readonly BalanceRow[]): OpeningMove {
  const openingDate = openingDateOf(account, liability);
  const kept = { id: account.id, openingDate, currency: account.currency ?? undefined };
  const counted = rows
    .filter((row) => countsOnAccount(kept, row))
    .map((row) => row.id)
    .sort((a, b) => (a < b ? -1 : Number(a > b)));
  const digest = importOpId(`opening-rows:${counted.join(',')}`).slice(0, 8);
  const stamp = account.fieldVersions?.balanceCents ?? FLOOR_STAMP;
  // as every derived write stands behind what it replaces; the digest gives way where the room for a stamp runs out,
  // or the server would refuse the change and everything queued behind it
  const head = behindStamp(stamp);
  return {
    opId: importOpId(`opening:${account.id}:${stamp}:${digest}`),
    hlc: head + digest.slice(0, Math.max(1, STAMP_ROOM - head.length)),
    fields: { openingCents: openingToKeep(kept, rows, account.balanceCents), ...(openingDate ? { openingDate } : {}) },
  };
}

type ShownAccount = {
  id: string;
  source: string;
  balanceCents: number;
  openingCents?: number | null;
  openingDate?: string | null;
  currency?: string;
};

/** what an account holds: a hand-kept one its opening plus its own rows, one the move has not reached yet its stored
 *  total; any other account's balance is its source's */
export function shownBalanceCents(account: ShownAccount, rows: readonly BalanceRow[]): number {
  if (account.source !== 'manual' || account.openingCents === undefined || account.openingCents === null) return account.balanceCents;
  const { id, openingCents, currency } = account;
  return manualBalanceCents({ id, openingCents, openingDate: account.openingDate ?? undefined, currency }, rows);
}
