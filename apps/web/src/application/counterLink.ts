import { visibleAccounts, visibleTransactions, writeTxTransform } from '@/db/joined';
import type { SpaceTx, TxTransformFields } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountType } from '@/db/types';
import { normalizeIban } from '@/domain/feedIds';
import { accountStamp, applyTypeChange, familyForCounter, movementCatOn, pickedCounterCat } from '@/domain/txType';
import { buildCatalog, visibleCategoryRows } from '@/domain/catalog';
import type { Catalog } from '@/domain/catalog';
import { REIMBURSEMENT_MAIN_ID, isMovementCat, mainCatOf } from '@/domain/categories';
import { cachedCatalog } from '@/sync/catalogSync';

/** what naming the numbered account makes of a row; null = the person filed it as a movement that account cannot stand for */
function linkedFields(tx: SpaceTx, account: { id: string; type: AccountType }, ledger: AccountType | undefined, catalog: Pick<Catalog, 'byId'>): TxTransformFields | null {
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
  const accounts = await visibleAccounts(store, spaceId);
  const byIban = new Map<string, (typeof accounts)[number]>();
  for (const account of accounts) {
    if (account.iban) byIban.set(normalizeIban(account.iban), account);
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
