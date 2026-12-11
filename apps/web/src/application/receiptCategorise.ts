import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { ReceiptRow } from '@/db/types';
import { answersFor, answersWith, itemKey, uncategorisedNames } from '@/domain/receiptCats';
import { decodeHlc } from '@/sync/hlc';
import { myReceiptFeeds } from './storeFeed';

// #648: the lines of a receipt a shop handed over carry no category. Their owner has a reader suggest one per line
// NAME and keeps the answers on the receipt (`itemCats`, apart from `items`, which the shop's next fetch rewrites).
// A name that found a category is never sent again, and "none fits" stands as long as the category list it was said
// for: every receipt of that shop takes what is already known, and only the rest goes out — one shop per call, since
// the kind of shop decides between categories

/** names per call: what the API takes in one request */
export const MAX_NAMES = 200;

export type CategoriseState = 'ok' | 'none' | 'limited' | 'capped' | 'unavailable';

export interface CategoriseOutcome {
  state: CategoriseState;
  /** receipts whose lines learned something */
  receipts: number;
  /** another call would find more to ask (another shop, or more names than one call takes) */
  more: boolean;
  /** limited and capped: when the reader is back (ISO) */
  until?: string | null;
}

export interface CategoriseAnswer {
  state: 'ok' | 'limited' | 'capped' | 'unavailable';
  categories: (string | null)[] | null;
  /** the places of the names the reader gave no answer for (a skipped line, an id the app did not offer): not a
   *  "none fits", so asked again; absent from an older API */
  unanswered?: number[] | null;
  until: string | null;
}

/** the reader as this module needs it: a category id (or null) per name, in the order asked */
export type AskCategories = (merchant: string, names: string[]) => Promise<CategoriseAnswer>;

function learnFrom(known: Map<string, string>, receipt: ReceiptRow, list: ReaderList): void {
  for (const [key, catId] of answersFor(receipt, list.key)) {
    if (catId === '' ? !known.has(key) : list.has(catId)) known.set(key, catId);
  }
}

/** what the owner's receipts of one shop already learned for this list, by line name; '' = none fits. A category one
 *  receipt found outweighs another's "none fits"; one this space does not have is no answer here */
async function learned(store: StorageBackend, list: ReaderList): Promise<Map<string, Map<string, string>>> {
  const byShop = new Map<string, Map<string, string>>();
  for (const feedId of await myReceiptFeeds(store)) {
    for (const receipt of await store.bySpace('receipt', feedId)) {
      if (receipt.deleted !== 0 || !receipt.itemCats) continue;
      const known = byShop.get(receipt.source) ?? new Map<string, string>();
      learnFrom(known, receipt, list);
      byShop.set(receipt.source, known);
    }
  }
  return byShop;
}

// device-local, never on the receipt: a name the reader gave no answer for is no "none fits" to keep
const UNANSWERED_META = 'receiptCats.unanswered';
/** a reader that keeps skipping a name costs one read a day for it at most, however often the app starts */
const UNANSWERED_WAIT_MS = 24 * 60 * 60 * 1000;

interface UnansweredMeta {
  list: string;
  /** shop and line name → when the reader last left it unanswered */
  at: Record<string, number>;
}

const shopName = (source: string, key: string): string => `${source}\n${key}`;

/** the names the reader left unanswered for this list within the wait */
async function lately(store: StorageBackend, listKey: string): Promise<[string, number][]> {
  const kept = (await store.metaGet(UNANSWERED_META))?.value as UnansweredMeta | undefined;
  if (kept?.list !== listKey) return [];
  const now = Date.now();
  return Object.entries(kept.at).filter(([, at]) => now - at < UNANSWERED_WAIT_MS);
}

async function noteUnanswered(store: StorageBackend, listKey: string, names: readonly string[]): Promise<void> {
  if (names.length === 0) return;
  const now = Date.now();
  await store.metaPut(UNANSWERED_META, { list: listKey, at: { ...Object.fromEntries(await lately(store, listKey)), ...Object.fromEntries(names.map((name) => [name, now])) } });
}

interface Pending {
  receipt: ReceiptRow;
  names: string[];
  keys: string[];
}

/** the fetched receipts this identity may write that still have line names to ask about for this list */
const pendingOf = (repo: Repo, receipts: readonly ReceiptRow[], listKey: string, waiting: ReadonlySet<string>): Pending[] =>
  receipts
    .filter((receipt) => receipt.deleted === 0 && receipt.source !== 'photo' && repo.canWrite(receipt.spaceId))
    .map((receipt) => ({ receipt, names: uncategorisedNames(receipt, listKey).filter((name) => !waiting.has(shopName(receipt.source, itemKey(name)))) }))
    .map((entry) => ({ ...entry, keys: [...new Set(entry.names.map(itemKey))] }))
    .filter((entry) => entry.keys.length > 0);

/** what the reader said for each asked name — a category or '' (none fits) — and the names it gave no answer for */
function saidFor(asked: readonly string[], reply: CategoriseAnswer): { answered: [string, string][]; unanswered: string[] } {
  const skipped = new Set(reply.unanswered ?? []);
  return {
    answered: asked.flatMap((key, index): [string, string][] => (skipped.has(index) ? [] : [[key, reply.categories?.[index] ?? '']])),
    unanswered: asked.filter((_, index) => skipped.has(index)),
  };
}

/** each receipt takes what is known about its own lines; answers how many learned something */
async function keepKnown(repo: Repo, batch: readonly Pending[], known: ReadonlyMap<string, string>, listKey: string): Promise<number> {
  let written = 0;
  for (const { receipt, keys } of batch) {
    const found = Object.fromEntries(keys.filter((key) => known.has(key)).map((key) => [key, known.get(key) ?? '']));
    if (Object.keys(found).length === 0) continue;
    await repo.upsert('receipt', receipt.spaceId, receipt.id, answersWith(receipt, found, listKey));
    written += 1;
  }
  return written;
}

/** each line name under its key, as it was first spelled, in the order the receipts list them */
function spellings(batch: readonly Pending[]): Map<string, string> {
  const spelled = new Map<string, string>();
  for (const name of batch.flatMap((entry) => entry.names)) {
    if (!spelled.has(itemKey(name))) spelled.set(itemKey(name), name);
  }
  return spelled;
}

const refused = (reply: CategoriseAnswer): CategoriseOutcome => ({ state: reply.state === 'ok' ? 'unavailable' : reply.state, receipts: 0, more: true, until: reply.until });

/** the category list `ask` offers, as the space asking has it */
export interface ReaderList {
  /** `readerListKey` of the list */
  key: string;
  /** whether the space has a category: another space's own one is no answer here */
  has: (catId: string) => boolean;
}

/** one call at most: the first shop that has names to ask about; receipts whose names are all known are filled without
 *  one. With `waitUnanswered` (the passes nobody tapped for) a name the reader lately gave no answer for is left out */
export async function categoriseReceipts(
  store: StorageBackend,
  repo: Repo,
  receipts: readonly ReceiptRow[],
  ask: AskCategories,
  list: ReaderList,
  waitUnanswered = false,
): Promise<CategoriseOutcome> {
  const listKey = list.key;
  const waiting = new Set(waitUnanswered ? (await lately(store, listKey)).map(([name]) => name) : []);
  const pending = pendingOf(repo, receipts, listKey, waiting);
  if (pending.length === 0) return { state: 'none', receipts: 0, more: false };

  const source = pending[0].receipt.source;
  const batch = pending.filter((entry) => entry.receipt.source === source);
  const known = (await learned(store, list)).get(source) ?? new Map<string, string>();
  const spelled = spellings(batch);
  const unknown = [...spelled.keys()].filter((key) => !known.has(key));
  const asked = unknown.slice(0, MAX_NAMES);

  if (asked.length > 0) {
    const reply = await ask(batch[0].receipt.merchant ?? source, asked.map((key) => spelled.get(key) ?? key));
    if (reply.state !== 'ok' || reply.categories?.length !== asked.length) return refused(reply);
    const said = saidFor(asked, reply);
    for (const [key, catId] of said.answered) known.set(key, catId);
    await noteUnanswered(store, listKey, said.unanswered.map((key) => shopName(source, key)));
  }
  return { state: 'ok', receipts: await keepKnown(repo, batch, known, listKey), more: unknown.length > asked.length || pending.length > batch.length };
}

/** the receipts a shop handed over on or after a day (yyyy-mm-dd): told by when the row was first written, since a
 *  purchase from before that day can still arrive after it */
export function handedOverSince(receipts: readonly ReceiptRow[], since: string): ReceiptRow[] {
  return receipts.filter((receipt) => {
    const first = Object.values(receipt.fieldVersions).reduce((min, stamp) => (min === '' || stamp < min ? stamp : min), '');
    return first !== '' && new Date(decodeHlc(first).wallMs).toISOString().slice(0, 10) >= since;
  });
}

/** every fetched receipt this identity owns */
export async function myFetchedReceipts(store: StorageBackend): Promise<ReceiptRow[]> {
  const rows: ReceiptRow[] = [];
  for (const feedId of await myReceiptFeeds(store)) rows.push(...(await store.bySpace('receipt', feedId)).filter((r) => r.deleted === 0 && r.source !== 'photo'));
  return rows;
}
