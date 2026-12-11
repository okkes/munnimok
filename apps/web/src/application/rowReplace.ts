import { v5 as uuidv5 } from 'uuid';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { accountFolds, asSpaceAccount, historyTransactions, isShownRow, readsThrough, spaceAccountLinks } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { AccountRow, StoredCarry, TransactionRow } from '@/db/types';
import { CARD_MATCH_DAYS, isIngCardRow, matchRows } from '@/domain/rowMatch';
import { cursorKey } from '@/sync/drain';
import { logActivityAs } from './activity';
import { appendNotification } from './notifications';
import { carry, carryRecordOf, personsKeys, storyIn, uncarry } from './rowCarry';

// a replacement is marked once, on the raw row in its feed, by someone who may write that feed; every space that shows
// the row then moves its own work onto the replacing row by itself, and keeps on it what it moved, to put back when the
// pair is taken apart. A space a person only reads is left to its writers

const DAY_MS = 86_400_000;

/** the rows a space reads, replaced ones included: its own, and those of the accounts it attaches */
async function rowsOfSpace(store: StorageBackend, spaceId: string): Promise<TransactionRow[]> {
  const rows = (await store.bySpace('transaction', spaceId)).filter((row) => row.deleted === 0);
  const links = await spaceAccountLinks(store, spaceId);
  const folds = await accountFolds(store, links);
  for (const link of links) {
    const feed = await store.bySpace('transaction', link.feedSpaceId);
    rows.push(...feed.filter((row) => row.deleted === 0 && readsThrough(row, link, folds)));
  }
  return rows;
}

interface Carried {
  fromId: string;
  toId: string;
  stored: StoredCarry;
}

/** the carries this space keeps: on the replacing row's overlay, or on its own row */
async function carriesIn(store: StorageBackend, spaceId: string): Promise<Carried[]> {
  const out: Carried[] = [];
  for (const meta of await store.bySpace('txMeta', spaceId)) {
    if (meta.deleted === 0 && meta.carriedFrom && meta.carryBefore) out.push({ fromId: meta.carriedFrom, toId: meta.txId, stored: meta.carryBefore });
  }
  for (const row of await store.bySpace('transaction', spaceId)) {
    if (row.deleted === 0 && row.carriedFrom && row.carryBefore) out.push({ fromId: row.carriedFrom, toId: row.id, stored: row.carryBefore });
  }
  return out;
}

async function namedByReceipts(store: StorageBackend, spaceId: string): Promise<string[]> {
  const links = (await store.bySpace('receiptLink', spaceId)).filter((link) => link.deleted === 0);
  return links.flatMap((link) => [link.txId, ...(link.alsoTxIds ?? []), link.proposedTxId]).filter((id): id is string => !!id);
}

/** every id something in the space points at: a pair, a refund, a receipt, an entry */
async function namedIn(store: StorageBackend, spaceId: string, viewed: readonly SpaceTx[]): Promise<Set<string>> {
  const named = new Set<string>();
  for (const row of viewed) {
    if (row.transferPeerId) named.add(row.transferPeerId);
    for (const link of row.reimbursements ?? []) named.add(link.txId);
  }
  for (const id of await namedByReceipts(store, spaceId)) named.add(id);
  for (const row of await store.bySpace('transaction', spaceId)) if (row.deleted === 0 && row.bankTxId) named.add(row.bankTxId);
  return named;
}

/** a pair stays apart once its mark is cleared: the space's work goes back to the row it came from */
async function release(store: StorageBackend, repo: Repo, spaceId: string, carries: readonly Carried[]): Promise<string[]> {
  const released: string[] = [];
  for (const { fromId, toId, stored } of carries) {
    const from = await store.get('transaction', fromId);
    // a row this device has not seen is never guessed at
    if (!from || from.replacedBy === toId) continue;
    await uncarry(store, repo, carryRecordOf(spaceId, fromId, toId, stored), { clearRecord: true });
    released.push(fromId);
  }
  return released;
}

// what a person set on the replacing row before the carry stays (keepHeld). The review flag too, once it says reviewed on
// a row they worked on; otherwise the replaced row's verdict travels with its work, the way a merge carries it (a
// prediction alone never makes the bank's row come out reviewed)
async function carryOne(store: StorageBackend, repo: Repo, spaceId: string, from: TransactionRow, to: TransactionRow, viewed: readonly SpaceTx[]): Promise<void> {
  const story = await storyIn(store, spaceId, from);
  const held = await storyIn(store, spaceId, to);
  const reviewedByThem = held?.needsReview === 0 && personsKeys(held, to.id).size > 0;
  const verdict = story && !reviewedByThem ? { needsReview: story.needsReview === 0 ? (0 as const) : (1 as const) } : {};
  await carry(store, repo, spaceId, { from, to }, viewed, { keepHeld: true, record: true, ...verdict });
}

interface SpaceSettled {
  carried: string[];
  released: string[];
}

async function settleSpace(store: StorageBackend, repo: Repo, spaceId: string): Promise<SpaceSettled> {
  const carries = await carriesIn(store, spaceId);
  const released = await release(store, repo, spaceId, carries);
  const done = new Set(carries.filter((one) => !released.includes(one.fromId)).map((one) => `${one.fromId}>${one.toId}`));
  const carried: string[] = [];
  let viewed: SpaceTx[] | null = null;
  let named: Set<string> | null = null;
  for (const from of await rowsOfSpace(store, spaceId)) {
    if (!from.replacedBy || done.has(`${from.id}>${from.replacedBy}`)) continue;
    const to = await store.get('transaction', from.replacedBy);
    // the replacing row not here yet, or replaced itself: a later pass carries it
    if (!to || !isShownRow(to)) continue;
    viewed ??= await historyTransactions(store, spaceId);
    named ??= await namedIn(store, spaceId, viewed);
    // nothing of this space's on the row: nothing to carry, and no mark to write
    if (!(await storyIn(store, spaceId, from)) && !named.has(from.id)) continue;
    await carryOne(store, repo, spaceId, from, to, viewed);
    carried.push(from.id);
    viewed = null;
    named = null;
  }
  return { carried, released };
}

export interface Settled {
  carried: number;
  released: number;
  /** per space: the rows whose work moved there, for the history and the members' notification */
  bySpace: Map<string, SpaceSettled>;
}

/** every space this identity may write carries its work onto rows that replace others, and takes back what a pair taken
 *  apart had moved. The writes are derived from the rows they replace, so two devices doing it at once write the same */
export async function settleReplacedRows(store: StorageBackend, repo: Repo): Promise<Settled> {
  const derived = repo.derived();
  const bySpace = new Map<string, SpaceSettled>();
  let carried = 0;
  let released = 0;
  const spaces = (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind);
  for (const space of spaces.filter((s) => repo.canWrite(s.id))) {
    const settled = await settleSpace(store, derived, space.id);
    if (settled.carried.length + settled.released.length === 0) continue;
    bySpace.set(space.id, settled);
    carried += settled.carried.length;
    released += settled.released.length;
    await recordSettled(store, derived, space.id, settled);
  }
  for (const space of spaces) await notifyReplaced(store, space.id);
  return { carried, released, bySpace };
}

const EVENT_NS = '7d1e4b6a-2c93-4f58-b0a7-9e3c5d8f1a26';

/** one history line per space and event, whichever of its writers' devices moved the work */
async function recordSettled(store: StorageBackend, repo: Repo, spaceId: string, { carried, released }: SpaceSettled): Promise<void> {
  const eventId = (what: string, ids: readonly string[]) => uuidv5(`${what}:${spaceId}:${[...ids].sort((a, b) => a.localeCompare(b)).join(',')}`, EVENT_NS);
  if (carried.length > 0) await logActivityAs(store, repo, spaceId, eventId('replaced', carried), 'rowsReplaced', String(carried.length));
  if (released.length > 0) await logActivityAs(store, repo, spaceId, eventId('restored', released), 'rowsRestored', String(released.length));
}

/** each member's device says once per space and pair of accounts that the older copies are hidden — a space the person
 *  only reads included */
async function notifyReplaced(store: StorageBackend, spaceId: string): Promise<void> {
  // one replacing account per replaced one is enough to name: a row of each is read, not all of them
  const pairs = new Map<string, string>();
  for (const row of await rowsOfSpace(store, spaceId)) {
    if (!row.replacedBy || pairs.has(row.accountId)) continue;
    const to = await store.get('transaction', row.replacedBy);
    if (to) pairs.set(row.accountId, to.accountId);
  }
  const nameOf = async (accountId: string) => (await asSpaceAccount(store, spaceId, await store.get('account', accountId)))?.name ?? '';
  for (const [fromAccountId, toAccountId] of pairs) {
    const names = { from: await nameOf(fromAccountId), to: await nameOf(toAccountId) };
    await appendNotification(store, 'rowsReplaced', { spaceId, ...names }, `${spaceId}:${fromAccountId}>${toAccountId}`);
  }
}

let running = false;
const PULLED_KEY = 'replacedRowsPulled';

/** a mark is set or cleared on a feed's row: only a feed's pull can bring one this device did not write itself */
async function feedsPulled(store: StorageBackend): Promise<string> {
  const feeds = new Set<string>();
  for (const space of (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind)) {
    for (const link of await spaceAccountLinks(store, space.id)) feeds.add(link.feedSpaceId);
  }
  const parts: string[] = [];
  for (const feed of [...feeds].sort((a, b) => a.localeCompare(b))) parts.push(`${feed}:${Number((await store.metaGet(cursorKey(feed)))?.value ?? 0)}`);
  return parts.join('|');
}

/** after a sync cycle: what another device marked or took apart reaches this one's spaces */
export async function settleReplacedRowsAfterSync(store: StorageBackend, repo: Repo): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const pulled = await feedsPulled(store);
    if ((await store.metaGet(PULLED_KEY))?.value === pulled) return 0;
    const { carried, released } = await settleReplacedRows(store, repo);
    await store.metaPut(PULLED_KEY, pulled);
    return carried + released;
  } finally {
    running = false;
  }
}

export interface CutOver {
  /** the account whose rows another source now tells */
  fromAccountId: string;
  /** the account that tells them from now on */
  toAccountId: string;
  /** yyyy-mm-dd: the old account's rows from this day on are replaced; older ones stay as history */
  from: string;
}

export interface CutOverResult {
  /** [replaced row, replacing row] */
  replaced: [string, string][];
  /** rows on or after the day the new source has no match for: they stay visible */
  unmatched: TransactionRow[];
  /** matched rows in a feed this identity may not write: left to its writers */
  refused: TransactionRow[];
}

const daysBefore = (date: string, days: number): string => new Date(Date.parse(date) - days * DAY_MS).toISOString().slice(0, 10);

/** the old account's rows from the cut-over day on are replaced by the new account's record of the same payment,
 *  matched by the one rule; the new source's rows a little before the day may still be the twin of one after it */
export async function replaceFrom(store: StorageBackend, repo: Repo, cut: CutOver): Promise<CutOverResult> {
  const live = (await store.allRows('transaction')).filter(isShownRow);
  const old = live.filter((row) => row.accountId === cut.fromAccountId && row.date >= cut.from);
  const earliest = daysBefore(cut.from, CARD_MATCH_DAYS);
  const fresh = live.filter((row) => row.accountId === cut.toAccountId && row.date >= earliest);
  const accounts = new Map<string, AccountRow | undefined>();
  for (const id of [cut.fromAccountId, cut.toAccountId]) accounts.set(id, await store.get('account', id));
  const { pairs, leftOnly } = matchRows(old, fresh, { wide: (row) => isIngCardRow(row, accounts.get(row.accountId)) });
  return replacePairs(store, repo, pairs, leftOnly);
}

/** each pair's first row is replaced by its second, and every space carries its work over */
export async function replacePairs(
  store: StorageBackend,
  repo: Repo,
  pairs: readonly { left: TransactionRow; right: TransactionRow }[],
  unmatched: TransactionRow[] = [],
): Promise<CutOverResult> {
  const result: CutOverResult = { replaced: [], unmatched, refused: [] };
  for (const { left, right } of pairs) {
    if (!repo.canWrite(left.spaceId)) {
      result.refused.push(left);
      continue;
    }
    await repo.upsert('transaction', left.spaceId, left.id, { replacedBy: right.id });
    result.replaced.push([left.id, right.id]);
  }
  if (result.replaced.length > 0) await settleReplacedRows(store, repo);
  return result;
}

/** one pair apart: the replaced row shows again, and each space's work goes back to it */
export async function takeApart(store: StorageBackend, repo: Repo, replacedId: string): Promise<boolean> {
  const row = await store.get('transaction', replacedId);
  if (row?.deleted !== 0 || !row.replacedBy || !repo.canWrite(row.spaceId)) return false;
  await repo.upsert('transaction', row.spaceId, row.id, { replacedBy: null });
  await settleReplacedRows(store, repo);
  return true;
}

export interface OldDataRemoved {
  removed: number;
  /** replaced rows a space this identity cannot write still holds work on: they wait for its writers */
  kept: number;
}

/** "delete the old data": the replaced rows of an account go for good — after this identity's spaces carried their
 *  work, and never while another space still holds work on one */
export async function deleteReplacedRows(store: StorageBackend, repo: Repo, accountId: string): Promise<OldDataRemoved> {
  await settleReplacedRows(store, repo);
  const rows = (await store.allRows('transaction')).filter((row) => row.deleted === 0 && row.accountId === accountId && !!row.replacedBy && repo.canWrite(row.spaceId));
  const ids = new Set(rows.map((row) => row.id));
  const waiting = new Set(
    (await store.allRows('txMeta')).filter((meta) => meta.deleted === 0 && ids.has(meta.txId) && personsKeys(meta, meta.txId).size > 0).map((meta) => meta.txId),
  );
  let removed = 0;
  for (const row of rows.filter((one) => !waiting.has(one.id))) {
    await repo.remove('transaction', row.spaceId, row.id);
    removed += 1;
  }
  return { removed, kept: waiting.size };
}
