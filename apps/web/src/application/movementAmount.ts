import type { SpaceTx } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { TransactionRow } from '@/db/types';
import { namedCurrency } from '@/domain/currency';
import { isEntry } from '@/domain/entryMatch';
import { isKeptEntry } from '@/domain/feedIds';
import type { RateBook } from '@/domain/fx';
import { totalReimbursedCents } from '@/domain/reimbursement';
import { changeRecordAmount, otherReadings, txAsStored, writeTxEdit } from './txRecord';

// A movement is one sum of money on two accounts. Between two accounts of one currency its two rows hold one amount, so
// a change of either is a change of both; between two currencies each row states its own account's amount, and the rate
// of the pair is what the two amounts say. This is the one place that decides what a change of one side does to the other

export type OtherSideRefusal = 'bankStated' | 'partOfSplit' | 'paidBack' | 'readOnly';

export interface OtherSide {
  txId: string;
  amountCents: number;
  currency: string;
  /** the entry munni keeps for a payment, seen from that entry: `part` when it stands for one part of a split */
  of: 'payment' | 'part' | 'row';
  /** the bank or a statement gave the amount */
  stated: boolean;
  writable: boolean;
  paidBackCents: number;
}

const sameMoney = (a: string, b: string): boolean => !namedCurrency(a) || !namedCurrency(b) || namedCurrency(a) === namedCurrency(b);

/** what the other side's amount becomes when this side's is changed: a new amount, null where it stays as it is, or why
 *  this side cannot change */
export function amountOnOtherSide(
  side: Pick<TransactionRow, 'amountCents' | 'currency'>,
  nextCents: number,
  other: OtherSide,
): { cents: number | null } | { refused: OtherSideRefusal } {
  const agreed = side.amountCents === -other.amountCents;
  const agrees = nextCents === -other.amountCents;
  // two rows somebody paired may differ (a fee, a rounded amount): only a pair that agreed is held to it
  if (nextCents === side.amountCents || agrees || !sameMoney(side.currency, other.currency) || (other.of === 'row' && !agreed)) return { cents: null };
  if (other.of === 'part') return { refused: 'partOfSplit' };
  if (other.stated) return { refused: 'bankStated' };
  if (!other.writable) return { refused: 'readOnly' };
  if (Math.abs(nextCents) < other.paidBackCents) return { refused: 'paidBack' };
  return { cents: -nextCents };
}

interface Found {
  raw: TransactionRow;
  partId?: string;
}

async function rowBehind(repo: Repo, ref: string): Promise<Found | undefined> {
  const whole = await repo.store.get('transaction', ref);
  if (whole) return whole.deleted === 0 ? { raw: whole } : undefined;
  const cut = ref.lastIndexOf(':');
  const raw = cut < 0 ? undefined : await repo.store.get('transaction', ref.slice(0, cut));
  return raw?.deleted === 0 ? { raw, partId: ref.slice(cut + 1) } : undefined;
}

/** The row that answers for the other side of `side`; null where there is none to hold it to: no pair, or the entry munni
 *  keeps for `side`, which follows it anyway (settleCounterEntry) */
export async function otherSideOf(repo: Repo, side: SpaceTx): Promise<OtherSide | null> {
  const { store } = repo;
  const found = side.transferPeerId ? await rowBehind(repo, side.transferPeerId) : undefined;
  if (!found) return null;
  const { raw, partId } = found;
  const entry = isKeptEntry(side);
  if (!entry && isKeptEntry(raw) && raw.transferPeerId === side.id) return null;
  const seen = await txAsStored(store, side.spaceId, raw.id);
  const part = partId ? seen?.splits?.find((one) => one.id === partId) : undefined;
  if (partId && !part) return null;
  const account = await store.get('account', raw.accountId);
  const readings = [...(seen ? [seen] : []), ...(await otherReadings(store, side.spaceId, raw))];
  const sign = raw.amountCents < 0 ? -1 : 1;
  const kept = entry ? 'payment' : 'row';
  return {
    txId: raw.id,
    amountCents: part ? sign * Math.abs(part.amountCents) : raw.amountCents,
    currency: raw.currency,
    of: part ? 'part' : kept,
    stated: account?.source !== 'manual' && !isEntry(raw, account),
    writable: repo.canWrite(raw.spaceId),
    paidBackCents: Math.max(0, ...readings.map(totalReimbursedCents)),
  };
}

/** The other side follows a change of `before`, whose new amount is written already, in the caller's set. An estimate
 *  whose amount somebody changed is an estimate no more. A change the other side does not allow ends the set */
export async function followOnOtherSide(repo: Repo, before: SpaceTx, nextCents: number, rates: RateBook): Promise<void> {
  if (nextCents === before.amountCents) return;
  await repo.together(async (set) => {
    const other = await otherSideOf(set, before);
    const outcome = other && amountOnOtherSide(before, nextCents, other);
    if (outcome && 'refused' in outcome) throw new Error(`the other side keeps its amount: ${outcome.refused}`);
    const record = before.fx ? await set.store.get('transaction', before.id) : undefined;
    if (record) await writeTxEdit(set, before, record, { fx: null });
    if (other && outcome && outcome.cents !== null) await changeRecordAmount(set, before.spaceId, other.txId, outcome.cents, rates);
  });
}

/** this side of a movement gets this amount: everything both sides hold follows, in one set or not at all */
export async function editMovementAmount(repo: Repo, spaceId: string, txId: string, amountCents: number, rates: RateBook): Promise<void> {
  await repo.together(async (set) => {
    const before = await txAsStored(set.store, spaceId, txId);
    if (before?.deleted !== 0) return;
    await changeRecordAmount(set, spaceId, txId, amountCents, rates);
    await followOnOtherSide(set, before, amountCents, rates);
  });
}
