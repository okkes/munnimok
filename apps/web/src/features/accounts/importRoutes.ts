import type { StorageBackend } from '@/db/backend';
import type { AccountRow } from '@/db/types';
import { canonicalAccountId, feedSpaceId, importAccountId, normalizeIban } from '@/domain/feedIds';
import { feedsLive, importRouteOf, isKeptApart } from '@/domain/importRoute';
import type { ApartTwin, ImportRoute } from '@/domain/importRoute';
import type { ParsedStatement } from '@/lib/statements/parseStatement';

const PLAIN: ImportRoute = { kind: 'plain' };

/** a row a statement brought is the file's, never the bank's */
async function bankFirstDate(store: StorageBackend, bank: AccountRow): Promise<string | null> {
  let first: string | null = null;
  for (const row of await store.bySpace('transaction', bank.spaceId)) {
    if (row.deleted !== 0 || row.accountId !== bank.id || row.importBatchId) continue;
    if (!first || row.date < first) first = row.date;
  }
  return first;
}

/** the account a separate import lands in beside the bank's: the one importCamt's target rule names in the same feed */
function apartOf(accounts: readonly AccountRow[], bank: AccountRow, iban: string): ApartTwin | undefined {
  const id = bank.id === canonicalAccountId(iban) ? importAccountId(iban) : canonicalAccountId(iban);
  const row = accounts.find((account) => account.id === id && account.spaceId === bank.spaceId);
  return row ? { accountId: row.id, name: row.name, keptApart: isKeptApart(row) } : undefined;
}

// only the server's list of what the person holds tells whose connection feeds an account: without it nothing is asked.
// A bank row in the person's own copy of an account takes a file's rows itself, as it always did
export async function importRoutesFor(
  store: StorageBackend,
  statements: readonly ParsedStatement[],
  myFeeds: ReadonlySet<string> | undefined,
  now = Date.now(),
): Promise<ImportRoute[]> {
  if (!myFeeds) return statements.map(() => PLAIN);
  const accounts = (await store.allRows('account')).filter((account) => account.deleted === 0);
  const mine = (await store.allRows('storeConn')).filter((conn) => conn.deleted === 0);
  const routes: ImportRoute[] = [];
  for (const stmt of statements) {
    const iban = normalizeIban(stmt.iban);
    const feed = feedSpaceId(iban);
    const bank = accounts.find((a) => a.spaceId === feed && !!a.iban && normalizeIban(a.iban) === iban && feedsLive(a, mine, now));
    if (!iban || !bank) {
      routes.push(PLAIN);
      continue;
    }
    const holder = myFeeds.has(feed);
    const twin = {
      accountId: bank.id,
      feedSpaceId: feed,
      name: bank.name,
      ...(bank.provider ? { provider: bank.provider } : {}),
      firstDate: holder ? await bankFirstDate(store, bank) : null,
      holder,
      ...(bank.fileChoice ? { remembered: bank.fileChoice } : {}),
    };
    routes.push(importRouteOf(stmt.entries.map((entry) => entry.date), twin, holder ? apartOf(accounts, bank, iban) : undefined));
  }
  return routes;
}
