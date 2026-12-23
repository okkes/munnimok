import type { StorageBackend } from '@/db/backend';
import type { AccountRow, TransactionRow } from '@/db/types';
import { inAccountCurrency } from '@/domain/manualBalance';

// a statement account's balance is the closing balance a file stated, a stored figure no row adds up to: taking an import
// back must know what the import replaced. Kept on the device that imported (another device leaves the balance as it is),
// and kept after a rollback too: the first import's "before" is the balance once every import is taken back
const IMPORT_BALANCES_KEY = 'importBalances';

export interface StatedBalance {
  balanceCents: number;
  balanceAsOf?: string;
}

export interface ImportBalance {
  accountId: string;
  /** what the account held before; absent: the import made the account */
  before?: StatedBalance;
  wrote: StatedBalance;
  /** the order the imports came in */
  at: number;
}

type Remembered = Record<string, ImportBalance>;

async function remembered(store: StorageBackend): Promise<Remembered> {
  return ((await store.metaGet(IMPORT_BALANCES_KEY))?.value as Remembered | undefined) ?? {};
}

export async function rememberImportBalance(store: StorageBackend, batchId: string, entry: Omit<ImportBalance, 'at'>): Promise<void> {
  await store.transact(['meta'], async (tx) => {
    const all = await remembered(tx);
    await tx.metaPut(IMPORT_BALANCES_KEY, { ...all, [batchId]: { ...entry, at: Date.now() } });
  });
}

const sameStated = (account: Pick<AccountRow, 'balanceCents' | 'balanceAsOf'>, stated: StatedBalance): boolean =>
  account.balanceCents === stated.balanceCents && (account.balanceAsOf ?? undefined) === (stated.balanceAsOf ?? undefined);

// the newer statement wins, an undated one loses to a dated one, and between equals the later import
const newerFirst = (a: ImportBalance, b: ImportBalance): number =>
  (b.wrote.balanceAsOf ?? '').localeCompare(a.wrote.balanceAsOf ?? '') || b.at - a.at;

/** the balance a statement account shows once `batchId` is taken back: the newest remaining import's, else what it held
 *  before any; undefined: leave it (not a statement account, not this import's balance, or nothing known here) */
export async function balanceAfterRollback(
  store: StorageBackend,
  account: AccountRow,
  batchId: string,
  liveBatches: ReadonlySet<string>,
): Promise<StatedBalance | undefined> {
  if (account.source !== 'camt053') return undefined;
  const all = await remembered(store);
  const taken = all[batchId];
  if (taken?.accountId !== account.id || !sameStated(account, taken.wrote)) return undefined;
  const ofAccount = Object.entries(all).filter(([, entry]) => entry.accountId === account.id);
  const remaining = ofAccount.filter(([id]) => id !== batchId && liveBatches.has(id)).map(([, entry]) => entry);
  const newest = remaining.sort(newerFirst)[0];
  if (newest) return newest.wrote;
  const first = ofAccount.map(([, entry]) => entry).sort((a, b) => a.at - b.at)[0];
  return first.before ?? { balanceCents: 0 };
}

/** a hand-kept account's newest correction an import brought keeps the day's balance it stated when rows before that day
 *  go with another import: the change it must take up, or null when none stands */
export function correctionToKeep(
  account: Pick<AccountRow, 'id' | 'currency'>,
  rows: readonly TransactionRow[],
  batchId: string,
): { row: TransactionRow; amountCents: number } | null {
  const live = rows.filter((row) => row.deleted === 0 && row.accountId === account.id);
  const kept = live
    .filter((row) => row.adjustment === 1 && !!row.importBatchId && row.importBatchId !== batchId)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!kept) return null;
  const goes = live.filter((row) => row.importBatchId === batchId && row.date <= kept.date && inAccountCurrency(account, row));
  const missing = goes.reduce((sum, row) => sum + row.amountCents, 0);
  return missing === 0 ? null : { row: kept, amountCents: kept.amountCents + missing };
}
