import { useEffect } from 'react';
import { useData } from '@/app/data';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { ReceiptRow } from '@/db/types';
import { fileByReceipt } from '@/application/receiptFiling';
import { linkedTxIds } from '@/application/receiptLinks';
import { dropPhotoReads, resumePhotoReads } from '@/application/photoReads';
import type { PendingPhotoRead } from '@/application/photoReads';
import { receiptReadingOps } from '@/application/receipts';
import { buildCatalog, visibleCategoryRows } from '@/domain/catalog';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { receiptLinkId } from '@/domain/feedIds';
import { getApiCapabilities } from '@/lib/api';
import { cachedCatalog } from '@/sync/catalogSync';
import { keepRead } from './keepRead';
import { askPhotoAgain, photoReadTaken, receiptAiChoice } from './receiptAi';
import type { ReceiptReadOutcome } from './receiptAi';

/** the categories of a space that need not be the one on screen */
async function knownIn(store: StorageBackend, spaceId: string): Promise<(catId: string) => boolean> {
  const live = <T extends { deleted: 0 | 1 }>(rows: T[]) => rows.filter((row) => row.deleted === 0);
  const visible = visibleCategoryRows(live(await store.allRows('space')), live(await store.allRows('category')), spaceId);
  const cats = buildCatalog(visible.rows, visible.sharedScope, visible.hiddenMains, await cachedCatalog(store));
  return (catId) => catId !== UNCATEGORIZED_ID && cats.byId(catId).id === catId;
}

/** the reading lands as if the person had waited for it on the receipt, in the space they asked it in. Whether it is a
 *  second copy of a receipt kept before is a question for a person, so nothing is merged here */
export async function landPhotoRead(store: StorageBackend, repo: Repo, read: PendingPhotoRead, receipt: ReceiptRow, outcome: ReceiptReadOutcome): Promise<void> {
  const link = await store.get('receiptLink', receiptLinkId(read.spaceId, receipt.id));
  const known = await knownIn(store, read.spaceId);
  await keepRead(
    receiptReadingOps(store, repo, read.spaceId),
    (txId) => fileByReceipt(store, repo, read.spaceId, txId, known),
    { data: receipt, txIds: link?.deleted === 0 && repo.canWrite(read.spaceId) ? linkedTxIds(link) : [] },
    outcome,
  );
}

/** Mounted with the app's frame: a photo whose answer never came is asked for again, over a restart too, each time a sync
 *  round ended cleanly and so just reached the server */
export function usePhotoReadsAgain(): void {
  const { store, repo, engine } = useData();
  useEffect(() => {
    if (!engine) return;
    let passing = false;
    const pass = async () => {
      if (receiptAiChoice() === 'no') return dropPhotoReads(store);
      if (receiptAiChoice() !== 'yes' || !(await getApiCapabilities()).receiptAi) return;
      await resumePhotoReads({ store, repo, ask: askPhotoAgain, land: (read, receipt, outcome) => landPhotoRead(store, repo, read, receipt, outcome), taken: photoReadTaken });
    };
    const kick = () => {
      if (passing) return;
      passing = true;
      // a closed database or a failed write: the read stands as it was kept, and the next clean round goes on with it
      void pass()
        .catch(() => undefined)
        .finally(() => {
          passing = false;
        });
    };
    if (engine.lastRoundOk()) kick();
    return engine.onStatus((status) => {
      if (status === 'idle' && engine.lastRoundOk()) kick();
    });
  }, [engine, store, repo]);
}
