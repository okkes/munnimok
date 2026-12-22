import { isLiability } from '@/features/accounts/accountTypes';
import { loanOverpaidCents, loanRemainingCents, loanStandingCents, overpayingSteps } from '@/domain/debts';
import type { LoanStep } from '@/domain/debts';
import { remainingCents } from '@/domain/reimbursement';
import { isMintedLeg, mirrorTxId } from '@/domain/feedIds';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountRow, TxReimbursement } from '@/db/types';

// a MANUAL loan's balance is its opening plus its own rows (the legs its payments mint); bank-fed loans are the bank's.
// A row dated before the opening is presumed inside that number, unless deliberately counted in (countPreAnchorTx)

interface LinkableTx {
  amountCents: number;
  date: string;
  transferPeerId?: string;
  loanCounted?: 1;
}

/** the loan-side effect of this row: an outflow (−) pays the loan down (+) */
const loanDelta = (tx: LinkableTx): number => -tx.amountCents;

/** from the opening date on; a loan without an opening yet STRICTLY after its known date: a same-day payment is almost
 *  always inside the typed balance */
export function countsTowardLoan(account: Pick<AccountRow, 'balanceAsOf' | 'openingCents' | 'openingDate'>, tx: LinkableTx): boolean {
  if (tx.loanCounted === 1) return true;
  if (account.openingCents !== undefined && account.openingCents !== null) return !account.openingDate || tx.date >= account.openingDate;
  return !account.balanceAsOf || tx.date > account.balanceAsOf;
}

interface LoanRow extends LinkableTx {
  id: string;
  accountId: string;
  linkedAccountId?: string;
  reimbursements?: TxReimbursement[];
  deleted?: 0 | 1;
}

/** #775: a payment that came back in full paid nothing off */
export const cameBackInFull = (tx: Pick<LoanRow, 'amountCents' | 'reimbursements'>): boolean => tx.amountCents < 0 && remainingCents(tx) === 0;

/** how a row moved a loan's balance: a row on the loan's own ledger by its amount; a payment naming the loan from another
 *  account by its opposite — unless a mirror on the ledger carries it already, or it predates the balance date uncounted */
export function loanStepOf(tx: LoanRow, loan: Pick<AccountRow, 'id' | 'balanceAsOf'>): LoanStep | null {
  if (tx.deleted === 1) return null;
  if (tx.accountId === loan.id) return { id: tx.id, date: tx.date, deltaCents: tx.amountCents };
  if (tx.linkedAccountId !== loan.id || tx.transferPeerId || cameBackInFull(tx) || !countsTowardLoan(loan, tx)) return null;
  return { id: tx.id, date: tx.date, deltaCents: loanDelta(tx) };
}

type OverpayLoan = Pick<AccountRow, 'id' | 'type' | 'source' | 'balanceCents' | 'balanceAsOf'>;

const loanStepsOf = (loan: OverpayLoan, txs: readonly LoanRow[]): LoanStep[] => txs.flatMap((tx) => loanStepOf(tx, loan) ?? []);

/** #693: what a loan was paid back beyond what it owed, by its balance and its own rows — `txs` may be the whole space */
export function loanOverpaidOf(loan: OverpayLoan, txs: readonly LoanRow[]): number {
  return loanOverpaidCents(loan, loanStepsOf(loan, txs));
}

/** #693: what a loan still owes by its balance and its own rows: what it borrowed counts, whatever its date */
export function loanOwedOf(loan: OverpayLoan, txs: readonly LoanRow[]): number {
  return loanRemainingCents({ balanceCents: loanStandingCents(loan, loanStepsOf(loan, txs)) });
}

/** #693: per payment, the part of it that went beyond what the loan owed — empty while the loan owes something or nothing */
export function overpaidByPayment(loan: OverpayLoan, txs: readonly LoanRow[]): Map<string, number> {
  const steps = loanStepsOf(loan, txs);
  const over = loanOverpaidCents(loan, steps);
  return over === 0 ? new Map() : overpayingSteps(over, steps);
}

/** #693: what a payment about to be linked to a loan pays beyond what the loan still owes; 0 where the link moves
 *  nothing (a loan the bank keeps, a row its mirror already carried, one older than the balance date) */
export function wouldOverpayCents(loan: OverpayLoan, tx: LinkableTx, txs: readonly LoanRow[]): number {
  if (loan.source !== 'manual' || !isLiability(loan.type) || loan.type === 'credit') return 0;
  if (tx.transferPeerId || tx.amountCents >= 0 || !countsTowardLoan(loan, tx)) return 0;
  return Math.max(0, loanDelta(tx) - loanOwedOf(loan, txs));
}

async function adjustableLoan(store: StorageBackend, accountId: string | undefined): Promise<AccountRow | null> {
  if (!accountId) return null;
  const account = await store.get('account', accountId);
  if (account?.deleted !== 0 || account.source !== 'manual' || !isLiability(account.type)) return null;
  return account;
}

// the marker on the payment says it counts; the one on its leg makes the loan count the leg whatever its date. Both are
// plain values, so a second tap or another device writes the same
export async function countPreAnchorTx(
  store: StorageBackend,
  repo: Repo,
  tx: LinkableTx & { id: string; spaceId: string; feedSpaceId?: string; needsReview: 0 | 1 },
  writeMarker: () => Promise<void>,
): Promise<boolean> {
  const account = await adjustableLoan(store, (tx as { linkedAccountId?: string }).linkedAccountId);
  if (!account || tx.loanCounted === 1) return false;
  await writeMarker();
  const leg = await store.get('transaction', mirrorTxId(tx.id));
  if (leg?.deleted === 0 && leg.accountId === account.id) await repo.upsert('transaction', leg.spaceId, leg.id, { loanCounted: 1 });
  return true;
}

// #509: a loan typed with balance == original amount holds no payment yet: every linked payment moves it, no cut-off date
export const isPristineLoan = (account: Pick<AccountRow, 'originalCents' | 'balanceCents'>): boolean =>
  !!account.originalCents && account.originalCents > 0 && Math.abs(account.balanceCents) === account.originalCents;

// #509: a pristine manual loan with a cut-off date (made before the rule) counts in the payments the date left out: its
// opening loses its date, only while the ledger holds nothing but generated legs and the opening is the original amount
export async function settlePristineLoan(store: StorageBackend, repo: Repo, loanId: string): Promise<boolean> {
  const loan = await adjustableLoan(store, loanId);
  if (!loan?.openingDate || !loan.originalCents || loan.openingCents === undefined || loan.openingCents === null) return false;
  const ledger = (await store.bySpace('transaction', loan.spaceId)).filter((t) => t.deleted === 0 && t.accountId === loan.id);
  if (ledger.some((t) => !isMintedLeg(t))) return false;
  if (!isPristineLoan({ originalCents: loan.originalCents, balanceCents: loan.openingCents })) return false;
  await repo.upsert('account', loan.spaceId, loan.id, { openingDate: null as never, balanceAsOf: null as never });
  return true;
}

/** #509: every manual loan settles once (the boot fold) — a settled loan has no date left to settle */
export async function settlePristineLoans(store: StorageBackend, repo: Repo): Promise<number> {
  let settled = 0;
  for (const account of await store.allRows('account')) {
    if (account.deleted === 0 && account.source === 'manual' && isLiability(account.type) && account.openingDate && account.originalCents) {
      if (await settlePristineLoan(store, repo, account.id)) settled++;
    }
  }
  return settled;
}
