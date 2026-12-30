import type { StorageBackend } from '@/db/backend';
import { cursorKey, snapshotKey } from './drain';
import { broughtKey, openKey, settledKey } from './marks';

/** ops the server refused (400), kept so a later server fix can take them */
export const parkedKey = (spaceId: string) => `parkedOps_${spaceId}`;
/** changes that had not been sent when the server was set back on purpose, waiting for the person's word (sync/held.ts) */
export const heldKey = (spaceId: string) => `heldOps_${spaceId}`;
/** rows whose own writes were undone, waiting for the pull that lays the server's values back */
export const undoKey = (spaceId: string) => `undoPending_${spaceId}`;

// must list EVERY space-scoped entity: a shorter list left receipts, budgets, goals & co. behind as ghosts
export const SPACE_SCOPED = [
  'account', 'category', 'transaction', 'txMeta', 'accountLink',
  'recurring', 'recurringDismiss', 'budget', 'event', 'goal', 'goalContribution',
  'receipt', 'receiptLink', 'receiptFile', 'storeConn', 'storeConnLink',
  'holding', 'lot', 'insightDismiss', 'plan', 'planSubject', 'activity',
  'eventInfo', 'eventSpace', 'eventTx', 'eventFile', 'eventSplit', 'graph', 'linePreference',
] as const;

/** every local row, queued op and sync mark of one space — the eviction tombstone stays */
export async function purgeSpaceData(store: StorageBackend, spaceId: string): Promise<void> {
  await store.transact(['space', ...SPACE_SCOPED, 'outbox', 'meta'], async (tx) => {
    await tx.deleteRow('space', spaceId);
    for (const entity of SPACE_SCOPED) {
      await tx.deleteBySpace(entity, spaceId);
    }
    await tx.outboxDeleteBySpace(spaceId);
    await tx.metaDelete(cursorKey(spaceId));
    await tx.metaDelete(snapshotKey(spaceId));
    await tx.metaDelete(openKey(spaceId));
    await tx.metaDelete(broughtKey(spaceId));
    await tx.metaDelete(settledKey(spaceId));
    // parked ops die with the space (re-offered, they cost a 403 POST per boot)
    await tx.metaDelete(parkedKey(spaceId));
    await tx.metaDelete(heldKey(spaceId));
    await tx.metaDelete(undoKey(spaceId));
  });
}
