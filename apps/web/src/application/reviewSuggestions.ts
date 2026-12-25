import { useEffect } from 'react';
import { useData } from '@/app/data';
import type { StorageBackend } from '@/db/backend';
import { useQuery } from '@/db/useQuery';
import { measure } from '@/lib/perf';
import { reportError } from '@/lib/report';
import { memoViews } from './prediction';
import type { SpaceViews } from './prediction';
import { createMatchScheduler, receiptConverter } from './receiptMatching';
import type { MatchScheduler } from './receiptMatching';
import { preparePass, prepareSpaceMap, storedSuggestions, suggestionInputFingerprint, spacesWithNewReceipts } from './reviewPass';
import type { ReviewSuggestions, SuggestPassOutcome } from './reviewPass';
import { wholeRounds } from './wholeRounds';

export { awaitsOpinion, storedSuggestions, suggestionFor, suggestionInputFingerprint, spacesWithNewReceipts } from './reviewPass';
export type { ReviewSuggestion, ReviewSuggestions, SuggestPassOutcome } from './reviewPass';

const FINGERPRINT_KEY = 'reviewSuggest:fingerprint';

/** the page's pass: the rates of a receipt in another currency are the device's, asked of the server where it may */
export function prepareSpaceSuggestions(store: StorageBackend, spaceId: string, views: SpaceViews = memoViews(store)): Promise<ReviewSuggestions> {
  return prepareSpaceMap(store, spaceId, views, receiptConverter);
}

export function prepareReviewSuggestions(
  store: StorageBackend,
  spaceIds?: readonly string[],
  always: readonly string[] = [],
  preparedIds?: string[],
  views: SpaceViews = memoViews(store),
): Promise<SuggestPassOutcome> {
  return preparePass(store, { spaceIds, always, preparedIds, views, rates: receiptConverter, whole: true });
}

/** the active space's prepared suggestions — undefined while the map loads, {} when none was prepared */
export function useReviewSuggestions(): ReviewSuggestions | undefined {
  const { store, spaceId } = useData();
  return useQuery(store, () => storedSuggestions(store, spaceId), [spaceId], undefined, `reviewSuggest:${spaceId}`);
}

let installed: MatchScheduler | null = null;

export function requestReviewSuggestions(spaceId?: string): void {
  installed?.request(spaceId);
}

export const SUGGEST_DEBOUNCE_MS = 250;

/** the passes of one store; `afterAll` hears the fingerprint a pass over every space was prepared on; `apply` writes
 *  what a pass prepared into the rows (#565) — absent, the map is prepared and nothing is written; `ready` holds a
 *  pass back while rows are still coming in */
export function createSuggestPasses(
  store: StorageBackend,
  afterAll: (fingerprint: string) => Promise<void>,
  options: {
    delayMs?: number;
    idle?: (callback: () => void) => void;
    ready?: () => Promise<void>;
    apply?: (spaceIds: readonly string[], views: SpaceViews) => Promise<unknown>;
  } = {},
): MatchScheduler {
  // an ask by name is remembered beside the scheduler, which folds it into a waiting pass over every space:
  // that pass skips a space whose inputs look current, and a Confirm changes none of them
  const named = new Set<string>();
  const scheduler = createMatchScheduler(
    async (spaceIds) => {
      await options.ready?.();
      // read BEFORE the pass: rows landing during it are the next pass's business
      const fingerprint = await suggestionInputFingerprint(store);
      const always = [...named];
      named.clear();
      const preparedIds: string[] = [];
      const views = memoViews(store);
      await measure('review.suggest', async (span) => {
        span.setAttribute('review.spaces', spaceIds?.length ?? 0);
        const done = await prepareReviewSuggestions(store, spaceIds, always, preparedIds, views);
        span.setAttribute('review.prepared', done.prepared);
        span.setAttribute('review.rows', done.rows);
      });
      // only what this pass prepared: a space left alone has nothing new to say
      if (preparedIds.length > 0) await options.apply?.(preparedIds, views).catch((err: unknown) => reportError('review-fill', err));
      if (!spaceIds) await afterAll(fingerprint);
    },
    { delayMs: options.delayMs ?? SUGGEST_DEBOUNCE_MS, idle: options.idle, scope: 'review-suggest' },
  );
  return {
    request(spaceId) {
      if (spaceId) named.add(spaceId);
      scheduler.request(spaceId);
    },
    settled: () => scheduler.settled(),
    dispose: () => scheduler.dispose(),
  };
}

// mounted for every identity (an import or typed row lands offline just the same); the first look compares against the
// last pass's fingerprint, so an app open with nothing new prepares nothing
export function useReviewSuggestionTriggers(): void {
  const { store, repo, engine } = useData();
  useEffect(() => {
    let last: string | null = null;
    const rounds = wholeRounds(store, engine, (spaceId) => scheduler.request(spaceId));
    const scheduler: MatchScheduler = createSuggestPasses(
      store,
      async (fingerprint) => {
        last = fingerprint;
        await store.metaPut(FINGERPRINT_KEY, fingerprint);
      },
      {
        ready: rounds.ended,
        // a space this identity only reads is filled by its writers
        apply: async (spaceIds, views) => {
          const reach = await rounds.reach(spaceIds);
          await (await import('./autoFill')).autoFillSpaces(store, repo.upkeep(), spaceIds, views, reach);
        },
      },
    );
    installed = scheduler;
    // test seam: a fill moves balances (a counter transaction it mints), so a test that reads one waits for the passes
    if (import.meta.env.VITEST) (globalThis as { __munniSuggestSettled?: () => Promise<void> }).__munniSuggestSettled = () => scheduler.settled();
    const stop = store.subscribe(
      () => suggestionInputFingerprint(store),
      (fingerprint) => {
        void (async () => {
          last ??= ((await store.metaGet(FINGERPRINT_KEY))?.value as string | undefined) ?? '';
          if (fingerprint !== last) scheduler.request();
        })().catch(() => undefined);
      },
      () => undefined, // a closing database: nothing to prepare any more
    );
    const stopReceipts = store.subscribe(
      () => spacesWithNewReceipts(store),
      (spaceIds) => {
        for (const spaceId of spaceIds) scheduler.request(spaceId);
      },
      () => undefined,
    );
    return () => {
      stop();
      stopReceipts();
      rounds.dispose();
      const finished = scheduler.settled();
      scheduler.dispose();
      if (installed === scheduler) installed = null;
      // test seam: a pass still running holds the database the next test deletes, so setup drains it first
      if (import.meta.env.VITEST) (globalThis as { __munniSuggestPass?: Promise<unknown> }).__munniSuggestPass = finished;
    };
  }, [store, repo, engine]);
}
