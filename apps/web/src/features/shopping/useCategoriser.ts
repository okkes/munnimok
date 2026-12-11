import { useCallback, useEffect, useRef } from 'react';
import { useData } from '@/app/data';
import { connectorsAvailable } from '@/application/connections';
import { categoriseReceipts, handedOverOnOrAfter, myOwnReceipts, passReceipts } from '@/application/receiptCategorise';
import type { CategoriseOutcome } from '@/application/receiptCategorise';
import type { ReceiptRow } from '@/db/types';
import { useQuery } from '@/db/useQuery';
import { readerOffers } from '@/domain/receiptLineCats';
import { useCategories } from '@/features/categories/useCategories';
import { getApiCapabilities } from '@/lib/api';
import { askLines, receiptAiChoice, receiptAutoCategoriseFrom } from './receiptAi';

/** the version of the reader's list where the environment has a reader; undefined until it is known, or without one */
export function useReaderVersion(): string | undefined {
  const { store } = useData();
  return useQuery(store, async () => (await getApiCapabilities()).receiptAiCatalog ?? null, []) ?? undefined;
}

/** asks the reader, at the person's word, about the lines of these receipts that are due — scans and fetched alike */
export function useCategoriser(): (receipts: readonly ReceiptRow[]) => Promise<CategoriseOutcome> {
  const { store, repo } = useData();
  const cats = useCategories();
  return useCallback(
    async (receipts) => {
      const version = (await getApiCapabilities()).receiptAiCatalog;
      if (!version) return { state: 'unavailable', receipts: 0, more: false };
      return categoriseReceipts(store, repo, receipts, askLines, { version, auto: false, ai: () => true, offered: readerOffers(cats) });
    },
    [store, repo, cats],
  );
}

/** one tap on "categorise what I have": the person's own receipts, a pass's worth of them, oldest first */
export function useCategoriseAll(): () => Promise<CategoriseOutcome> {
  const { store } = useData();
  const categorise = useCategoriser();
  return useCallback(async () => categorise(await myOwnReceipts(store)), [store, categorise]);
}

const AUTO_CATEGORISE_MS = 10 * 60 * 1000;

// after a sync that ended cleanly, at most once per interval: what munni already knows of a fetched receipt's products
// for every receipt; the reader itself only with the person's yes — for the receipts a shop handed over since the
// standing order, and for the failed lines of a photo that was read
export function useReceiptAutoCategorise(): void {
  const { store, repo, engine } = useData();
  const cats = useCategories();
  const last = useRef(0);
  useEffect(() => {
    if (!engine || !connectorsAvailable()) return;
    const pass = async () => {
      const { receiptAi, receiptAiCatalog } = await getApiCapabilities();
      if (!receiptAi || !receiptAiCatalog) return;
      const consent = receiptAiChoice() === 'yes';
      const since = receiptAutoCategoriseFrom();
      const ai = (receipt: ReceiptRow): boolean => (receipt.source === 'photo' ? consent : !!since && handedOverOnOrAfter(receipt, since));
      await categoriseReceipts(store, repo, await passReceipts(store, repo), askLines, { version: receiptAiCatalog, auto: true, ai, offered: readerOffers(cats) });
    };
    return engine.onStatus((status) => {
      if (status !== 'idle' || Date.now() - last.current < AUTO_CATEGORISE_MS) return;
      last.current = Date.now();
      // a closed database or a lost connection: the next clean sync asks again
      void pass().catch(() => undefined);
    });
  }, [engine, store, repo, cats]);
}
