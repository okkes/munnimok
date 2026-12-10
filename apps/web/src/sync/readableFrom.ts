import type { StorageBackend } from '@/db/backend';
import { cursorKey, snapshotKey } from './drain';

/** the first day of each feed the server lets this identity read, as it last said; a feed read whole has no entry */
export const READABLE_FROM_KEY = 'feedReadableFrom';

export interface ReadableHead {
  spaceId: string;
  /** absent or null: the whole feed (a server older than the date names none, and sends everything) */
  readableFrom?: string | null;
  /** rows before the date are still read another way: the server sends them, whatever their date */
  readsOlder?: boolean;
}

/** null: this device never heard a date (an app older than the dates, or a fresh store) */
export async function readReadableFrom(store: StorageBackend): Promise<Record<string, string> | null> {
  const value = (await store.metaGet(READABLE_FROM_KEY))?.value;
  return value && typeof value === 'object' ? (value as Record<string, string>) : null;
}

const earlier = (next: string | null, held: string | null): boolean => held !== null && (next === null || next < held);

const sameDates = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

// a reader obtains a feed from the earliest start date of their spaces: an earlier date (or a promotion) fetches the feed
// again from its start, as the rows before the old date were never sent; a later one drops what is held before it.
// The first dates a device hears do both, once: an older app did not follow a date that moved earlier meanwhile
export async function followReadableFrom(store: StorageBackend, heads: readonly ReadableHead[]): Promise<void> {
  const stored = await readReadableFrom(store);
  const held = stored ?? {};
  const next: Record<string, string> = {};
  for (const head of heads) if (head.readableFrom) next[head.spaceId] = head.readableFrom;
  if (stored && sameDates(held, next)) return;
  for (const { spaceId, readsOlder } of heads) {
    const was = held[spaceId] ?? null;
    const now = next[spaceId] ?? null;
    if (now !== was || stored === null) await followOne(store, spaceId, { was, now, first: stored === null, readsOlder: readsOlder === true });
  }
  await store.metaPut(READABLE_FROM_KEY, next);
}

interface DateMove {
  was: string | null;
  now: string | null;
  /** this device never heard a date before */
  first: boolean;
  readsOlder: boolean;
}

async function followOne(store: StorageBackend, spaceId: string, { was, now, first, readsOlder }: DateMove): Promise<void> {
  const movedEarlier = earlier(now, was);
  let moreToFetch = first ? now !== null : movedEarlier;
  if (now !== null && (first || !movedEarlier)) {
    const dropped = await dropBefore(store, spaceId, now);
    // the older rows this identity still reads another way went with the rest: the server sends those again
    if (dropped > 0 && readsOlder) moreToFetch = true;
  }
  if (moreToFetch) await fetchAgain(store, spaceId);
}

async function fetchAgain(store: StorageBackend, spaceId: string): Promise<void> {
  await store.transact(['meta'], async () => {
    await store.metaDelete(cursorKey(spaceId));
    await store.metaDelete(snapshotKey(spaceId));
  });
}

async function dropBefore(store: StorageBackend, spaceId: string, date: string): Promise<number> {
  const older = (await store.bySpace('transaction', spaceId)).filter((t) => !!t.date && t.date < date);
  if (older.length === 0) return 0;
  await store.transact(['transaction'], async () => {
    for (const row of older) await store.deleteRow('transaction', row.id);
  });
  return older.length;
}
