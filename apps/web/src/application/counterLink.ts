import { visibleTransactions, writeTxTransform } from '@/db/joined';
import type { SpaceAccount, SpaceTx, TxTransformFields } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { normalizeIban } from '@/domain/feedIds';
import type { AccountType } from '@/db/types';
import { accountStamp, applyTypeChange, familyForCounter, movementCatOn, pickedCounterCat } from '@/domain/txType';
import { buildCatalog, visibleCategoryRows } from '@/domain/catalog';
import type { Catalog } from '@/domain/catalog';
import { REIMBURSEMENT_MAIN_ID, UNCATEGORIZED_ID, isMovementCat, mainCatOf } from '@/domain/categories';
import { reachableAccounts } from './outsideAccounts';
import { cachedCatalog } from '@/sync/catalogSync';

/** money sent to another space is spending as well as a move: which of the two is the person's word, once they gave it */
const filedAsOrdinary = (tx: SpaceTx): boolean =>
  tx.needsReview !== 1 && !!tx.catId && tx.catId !== UNCATEGORIZED_ID && !isMovementCat(tx.catId);

/** what naming the numbered account makes of a row; null = the person filed it as what that account cannot stand for */
function linkedFields(tx: SpaceTx, account: Pick<SpaceAccount, 'id' | 'type' | 'outside'>, ledger: AccountType | undefined, catalog: Pick<Catalog, 'byId'>): TxTransformFields | null {
  if (account.outside && filedAsOrdinary(tx)) return null;
  const ownStamp = accountStamp(ledger);
  if (!ownStamp && isMovementCat(tx.catId)) {
    if (pickedCounterCat(tx.catId, ledger, account.type, tx.amountCents) === tx.catId) return { linkedAccountId: account.id };
    return tx.needsReview === 1 ? { linkedAccountId: account.id, catId: movementCatOn(ledger, account.type, tx.amountCents) } : null;
  }
  const keepType = tx.txType !== 'expense' && tx.txType !== 'income';
  return applyTypeChange({
    // #133 r5: the counter's kind names the family: a savings IBAN files the saving story, not a blanket transfer
    nextType: ownStamp ?? (keepType ? tx.txType : familyForCounter(account.type)),
    linkedAccountId: account.id,
    currentCatId: tx.catId,
    catTxTypes: catalog.byId(tx.catId).txTypes,
    amountCents: tx.amountCents,
    ownStamp,
  });
}

// retroactive: a new account links every transaction whose counterparty IBAN is its own; linked rows and
// deliberate types survive, category conflicts resolve like a manual link (applyTypeChange)
export async function linkAllCounterparties(store: StorageBackend, repo: Repo, spaceId: string): Promise<number> {
  // #857: an account of another space is named as well, and only named; the space's own comes first
  const accounts = await reachableAccounts(store, spaceId);
  const byIban = new Map<string, (typeof accounts)[number]>();
  for (const account of accounts) {
    const number = account.iban && normalizeIban(account.iban);
    if (number && (!account.outside || !byIban.has(number))) byIban.set(number, account);
  }
  if (byIban.size === 0) return 0;
  const typeOf = new Map(accounts.map((a) => [a.id, a.type]));

  const allSpaces = (await store.allRows('space')).filter((s) => s.deleted === 0);
  const allCats = (await store.allRows('category')).filter((c) => c.deleted === 0);
  const visible = visibleCategoryRows(allSpaces, allCats, spaceId);
  const catalog = buildCatalog(visible.rows, visible.sharedScope, visible.hiddenMains, await cachedCatalog(store));

  let linked = 0;
  for (const tx of await visibleTransactions(store, spaceId)) {
    if (!tx.counterIban || tx.linkedAccountId) continue;
    // #814: money filed as a reimbursement came from a person, even when the sender's account is one of the person's own
    if (mainCatOf(tx.catId) === REIMBURSEMENT_MAIN_ID) continue;
    const account = byIban.get(normalizeIban(tx.counterIban));
    if (!account || account.id === tx.accountId) continue;
    const fields = linkedFields(tx, account, typeOf.get(tx.accountId), catalog);
    if (!fields) continue;
    await writeTxTransform(repo, tx, fields);
    linked++;
  }
  return linked;
}
