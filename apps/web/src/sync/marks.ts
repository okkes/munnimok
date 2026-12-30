import type { StorageBackend } from '@/db/backend';

// the marks a pull leaves on the device; apart from the pull itself so what reads them does not pull the drain in

/** where a space's pull resumes: the seq of the last op applied, per space */
export const cursorKey = (spaceId: string) => `syncCursor_${spaceId}`;
/** a snapshot cut short: the head its first page named and the page it asks for next */
export const snapshotKey = (spaceId: string) => `syncSnapshot_${spaceId}`;
/** a pull from the space's start is under way or was cut short: what is here of it is a part */
export const openKey = (spaceId: string) => `syncOpen_${spaceId}`;
/** names the last time rows from the server were laid into an event's scope: another value each time */
export const broughtKey = (scopeId: string) => `syncBrought_${scopeId}`;
/** the `brought` after which the spaces the scope links were read whole */
export const settledKey = (scopeId: string) => `syncSettled_${scopeId}`;
/** what `settled` holds for rows laid down before a build kept `brought` */
export const BROUGHT_BEFORE = '';

/** a value of its own each time, never a count: two tabs and the worker write it without a lock between them */
export const markBrought = (store: Pick<StorageBackend, 'metaPut'>, scopeId: string): Promise<void> => store.metaPut(broughtKey(scopeId), crypto.randomUUID());

/** the scope's `brought` as the spaces are about to be read against it; BROUGHT_BEFORE where none was ever kept */
export async function broughtOf(store: Pick<StorageBackend, 'metaGet'>, scopeId: string): Promise<string> {
  return ((await store.metaGet(broughtKey(scopeId)))?.value as string | undefined) ?? BROUGHT_BEFORE;
}

/** whether a pull of this space ever finished here */
export async function pulledOnce(store: Pick<StorageBackend, 'metaGet'>, spaceId: string): Promise<boolean> {
  return (await store.metaGet(cursorKey(spaceId))) !== undefined;
}

/**
 * #883: whether every claim this device holds in the scope came with the word it was made from. Rows from a server were
 * laid into the scope, and since then the spaces it links were read to their end: a device sends a space's word before
 * the claim made from it, so a space read after the claim arrived holds that word. A scope nothing was ever laid into
 * from a server (made here, or on a copy that never syncs) has nothing ahead of anything.
 */
export async function scopeSettled(store: Pick<StorageBackend, 'metaGet'>, scopeId: string): Promise<boolean> {
  const brought = (await store.metaGet(broughtKey(scopeId)))?.value as string | undefined;
  const settled = (await store.metaGet(settledKey(scopeId)))?.value as string | undefined;
  if (brought !== undefined) return settled === brought;
  const pulled = Number((await store.metaGet(cursorKey(scopeId)))?.value ?? 0) > 0 || !!(await store.metaGet(snapshotKey(scopeId)));
  return !pulled || settled === BROUGHT_BEFORE;
}

/** the spaces were read whole after `brought`; rows laid into the scope meanwhile leave it open */
export async function settleScope(store: Pick<StorageBackend, 'metaGet' | 'metaPut'>, scopeId: string, brought: string): Promise<boolean> {
  if ((await broughtOf(store, scopeId)) !== brought) return false;
  await store.metaPut(settledKey(scopeId), brought);
  return true;
}
