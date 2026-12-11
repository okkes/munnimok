import type { StorageBackend } from '@/db/backend';
import type { FeedAttention } from '@/domain/accountCoverage';

/** per feed the server last spoke of: its accounts no connection fetches any more, each with the last fetch ('' untold) */
export const FEED_ATTENTION_KEY = 'feedAttention';

export interface AttentionHead {
  spaceId: string;
  /** a feed's word; absent or null: a space that is no feed, or a server older than the word */
  attention?: readonly { accountId: string; since?: string | null }[] | null;
}

/** undefined: this device never heard the server's word */
export async function readFeedAttention(store: Pick<StorageBackend, 'metaGet'>): Promise<FeedAttention | undefined> {
  const value = (await store.metaGet(FEED_ATTENTION_KEY))?.value;
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as FeedAttention) : undefined;
}

const sameWord = (a: FeedAttention, b: FeedAttention): boolean => JSON.stringify(a) === JSON.stringify(b);

// kept so the word stands offline; written only when it changed, as every screen that reads it redraws on a write
export async function followFeedAttention(store: StorageBackend, heads: readonly AttentionHead[]): Promise<void> {
  const next: Record<string, Record<string, string>> = {};
  for (const head of heads) {
    if (!Array.isArray(head.attention)) continue;
    next[head.spaceId] = Object.fromEntries(head.attention.map((entry) => [entry.accountId, entry.since ?? '']));
  }
  const held = await readFeedAttention(store);
  if (held && sameWord(held, next)) return;
  await store.metaPut(FEED_ATTENTION_KEY, next);
}
