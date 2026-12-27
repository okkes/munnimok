import { asSpaceAccount } from '@/db/joined';
import type { SpaceTx, TxTransformFields } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountType, TransactionRow } from '@/db/types';
import { CATEGORY_BY_ID, REIMBURSED_ID, UNCATEGORIZED_ID } from '@/domain/categories';
import { partMirrorSourceId } from '@/domain/feedIds';
import type { RateBook } from '@/domain/fx';
import { primaryCatId } from '@/domain/splits';
import { turnedFiling, turnedParts } from '@/domain/turnedFiling';
import type { TurnedAt } from '@/domain/turnedFiling';
import { planMirrorChange } from './mirrorMint';

/** the money runs the other way than it did */
export const hasTurned = (before: Pick<TransactionRow, 'amountCents'>, amountCents: number | undefined): boolean =>
  amountCents !== undefined && (before.amountCents < 0) !== (amountCents < 0);

/** the accounts and categories the rule asks about, as this space reads them */
async function turnedAt(store: StorageBackend, now: SpaceTx): Promise<TurnedAt> {
  const parts = now.splits ?? [];
  const accountIds = [now.accountId, now.linkedAccountId, ...parts.map((part) => part.linkedAccountId)].filter((id): id is string => !!id);
  const types = new Map<string, AccountType>();
  for (const id of new Set(accountIds)) {
    const account = await asSpaceAccount(store, now.spaceId, await store.get('account', id));
    if (account) types.set(id, account.type);
  }
  const catIds = [now.catId, ...[now, ...parts].flatMap((one) => (one.cats ?? []).map((entry) => entry.catId)), ...parts.map((part) => part.catId)];
  const own = new Map((await store.getMany('category', [...new Set(catIds)].filter((id): id is string => !!id && !CATEGORY_BY_ID.has(id)))).map((row) => [row.id, row]));
  return {
    ledger: types.get(now.accountId),
    direction: now.amountCents < 0 ? 'debit' : 'credit',
    typeOf: (id) => types.get(id),
    catOf: (id) => CATEGORY_BY_ID.get(id) ?? own.get(id),
  };
}

/** What a space's own word becomes once the payment turned: its category, spread and parts follow, and what nothing fits
 *  for waits in that space's review. `now` is the payment after the turn, as the space reads it */
export async function turnedWord(store: StorageBackend, now: SpaceTx): Promise<TxTransformFields> {
  const at = await turnedAt(store, now);
  if (now.splits?.length) {
    const { parts, lost } = turnedParts(now.splits, at);
    const catId = primaryCatId(parts.filter((part) => part.catId !== REIMBURSED_ID)) ?? now.catId;
    return { splits: parts, catId, ...(lost ? { needsReview: 1 } : {}) };
  }
  const stored = now.catId ?? UNCATEGORIZED_ID;
  const filed = turnedFiling({ catId: stored, cats: now.cats, counterId: now.linkedAccountId }, at);
  return {
    ...(filed.catId === stored ? {} : { catId: filed.catId }),
    ...(filed.cats === now.cats ? {} : { cats: filed.cats }),
    ...(filed.lost === undefined ? {} : { needsReview: 1 }),
  };
}

/** the entries munni keeps for a split's parts turn with the payment: a part's own size did not change, so nothing else
 *  moves them */
export async function turnPartEntries(set: Repo, now: SpaceTx, rates: RateBook): Promise<void> {
  for (const part of now.splits ?? []) {
    if (!part.id || !part.linkedAccountId || !part.transferPeerId) continue;
    const plan = await planMirrorChange(
      set.store,
      {
        id: partMirrorSourceId(now.id, part.id),
        spaceId: now.spaceId,
        accountId: now.accountId,
        amountCents: (now.amountCents < 0 ? -1 : 1) * Math.abs(part.amountCents),
        date: now.date,
        time: now.time,
        currency: now.currency,
        merchant: now.merchant,
        rates,
      },
      part.linkedAccountId,
      part.linkedAccountId,
      part.transferPeerId,
      undefined,
    );
    await plan.execute(set);
  }
}
