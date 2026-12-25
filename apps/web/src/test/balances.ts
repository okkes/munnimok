import type { StorageBackend } from '@/db/backend';
import type { MunniDB } from '@/db/schema';
import { manualBalanceCents, shownBalanceCents } from '@/domain/manualBalance';

// a hand-kept account's balance is its opening plus its own rows: tests read it that way, and put an account at a
// balance by moving its opening, never by writing a stored total nothing reads

/** the balance the app shows for an account, read from the database the way the app reads it */
export async function shownBalance(db: MunniDB, accountId: string): Promise<number | undefined> {
  const account = await db.accounts.get(accountId);
  if (!account) return undefined;
  return shownBalanceCents(account, await db.transactions.toArray());
}

/** puts a hand-kept account at `cents` today by its opening; its own rows stay as they are */
export async function setShownBalance(db: MunniDB, accountId: string, cents: number): Promise<void> {
  const account = await db.accounts.get(accountId);
  if (!account) throw new Error(`no account ${accountId}`);
  const rows = await db.transactions.toArray();
  const opening = { id: accountId, openingCents: 0, openingDate: account.openingDate };
  await db.accounts.update(accountId, { balanceCents: cents, openingCents: cents - manualBalanceCents(opening, rows) });
}

/** the same, read through a storage backend */
export async function shownBalanceIn(store: Pick<StorageBackend, 'get' | 'allRows'>, accountId: string): Promise<number | undefined> {
  const account = await store.get('account', accountId);
  if (!account) return undefined;
  return shownBalanceCents(account, await store.allRows('transaction'));
}
