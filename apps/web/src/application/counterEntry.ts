import { visibleTransactions, writeTxTransform } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { clearCounterRow, showsFundedPurchases } from '@/domain/counterMatch';
import { legacyMintId, mintId } from '@/domain/feedIds';
import type { RateBook } from '@/domain/fx';
import { pairWithExistingRow } from './counterPair';
import { bookableCounter, legCurrency, legFigure, mintOn, planMintStep, planMirrorChange, planResizeStep } from './mirrorMint';
import type { MirrorSource } from './mirrorMint';

export interface CounterAsk {
  /** the counterparty the payment named before this change */
  from: string | undefined;
  /** `asked`: the person wants the entry (a typed amount, the button), on whatever account it is; `linked`: the payment
   *  names a counterparty, so a hand-kept one gets the entry it never had; `never`: only what stands is updated */
  make: 'asked' | 'linked' | 'never';
  rates: RateBook;
  /** the amount the person typed for the counterparty's side, in its currency */
  cents?: number;
}

const sourceOf = (payment: SpaceTx, ask: CounterAsk): MirrorSource => ({
  id: payment.id,
  spaceId: payment.spaceId,
  accountId: payment.accountId,
  amountCents: payment.amountCents,
  date: payment.date,
  time: payment.time,
  currency: payment.currency,
  merchant: payment.merchant,
  ...(payment.loanCounted === 1 ? { loanCounted: 1 as const } : {}),
  rates: ask.rates,
  ...(ask.cents === undefined ? {} : { counterCents: ask.cents }),
});

/** a peer known to be gone is none; one this device does not hold may stand elsewhere */
const stands = async (store: StorageBackend, peerId: string | undefined): Promise<boolean> =>
  !!peerId && (await store.get('transaction', peerId))?.deleted !== 1;

/** no entry was ever made for the two: one that was taken away, or let go on purpose, is not made again unasked */
async function neverMade(store: StorageBackend, sourceId: string, accountId: string): Promise<boolean> {
  const held = await store.getMany('transaction', [mintId(sourceId, accountId), legacyMintId(sourceId)]);
  return !held.some((row) => row.accountId === accountId);
}

/** the row on the counterparty's account that is plainly the payment's other side already, typed there or the bank's own */
async function rowAlreadyThere(store: StorageBackend, source: MirrorSource, accountId: string, asked: boolean): Promise<string | undefined> {
  const account = await bookableCounter(store, source.spaceId, accountId, asked);
  const figure = account && legFigure(source, account);
  if (!account || !figure) return undefined;
  const anchor = { id: source.id, accountId: source.accountId, date: source.date, amountCents: -figure.amountCents, currency: legCurrency(source, account) };
  const rows = await visibleTransactions(store, source.spaceId);
  return clearCounterRow(rows, accountId, anchor, showsFundedPurchases(rows, account))?.id;
}

/** munni's own entry that stood unnamed is the payment's again; behind a bank's row, that row is the other side */
async function adopt(set: Repo, source: MirrorSource, accountId: string): Promise<string | null> {
  const entry = await mintOn(set.store, source.id, { id: accountId });
  if (!entry) return null;
  if (entry.bankTxId) {
    await pairWithExistingRow(set.store, set, source.spaceId, source, entry.bankTxId);
    return entry.bankTxId;
  }
  if (entry.transferPeerId !== source.id) await set.upsert('transaction', entry.spaceId, entry.id, { transferPeerId: source.id });
  await (await planResizeStep(set.store, source, accountId, entry.id))?.(set);
  return entry.id;
}

async function makeEntry(set: Repo, source: MirrorSource, accountId: string, asked: boolean): Promise<string | null> {
  const adopted = await adopt(set, source, accountId);
  if (adopted) return adopted;
  const there = await rowAlreadyThere(set.store, source, accountId, asked);
  if (there) {
    await pairWithExistingRow(set.store, set, source.spaceId, source, there);
    return there;
  }
  const mint = await planMintStep(set.store, source, accountId, asked);
  await mint?.write(set);
  return mint?.id ?? null;
}

/**
 * The one way a payment's counterparty entry is settled: the entry of a counterparty the payment left goes, the one that
 * stands takes the payment's change over, and a missing one is made, or found where it already is. Never a second one.
 * `payment` is the row as its space reads it after the change; the pointer to its entry is written here, in the same set.
 */
export async function settleCounterEntry(repo: Repo, payment: SpaceTx, ask: CounterAsk): Promise<void> {
  await repo.together(async (set) => {
    const { store } = set;
    const source = sourceOf(payment, ask);
    const to = payment.linkedAccountId ?? undefined;
    const moved = ask.from !== to;
    const peer = payment.transferPeerId ?? undefined;
    const kept = await planMirrorChange(store, source, ask.from, moved ? undefined : to, peer, undefined);
    await kept.execute(set);
    let named: string | null = kept.sourceFields.transferPeerId === null ? null : (peer ?? null);
    const free = !(await stands(store, named ?? undefined));
    if (to && free && ask.make !== 'never' && (ask.make === 'asked' || moved || (await neverMade(store, source.id, to)))) {
      named = (await makeEntry(set, source, to, ask.make === 'asked')) ?? named;
    }
    if (named === (peer ?? null)) return;
    await writeTxTransform(set, payment, { transferPeerId: named as never });
  });
}
