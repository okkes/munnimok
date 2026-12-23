import type { TransactionRow, TxSplit } from '@/db/types';
import { EXPECTED_REIMBURSE_ID, RECEIVED_REIMBURSE_ID } from '@/domain/categories';
import { merchantKey } from '@/domain/merchantKey';
import { creditRemainingCents, netAmountCents, remainingCents } from '@/domain/reimbursement';

// link-screen candidate scoring from timing, Dutch P2P wording, reimbursement-category filing, the sender and size
// a repayment is never much more than what it repays, and never comes in before what it repays

/** P2P repayment vocabulary Dutch banks stamp on transfers */
const REPAY_WORDS = /tikkie|betaalverzoek|payment request|terugbetaling|terugstorting/i;

const DAY_MS = 86_400_000;
const dayDiff = (fromIso: string, toIso: string): number => Math.round((Date.parse(toIso) - Date.parse(fromIso)) / DAY_MS);

const REIMB_CAT_IDS = new Set<string>([EXPECTED_REIMBURSE_ID, RECEIVED_REIMBURSE_ID]);

type ReimbRow = Pick<TransactionRow, 'catId' | 'cats' | 'splits' | 'amountCents' | 'reimbursements'>;

export function filedAsReimbursement(tx: Pick<TransactionRow, 'catId' | 'cats' | 'splits'>): boolean {
  if (tx.catId && REIMB_CAT_IDS.has(tx.catId)) return true;
  return [...(tx.splits ?? []), ...(tx.cats ?? [])].some((s) => REIMB_CAT_IDS.has(s.catId));
}

const reimbSliceCents = (slices: readonly { catId: string; amountCents: number }[] | undefined): number | null => {
  const hits = (slices ?? []).filter((s) => REIMB_CAT_IDS.has(s.catId));
  return hits.length > 0 ? hits.reduce((sum, s) => sum + Math.abs(s.amountCents), 0) : null;
};

/** a part's own cats' slice once a settle has written them, else the whole part when it is filed so */
export function partEarmarkCents(part: Pick<TxSplit, 'catId' | 'cats' | 'amountCents'>): number | null {
  const inner = reimbSliceCents(part.cats);
  if (inner !== null) return inner;
  return REIMB_CAT_IDS.has(part.catId) ? Math.abs(part.amountCents) : null;
}

// NET of what was settled: a settle moves linked cents out of the expected/received slice into `reimbursed`
// so the slice left IS what is still expected; callers must not subtract the links again (a second link defaulted too low)
// null when the row carries no reimbursement bookkeeping: callers fall back to the open value
export function reimbEarmarkCents(tx: ReimbRow): number | null {
  const parts = tx.splits ?? [];
  if (parts.length > 0) {
    const marked = parts.map(partEarmarkCents).filter((cents): cents is number => cents !== null);
    return marked.length > 0 ? marked.reduce((sum, cents) => sum + cents, 0) : null;
  }
  const spread = reimbSliceCents(tx.cats);
  if (spread !== null) return spread;
  if (tx.catId && REIMB_CAT_IDS.has(tx.catId)) return Math.abs(netAmountCents(tx));
  return null;
}

export function partOpenCents(row: Pick<TransactionRow, 'reimbursements'>, part: Pick<TxSplit, 'id' | 'amountCents'>): number {
  return Math.max(
    0,
    Math.abs(part.amountCents) - (row.reimbursements ?? []).filter((r) => r.partId === part.id).reduce((sum, r) => sum + r.amountCents, 0),
  );
}

// the default amount of a link: the open value capped by the earmark, which is already net of the settle
export function expenseNeedCents(expense: ReimbRow, partId?: string): number {
  const part = partId ? (expense.splits ?? []).find((p) => p.id === partId) : undefined;
  if (part) {
    const open = partOpenCents(expense, part);
    const earmark = partEarmarkCents(part);
    return earmark === null ? open : Math.min(open, earmark);
  }
  const open = remainingCents(expense);
  const earmark = reimbEarmarkCents(expense);
  return earmark === null ? open : Math.min(open, earmark);
}

// a credit's received-reimbursement slice funds links, its groceries slice never does; `given` is not subtracted again
export function creditGiveableCents(credit: ReimbRow, given: number): number {
  const net = creditRemainingCents(credit, given);
  const earmark = reimbEarmarkCents(credit);
  return earmark === null ? net : Math.max(0, Math.min(net, earmark));
}

function amountScore(candidateCents: number, neededCents: number): number {
  if (candidateCents <= 0 || neededCents <= 0) return 0;
  if (candidateCents === neededCents) return 3;
  if (candidateCents <= neededCents) return 2;
  if (candidateCents <= neededCents * 1.25) return 1;
  return 0; // a repayment far bigger than the expense is a different story
}

/** a bank may book money back a day or two ahead of the payment it repays; earlier than that it is other money */
const EARLY_SLACK_DAYS = 2;
/** how long after a payment an amount equal to what the person expects back still speaks for itself */
const EXPECTED_WINDOW_DAYS = 60;

interface ExpectedBack {
  cents: number;
  /** the person filed that amount under a reimbursement category themselves */
  said: boolean;
}

function expectedBack(expense: TransactionRow, partId: string | undefined): ExpectedBack {
  const part = partId ? (expense.splits ?? []).find((p) => p.id === partId) : undefined;
  const said = part ? partEarmarkCents(part) !== null : reimbEarmarkCents(expense) !== null;
  return { cents: expenseNeedCents(expense, partId), said };
}

// #809: exactly what the person marked as expected back is the strongest sign there is, and leads the list.
// Amounts of two currencies are not compared without a rate: such a candidate is scored on everything but its size
function sizeScore(expense: TransactionRow, credit: TransactionRow, expected: ExpectedBack, giveCents: number, days: number): { score: number; expectedExact: boolean } {
  if (expense.currency.trim().toUpperCase() !== credit.currency.trim().toUpperCase()) return { score: 0, expectedExact: false };
  const expectedExact = expected.said && giveCents > 0 && giveCents === expected.cents && days <= EXPECTED_WINDOW_DAYS;
  return { score: expectedExact ? 5 : amountScore(giveCents, expected.cents), expectedExact };
}

/** the shop that was paid paying back, or the person who was paid */
function sameSender(expense: TransactionRow, credit: TransactionRow): boolean {
  const key = merchantKey(expense.merchant);
  return key !== '' && key === merchantKey(credit.merchant);
}

function timingScore(days: number): number {
  if (days >= 0 && days <= 7) return 2; // same day … a week later (user rule)
  if (days >= -2 && days <= 14) return 1;
  return 0;
}

export interface ScoredCandidate<T extends TransactionRow> {
  tx: T;
  score: number;
}

// direction follows the anchor's sign: an expense looks forward at credits, a credit back at expenses
// only a score of at least 4 qualifies: one weak signal alone never makes a suggestion.
// `partId` = the part of an expense anchor the link is for: it is measured by what that part expects back
export function suggestCounterparts<T extends TransactionRow>(
  anchor: TransactionRow,
  candidates: readonly T[],
  givenOf: (id: string) => number,
  partId?: string,
): ScoredCandidate<T>[] {
  const anchorIsExpense = anchor.amountCents < 0;
  const scored = candidates.flatMap((tx) => {
    const expense = anchorIsExpense ? anchor : tx;
    const credit = anchorIsExpense ? tx : anchor;
    const days = dayDiff(expense.date, credit.date);
    // #809: money that came in before the payment is not what pays it back, however it is filed
    if (days < -EARLY_SLACK_DAYS) return [];
    const expected = expectedBack(expense, anchorIsExpense ? partId : undefined);
    const size = sizeScore(expense, credit, expected, creditRemainingCents(credit, givenOf(credit.id)), days);
    const filed = filedAsReimbursement(tx) ? 3 : 0;
    const worded = REPAY_WORDS.test(tx.merchant) ? 2 : 0;
    const sender = sameSender(expense, credit) ? 2 : 0;
    const score = filed + worded + sender + timingScore(days) + size.score;
    return score >= 4 ? [{ tx, score, lead: size.expectedExact }] : [];
  });
  return scored
    .sort((a, b) => Number(b.lead) - Number(a.lead) || b.score - a.score || b.tx.date.localeCompare(a.tx.date))
    .slice(0, 2)
    .map(({ tx, score }) => ({ tx, score }));
}
