import type { StorageBackend } from '@/db/backend';
import { isScopeShaped } from '@/domain/eventIds';

/** the entities that live in an event's scope and nowhere else */
export const SCOPE_ENTITIES = ['eventInfo', 'eventSpace', 'eventTx', 'eventFile', 'eventSplit'] as const;

/** the event scopes this device holds rows of; an ordinary space whose id happens to carry the prefix has a space row */
export async function heldScopeIds(store: StorageBackend): Promise<string[]> {
  const ids = new Set<string>();
  for (const entity of SCOPE_ENTITIES) {
    for (const spaceId of await store.spaceIdsOf(entity)) if (isScopeShaped(spaceId)) ids.add(spaceId);
  }
  if (ids.size === 0) return [];
  const spaces = new Set((await store.allRows('space')).map((space) => space.id));
  return [...ids].filter((id) => !spaces.has(id));
}

/** a scope after every space: a link names a space the server must have seen first */
export function scopesLast(spaceIds: readonly string[], spaceRows: ReadonlySet<string>): string[] {
  const isScope = (id: string) => isScopeShaped(id) && !spaceRows.has(id);
  return [...spaceIds.filter((id) => !isScope(id)), ...spaceIds.filter(isScope)];
}
