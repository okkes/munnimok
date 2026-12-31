import { LIVE_QUERY_QUIET_MS } from '@/db/backend';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { writeTxTransform } from '@/db/joined';
import type { SpaceTx, TxTransformFields } from '@/db/joined';
import { fillPlan, opinionHash, opinionOf, readMark, stillOwnFill, withGuessedCategory } from '@/domain/autoFill';
import { receiptLinkId, txMetaId } from '@/domain/feedIds';
import { attachedFields, firstTxId } from '@/domain/receiptLink';
import { offeredByItself } from '@/domain/storeReceipts';
import { attachableReceiptsOf, attachReceiptTo, isLinkedTo, writeReceiptLink } from './receiptLinkRows';
import type { AttachableReceipts } from './receiptLinkRows';
import { memoViews } from './prediction';
import type { SpaceViews } from './prediction';
import { awaitsOpinion, storedSuggestions, suggestionFor } from './reviewPass';
import type { ReviewSuggestion } from './reviewPass';
import { isServerGuess } from './serverGuess';
import type { Reach } from './wholeRounds';

// #565 (user 2026-11-26): what munni works out about a transaction — its title, its category, its counterparty (with
// the counter transaction that goes with it), its recurring cost, its event, its receipt — is written into every row
// that waits, however old, and into a reserved charge. The row stays in the review: Confirm settles it, and a
// correction there takes back what a fill brought with it (the write path removes a counter transaction with its link).
// Every device prepares its own suggestions. The first to see a row fills it; a device only replaces a fill when its
// OWN answer changed (it learned something), so two devices that disagree never write over each other in turns.

const seenKey = (spaceId: string): string => `autoFillSeen:${spaceId}`;

/** this device's last answer per row, so "my answer changed" can be told from "another device answered differently" */
type Seen = Record<string, string>;

const sameSeen = (a: Seen, b: Seen): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

type Stored = Parameters<typeof opinionOf>[0] & { needsReview: 0 | 1; titleOverride?: string | null; splits?: readonly unknown[] | null };

const stateOf = (row: Stored): string => [row.needsReview, opinionHash(opinionOf(row)), row.titleOverride ?? '', row.splits?.length ?? 0].join('|');

/** a space's first fill runs for a while beside the person: a row confirmed or changed since the pass read it is theirs,
 *  and so is one whose category was the server's guess then and a person's choice of the same category now */
async function stillAsRead(store: StorageBackend, tx: SpaceTx, overGuess: boolean): Promise<boolean> {
  if (!tx.feedSpaceId) {
    const row = await store.get('transaction', tx.id);
    return row?.deleted === 0 && stateOf(row) === stateOf(tx);
  }
  const meta = await store.get('txMeta', txMetaId(tx.spaceId, tx.id));
  if (isServerGuess(meta) !== overGuess) return false;
  const held: Stored = meta?.deleted === 0 ? meta : { needsReview: 1 };
  // the view reads a reserved charge as reviewed, whatever its overlay says
  return stateOf({ ...held, needsReview: tx.pending === 1 ? tx.needsReview : held.needsReview }) === stateOf(tx);
}

/** writes one row's fill where this device may; says whether it filed the row, whether it wrote, and its answer for the record */
async function fillRow(repo: Repo, tx: SpaceTx, suggestion: ReviewSuggestion, seen: string | undefined): Promise<{ filed: boolean; wrote: boolean; answer?: string }> {
  const answer = suggestion.fill && opinionHash(suggestion.fill);
  const plan = suggestion.fill && fillPlan(suggestion.overGuess ? withGuessedCategory(tx) : tx, suggestion.fill);
  const othersFill = !!readMark(tx.autoFill) && seen === undefined;
  const sameAnswer = seen === answer && stillOwnFill(tx);
  const filing = plan && !othersFill && !sameAnswer ? (plan.fields as TxTransformFields) : undefined;
  // no part of the mark: it is only ever written on a row without one, so there is nothing to replace later
  const title = suggestion.title ? { titleOverride: suggestion.title } : undefined;
  if (filing || title) await writeTxTransform(repo, tx, { ...title, ...filing });
  return { filed: !!filing, wrote: !!filing || !!title, answer };
}

/** #767: the receipt the matcher asks about is munni's guess like any other: the row takes it, the review corrects it.
 *  #802: taken as the matcher's (`auto`), so a bulk confirm still asks about it */
async function takeProposed(store: StorageBackend, repo: Repo, spaceId: string, tx: SpaceTx, linkId: string | undefined): Promise<boolean> {
  const link = linkId ? await store.get('receiptLink', linkId) : undefined;
  if (link?.deleted !== 0 || firstTxId(link) || link.proposedTxId !== tx.id) return false;
  // the suggestion may be older than the shop's word that the order is off
  const receipt = await store.get('receipt', link.receiptId);
  if (receipt && !offeredByItself(receipt)) return false;
  await repo.upsert('receiptLink', spaceId, link.id, { ...attachedFields(link, [tx.id]), proposedTxId: null as never, auto: 1 });
  return true;
}

/** #767: filed by the lines of its receipt, the row's receipt keeps what each line was filed under: the sheet reopens on it */
async function keepPicks(store: StorageBackend, repo: Repo, spaceId: string, tx: SpaceTx, filing: ReviewSuggestion['filing']): Promise<void> {
  for (const filed of filing ?? []) {
    const link = await store.get('receiptLink', filed.linkId);
    if (link?.deleted !== 0 || !isLinkedTo(link, tx.id)) continue;
    await repo.upsert('receiptLink', spaceId, link.id, { picks: { ...link.picks, [tx.id]: filed.picks } });
  }
}

async function attachFitting(repo: Repo, spaceId: string, tx: SpaceTx, receiptId: string | undefined, receipts: AttachableReceipts | null): Promise<boolean> {
  if (!receiptId || !receipts || receipts.heldTxIds.has(tx.id)) return false;
  const receipt = receipts.rows.find((row) => row.id === receiptId);
  if (!receipt || !offeredByItself(receipt)) return false;
  const link = await repo.store.get('receiptLink', receiptLinkId(spaceId, receipt.id));
  // a receipt on no payment yet is the matcher's to put here; one another payment holds stays the person's
  if (link?.deleted === 0 && firstTxId(link)) await attachReceiptTo(repo, spaceId, receipt, tx.id);
  else await writeReceiptLink(repo, spaceId, receipt, tx.id, true);
  receipts.heldTxIds.add(tx.id);
  return true;
}

interface FillRun {
  spaceId: string;
  receipts: AttachableReceipts | null;
}

/** one row: its opinion, its receipt — the one the matcher asks about, else the one that fits — and what that was filed
 *  under; `set` is the row's own set, so every read sees what a Confirm wrote before it */
async function settleRow(set: Repo, { spaceId, receipts }: FillRun, tx: SpaceTx, suggestion: ReviewSuggestion, seen: string | undefined): Promise<{ writes: number; answer?: string }> {
  const { filed, wrote, answer } = await fillRow(set, tx, suggestion, seen);
  const attached = (await takeProposed(set.store, set, spaceId, tx, suggestion.proposalId)) || (await attachFitting(set, spaceId, tx, suggestion.receiptId, receipts));
  if (filed) await keepPicks(set.store, set, spaceId, tx, suggestion.filing);
  return { writes: Number(wrote) + Number(attached), answer };
}

const within = (reach: Reach, txId: string): boolean => reach === 'all' || reach.has(txId);

/** the rows one refresh of the screens waits for: a burst holds every screen back, and a space's first fill is long */
const SLICE = 40;
/** between two bursts: the screens re-run only once no write came for a quiet moment */
const letScreensCatchUp = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 3 * LIVE_QUERY_QUIET_MS));

/** while true the pass goes on to its next row: a service worker's event ends after a while, and every row written by
 *  then is kept, each in its own set */
export type FillBudget = () => boolean;

const ALWAYS: FillBudget = () => true;

interface WebLocks {
  request: (name: string, callback: () => Promise<unknown>) => Promise<unknown>;
}

/** #802: the page and the service worker never fill one space at once — a Web Lock where the platform has one; without
 *  it the check each row's set makes leaves a second pass nothing to write */
export async function underFillLock<T>(spaceId: string, fill: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: WebLocks } | undefined)?.locks;
  if (!locks) return fill();
  let result!: T;
  await locks.request(`munni-fill:${spaceId}`, async () => {
    result = await fill();
  });
  return result;
}

/** writes the space's prepared suggestions into the rows that wait; says how many writes it made. `views` are the rows
 *  the suggestions were prepared on (the pass's own read); `reach` names the rows that may be written now, the others
 *  keep their turn */
export async function autoFillSpace(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  views: SpaceViews = memoViews(store),
  reach: Reach = 'all',
  budget: FillBudget = ALWAYS,
): Promise<number> {
  if (!repo.canWrite(spaceId)) return 0;
  const rows = (await views(spaceId)).filter(awaitsOpinion);
  if (rows.length === 0) return 0;
  const suggestions = await storedSuggestions(store, spaceId);
  const seen = ((await store.metaGet(seenKey(spaceId)))?.value as Seen | undefined) ?? {};
  const next: Seen = {};
  const receipts = rows.some((tx) => suggestionFor(suggestions, tx)?.receiptId) ? await attachableReceiptsOf(store, spaceId) : null;
  const run: FillRun = { spaceId, receipts };
  let written = 0;
  const fillOne = async (tx: SpaceTx): Promise<void> => {
    const suggestion = within(reach, tx.id) ? suggestionFor(suggestions, tx) : undefined;
    // #802: the check and the fill stand in one set: a Confirm lands before it (and the row is left) or after it
    const done = suggestion && (await repo.atomic(async (set) => ((await stillAsRead(set.store, tx, !!suggestion.overGuess)) ? settleRow(set, run, tx, suggestion, seen[tx.id]) : null)));
    // out of reach, not suggested on the row as it stands, or changed meanwhile: the next pass speaks for it, and the
    // last answer is kept
    if (!done) {
      if (seen[tx.id]) next[tx.id] = seen[tx.id];
      return;
    }
    if (done.answer) next[tx.id] = done.answer;
    written += done.writes;
  };
  for (let at = 0; at < rows.length && budget(); at += SLICE) {
    if (at > 0) await letScreensCatchUp();
    await repo.batch(async () => {
      for (const tx of rows.slice(at, at + SLICE)) {
        if (!budget()) break;
        await fillOne(tx);
      }
    });
  }
  if (!sameSeen(seen, next)) await store.metaPut(seenKey(spaceId), next);
  return written;
}

export async function autoFillSpaces(
  store: StorageBackend,
  repo: Repo,
  spaceIds?: readonly string[],
  views: SpaceViews = memoViews(store),
  reach: Reach = 'all',
  budget: FillBudget = ALWAYS,
): Promise<number> {
  if (reach !== 'all' && reach.size === 0) return 0;
  const spaces = (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind && (!spaceIds || spaceIds.includes(s.id)));
  let written = 0;
  for (const space of spaces) {
    if (!budget()) break;
    written += await underFillLock(space.id, () => autoFillSpace(store, repo, space.id, views, reach, budget));
  }
  return written;
}
