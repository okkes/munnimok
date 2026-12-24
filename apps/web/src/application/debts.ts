import { useMemo } from 'react';
import { useSpaceAccounts } from './transactions';
import { visibleAccounts } from '@/db/joined';
import { isDebtTracked, loanProgress, loanRemainingCents, paidOffYear } from '@/domain/debts';
import { isRetiredDefault } from '@/domain/defaultAccounts';
import { merchantKey } from '@/domain/merchantKey';
import { convert } from '@/domain/fx';
import type { RateBook } from '@/domain/fx';
import { cameBackInFull } from './loanBalance';
import type { SpaceTx } from './transactions';
import type { StorageBackend } from '@/db/backend';
import type { AccountRow } from '@/db/types';

// #536: each space's own reading of the account (attachment type and name), one entry per account
// a global account is no loan until a space attaches it as one
export async function debtsMissingRate(store: StorageBackend): Promise<AccountRow[]> {
  const spaces = (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind);
  const found = new Map<string, AccountRow>();
  for (const space of spaces) {
    for (const account of await visibleAccounts(store, space.id)) {
      if (found.has(account.id) || account.archived === 1 || account.link?.archived === 1) continue;
      // munni's own fixture, about to be removed: nothing to ask the person about
      if (isRetiredDefault(account)) continue;
      if ((account.interestPctYear ?? undefined) === undefined && isDebtTracked(account)) found.set(account.id, account);
    }
  }
  return [...found.values()];
}

// rows on the account, unpeered transfers naming it as counterparty, handoff loans' debt payments by merchant; a peered
// source leg is represented by its mirror on the account: listing both double-counts
export function loanPaymentsOf(account: Pick<AccountRow, 'id' | 'merchantKey'>, txs: readonly SpaceTx[]): SpaceTx[] {
  return txs
    .filter((tx) => {
      if (tx.deleted !== 0) return false;
      if (tx.accountId === account.id) return true;
      if (tx.linkedAccountId === account.id) return !tx.transferPeerId && !cameBackInFull(tx);
      return !!account.merchantKey && tx.txType === 'debtPayment' && merchantKey(tx.merchant) === account.merchantKey;
    })
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 50);
}

/** the payments in the loan's own currency, for what is worked out from them: one in another currency at its date, one
 *  without a rate left out rather than counted as it stands */
export function loanPaymentsIn(
  account: Pick<AccountRow, 'currency'>,
  payments: readonly SpaceTx[],
  rates: RateBook,
): { date: string; amountCents: number }[] {
  return payments.flatMap((tx) => {
    if (!account.currency || !tx.currency) return [{ date: tx.date, amountCents: tx.amountCents }];
    const out = convert({ cents: Math.abs(tx.amountCents), currency: tx.currency }, account.currency, tx.date, rates);
    if (out.kind === 'noRate') return [];
    return [{ date: tx.date, amountCents: tx.amountCents < 0 ? -out.cents : out.cents }];
  });
}

export interface LoanStatus {
  account: AccountRow;
  remainingCents: number;
  progress: number;
  /** #697: the year it was marked paid off; null while open (or unknown) */
  paidOffYear: number | null;
}

export function useLoanStatuses(): LoanStatus[] | undefined {
  const accounts = useSpaceAccounts();
  return useMemo(() => {
    if (!accounts) return undefined;
    const loans = accounts.filter((a) => a.deleted === 0 && isDebtTracked(a));
    loans.sort((a, b) => (a.archived ?? 0) - (b.archived ?? 0) || a.name.localeCompare(b.name));
    return loans.map((account) => {
      const remainingCents = loanRemainingCents(account);
      return {
        account,
        remainingCents,
        progress: loanProgress(account, remainingCents),
        paidOffYear: paidOffYear(account),
      };
    });
  }, [accounts]);
}

