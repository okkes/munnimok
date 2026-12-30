import { useEffect, useMemo } from 'react';
import { useData } from '@/app/data';
import { readSessionIdentity } from '@/app/session';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { ReceiptLinkRow, ReceiptRow, TransactionRow } from '@/db/types';
import { MATCH_DAYS, bestMatch, expensesByCost, foreignReceiptDays, knownTotal, offeredByItself } from '@/domain/storeReceipts';
import type { AccountTailOf, ConvertOnDay } from '@/domain/storeReceipts';
import { receiptLinkId } from '@/domain/feedIds';
import { REJECTED_SET, firstTxId } from '@/domain/receiptLink';
import { tickedIn } from '@/domain/tickSet';
import { spaceAccountLinks, visibleTransactions } from '@/db/joined';
import { measure } from '@/lib/perf';
import { reportError } from '@/lib/report';
import { convert } from '@/domain/fx';
import type { RateBook } from '@/domain/fx';
import { rateBookFor, refreshRates, useRateBook } from './fxBook';
import { linkedTxIds, receiptsInSpace, writeProposedLinks } from './receiptLinks';

// #648: a receipt lives once, in a feed a space reads (or in the space); the matcher runs per space over the receipts
// that space may use and writes receiptLink rows that only name them (#367) — on every member's device that may write
// matching is upfront: proposals exist before the review opens; a reviewed candidate is proposed, never attached (§5.7)

export interface MatchOutcome {
  linked: number;
  proposed: number;
}

const NOTHING: MatchOutcome = { linked: 0, proposed: 0 };

const liveSpaceIds = async (store: StorageBackend): Promise<Set<string>> =>
  new Set((await store.allRows('space')).filter((s) => s.deleted === 0).map((s) => s.id));

export async function includedSpaces(store: StorageBackend, connectionId: string): Promise<string[]> {
  const localSpaceIds = await liveSpaceIds(store);
  return (await store.allRows('storeConnLink'))
    .filter((l) => l.deleted === 0 && l.instanceId === connectionId && localSpaceIds.has(l.spaceId))
    .map((l) => l.spaceId);
}

/** the live rows by which spaces read a feed */
const feedLinks = async (store: StorageBackend) => {
  const live = await liveSpaceIds(store);
  return (await store.allRows('storeConnLink')).filter((l) => l.deleted === 0 && !!l.feedSpaceId && live.has(l.spaceId));
};

/** the spaces that read a feed: only they have receipts to meet their payments */
async function spacesToMatch(store: StorageBackend): Promise<string[]> {
  return [...new Set((await feedLinks(store)).map((l) => l.spaceId))];
}

async function accountTailResolver(store: StorageBackend): Promise<AccountTailOf> {
  const accounts = await store.allRows('account');
  const ibanByAccount = new Map(accounts.filter((a) => a.iban).map((a) => [a.id, a.iban!.replaceAll(/\D/g, '')]));
  return (tx: TransactionRow) => ibanByAccount.get(tx.accountId);
}

// #712: a receipt in another currency is compared through the rate of its own day; no rate known = the receipt is not
// matched by itself, never compared as if the figures were one currency
const throughBook =
  (book: RateBook): ConvertOnDay =>
  (cents, from, to, date) => {
    const got = convert({ cents, currency: from }, to, date, book);
    return got.kind === 'noRate' ? null : got.cents;
  };

const daysKey = (days: readonly string[]): string => [...new Set(days)].sort((a, b) => a.localeCompare(b)).join(',');

// the book walks the device's holdings only now and then: a foreign receipt that just arrived is asked for at once,
// the same days not again within the pause
const ASK_AGAIN_MS = 10 * 60 * 1000;
const lastAsk = new WeakMap<object, { key: string; at: number }>();

async function askFor(store: StorageBackend, days: readonly string[]): Promise<void> {
  const key = daysKey(days);
  if (!key) return;
  const last = lastAsk.get(store);
  const now = Date.now();
  if (last?.key === key && now - last.at < ASK_AGAIN_MS) return;
  lastAsk.set(store, { key, at: now });
  await refreshRates(store, { from: key.slice(0, 10), currencies: [] }).catch(() => undefined);
}

export async function receiptConverter(store: StorageBackend, days: readonly string[]): Promise<ConvertOnDay> {
  await askFor(store, days);
  return throughBook(await rateBookFor(store));
}

/** the same rates on a screen */
export function useReceiptConverter(days: readonly string[] = []): ConvertOnDay {
  const { store } = useData();
  const book = useRateBook();
  const wanted = daysKey(days);
  useEffect(() => {
    if (wanted) void askFor(store, wanted.split(','));
  }, [store, wanted]);
  return useMemo(() => throughBook(book), [book]);
}

/** a receipt without a known total (and a photo nobody gave an amount yet) has nothing to be recognised by: it waits
 *  for a person to attach it; a receipt attached or asked about is settled */
const hasAmount = (receipt: ReceiptRow): boolean => knownTotal(receipt) !== null;

const awaitsMatch = (receipt: ReceiptRow, link: ReceiptLinkRow | undefined): boolean =>
  receipt.deleted === 0 && offeredByItself(receipt) && hasAmount(receipt) && !(link && firstTxId(link)) && !link?.proposedTxId;

/** the links whose question no longer stands: their order is cancelled, so the payment is free for another receipt */
async function droppedQuestions(storage: StorageBackend, links: Iterable<ReceiptLinkRow>): Promise<ReadonlySet<string>> {
  const asked = [...links].filter((link) => !firstTxId(link) && !!link.proposedTxId && !!link.receiptId).map((link) => link.receiptId);
  if (asked.length === 0) return new Set();
  return new Set((await storage.getMany('receipt', [...new Set(asked)])).filter((receipt) => !offeredByItself(receipt)).map((receipt) => receipt.id));
}

// a rung-1 single becomes a PROPOSAL, never an attachment: a matcher-attached receipt read as "it just linked itself"
// a transaction still to review carries it into its review card; a reviewed one is listed under Matches to check and on Home
export async function matchReceiptsIntoSpace(
  storage: StorageBackend,
  repo: Repo,
  spaceId: string,
  receipts: readonly ReceiptRow[],
): Promise<MatchOutcome> {
  // #505: a space this identity only reads gets its proposals from the members who may write it
  if (!repo.canWrite(spaceId)) return NOTHING;
  const [txs, links] = await Promise.all([visibleTransactions(storage, spaceId), storage.bySpace('receiptLink', spaceId)]);
  const linkById = new Map(links.filter((l) => l.deleted === 0).map((l) => [l.id, l]));
  const linkOf = (receipt: ReceiptRow) => linkById.get(receiptLinkId(spaceId, receipt.id));
  // a transaction that carries a receipt (as its first holder or a further one — user 2026-10-08), or is already
  // asked about one, is spoken for
  const dropped = await droppedQuestions(storage, linkById.values());
  const taken = new Set(
    [...linkById.values()].flatMap((l) => [...linkedTxIds(l), dropped.has(l.receiptId) ? undefined : l.proposedTxId]).filter((id): id is string => !!id),
  );
  const tailOf = await accountTailResolver(storage);
  // #554: each receipt meets the payments near its total, not every row of the space
  const near = expensesByCost(txs);
  const waiting = receipts.filter((receipt) => awaitsMatch(receipt, linkOf(receipt)));
  const days = foreignReceiptDays(waiting, txs, MATCH_DAYS);
  const convert = days.length > 0 ? await receiptConverter(storage, days) : undefined;

  const proposals: { receipt: ReceiptRow; txId: string }[] = [];
  for (const receipt of waiting) {
    const rejected = new Set(tickedIn(linkOf(receipt) ?? {}, REJECTED_SET));
    const candidates = near(receipt, convert);
    const txId = bestMatch(receipt, rejected.size ? candidates.filter((tx) => !rejected.has(tx.id)) : candidates, taken, tailOf, convert);
    if (!txId) continue;
    taken.add(txId);
    proposals.push({ receipt, txId });
  }
  await writeProposedLinks(repo, spaceId, proposals);
  return { linked: 0, proposed: proposals.length };
}

/** after a shop's sync landed new rows, or when a connection joins the space (R5); `connectionId` narrows to one */
/** after a feed landed new rows, or when a feed joins the space (R5); `feedSpaceId` narrows to that feed's receipts */
export async function reevaluateSpace(
  storage: StorageBackend,
  repo: Repo,
  spaceId: string,
  feedSpaceId?: string,
): Promise<MatchOutcome> {
  const receipts = await receiptsInSpace(storage, spaceId);
  return matchReceiptsIntoSpace(storage, repo, spaceId, feedSpaceId ? receipts.filter((r) => r.spaceId === feedSpaceId) : receipts);
}

/** #567: one receipt against every space that reads it — a scan that just got its amount may fit a payment in any */
export async function matchReceiptEverywhere(storage: StorageBackend, repo: Repo, receipt: ReceiptRow): Promise<MatchOutcome> {
  const outcome: MatchOutcome = { linked: 0, proposed: 0 };
  const readers = new Set((await feedLinks(storage)).filter((l) => l.feedSpaceId === receipt.spaceId).map((l) => l.spaceId));
  for (const spaceId of readers) {
    outcome.proposed += (await matchReceiptsIntoSpace(storage, repo, spaceId, [receipt])).proposed;
  }
  return outcome;
}

/** run when transactions moved rather than receipts; a space that reads no feed and holds no receipt has nothing to match */
export async function rematchSpace(storage: StorageBackend, repo: Repo, spaceId: string): Promise<MatchOutcome> {
  const receipts = await receiptsInSpace(storage, spaceId);
  return receipts.length === 0 ? NOTHING : matchReceiptsIntoSpace(storage, repo, spaceId, receipts);
}

export async function rematchSpaces(storage: StorageBackend, repo: Repo, spaceIds?: readonly string[]): Promise<MatchOutcome> {
  const outcome: MatchOutcome = { linked: 0, proposed: 0 };
  for (const spaceId of spaceIds ?? (await spacesToMatch(storage))) {
    const one = await rematchSpace(storage, repo, spaceId);
    outcome.linked += one.linked;
    outcome.proposed += one.proposed;
  }
  return outcome;
}

/** where the last pass's fingerprint rests, so an app open with nothing new runs nothing */
export const MATCH_FINGERPRINT_KEY = 'receiptMatchFingerprint';
/** a sync cycle ends every ten seconds; asks coalesce for this long before the pass runs at idle time */
export const MATCH_DEBOUNCE_MS = 1_500;
/** the idle wait's ceiling: a busy device still runs the pass within this */
const IDLE_TIMEOUT_MS = 3_000;

/** counted cheaply (index counts, no rows); only a sync cycle that moved one of these is worth a pass */
export async function matchInputFingerprint(store: StorageBackend): Promise<string> {
  const spaces = (await store.allRows('space')).filter((s) => s.deleted === 0).sort((a, b) => a.id.localeCompare(b.id));
  const parts: string[] = [];
  const feeds = new Set<string>();
  for (const space of spaces) {
    parts.push(`${space.id}:${await store.countBySpace('transaction', space.id)}:${space.historyStartDate ?? ''}`);
    for (const link of await spaceAccountLinks(store, space.id)) {
      feeds.add(link.feedSpaceId);
      parts.push(`${link.id}:${link.historyFrom ?? ''}`);
    }
  }
  for (const feedId of [...feeds].sort((a, b) => a.localeCompare(b))) {
    parts.push(`${feedId}:${await store.countBySpace('transaction', feedId)}`);
  }
  const receiptFeeds = new Set((await feedLinks(store)).map((l) => `${l.spaceId}>${l.feedSpaceId}`));
  for (const pair of [...receiptFeeds].sort((a, b) => a.localeCompare(b))) {
    parts.push(`r:${pair}:${await store.countBySpace('receipt', pair.slice(pair.indexOf('>') + 1))}`);
  }
  return parts.join('|');
}

type IdleFn = (callback: () => void) => void;

/** the browser's idle slot when it offers one, the next tick otherwise (Safari, tests) */
const whenIdle: IdleFn = (callback) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => callback(), { timeout: IDLE_TIMEOUT_MS });
  else setTimeout(callback, 0);
};

export interface MatchScheduler {
  request(spaceId?: string): void;
  settled(): Promise<void>;
  dispose(): void;
}

export function createMatchScheduler(
  run: (spaceIds: readonly string[] | undefined) => Promise<unknown>,
  options: { delayMs?: number; idle?: IdleFn; scope?: string } = {},
): MatchScheduler {
  const delayMs = options.delayMs ?? MATCH_DEBOUNCE_MS;
  const idle = options.idle ?? whenIdle;
  let pending: Set<string> | 'all' | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let disposed = false;
  const waiters: (() => void)[] = [];
  const settle = () => {
    if (timer || running || pending) return;
    for (const resolve of waiters.splice(0)) resolve();
  };
  const drain = async (): Promise<void> => {
    while (pending && !disposed) {
      const spaceIds = pending === 'all' ? undefined : [...pending];
      pending = null;
      // a pass runs in the background with nobody to tell: monitoring hears it, the next ask runs a fresh one
      await run(spaceIds).catch((err: unknown) => reportError(options.scope ?? 'receipt-match', err));
    }
  };
  const fire = () => {
    timer = null;
    if (disposed) return;
    idle(() => {
      if (running || disposed) return; // the running pass picks the ask up itself
      running = drain().finally(() => {
        running = null;
        settle();
      });
    });
  };
  return {
    request(spaceId) {
      if (disposed) return;
      if (spaceId === undefined) pending = 'all';
      else if (pending === null) pending = new Set([spaceId]);
      else if (pending !== 'all') pending.add(spaceId);
      timer ??= setTimeout(fire, delayMs);
    },
    settled() {
      return new Promise((resolve) => {
        waiters.push(resolve);
        settle();
      });
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
      settle();
    },
  };
}

let installed: MatchScheduler | null = null;

/** none installed (demo, offline, no provider) = no receipts to meet, so the ask is a no-op */
export function requestReceiptMatching(spaceId?: string): void {
  installed?.request(spaceId);
}

/** signed-in only (shops and banks); a shop's own sync still matches at once (connectorSync.landAndMatch) */
export function useReceiptMatchTriggers(): void {
  const { store, repo, engine } = useData();
  useEffect(() => {
    if (readSessionIdentity()?.kind !== 'user') return;
    const scheduler = createMatchScheduler(async (spaceIds) => {
      // the fingerprint is read BEFORE the pass: rows landing during it are the next cycle's business
      const fingerprint = await matchInputFingerprint(store);
      // a span per pass: the matcher's cost is read in GlitchTip
      await measure('receipts.match', (span) => {
        span.setAttribute('receipts.spaces', spaceIds?.length ?? 0);
        return rematchSpaces(store, repo, spaceIds);
      });
      await store.metaPut(MATCH_FINGERPRINT_KEY, fingerprint);
    });
    installed = scheduler;
    let checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const [now, last] = await Promise.all([matchInputFingerprint(store), store.metaGet(MATCH_FINGERPRINT_KEY)]);
        if (now !== last?.value) scheduler.request();
      } catch {
        // a closed database (sign-out mid-cycle): nothing to match any more
      } finally {
        checking = false;
      }
    };
    void check();
    // 'idle' = a sync cycle just finished cleanly (fresh bank rows or receipts may be in)
    const off = engine?.onStatus((status) => {
      if (status === 'idle') void check();
    });
    return () => {
      off?.();
      scheduler.dispose();
      if (installed === scheduler) installed = null;
    };
  }, [store, repo, engine]);
}
