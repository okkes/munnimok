import type { Repo } from '@/db/repo';
import type { AccountRow } from '@/db/types';
import { correctionMark } from '@/domain/manualBalance';

export interface Correction {
  deltaCents: number;
  /** the day the balance is stated for */
  date: string;
  currency: string;
  /** what the row is called in the list */
  label: string;
  /** the import that stated the balance: taking it back removes the row too */
  importBatchId?: string;
}

/** a hand-kept balance is its opening plus its rows, so another balance is reached by a row that holds the difference */
export async function writeCorrection(set: Repo, account: Pick<AccountRow, 'id' | 'spaceId' | 'openingDate'>, correction: Correction): Promise<void> {
  const { deltaCents, date, currency, label, importBatchId } = correction;
  await set.upsert('transaction', account.spaceId, set.newId(), {
    accountId: account.id,
    date,
    amountCents: deltaCents,
    currency,
    merchant: label,
    adjustment: 1,
    catId: 'balanceAdjustment',
    needsReview: 0,
    ...correctionMark(account, date),
    ...(importBatchId ? { importBatchId } : {}),
  });
}
