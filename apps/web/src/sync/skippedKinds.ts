import type { StorageBackend } from '@/db/backend';
import { ENTITY_NAMES } from '@/db/types';
import { cursorKey, snapshotKey } from './drain';

// #752: a pull skips rows of a kind this build does not know, and its cursor moves past them — they are never asked for
// again. The device keeps which kinds it skipped where, and the first build that knows one takes those spaces from
// their start once

/** per space, the kinds of rows a pull skipped */
export const SKIPPED_KINDS_KEY = 'skippedKinds';

type Skipped = Record<string, string[]>;

const read = async (store: StorageBackend): Promise<Skipped> => ((await store.metaGet(SKIPPED_KINDS_KEY))?.value as Skipped | undefined) ?? {};

export async function noteSkippedKinds(store: StorageBackend, ops: readonly { spaceId: string; entity: string }[]): Promise<void> {
  const held = await read(store);
  const next: Skipped = { ...held };
  let grew = false;
  for (const op of ops) {
    const kinds = next[op.spaceId] ?? [];
    if (kinds.includes(op.entity)) continue;
    next[op.spaceId] = [...kinds, op.entity];
    grew = true;
  }
  if (grew) await store.metaPut(SKIPPED_KINDS_KEY, next);
}

/** the spaces whose pull starts over because this build knows a kind an older one skipped there */
export async function reopenSkippedSpaces(store: StorageBackend): Promise<string[]> {
  const held = await read(store);
  const known: ReadonlySet<string> = new Set(ENTITY_NAMES);
  const reopened: string[] = [];
  const left: Skipped = {};
  for (const [spaceId, kinds] of Object.entries(held)) {
    const unknown = kinds.filter((kind) => !known.has(kind));
    if (unknown.length > 0) left[spaceId] = unknown;
    if (unknown.length < kinds.length) reopened.push(spaceId);
  }
  if (reopened.length === 0) return reopened;
  // together: a cursor taken back while the record stays would start the space over on every round
  await store.transact(['meta'], async () => {
    for (const spaceId of reopened) {
      await store.metaDelete(cursorKey(spaceId));
      await store.metaDelete(snapshotKey(spaceId));
    }
    if (Object.keys(left).length > 0) await store.metaPut(SKIPPED_KINDS_KEY, left);
    else await store.metaDelete(SKIPPED_KINDS_KEY);
  });
  return reopened;
}

/** set once this device took its events' scopes from their start */
export const SCOPES_RETAKEN_KEY = 'scopesRetaken';

/** a build that kept no record of what it skipped left a scope's cursor past rows it never laid down: an event then
 *  misses a space it is in, or itself. Every device takes the scopes the server names from their start, once */
export async function retakeScopesOnce(store: StorageBackend, scopeIds: readonly string[]): Promise<number> {
  if ((await store.metaGet(SCOPES_RETAKEN_KEY))?.value === 1) return 0;
  // together: a mark set while a cursor stays would leave that scope as it is for good
  await store.transact(['meta'], async () => {
    for (const scopeId of scopeIds) {
      await store.metaDelete(cursorKey(scopeId));
      await store.metaDelete(snapshotKey(scopeId));
    }
    await store.metaPut(SCOPES_RETAKEN_KEY, 1);
  });
  return scopeIds.length;
}
