import type { StorageBackend } from '@/db/backend';
import { FOLD_DEPTH, spaceAccountLinks } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { AccountRow, TransactionRow } from '@/db/types';
import { NOT_BANK_SET } from '@/domain/entryMatch';
import { isKeptEntry } from '@/domain/feedIds';
import { tickFields } from '@/domain/tickSet';

// The rows of an account merged into the one its bank or a statement fills, which that source has no record of: they
// move to the staying account as rows of the person's own that wait for the source's, the state every row typed on such
// an account has. A row keeps its id, so all that names it still does

const typedByHand = (row: TransactionRow): boolean => !row.importRef && !row.importBatchId;

/** What the row becomes on the staying account. A row of a hand-kept account does not count on top of the bank's number:
 *  whether that number holds it already is not known, and the person can still count it in. The mark of when it was
 *  typed comes from the row itself, so two devices write the same */
function onStaying(row: TransactionRow, stay: AccountRow): Partial<TransactionRow> {
  if (!typedByHand(row) || row.enteredAt) return { accountId: stay.id };
  return { accountId: stay.id, enteredAt: `${row.date}T12:00:00.000Z`, inBalance: 0 };
}

/** a balance correction belongs to the hand-kept balance it corrected; a replaced row is hidden behind its twin */
const goesAlong = (row: TransactionRow, oldId: string): boolean => row.deleted === 0 && row.accountId === oldId && !row.replacedBy && row.adjustment !== 1;

/** the spaces that show the account: a row sent to one its space does not show would be nobody's there */
async function showing(store: StorageBackend, account: AccountRow): Promise<{ spaces: Set<string>; shows: Set<string> }> {
  const spaces = new Set<string>();
  const shows = new Set<string>();
  for (const space of await store.allRows('space')) {
    if (space.deleted !== 0 || !space.kind) continue;
    spaces.add(space.id);
    const links = await spaceAccountLinks(store, space.id);
    if (space.id === account.spaceId || links.some((link) => link.accountId === account.id)) shows.add(space.id);
  }
  return { spaces, shows };
}

/** Moves the rows; the number moved, 0 the second time. The history a feed keeps stays in it and reads as the staying
 *  account's (accountFolds), and between two hand-kept accounts each balance is the sum of its own rows, so none moves */
export async function moveUnmatchedRows(store: StorageBackend, repo: Repo, old: AccountRow, stay: AccountRow): Promise<number> {
  if (stay.source === 'manual') return 0;
  const rows = (await store.allRows('transaction')).filter((row) => goesAlong(row, old.id));
  if (rows.length === 0) return 0;
  const { spaces, shows } = await showing(store, stay);
  let moved = 0;
  for (const row of rows) {
    if (!spaces.has(row.spaceId) || !repo.canWrite(row.spaceId) || !(shows.has(row.spaceId) || isKeptEntry(row))) continue;
    await repo.upsert('transaction', row.spaceId, row.id, onStaying(row, stay));
    moved += 1;
  }
  return moved;
}

/** the account at the end of a chain of merges; undefined when it is gone, or two were merged into each other */
export async function stayingAccount(store: StorageBackend, account: AccountRow): Promise<AccountRow | undefined> {
  let at: AccountRow | undefined = account;
  for (let step = 0; at?.deleted === 0 && at.mergedInto && step < FOLD_DEPTH; step++) {
    if (at.mergedInto === account.id) return undefined;
    at = await store.get('account', at.mergedInto);
  }
  return at?.deleted === 0 && at.id !== account.id && !at.mergedInto ? at : undefined;
}

/** a pair of a merge taken apart: the row that shows again is one without a twin, and is not joined to that twin unasked */
export async function sendAfterMerge(store: StorageBackend, repo: Repo, rowId: string, apartFrom: string): Promise<void> {
  const row = await store.get('transaction', rowId);
  const old = row?.deleted === 0 ? await store.get('account', row.accountId) : undefined;
  const stay = old && (await stayingAccount(store, old));
  if (!row || !old || !stay || !goesAlong(row, old.id) || stay.source === 'manual') return;
  const { spaces, shows } = await showing(store, stay);
  if (!spaces.has(row.spaceId) || !shows.has(row.spaceId)) return;
  await repo.upsert('transaction', row.spaceId, row.id, { ...onStaying(row, stay), ...tickFields(NOT_BANK_SET, [apartFrom]) });
}

/** merges made before rows went along left them on the old account: each start finishes those, the same on every device */
export async function moveRowsLeftBehind(store: StorageBackend, repo: Repo): Promise<number> {
  let moved = 0;
  for (const old of (await store.allRows('account')).filter((account) => account.deleted === 0 && !!account.mergedInto)) {
    const stay = await stayingAccount(store, old);
    if (stay) moved += await moveUnmatchedRows(store, repo.derived(), old, stay);
  }
  return moved;
}
