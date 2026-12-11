import type { StorageBackend } from '@/db/backend';
import { cursorKey, snapshotKey } from './drain';

/** ops the server refused (400), kept so a later server fix can take them */
export const parkedKey = (spaceId: string) => `parkedOps_${spaceId}`;
/** rows whose own writes were undone, waiting for the pull that lays the server's values back */
export const undoKey = (spaceId: string) => `undoPending_${spaceId}`;

// must list EVERY space-scoped entity: a shorter list left receipts, budgets, goals & co. behind as ghosts
export const SPACE_SCOPED = [
  'account', 'category', 'transaction', 'txMeta', 'accountLink',
  'recurring', 'recurringDismiss', 'budget', 'event', 'goal', 'goalContribution',
  'receipt', 'receiptLink', 'receiptFile', 'storeConn', 'storeConnLink',
  'holding', 'lot', 'insightDismiss', 'plan', 'planSubject', 'activity',
  'eventInfo', 'eventSpace', 'eventTx', 'eventFile', 'eventSplit',
] as const;

/** every local row, queued op and sync mark of one space — the eviction tombstone stays */
export async function purgeSpaceData(store: StorageBackend, spaceId: string): Promise<void> {
  await store.transact(['space', ...SPACE_SCOPED, 'outbox', 'meta'], async () => {
    await store.deleteRow('space', spaceId);
    for (const entity of SPACE_SCOPED) {
      await store.deleteBySpace(entity, spaceId);
    }
    await store.outboxDeleteBySpace(spaceId);
    await store.metaDelete(cursorKey(spaceId));
    await store.metaDelete(snapshotKey(spaceId));
    // parked ops die with the space (re-offered, they cost a 403 POST per boot)
    await store.metaDelete(parkedKey(spaceId));
    await store.metaDelete(undoKey(spaceId));
  });
}
