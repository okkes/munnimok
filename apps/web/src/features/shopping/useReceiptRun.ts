import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useData } from '@/app/data';
import { myOwnReceipts } from '@/application/receiptCategorise';
import type { PassOptions } from '@/application/receiptCategorise';
import { goOnWithRun, planRun, readRun, startRun, stopRun } from '@/application/receiptRun';
import type { ReceiptRun, RunPlan } from '@/application/receiptRun';
import { useQuery } from '@/db/useQuery';
import { readerOffers } from '@/domain/receiptLineCats';
import { useCategories } from '@/features/categories/useCategories';
import { getApiCapabilities } from '@/lib/api';
import { askLines, receiptAiChoice } from './receiptAi';

/** the run this device works on; null: none */
export function useReceiptRun(): ReceiptRun | null | undefined {
  const { store } = useData();
  return useQuery(store, () => readRun(store), []);
}

/** null: this environment has no reader now */
function useRunOptions(): () => Promise<PassOptions | null> {
  const cats = useCategories();
  const latest = useRef(cats);
  latest.current = cats;
  return useCallback(async () => {
    const { receiptAi, receiptAiCatalog } = await getApiCapabilities();
    if (!receiptAi || !receiptAiCatalog) return null;
    return { version: receiptAiCatalog, auto: false, ai: () => true, offered: readerOffers(latest.current) };
  }, []);
}

export interface ReceiptRunOps {
  /** every receipt of the person's own with lines to ask; null: there is no reader to ask */
  plan: () => Promise<RunPlan | null>;
  start: (plan: RunPlan) => Promise<boolean>;
  stop: () => Promise<void>;
}

export function useReceiptRunOps(): ReceiptRunOps {
  const { store, repo, spaceId } = useData();
  const options = useRunOptions();
  return useMemo(
    () => ({
      plan: async () => {
        const found = await options();
        return found && planRun(repo, await myOwnReceipts(store), found);
      },
      start: (plan) => startRun(store, plan, spaceId),
      stop: () => stopRun(store, repo),
    }),
    [store, repo, spaceId, options],
  );
}

/** Mounted with the app's frame, so a run goes on over every screen. A sync round that ended cleanly is its clock: the
 *  server was just reached, this device holds what others answered, and what is left of the run is on the server */
export function useReceiptRunner(): void {
  const { store, repo, engine } = useData();
  const options = useRunOptions();
  const running = useReceiptRun()?.id;
  useEffect(() => {
    if (!engine || !running) return;
    let live = true;
    const goOn = async () => {
      // "no" ends what was agreed; without any answer nothing is sent either
      if (receiptAiChoice() === 'no') return stopRun(store, repo);
      const found = receiptAiChoice() === 'yes' ? await options() : null;
      if (found && live) await goOnWithRun({ store, repo, ask: askLines, options: found, live: () => live && receiptAiChoice() === 'yes' });
    };
    // a closed database or a failed write: the run stands as it was kept, and the next clean round goes on with it
    const kick = () => void goOn().catch(() => undefined);
    if (engine.lastRoundOk()) kick();
    const off = engine.onStatus((status) => {
      if (status === 'idle' && engine.lastRoundOk()) kick();
    });
    return () => {
      live = false;
      off();
    };
  }, [engine, store, repo, running, options]);
}
