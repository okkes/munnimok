import { autoSubFor, stampMovementSub } from '@/domain/categories';
import { mirrorTxId } from '@/domain/feedIds';
import { accountStamp, movementCatFor } from '@/domain/txType';
import { remainingCents } from '@/domain/reimbursement';
import { suggestCounter } from '@/domain/counterAmount';
import { convertMinor } from '@/domain/currency';
import type { RateBook } from '@/domain/fx';
import { localIsoDay } from '@/domain/periods';
import { asSpaceAccount } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountRow, ReimbursementFx, TransactionRow } from '@/db/types';
import { storedRateBook } from './storedRates';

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
  /** where a leg on an account kept in another currency finds its rate, at the payment's own date */
  rates: RateBook;
  /** the amount the person typed for that account's side, in its currency: kept as typed, no rate asked */
  counterCents?: number;
}

/** a book that knows no rate: what taking a leg away reads, since it sizes nothing */
export const NO_RATES: RateBook = { between: () => null };

/** the rates this device keeps, nothing asked of the server: what a write planned off the database reads */
export const legRates = (store: Pick<StorageBackend, 'metaGet' | 'metaPut'>): Promise<RateBook> => storedRateBook(store, localIsoDay());

const codeOf = (currency: string | null | undefined): string => (currency ?? '').trim().toUpperCase();

/** an account that names no currency takes every row as its own, as its balance does */
export const legInOtherCurrency = (account: { currency?: string | null }, paymentCurrency: string): boolean =>
  !!codeOf(account.currency) && !!codeOf(paymentCurrency) && codeOf(account.currency) !== codeOf(paymentCurrency);

/** the leg's amount, and the mark when a rate worked it out */
export interface LegFigure {
  amountCents: number;
  fx: ReimbursementFx | null;
}

/** the payment seen from the other account, in that account's currency: typed, estimated at the payment's date, or
 *  null when neither is known, so no figure is ever assumed */
export function legFigure(
  source: Pick<MirrorSource, 'amountCents' | 'currency' | 'date' | 'rates' | 'counterCents'>,
  account: { currency?: string | null },
): LegFigure | null {
  const mirrorAmount = -source.amountCents;
  if (!legInOtherCurrency(account, source.currency)) return { amountCents: mirrorAmount, fx: null };
  const sign = mirrorAmount < 0 ? -1 : 1;
  if (source.counterCents !== undefined) return { amountCents: sign * Math.abs(source.counterCents), fx: null };
  const suggested = suggestCounter({ cents: Math.abs(mirrorAmount), currency: source.currency }, codeOf(account.currency), source.date, source.rates);
  if (!suggested) return null;
  return { amountCents: sign * suggested.cents, fx: { derived: 'amountCents', rate: suggested.rate, on: suggested.on, source: suggested.source } };
}

/** what a payment's edit makes of its leg: a typed figure stays and turns with the money; an estimate is worked out
 *  again, by the rate it states when the device holds none for the day. A leg an older build kept in the payment's
 *  currency follows the payment as it always did */
function resizedFigure(source: MirrorSource, account: AccountRow, mirror: TransactionRow): LegFigure & { currency: string } {
  const own = { amountCents: -source.amountCents, fx: null, currency: mirror.currency };
  if (!legInOtherCurrency(account, source.currency)) return own;
  const sign = source.amountCents > 0 ? -1 : 1;
  if (source.counterCents !== undefined) return { amountCents: sign * Math.abs(source.counterCents), fx: null, currency: account.currency };
  if (codeOf(mirror.currency) !== codeOf(account.currency)) return own;
  if (!mirror.fx) return { amountCents: sign * Math.abs(mirror.amountCents), fx: null, currency: mirror.currency };
  const fresh = legFigure(source, account);
  if (fresh) return { ...fresh, currency: mirror.currency };
  try {
    const cents = convertMinor(Math.abs(source.amountCents), source.currency, account.currency, 1, mirror.fx.rate);
    return { amountCents: sign * cents, fx: mirror.fx, currency: mirror.currency };
  } catch {
    // past a safe integer no figure is exact enough: the leg keeps the one it has
    return { amountCents: mirror.amountCents, fx: mirror.fx, currency: mirror.currency };
  }
}

const sameMark = (a: ReimbursementFx | null | undefined, b: ReimbursementFx | null): boolean => {
  if (!a || !b) return !a && !b;
  return a.rate === b.rate && a.on === b.on && a.source === b.source;
};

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
  const figure = resizedFigure(source, account, mirror);
  const mirrorAmount = figure.amountCents;
  const turned = mirror.amountCents * mirrorAmount < 0;
  // a category somebody gave the leg stays; the one it was born with turns around with the money
  const bornCat = turned && mirror.catId === (await mintedCatId(store, account, source, mirror.amountCents));
  const fields = {
    ...(mirror.amountCents === mirrorAmount ? {} : { amountCents: mirrorAmount }),
    ...(mirror.currency === figure.currency ? {} : { currency: figure.currency }),
    ...(sameMark(mirror.fx, figure.fx) ? {} : { fx: figure.fx }),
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
    // an account kept in another currency gets no leg while the figure for its side is unknown
    const figure = nextAccount ? legFigure(source, nextAccount) : null;
    if (nextAccount && figure && (currentPeerId === undefined || currentPeerId === mid || sourceFields.transferPeerId === null)) {
      const mirrorAmount = figure.amountCents;
      const catId = await mintedCatId(store, nextAccount, source, mirrorAmount);
      steps.push(async (repo) => {
        if (!alreadyMinted) {
          await repo.upsert('transaction', nextAccount.spaceId, mid, {
            accountId: nextAccount.id,
            date: source.date,
            ...(source.time ? { time: source.time } : {}),
            amountCents: mirrorAmount,
            currency: legInOtherCurrency(nextAccount, source.currency) ? nextAccount.currency : source.currency,
            ...(figure.fx ? { fx: figure.fx } : {}),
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

/** the amount the person typed for the other side: munni's own leg takes it, or is made with it when the figure was
 *  missing. The leg's id when it stands, for the payment to name */
export async function setTypedLeg(
  store: StorageBackend,
  repo: Repo,
  source: MirrorSource & { counterCents: number },
  linkedAccountId: string | undefined,
  currentPeerId: string | undefined,
): Promise<string | null> {
  const mid = mirrorTxId(source.id);
  if (!linkedAccountId || currentPeerId !== mid) return mintMirrorForExistingLink(store, repo, source, linkedAccountId, currentPeerId);
  await (await planMirrorChange(store, source, linkedAccountId, linkedAccountId, mid, undefined)).execute(repo);
  return mid;
}

// call BEFORE removing the source: the merged row must still be readable
export async function removeMirrorForDeletedSource(
  store: StorageBackend,
  repo: Repo,
  source: Omit<MirrorSource, 'spaceId' | 'rates' | 'counterCents'>,
  linkedAccountId: string | undefined,
): Promise<void> {
  // taking a leg away mints nothing, so no space is asked: a leg an earlier build made outside its space goes as well
  const plan = await planMirrorChange(
    store,
    { ...source, spaceId: '', rates: NO_RATES },
    linkedAccountId,
    undefined,
    mirrorTxId(source.id),
    undefined,
  );
  await plan.execute(repo);
}
