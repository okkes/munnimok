import type { StorageBackend } from '@/db/backend';
import { readRefusedChanges } from '@/sync/refused';
import { readSpaceRoles } from '@/sync/spaceAccess';

/** what became of changes the person sent: on the server, refused and listed as such, undone because the space only lets
 *  this person read, or still on their way */
export type SendOutcome = 'sent' | 'refused' | 'undone' | 'waiting';

export async function sentOutcome(store: StorageBackend, spaceId: string, finished: boolean): Promise<SendOutcome> {
  if ((await readSpaceRoles(store))[spaceId] === 'reader') return 'undone';
  if ((await readRefusedChanges(store)).some((change) => change.spaceId === spaceId)) return 'refused';
  return finished && (await store.outboxBySpace(spaceId)).length === 0 ? 'sent' : 'waiting';
}
