import type { OutboxRow } from '@/db/types';

// shared by the engine and the service worker, which bundles none of the engine's app-side imports

/** #306: durable per-identity eviction tombstone */
export const evictedKey = (spaceId: string) => `evictedSpace_${spaceId}`;

/** ops per push request — the server caps at 1000, proxies cap body size */
const PUSH_CHUNK = 300;
/** …and characters of what they carry (#630): a receipt's photo is one op, and a request that never finishes is retried whole */
export const PUSH_CHARS = 2_000_000;

/** an op larger than a push goes alone */
export function pushChunks(ops: readonly OutboxRow[]): OutboxRow[][] {
  const chunks: OutboxRow[][] = [];
  let chunk: OutboxRow[] = [];
  let chars = 0;
  for (const op of ops) {
    const size = JSON.stringify(op.fields).length;
    if (chunk.length === PUSH_CHUNK || (chunk.length > 0 && chars + size > PUSH_CHARS)) {
      chunks.push(chunk);
      chunk = [];
      chars = 0;
    }
    chunk.push(op);
    chars += size;
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks;
}
