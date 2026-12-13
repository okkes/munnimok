import type { TransactionRow } from '@/db/types';
import { REIMBURSED_ID } from './categories';
import { isPaypalAccount } from './paypal';

/** rows and split parts some OTHER row points at are spoken for even without a reciprocal (#237) */
export function pointedAtIds(rows: readonly TransactionRow[]): ReadonlySet<string> {
  const pointed = new Set<string>();
  for (const row of rows) {
    if (row.deleted !== 0) continue;
    if (row.transferPeerId) pointed.add(row.transferPeerId);
    for (const part of row.splits ?? []) {
      if (part.transferPeerId) pointed.add(part.transferPeerId);
    }
  }
  return pointed;
}

// open = not linked, not paired in either direction, never a split container (#237); a row pointing at the anchor's
// own account without a peer is the other leg waiting for its pair
const openRow = (
  row: TransactionRow,
  counterAccountId: string,
  anchor: { id: string; accountId?: string },
  pointed: ReadonlySet<string>,
): boolean =>
  row.deleted === 0 &&
  row.id !== anchor.id &&
  row.accountId === counterAccountId &&
  (!row.linkedAccountId || (anchor.accountId !== undefined && row.linkedAccountId === anchor.accountId)) &&
  !row.transferPeerId &&
  !pointed.has(row.id) &&
  (row.splits ?? []).filter((s) => s.catId !== REIMBURSED_ID).length <= 1;

const mirrorFirst = (anchorAccountId: string | undefined) => (a: TransactionRow, b: TransactionRow): number => {
  if (anchorAccountId === undefined) return 0;
  return Number(b.linkedAccountId === anchorAccountId) - Number(a.linkedAccountId === anchorAccountId);
};

/** the anchor a picker matches against: its own account lets a mirror row qualify */
export interface MatchAnchor {
  id: string;
  amountCents: number;
  date: string;
  accountId?: string;
}

function nearMatches(
  rows: readonly TransactionRow[],
  counterAccountId: string,
  anchor: MatchAnchor,
  sign: 1 | -1,
  limit: number,
): TransactionRow[] {
  const anchorAbs = Math.abs(anchor.amountCents);
  const anchorTime = Date.parse(anchor.date);
  const tolerance = Math.max(100, Math.round(anchorAbs * 0.02));
  const pointed = pointedAtIds(rows);
  const mirror = mirrorFirst(anchor.accountId);
  return rows
    .filter((row) => openRow(row, counterAccountId, anchor, pointed) && Math.sign(row.amountCents) === sign)
    .map((row) => ({
      row,
      amountDiff: Math.abs(Math.abs(row.amountCents) - anchorAbs),
      dayDiff: Math.abs(Date.parse(row.date) - anchorTime) / 86_400_000,
    }))
    .filter((entry) => entry.amountDiff <= tolerance && entry.dayDiff <= 7)
    .sort((a, b) => mirror(a.row, b.row) || a.amountDiff - b.amountDiff || a.dayDiff - b.dayDiff)
    .slice(0, limit)
    .map((entry) => entry.row);
}

// #133 B: opposite-sign rows on the counter account within ±2% (€1 floor) and ±7 days; exact amounts first
export function counterDuplicates(
  rows: readonly TransactionRow[],
  counterAccountId: string,
  anchor: MatchAnchor,
  limit = 5,
): TransactionRow[] {
  return nearMatches(rows, counterAccountId, anchor, (Math.sign(anchor.amountCents) * -1) as 1 | -1, limit);
}

// #237: PayPal-style feeds show both halves of a purchase as debits (the top-up income never arrives), so the other leg
// can be a same-sign wallet row; the caller offers these only when no opposite-sign twin exists
export function counterSameSignCandidates(
  rows: readonly TransactionRow[],
  counterAccountId: string,
  anchor: MatchAnchor,
  limit = 5,
): TransactionRow[] {
  return nearMatches(rows, counterAccountId, anchor, Math.sign(anchor.amountCents) as 1 | -1, limit);
}

export function counterOpenRows(
  rows: readonly TransactionRow[],
  counterAccountId: string,
  anchor: string | { id: string; accountId?: string },
  limit = 30,
): TransactionRow[] {
  const pointed = pointedAtIds(rows);
  const at = typeof anchor === 'string' ? { id: anchor } : anchor;
  const mirror = mirrorFirst(at.accountId);
  return rows
    .filter((row) => openRow(row, counterAccountId, at, pointed))
    .sort((a, b) => mirror(a, b) || b.date.localeCompare(a.date))
    .slice(0, limit);
}

/** how far apart two halves may be dated to be linked without a person: the PayPal matcher's own window */
export const CLEAR_WINDOW_DAYS = 3;

const DAY = 86_400_000;
const daysBetween = (a: string, b: string): number => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;

/** of rows that fit to the cent: the one that already names the anchor's account, else the nearest in days — each only
 *  when it stands alone, as the transfer matcher decides */
function oneReading(fitting: readonly TransactionRow[], anchor: { date: string; accountId: string }): TransactionRow | undefined {
  const naming = fitting.filter((row) => row.linkedAccountId === anchor.accountId);
  if (naming.length > 0) return naming.length === 1 ? naming[0] : undefined;
  const byDays = [...fitting].sort((a, b) => daysBetween(a.date, anchor.date) - daysBetween(b.date, anchor.date));
  if (byDays.length === 0) return undefined;
  if (byDays.length > 1 && daysBetween(byDays[0].date, anchor.date) === daysBetween(byDays[1].date, anchor.date)) return undefined;
  return byDays[0];
}

// #745: the one row that is plainly the anchor's other side, so it is linked without asking. Narrower than what the
// picker offers: the amount to the cent, a few days apart, and one reading only — a second row that fits as well,
// or a second row on the anchor's own side the candidate would fit as well, leaves the pick to a person
export function clearCounterRow(
  rows: readonly TransactionRow[],
  counterAccountId: string,
  anchor: MatchAnchor & { accountId: string; currency?: string },
  /** the counter account shows a funded purchase as a payment of its own (showsFundedPurchases) */
  walletFeed = false,
): TransactionRow | undefined {
  const cents = Math.abs(anchor.amountCents);
  const toTheCent = (row: TransactionRow): boolean =>
    Math.abs(row.amountCents) === cents &&
    daysBetween(row.date, anchor.date) <= CLEAR_WINDOW_DAYS &&
    (!anchor.currency || !row.currency || row.currency === anchor.currency);
  // an opposite-sign row is a transfer's real other leg; a same-sign row can only be it on a wallet's feed, and there
  // only where no such leg is near (#237)
  const legs = counterDuplicates(rows, counterAccountId, anchor, Number.POSITIVE_INFINITY);
  const pool = legs.length > 0 || !walletFeed ? legs : counterSameSignCandidates(rows, counterAccountId, anchor, Number.POSITIVE_INFINITY);
  const found = oneReading(pool.filter(toTheCent), anchor);
  if (!found) return undefined;
  const pointed = pointedAtIds(rows);
  const rival = rows.some(
    (row) =>
      row.deleted === 0 &&
      row.id !== anchor.id &&
      row.accountId === anchor.accountId &&
      row.amountCents === anchor.amountCents &&
      !row.transferPeerId &&
      !pointed.has(row.id) &&
      daysBetween(row.date, found.date) <= daysBetween(anchor.date, found.date),
  );
  return rival ? undefined : found;
}

/** money that reaches most accounts is an income row there, so a payment of the same amount is a coincidence. A
 *  same-sign row is the other side only where the feed shows a funded purchase as a payment of its own: a wallet by
 *  its name, or an account on which the person linked such a pair before */
export function showsFundedPurchases(
  rows: readonly TransactionRow[],
  account: { id: string; name: string; bankId?: string },
): boolean {
  if (isPaypalAccount(account)) return true;
  const live = new Map(rows.filter((row) => row.deleted === 0).map((row) => [row.id, row]));
  for (const row of live.values()) {
    if (row.accountId !== account.id || !row.transferPeerId) continue;
    const peer = live.get(row.transferPeerId);
    if (peer && peer.accountId !== account.id && Math.sign(peer.amountCents) === Math.sign(row.amountCents)) return true;
  }
  return false;
}

/** several rows filed in one go on a wallet's feed, each with its own plain other side (row id → the other side's id).
 *  Only a payment on the counter account is taken here: a transfer's real leg leaves the review with its pair, and that is not a thing to
 *  do unseen — the transfer matcher pairs those legs once both are filed */
export function clearCounterPayments(
  rows: readonly TransactionRow[],
  counterAccountId: string,
  anchors: readonly (MatchAnchor & { accountId: string; currency?: string })[],
  taken: readonly string[] = [],
): Map<string, string> {
  const used = new Set(taken);
  const pairs = new Map<string, string>();
  for (const anchor of anchors) {
    const found = clearCounterRow(rows, counterAccountId, anchor, true);
    if (!found || used.has(found.id) || Math.sign(found.amountCents) !== Math.sign(anchor.amountCents)) continue;
    used.add(found.id);
    pairs.set(anchor.id, found.id);
  }
  return pairs;
}
