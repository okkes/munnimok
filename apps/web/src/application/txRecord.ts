import { accountFolds, spaceAccountLinks, visibleTransactions, writeTxTransform } from '@/db/joined';
import type { SpaceTx, TxTransformFields } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { TransactionRow, TxMetaRow } from '@/db/types';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { txMetaId } from '@/domain/feedIds';
import type { RateBook } from '@/domain/fx';
import { costIdsOf } from '@/domain/recurring';
import { catsAtAmount, resizeSplits } from '@/domain/txSlices';
import { settleCounterEntry } from './counterEntry';
import { turnHeldBy } from './reimbursementHold';
import { retireLegs } from './rowCarry';
import { hasTurned, turnPartEntries, turnedWord } from './turnedPayment';

// A payment is one record, kept by the space it was made in (or the feed of its account), whichever space it is looked
// at from. Its facts are changed there; what a space makes of it (category, parts, notes, counterparty, links) is that
// space's own word, on the record itself for its owner and in an overlay for every other space

type TxFields = Partial<Omit<TransactionRow, 'id' | 'spaceId'>>;

/** the space (or feed) that keeps the record */
export const recordSpaceOf = (tx: Pick<SpaceTx, 'spaceId' | 'feedSpaceId'>): string => tx.feedSpaceId ?? tx.spaceId;

/** what a space says of a payment, as the join reads it off the overlay */
const WORD_KEYS = [
  'catId', 'cats', 'splits', 'notes', 'titleOverride', 'reimbursements', 'linkedAccountId', 'transferPeerId', 'recurringId', 'eventId', 'splitRef', 'loanCounted', 'autoFill', 'needsReview',
] as const satisfies readonly (keyof TransactionRow & keyof TxMetaRow)[];
const WORD: ReadonlySet<string> = new Set(WORD_KEYS);

function underWord(raw: TransactionRow, spaceId: string, word: TxMetaRow | undefined): SpaceTx {
  const live = word?.deleted === 0 ? word : undefined;
  const said = Object.fromEntries(WORD_KEYS.map((key) => [key, live?.[key]]));
  // on a correction the mark is the record's own: the account's balance reads it there
  const mark = raw.adjustment === 1 ? { loanCounted: raw.loanCounted } : {};
  return { ...raw, ...said, ...mark, needsReview: live?.needsReview ?? 1, spaceId, feedSpaceId: raw.spaceId } as SpaceTx;
}

/** the payment as it is stored now, read as this space reads it; the type a view derives is left out */
export async function txAsStored(store: StorageBackend, spaceId: string, txId: string): Promise<SpaceTx | undefined> {
  const raw = await store.get('transaction', txId);
  if (!raw) return undefined;
  if (raw.spaceId === spaceId) return { ...raw } as SpaceTx;
  const folds = await accountFolds(store, await spaceAccountLinks(store, spaceId));
  const seen = underWord(raw, spaceId, await store.get('txMeta', txMetaId(spaceId, txId)));
  return { ...seen, accountId: folds.get(raw.accountId) ?? raw.accountId };
}

/** the payment as every other space on this device that said something about it reads it, its owner among them */
export async function otherReadings(store: StorageBackend, spaceId: string, raw: TransactionRow): Promise<SpaceTx[]> {
  const spaces = (await store.allRows('space')).filter((space) => space.deleted === 0 && space.id !== spaceId && space.id !== raw.spaceId);
  const words = await store.getMany('txMeta', spaces.map((space) => txMetaId(space.id, raw.id)));
  const others = words.filter((word) => word.deleted === 0).map((word) => underWord(raw, word.spaceId, word));
  return raw.spaceId === spaceId ? others : [{ ...raw } as SpaceTx, ...others];
}

const amountMoved = (before: TransactionRow, facts: TxFields): boolean => facts.amountCents !== undefined && Math.abs(facts.amountCents) !== Math.abs(before.amountCents);

/** the owner's spread goes in the same write as the amount: a record whose spread does not add up is refused */
function ownersSpread(before: TransactionRow, facts: TxFields): TxFields {
  if (!before.cats?.length || facts.amountCents === undefined || !amountMoved(before, facts)) return {};
  return { cats: catsAtAmount(before.cats, before.catId ?? UNCATEGORIZED_ID, Math.abs(facts.amountCents)) ?? (null as never) };
}

/** the change as two halves: what the record's owner keeps and what this space says. A mark stored as it already
 *  stands is no change of the record */
function halves(before: TransactionRow, fields: TxFields): { facts: TxFields; word: TxFields } {
  const entries = Object.entries(fields);
  const corrects = before.adjustment === 1 || fields.adjustment === 1;
  const isWord = (key: string): boolean => WORD.has(key) && !(corrects && key === 'loanCounted');
  const stands = (key: string, value: unknown): boolean => key === 'adjustment' && value === (before.adjustment ?? 0);
  return {
    facts: Object.fromEntries(entries.filter(([key, value]) => !isWord(key) && !stands(key, value))),
    word: Object.fromEntries(entries.filter(([key]) => isWord(key))),
  };
}

const countedByCost = async (store: StorageBackend, tx: Pick<TransactionRow, 'recurringId' | 'splits'>): Promise<boolean> =>
  (await store.getMany('recurring', costIdsOf(tx))).some((cost) => cost.deleted === 0);

/** Writes an edit of a stored payment: its facts onto the record, in the space that keeps it, and the rest as this
 *  space's word. `seen` is the payment as this space reads it at the save. */
export async function writeTxEdit(set: Repo, seen: SpaceTx, before: TransactionRow, fields: TxFields): Promise<void> {
  // every caller explains it first; whoever does not is stopped here
  if (hasTurned(before, fields.amountCents) && (await turnHeldBy(set.store, seen))) throw new Error('a payment with reimbursements linked to it is not turned around');
  if (hasTurned(before, fields.amountCents) && before.amountCents < 0 && (await countedByCost(set.store, { ...seen, ...fields }))) {
    throw new Error('a payment a recurring cost counts is not turned around');
  }
  if (!seen.feedSpaceId) {
    await set.upsert('transaction', seen.spaceId, seen.id, fields);
    return;
  }
  const { facts, word } = halves(before, fields);
  if (Object.keys(facts).length > 0) await set.upsert('transaction', before.spaceId, seen.id, { ...facts, ...ownersSpread(before, facts) });
  if (Object.keys(word).length === 0) return;
  // the counterparty's entry is settled by the caller, so the overlay is written here and not through writeTxTransform
  const metaId = txMetaId(seen.spaceId, seen.id);
  const live = (await set.store.get('txMeta', metaId))?.deleted === 0;
  await set.upsert('txMeta', seen.spaceId, metaId, { txId: seen.id, ...(live ? {} : { needsReview: seen.needsReview }), ...(word as TxTransformFields) });
}

/** a correction of the balance is its category and names no counterparty, in every space that reads the record; one
 *  that is an ordinary payment again waits to be filed there */
function correctionWord(before: TransactionRow, facts: TxFields, reading: SpaceTx): TxTransformFields {
  if (facts.adjustment === undefined || facts.adjustment === (before.adjustment ?? 0)) return {};
  const on = facts.adjustment === 1;
  return {
    catId: on ? 'balanceAdjustment' : UNCATEGORIZED_ID,
    needsReview: on ? 0 : 1,
    ...(reading.cats?.length ? { cats: null as never } : {}),
    ...(on && reading.linkedAccountId ? { linkedAccountId: null as never } : {}),
  };
}

/** what a new amount does to a space's spread and parts */
function resizedWord(before: TransactionRow, facts: TxFields, reading: SpaceTx): TxTransformFields {
  if (facts.amountCents === undefined || !amountMoved(before, facts)) return {};
  const cents = Math.abs(facts.amountCents);
  const cats = catsAtAmount(reading.cats, reading.catId ?? UNCATEGORIZED_ID, cents);
  const splits = resizeSplits(reading.splits, cents);
  return { ...(cats ? { cats } : {}), ...(splits ? { splits } : {}) };
}

/** A stored payment gets another amount, whoever keeps it: what this space makes of it adds up to the new amount, its
 *  entries and every other space that reads it follow. The caller's set holds it all */
export async function changeRecordAmount(set: Repo, spaceId: string, txId: string, amountCents: number, rates: RateBook): Promise<void> {
  const before = await set.store.get('transaction', txId);
  const seen = await txAsStored(set.store, spaceId, txId);
  if (before?.deleted !== 0 || !seen || before.amountCents === amountCents) return;
  const facts = { amountCents };
  const turned = hasTurned(before, amountCents);
  const resized = resizedWord(before, facts, seen);
  const { splits, ...word } = { ...resized, ...(turned ? await turnedWord(set.store, { ...seen, ...facts, ...resized } as SpaceTx) : {}) };
  await writeTxEdit(set, seen, before, { ...facts, ...word });
  if (splits) await writeTxTransform(set, seen, { splits });
  const now = { ...seen, ...facts, ...word, ...(splits ? { splits } : {}) } as SpaceTx;
  if (turned) await turnPartEntries(set, now, rates);
  if (now.linkedAccountId) await settleCounterEntry(set, now, { from: now.linkedAccountId, make: 'never', rates });
  await followInOtherSpaces(set, spaceId, before, facts, rates);
}

/** The spaces that read the same record follow a change of its facts: their spreads and parts add up to the new amount,
 *  a payment that turned is filed as its new direction allows, and their counterparty's entries take the change over. A space this identity only reads is left to its writers. */
export async function followInOtherSpaces(set: Repo, spaceId: string, before: TransactionRow, facts: TxFields, rates: RateBook): Promise<void> {
  const changed = halves(before, facts).facts;
  if (Object.keys(changed).length === 0) return;
  const repo = set.upkeep();
  for (const reading of await otherReadings(set.store, spaceId, before)) {
    const resized = resizedWord(before, changed, reading);
    const turned = hasTurned(before, changed.amountCents) && (changed.adjustment ?? before.adjustment) !== 1;
    const refiled = turned ? await turnedWord(set.store, { ...reading, ...changed, ...resized } as SpaceTx) : {};
    const word = { ...resized, ...refiled, ...correctionWord(before, changed, reading) };
    if (Object.keys(word).length > 0) await writeTxTransform(repo, reading, word);
    const now = { ...reading, ...changed, ...word } as SpaceTx;
    if (turned) await turnPartEntries(repo, now, rates);
    if (now.linkedAccountId) await settleCounterEntry(repo, now, { from: now.linkedAccountId, make: 'never', rates });
  }
}

/** rows of a space that name `txId` as their other side name nothing any more */
async function releaseNamers(set: Repo, spaceId: string, txId: string): Promise<void> {
  for (const row of await visibleTransactions(set.store, spaceId)) {
    if (row.transferPeerId === txId) await writeTxTransform(set, row, { transferPeerId: null as never });
    if (row.splits?.some((part) => part.transferPeerId === txId)) {
      await writeTxTransform(set, row, { splits: row.splits.map((part) => (part.transferPeerId === txId ? { ...part, transferPeerId: undefined } : part)) });
    }
  }
}

/** Takes a payment away where it is kept, with the entries munni made for it in every space; false when it was gone */
export async function removeTxRecord(repo: Repo, spaceId: string, txId: string): Promise<boolean> {
  return repo.together(async (set) => {
    const raw = await set.store.get('transaction', txId);
    const seen = await txAsStored(set.store, spaceId, txId);
    if (raw?.deleted !== 0 || !seen) return false;
    const others = await otherReadings(set.store, spaceId, raw);
    await retireLegs(set.store, set, raw, seen);
    for (const reading of others) await retireLegs(set.store, set.upkeep(), raw, reading);
    await set.remove('transaction', raw.spaceId, txId);
    await releaseNamers(set, spaceId, txId);
    for (const reading of others) await releaseNamers(set.upkeep(), reading.spaceId, txId);
    return true;
  });
}
