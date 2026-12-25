import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountRow, TransactionRow } from '@/db/types';
import { minorUnits, namedCurrency, statesNoCurrency } from '@/domain/currency';

// an account has one currency for good: a value of the account's own row, so every space that shows the account reads
// the same one. A bank that states none (ISO's "XXX") and no balance in one leaves it to the person, who names it once

export const namesNoCurrency = (account: Pick<AccountRow, 'currency'>): boolean => !namedCurrency(account.currency);

/** the one currency the account's own payments name, where they name one and agree on it: what the form points at */
export function currencyOfRows(rows: readonly Pick<TransactionRow, 'currency' | 'deleted'>[]): string | undefined {
  const named = new Set(rows.filter((row) => row.deleted === 0).map((row) => namedCurrency(row.currency)).filter((code) => code !== ''));
  return named.size === 1 ? [...named][0] : undefined;
}

/** a payment the bank stated no currency for, on an account that names one, says the account's: every figure is read by
 *  its own row. Written as every device writes it, so two devices make one change of it. Only into a currency of two
 *  decimals, the decimals such a row is kept in; a row that says nothing at all is from before rows named a currency */
export async function nameRowCurrencies(store: StorageBackend, repo: Repo): Promise<number> {
  const unnamed = (await store.allRows('transaction')).filter((row) => row.deleted === 0 && statesNoCurrency(row.currency));
  const currencies = new Map<string, string>();
  const writes: { spaceId: string; entityId: string; fields: { currency: string } }[] = [];
  for (const row of unnamed) {
    if (!currencies.has(row.accountId)) currencies.set(row.accountId, namedCurrency((await store.get('account', row.accountId))?.currency));
    const currency = currencies.get(row.accountId);
    if (currency && minorUnits(currency) === 2) writes.push({ spaceId: row.spaceId, entityId: row.id, fields: { currency } });
  }
  if (writes.length > 0) await repo.derived().upsertMany('transaction', writes);
  return writes.length;
}
