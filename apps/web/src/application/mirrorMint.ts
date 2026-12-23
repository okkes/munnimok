import { autoSubFor, stampMovementSub } from '@/domain/categories';
import { mirrorTxId } from '@/domain/feedIds';
import { accountStamp, movementCatFor } from '@/domain/txType';
import { remainingCents } from '@/domain/reimbursement';
import { asSpaceAccount } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountRow, TransactionRow } from '@/db/types';

// mint-on-link: linking a MANUAL account as counterparty mints the mirror row on it; the account's balance reads the
// leg like any of its rows, so nothing else is written. Bank-fed counterparts mint nothing: their real row arrives and
// the pair matcher links it. The mirror id is deterministic (mirrorTxId), so devices converge via LWW.

export interface MirrorSource {
  id: string;
  /** the space the payment is read in: a leg is only ever made on an account of that space */
  spaceId: string;
  accountId: string;
  amountCents: number;
  date: string;
  time?: string;
  currency: string;
  merchant: string;
  loanCounted?: 1;
}

// the space's own MANUAL account, never a funding pot (#152: funding shows no transactions, a leg would be invisible)
async function mintableCounter(store: StorageBackend, accountId: string | undefined): Promise<AccountRow | null> {
  if (!accountId) return null;
  const account = await store.get('account', accountId);
  if (account?.deleted !== 0 || account.source !== 'manual' || account.type === 'funding') return null;
  return account;
}

// #815: an account outside the payment's space is only named as the other side: nothing is booked on it from there
async function bookableCounter(store: StorageBackend, spaceId: string, accountId: string): Promise<AccountRow | null> {
  const named = await mintableCounter(store, accountId);
  if (!named) return null;
  return (await asSpaceAccount(store, spaceId, named))?.outside ? null : named;
}

/** #775: a loan payment that came back in full paid nothing off, so munni keeps no leg of its own for it. Savings and
 *  the like keep theirs: whoever paid it back, the money still stands on that account */
export async function loanLetsGo(
  store: StorageBackend,
  linkedAccountId: string | undefined,
  tx: Pick<TransactionRow, 'amountCents' | 'reimbursements'>,
): Promise<boolean> {
  if (!linkedAccountId || tx.amountCents >= 0 || remainingCents(tx) > 0) return false;
  return accountStamp((await store.get('account', linkedAccountId))?.type) === 'debtPayment';
}

/** the category a leg is born with: its own account's kind first, else the kind of the account the money came from, as
 *  the leg's space reads that account (#536: an attached account's type) */
async function mintedCatId(store: StorageBackend, account: AccountRow, source: MirrorSource, mirrorAmount: number) {
  const stamp = accountStamp(account.type);
  const sourceType = (await asSpaceAccount(store, account.spaceId, await store.get('account', source.accountId)))?.type;
  return (
    (stamp ? stampMovementSub(stamp, mirrorAmount) : undefined) ??
    (sourceType ? movementCatFor(sourceType, mirrorAmount) : autoSubFor('transfer', mirrorAmount))
  );
}

// the leg is the payment seen from the other account: what the payment's edit changed, the leg takes over
async function planResizeStep(
  store: StorageBackend,
  source: MirrorSource,
  linkedId: string,
  mid: string,
): Promise<((repo: Repo) => Promise<void>) | null> {
  const account = await mintableCounter(store, linkedId);
  const mirror = await store.get('transaction', mid);
  if (!account || mirror?.deleted !== 0 || mirror.accountId !== account.id) return null;
  const mirrorAmount = -source.amountCents;
  const turned = mirror.amountCents * mirrorAmount < 0;
  // a category somebody gave the leg stays; the one it was born with turns around with the money
  const bornCat = turned && mirror.catId === (await mintedCatId(store, account, source, mirror.amountCents));
  const fields = {
    ...(mirror.amountCents === mirrorAmount ? {} : { amountCents: mirrorAmount }),
    ...(mirror.date === source.date ? {} : { date: source.date }),
    ...(mirror.merchant === source.merchant ? {} : { merchant: source.merchant }),
    ...(mirror.linkedAccountId === source.accountId ? {} : { linkedAccountId: source.accountId }),
    ...(bornCat ? { catId: await mintedCatId(store, account, source, mirrorAmount) } : {}),
  };
  if (Object.keys(fields).length === 0) return null;
  return async (repo) => {
    await repo.upsert('transaction', account.spaceId, mid, fields);
  };
}

export interface MirrorPlan {
  sourceFields: { transferPeerId?: string | null };
  execute: (repo: Repo) => Promise<void>;
}

// reads fresh state, never the caller's snapshot (stale-peer lesson); `incomingPeer` = the caller pairs an existing row
export async function planMirrorChange(
  store: StorageBackend,
  source: MirrorSource,
  prevLinkedId: string | undefined,
  nextLinkedId: string | undefined,
  currentPeerId: string | undefined,
  incomingPeer: string | null | undefined,
): Promise<MirrorPlan> {
  const steps: Array<(repo: Repo) => Promise<void>> = [];
  const sourceFields: MirrorPlan['sourceFields'] = {};
  const mid = mirrorTxId(source.id);

  // the old link loses OUR mint only: unpairing a picked/bank row is the unpair button's job
  if (prevLinkedId && prevLinkedId !== nextLinkedId && currentPeerId === mid) {
    const prevAccount = await mintableCounter(store, prevLinkedId);
    const mirror = await store.get('transaction', mid);
    if (prevAccount && mirror?.deleted === 0 && mirror.accountId === prevAccount.id) {
      steps.push(async (repo) => {
        await repo.remove('transaction', prevAccount.spaceId, mid);
      });
      sourceFields.transferPeerId = null;
    }
  }

  // same link, new money: only OUR mint moves; a picked/bank peer is a real row
  if (prevLinkedId && prevLinkedId === nextLinkedId && currentPeerId === mid) {
    const resize = await planResizeStep(store, source, nextLinkedId, mid);
    if (resize) steps.push(resize);
  }

  if (nextLinkedId && nextLinkedId !== prevLinkedId && !incomingPeer) {
    const nextAccount = await bookableCounter(store, source.spaceId, nextLinkedId);
    // an existing live mirror (same deterministic id) means another device already minted: adopt it
    const existing = await store.get('transaction', mid);
    const alreadyMinted = existing?.deleted === 0 && existing.accountId === nextAccount?.id;
    if (nextAccount && (currentPeerId === undefined || currentPeerId === mid || sourceFields.transferPeerId === null)) {
      const mirrorAmount = -source.amountCents;
      const catId = await mintedCatId(store, nextAccount, source, mirrorAmount);
      steps.push(async (repo) => {
        if (!alreadyMinted) {
          await repo.upsert('transaction', nextAccount.spaceId, mid, {
            accountId: nextAccount.id,
            date: source.date,
            ...(source.time ? { time: source.time } : {}),
            amountCents: mirrorAmount,
            currency: source.currency,
            merchant: source.merchant,
            catId,
            // born reviewed: no bank row, nobody predicted it; the source row is what the deck reviews
            needsReview: 0 as const,
            linkedAccountId: source.accountId,
            transferPeerId: source.id,
            // a payment counted in from before a loan's known balance counts on the loan whatever its date
            ...(source.loanCounted === 1 ? { loanCounted: 1 as const } : {}),
          });
        }
      });
      sourceFields.transferPeerId = mid;
    }
  }

  return {
    sourceFields,
    execute: async (repo) => {
      for (const step of steps) await step(repo);
    },
  };
}

// heal for rows linked before the mint engine existed, or whose mirror was deleted
export async function mintMirrorForExistingLink(
  store: StorageBackend,
  repo: Repo,
  source: MirrorSource,
  linkedAccountId: string | undefined,
  currentPeerId: string | undefined,
): Promise<string | null> {
  if (!linkedAccountId) return null;
  const plan = await planMirrorChange(store, source, undefined, linkedAccountId, currentPeerId, undefined);
  const peer = plan.sourceFields.transferPeerId;
  if (typeof peer !== 'string') return null;
  await plan.execute(repo);
  return peer;
}

// call BEFORE removing the source: the merged row must still be readable
export async function removeMirrorForDeletedSource(
  store: StorageBackend,
  repo: Repo,
  source: Omit<MirrorSource, 'spaceId'>,
  linkedAccountId: string | undefined,
): Promise<void> {
  // taking a leg away mints nothing, so no space is asked: a leg an earlier build made outside its space goes as well
  const plan = await planMirrorChange(store, { ...source, spaceId: '' }, linkedAccountId, undefined, mirrorTxId(source.id), undefined);
  await plan.execute(repo);
}
