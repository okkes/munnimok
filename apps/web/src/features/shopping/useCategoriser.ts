import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useData } from '@/app/data';
import { connectorsAvailable } from '@/application/connections';
import { categoriseReceipts, handedOverSince, myFetchedReceipts } from '@/application/receiptCategorise';
import type { CategoriseOutcome } from '@/application/receiptCategorise';
import type { ReceiptRow } from '@/db/types';
import { hasCategory } from '@/domain/catalog';
import { readerCategories, readerListKey } from '@/domain/receiptCats';
import { useCategories } from '@/features/categories/useCategories';
import { useReadCategories } from './ReceiptAiRead';
import { categoriseLines, receiptAutoCategoriseFrom } from './receiptAi';

/** the key of the list this space's reader is asked with: a "none fits" said for another list is asked again */
export function useReadListKey(): string {
  const cats = useCategories();
  return useMemo(() => readerListKey(readerCategories(cats)), [cats]);
}

/** #648: has the reader suggest a category for the lines of fetched receipts, with this space's categories to choose from;
 *  `waitUnanswered` for the passes nobody tapped for a receipt by itself */
export function useCategoriser(): (receipts: readonly ReceiptRow[], waitUnanswered?: boolean) => Promise<CategoriseOutcome> {
  const { store, repo } = useData();
  const categories = useReadCategories();
  const cats = useCategories();
  const listKey = useReadListKey();
  const list = useMemo(() => ({ key: listKey, has: (catId: string) => hasCategory(cats, catId) }), [listKey, cats]);
  return useCallback(
    (receipts, waitUnanswered = false) =>
      categoriseReceipts(store, repo, receipts, (merchant, names) => categoriseLines(merchant, names, categories), list, waitUnanswered),
    [store, repo, categories, list],
  );
}

/** the most calls one tap on "categorise what I have" makes: each is one of the day's reads */
export const CATEGORISE_ALL_CALLS = 5;

/** every fetched receipt the person owns, a shop at a time, until nothing is left to ask or the reader says stop */
export function useCategoriseAll(): () => Promise<CategoriseOutcome> {
  const { store } = useData();
  const categorise = useCategoriser();
  return useCallback(async () => {
    let total = 0;
    let outcome: CategoriseOutcome = { state: 'none', receipts: 0, more: false };
    for (let call = 0; call < CATEGORISE_ALL_CALLS; call += 1) {
      // a name one call left unanswered must not take the next of these calls again
      outcome = await categorise(await myFetchedReceipts(store), true);
      total += outcome.receipts;
      if (outcome.state !== 'ok' || !outcome.more) break;
    }
    return { ...outcome, state: total > 0 && outcome.state === 'none' ? 'ok' : outcome.state, receipts: total };
  }, [store, categorise]);
}

const AUTO_CATEGORISE_MS = 10 * 60 * 1000;

// with the standing order on, the receipts a shop handed over since then are categorised after a sync that ended
// cleanly — at most one call per interval, and none when every line name is known already
export function useReceiptAutoCategorise(): void {
  const { store, engine } = useData();
  const categorise = useCategoriser();
  const last = useRef(0);
  useEffect(() => {
    if (!engine || !connectorsAvailable()) return;
    const pass = async (since: string) => categorise(handedOverSince(await myFetchedReceipts(store), since), true);
    return engine.onStatus((status) => {
      const since = receiptAutoCategoriseFrom();
      if (status !== 'idle' || !since || Date.now() - last.current < AUTO_CATEGORISE_MS) return;
      last.current = Date.now();
      // a closed database or a lost connection: the next clean sync asks again
      void pass(since).catch(() => undefined);
    });
  }, [engine, store, categorise]);
}
