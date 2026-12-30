import type { StorageBackend } from '@/db/backend';
import { isScopeShaped } from '@/domain/eventIds';
import { broughtOf, openKey, pulledOnce, scopeSettled } from './marks';
import { undoKey } from './purge';
import { evictedKey } from './push';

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

/** the accounts of other feeds a space shows: its payments from them are rows of those feeds */
export async function feedsShown(store: StorageBackend, spaceId: string): Promise<string[]> {
  const links = (await store.bySpace('accountLink', spaceId)).filter((link) => link.deleted === 0 && !!link.feedSpaceId && link.feedSpaceId !== spaceId);
  return [...new Set(links.map((link) => link.feedSpaceId))];
}

/** #883: the spaces of this device a scope links, each with the feeds it shows: what a claim in the scope can be made from */
export async function scopeReach(store: StorageBackend, scopeId: string): Promise<string[]> {
  const ids = new Set<string>();
  for (const link of await store.bySpace('eventSpace', scopeId)) {
    if (link.deleted !== 0 || link.linkedSpaceId === scopeId) continue;
    if ((await store.get('space', link.linkedSpaceId))?.deleted !== 0) continue;
    ids.add(link.linkedSpaceId);
    for (const feed of await feedsShown(store, link.linkedSpaceId)) ids.add(feed);
  }
  return [...ids];
}

/** #883: whether what the server holds of a space is on this device to its end, as far as the device has asked: a first
 *  pull cut short, or one that never began, leaves payments out that a claim was made from. A space no server ever
 *  listed (made here, or on a copy that never syncs) has nothing on the way */
export async function wholeHere(store: StorageBackend, spaceId: string, listed: ReadonlySet<string>): Promise<boolean> {
  if (!listed.has(spaceId)) return true;
  if (await store.metaGet(openKey(spaceId))) return false;
  if (await store.metaGet(undoKey(spaceId))) return false;
  return pulledOnce(store, spaceId);
}

/** #883: the scopes rows were laid into since their spaces were last read whole, each with the `brought` it had when asked */
export async function unsettledScopes(store: StorageBackend): Promise<{ scopeId: string; brought: string }[]> {
  const open: { scopeId: string; brought: string }[] = [];
  for (const scopeId of await heldScopeIds(store)) {
    // read before the answer that settles it is asked for: rows laid down after this leave the scope open
    const brought = await broughtOf(store, scopeId);
    if (!(await scopeSettled(store, scopeId))) open.push({ scopeId, brought });
  }
  return open;
}

/** #883: a scope's changes wait while a space it links still has changes to send: a claim never reaches the server ahead
 *  of the word it was made from. Asked AFTER the scope's queue was read: a word written since is still in its queue */
export async function wordsWait(store: StorageBackend, scopeId: string): Promise<boolean> {
  const linked = new Set((await store.bySpace('eventSpace', scopeId)).map((link) => link.linkedSpaceId).filter((id) => id !== scopeId));
  for (const spaceId of linked) {
    // what is left for a space that put this identity out is never sent: it holds nothing up
    if (await store.metaGet(evictedKey(spaceId))) continue;
    if ((await store.outboxBySpace(spaceId)).length > 0) return true;
  }
  return false;
}
