import { useEffect } from 'react';
import { useData } from '@/app/data';
import type { StorageBackend } from '@/db/backend';
import { spaceAccountLinks, txRederiver, visibleAccounts } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import { useQuery } from '@/db/useQuery';
import { opinionBeforeFill, stillOwnFill } from '@/domain/autoFill';
import type { Opinion } from '@/domain/autoFill';
import { buildCatalog, visibleCategoryRows } from '@/domain/catalog';
import type { CatalogDoc } from '@/domain/catalogDoc';
import { normalizeIban, receiptLinkId } from '@/domain/feedIds';
import { merchantKey } from '@/domain/merchantKey';
import { isPaypalAccount, isPaypalFunding } from '@/domain/paypal';
import { predictTx } from '@/domain/predictCategory';
import { canBeRecurringCost, recurringAmountMatches } from '@/domain/recurring';
import { storyBasis, suggestDraft } from '@/domain/reviewSuggest';
import { receiptFiling } from '@/domain/receiptCats';
import { compareFits, expensesByCost, foreignReceiptDays, rateDaysOf, receiptFit } from '@/domain/storeReceipts';
import { withCategory, withCats } from '@/domain/reviewDraft';
import type { DraftCatalog, ReviewDraft } from '@/domain/reviewDraft';
import { EXPECTED_REIMBURSE_ID, UNCATEGORIZED_ID, specialCatType } from '@/domain/categories';
import { CATALOG_BASELINE } from '@/generated/catalogBaseline';
import { measure } from '@/lib/perf';
import type { SyncEnvelope } from '@/sync/merge';
import type { AccountRow, AccountType, ReceiptLinkRow, ReceiptPick, ReceiptRow, RecurringRow } from '@/db/types';
import { cardRowGates } from '@/features/review/cardRows';
import { AUTO_DAYS, autoReceiptFor } from '@/features/review/reviewReceipt';
import type { ForeignMoney } from '@/features/review/reviewReceipt';
import { candidatesFor } from '@/features/shopping/receiptPick';
import { attachableReceiptsOf } from './connections';
import type { AttachableReceipts } from './connections';
import { eventsOfSpace } from './eventStore';
import { buildSpaceMerchantMemory, memoViews } from './prediction';
import type { SpaceViews } from './prediction';
import { isLinkedTo, linkedReceipts, linkedTxIds } from './receiptLinks';
import { createMatchScheduler, receiptConverter } from './receiptMatching';
import type { MatchScheduler } from './receiptMatching';
import { buildTitleMemory, rememberedTitle } from './titleMemory';
import { wholeRounds } from './wholeRounds';

// #565: every row waiting in the review — and every reserved charge — gets its whole suggestion when it lands, so
// nothing is worked out as the card opens. The map lives on THIS device (learned across the person's spaces); what it
// says is written into the row right away (application/autoFill), and the review confirms or corrects it
export interface ReviewSuggestion {
  basis: string;
  draft: ReviewDraft;
  /** what the person renamed this merchant to before; absent on a row that has a title, or whose title was taken off */
  title?: string;
  predictedCatId?: string;
  source?: 'history' | 'history-amount' | 'keyword';
  evidence?: number;
  eventId?: string;
  recurringId?: string;
  receiptId?: string;
  /** the link by which the matcher asks whether a receipt is this row's */
  proposalId?: string;
  /** what the row should hold: the draft's filing — by the lines of its receipt where those say it — and the recurring
   *  cost and event where that filing can carry them */
  fill?: Opinion;
  /** the fill's categories come from the lines of a receipt: what each line was filed under stays with its link */
  filing?: { linkId: string; picks: ReceiptPick[] };
}

export type ReviewSuggestions = Record<string, ReviewSuggestion>;

/** bumped whenever the stored shape or the rules change — an older map is simply prepared again */
const VERSION = 9;
const keyFor = (spaceId: string) => `reviewSuggest:${spaceId}`;
const FINGERPRINT_KEY = 'reviewSuggest:fingerprint';
const receiptsKey = (spaceId: string) => `reviewSuggestReceipts:${spaceId}`;

interface StoredSuggestions {
  v: number;
  /** the inputs it was prepared on: a pass meeting the same inputs, with every row suggested, leaves the map alone (#554) */
  inputs?: string;
  byTx: ReviewSuggestions;
}

/** the rows munni speaks for: those waiting in the review, and a reserved charge until its booking takes over */
export const awaitsOpinion = (tx: SpaceTx): boolean => tx.deleted === 0 && (tx.needsReview === 1 || tx.pending === 1);
const queued = awaitsOpinion;

function ownCounterFor(tx: SpaceTx, accounts: readonly AccountRow[]): AccountRow | undefined {
  const iban = tx.counterIban ? normalizeIban(tx.counterIban) : undefined;
  const byIban = iban ? accounts.find((a) => a.deleted === 0 && !!a.iban && normalizeIban(a.iban) === iban) : undefined;
  if (byIban) return byIban;
  return tx.amountCents < 0 && isPaypalFunding(tx) ? accounts.find((a) => a.deleted === 0 && isPaypalAccount(a)) : undefined;
}

/** by waiting row: the receipt it had when the space was prepared and what that receipt said then; '' = none */
type SeenReceipts = Record<string, string>;

const ANSWER_FIELDS = ['items', 'lineCats', 'totalCents', 'currency', 'date'] as const;

/** moves when a row gets, loses or is asked about a receipt, when that is read, and when its lines get an answer */
const receiptStamp = (tied: TiedReceipt | undefined): string =>
  tied && tied.how !== 'fits' ? [tied.how, tied.receipt.id, ...ANSWER_FIELDS.map((field) => tied.receipt.fieldVersions[field] ?? '')].join('|') : '';

export async function prepareSpaceSuggestions(store: StorageBackend, spaceId: string, views: SpaceViews = memoViews(store)): Promise<ReviewSuggestions> {
  return (await prepareSpace(store, spaceId, views)).byTx;
}

async function prepareSpace(store: StorageBackend, spaceId: string, views: SpaceViews): Promise<{ byTx: ReviewSuggestions; receipts: SeenReceipts }> {
  const all = await views(spaceId);
  const queue = all.filter(queued);
  if (queue.length === 0) return { byTx: {}, receipts: {} };
  const [accounts, allAccounts, spaces, categories, doc, recurrings, events, memory, receipts, links, rederive] = await Promise.all([
    visibleAccounts(store, spaceId),
    store.allRows('account'),
    store.allRows('space'),
    store.allRows('category'),
    store.metaGet('catalog'),
    store.bySpace('recurring', spaceId),
    eventsOfSpace(store, spaceId),
    buildSpaceMerchantMemory(store, spaceId, views),
    attachableReceiptsOf(store, spaceId),
    store.bySpace('receiptLink', spaceId),
    txRederiver(store, spaceId),
  ]);
  const visible = visibleCategoryRows(spaces, categories, spaceId);
  const cats = buildCatalog(visible.rows, visible.sharedScope, visible.hiddenMains, (doc?.value as CatalogDoc | undefined) ?? CATALOG_BASELINE);
  const typeOf = new Map(accounts.map((a) => [a.id, a.type]));
  const liveRecurrings = recurrings.filter((r) => r.deleted === 0 && r.active === 1 && !!r.merchantKey);
  const liveEvents = new Set(events.filter((e) => e.deleted === 0 && e.archived !== 1).map((e) => e.id));
  const tied = await tiedReceipts(store, links, queue.map((tx) => tx.id));
  const foreign = await foreignMoney(store, receipts, queue, all, queue.flatMap((tx) => rateDaysOf(tied.get(tx.id)?.receipt, tx.currency)));
  for (const [txId, receipt] of fittingReceipts(queue.filter((tx) => !tied.has(tx.id)), receipts, foreign)) {
    tied.set(txId, { receipt, linkId: receiptLinkId(spaceId, receipt.id), how: 'fits' });
  }

  const known = (catId: string) => catId !== UNCATEGORIZED_ID && cats.byId(catId).id === catId;
  const ctx: RowContext = { memory, titles: buildTitleMemory(all), cats, known, accounts, allAccounts, typeOf, liveRecurrings, liveEvents, tied, rederive, foreign };
  return {
    byTx: Object.fromEntries(queue.map((tx) => [tx.id, suggestRow(tx, ctx)])),
    receipts: Object.fromEntries(queue.map((tx) => [tx.id, receiptStamp(tied.get(tx.id))])),
  };
}

/** the receipt of a waiting row: the one it holds, the one the matcher asks about, or the one that fits it */
interface TiedReceipt {
  receipt: ReceiptRow;
  linkId: string;
  how: 'holds' | 'asked' | 'fits';
}

/** newest first, as the card and the payment's page pick among several */
async function tiedReceipts(store: StorageBackend, links: readonly ReceiptLinkRow[], txIds: readonly string[]): Promise<Map<string, TiedReceipt>> {
  const asked = new Set(txIds);
  const joined = await linkedReceipts(store, links.filter((link) => [...linkedTxIds(link), link.proposedTxId].some((id) => !!id && asked.has(id))));
  const tied = new Map<string, TiedReceipt>();
  if (joined.length === 0) return tied;
  for (const txId of txIds) {
    const held = joined.find((link) => isLinkedTo(link, txId));
    const link = held ?? joined.find((l) => !l.txId && l.proposedTxId === txId);
    if (link) tied.set(txId, { receipt: link.receipt, linkId: link.id, how: held ? 'holds' : 'asked' });
  }
  return tied;
}

/** one receipt proves one payment: of two that could take it the nearer does, and two as near leave it to the person */
function fittingReceipts(queue: readonly SpaceTx[], receipts: AttachableReceipts, foreign: ForeignMoney | undefined): Map<string, ReceiptRow> {
  const takers = new Map<string, { receipt: ReceiptRow; txs: SpaceTx[] }>();
  for (const tx of queue) {
    const receipt = autoReceiptFor(tx, candidatesFor(tx, receipts, undefined, foreign?.convert), foreign);
    if (!receipt) continue;
    const wanted = takers.get(receipt.id) ?? { receipt, txs: [] };
    wanted.txs.push(tx);
    takers.set(receipt.id, wanted);
  }
  const fitting = new Map<string, ReceiptRow>();
  for (const { receipt, txs } of takers.values()) {
    const [best, second] = txs.map((tx) => ({ tx, fit: receiptFit(receipt, tx, foreign?.convert) })).sort((a, b) => compareFits(a.fit, b.fit));
    if (!second || compareFits(best.fit, second.fit) !== 0) fitting.set(best.tx.id, receipt);
  }
  return fitting;
}

/** #712: the rates a receipt in another currency is told by, and the payments of the space it could fit as well;
 *  undefined while no open receipt is in another currency than a waiting payment near it, and no waiting payment
 *  holds one (`tiedDays`) */
async function foreignMoney(
  store: StorageBackend,
  receipts: AttachableReceipts,
  queue: readonly SpaceTx[],
  all: readonly SpaceTx[],
  tiedDays: readonly string[],
): Promise<ForeignMoney | undefined> {
  const open = receipts.rows.filter((row) => !receipts.attachedTo.has(row.id));
  const days = [...new Set([...foreignReceiptDays(open, queue, AUTO_DAYS), ...tiedDays])];
  if (days.length === 0) return undefined;
  const convert = await receiptConverter(store, days);
  const near = expensesByCost(all.filter((tx) => !receipts.heldTxIds.has(tx.id)));
  return { convert, paymentsNear: (receipt) => near(receipt, convert) };
}

interface RowContext {
  memory: Awaited<ReturnType<typeof buildSpaceMerchantMemory>>;
  titles: ReadonlyMap<string, string>;
  cats: DraftCatalog;
  /** a category this space's catalogue holds */
  known: (catId: string) => boolean;
  accounts: Awaited<ReturnType<typeof visibleAccounts>>;
  allAccounts: readonly AccountRow[];
  typeOf: ReadonlyMap<string, AccountType>;
  liveRecurrings: readonly RecurringRow[];
  liveEvents: ReadonlySet<string>;
  tied: ReadonlyMap<string, TiedReceipt>;
  rederive: (row: SpaceTx) => SpaceTx;
  foreign?: ForeignMoney;
}

/** the matched recurring's category on an unsplit draft (expected reimbursement, its one allowed override, stays) */
function withRecurringCategory(draft: ReviewDraft, recurring: RecurringRow | undefined, cats: DraftCatalog): ReviewDraft {
  if (!recurring?.catId || draft.splits?.length || draft.catId === recurring.catId || draft.catId === EXPECTED_REIMBURSE_ID) return draft;
  return withCategory({ ...draft, cats: undefined }, recurring.catId, cats);
}

/** the row as it stood before munni filled it, while that fill still stands: a better answer must not be held back by
 *  munni's own earlier one, which the draft would read as the person's */
function beforeOwnFill(tx: SpaceTx, ctx: RowContext): SpaceTx {
  if (!stillOwnFill(tx)) return tx;
  const own = opinionBeforeFill(tx);
  return ctx.rederive({ ...tx, catId: own.catId, cats: own.cats, linkedAccountId: own.linkedAccountId, recurringId: own.recurringId, eventId: own.eventId });
}

/** the opinion a fill writes: the draft's filing, with the recurring cost and the event only where the card's own
 *  rows would be open for them (features/review/cardRows) — a row with parts is the person's partition and is left */
function fillOf(tx: SpaceTx, draft: ReviewDraft, counterType: AccountType | undefined, recurringId: string | undefined, eventId: string | undefined): Opinion | undefined {
  if (tx.splits?.length || draft.splits?.length) return undefined;
  const gates = cardRowGates(draft, {
    recurringOwnsCategory: !!recurringId,
    loanCounter: counterType === 'loan' || counterType === 'mortgage',
    moneyIn: !canBeRecurringCost(tx.amountCents),
  });
  return {
    catId: draft.catId,
    cats: draft.cats?.length ? draft.cats : undefined,
    linkedAccountId: draft.linkedAccountId,
    recurringId: gates.recurring ? recurringId : undefined,
    eventId: gates.event ? eventId : undefined,
  };
}

function suggestRow(row: SpaceTx, ctx: RowContext): ReviewSuggestion {
  const tx = beforeOwnFill(row, ctx);
  const sourceType = ctx.typeOf.get(tx.accountId);
  const title = rememberedTitle(ctx.titles, tx);
  const prediction = predictTx({
    memory: ctx.memory,
    merchant: tx.merchant,
    titleOverride: tx.titleOverride || title,
    description: tx.description,
    amountCents: tx.amountCents,
    sourceAccountType: sourceType,
  });
  const own = ownCounterFor(tx, ctx.allAccounts);
  const composed = suggestDraft(tx, {
    cats: ctx.cats,
    accounts: ctx.accounts,
    sourceType,
    ownCounter: own && { id: own.id, type: ctx.typeOf.get(own.id) ?? own.type },
    prediction,
  });
  const key = merchantKey(tx.merchant);
  const counterType = composed.linkedAccountId ? ctx.typeOf.get(composed.linkedAccountId) : undefined;
  const debtPayment = counterType === 'loan' || counterType === 'mortgage' || specialCatType(composed.catId) === 'debtPayment';
  const recurring = debtPayment
    ? undefined // a debt payment is no recurring cost (user 2026-07-29)
    : ctx.liveRecurrings.find((r) => r.merchantKey === key && recurringAmountMatches(r, tx.amountCents));
  // the recurring cost owns its category (user rule 2026-07-28) — the card opens filed by it
  const draft = withRecurringCategory(composed, recurring, ctx.cats);
  const tied = ctx.tied.get(tx.id);
  // as on the card: the lines file what the draft leaves open, and a recurring cost with a category keeps its own
  const filing =
    recurring?.catId || !tied ? null : receiptFiling({ ...draft, amountCents: tx.amountCents, currency: tx.currency }, tied.receipt, ctx.known, ctx.foreign?.convert);
  const eventId = prediction?.eventId && ctx.liveEvents.has(prediction.eventId) ? prediction.eventId : undefined;
  return {
    // of the row as it is stored: that is what the card is asked for
    basis: storyBasis(row),
    draft,
    title,
    predictedCatId: prediction?.catId,
    source: prediction?.source,
    evidence: prediction?.evidence,
    eventId,
    recurringId: recurring?.id,
    receiptId: tied?.how === 'fits' ? tied.receipt.id : undefined,
    proposalId: tied?.how === 'asked' ? tied.linkId : undefined,
    fill: fillOf(row, filing ? withCats(draft, filing.cats) : draft, counterType, recurring?.id, eventId),
    filing: filing && tied ? { linkId: tied.linkId, picks: filing.picks } : undefined,
  };
}

export interface SuggestPassOutcome {
  prepared: number;
  rows: number;
}

// a space asked for BY NAME is always prepared: the asker (the review after a Confirm) knows the memory moved.
// `always` carries the names into a pass over every space: the scheduler folds a named ask into such a pass.
// Any other space prepared on today's inputs and speaking for every row in its review is left alone (#554).
// `preparedIds` hears which spaces were prepared (the fill writes only those), `views` shares the pass's row reads
export async function prepareReviewSuggestions(
  store: StorageBackend,
  spaceIds?: readonly string[],
  always: readonly string[] = [],
  preparedIds?: string[],
  views: SpaceViews = memoViews(store),
): Promise<SuggestPassOutcome> {
  const spaces = (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind && (!spaceIds || spaceIds.includes(s.id)));
  const { inputs } = await fingerprints(store);
  const outcome: SuggestPassOutcome = { prepared: 0, rows: 0 };
  for (const space of spaces) {
    const stored = (await store.metaGet(keyFor(space.id)))?.value as StoredSuggestions | undefined;
    const current = !spaceIds && !always.includes(space.id) && stored?.v === VERSION && stored.inputs === inputs;
    if (current && (await views(space.id)).filter(queued).every((tx) => suggestionFor(stored.byTx, tx))) continue;
    const { byTx, receipts } = await prepareSpace(store, space.id, views);
    await store.metaPut(keyFor(space.id), { v: VERSION, inputs, byTx } satisfies StoredSuggestions);
    await store.metaPut(receiptsKey(space.id), receipts);
    preparedIds?.push(space.id);
    outcome.prepared += 1;
    outcome.rows += Object.keys(byTx).length;
  }
  return outcome;
}

/** a space's prepared map as it is stored; empty when none was prepared by these rules */
export async function storedSuggestions(store: StorageBackend, spaceId: string): Promise<ReviewSuggestions> {
  const stored = (await store.metaGet(keyFor(spaceId)))?.value as StoredSuggestions | undefined;
  return stored?.v === VERSION ? stored.byTx : {};
}

export function suggestionFor(map: ReviewSuggestions | undefined, tx: SpaceTx | undefined): ReviewSuggestion | undefined {
  if (!tx) return undefined;
  const found = map?.[tx.id];
  return found?.basis === storyBasis(tx) ? found : undefined;
}

/** the active space's prepared suggestions — undefined while the map loads, {} when none was prepared */
export function useReviewSuggestions(): ReviewSuggestions | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const stored = (await store.metaGet(keyFor(spaceId)))?.value as StoredSuggestions | undefined;
      return stored?.v === VERSION ? stored.byTx : {};
    },
    [spaceId],
    undefined,
    `reviewSuggest:${spaceId}`,
  );
}

// the review's own decisions are in neither part (#554): a Confirm (a bank row's first overlay, a counter leg,
// a receipt link) once started a pass over every space while the person was on the next card
async function fingerprints(store: StorageBackend): Promise<{ inputs: string; rows: string }> {
  const spaces = (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind).sort((a, b) => a.id.localeCompare(b.id));
  const inputs: string[] = [];
  const rows: string[] = [];
  const feeds = new Set<string>();
  const eventLinks = await store.allRows('eventSpace');
  for (const space of spaces) {
    const links = await spaceAccountLinks(store, space.id);
    const txCount = await store.countBySpace('transaction', space.id);
    // an event is counted by its link: one more for each event put in the space, removed ones included
    const eventCount = eventLinks.filter((link) => link.linkedSpaceId === space.id).length;
    inputs.push(`${space.id}:${eventCount}:${links.length}`);
    rows.push(`${space.id}:${txCount}:${space.historyStartDate ?? ''}`);
    for (const link of links) {
      feeds.add(link.feedSpaceId);
      rows.push(`${link.id}:${link.historyFrom ?? ''}`);
    }
  }
  for (const feedId of [...feeds].sort((a, b) => a.localeCompare(b))) {
    rows.push(`${feedId}:${await store.countBySpace('transaction', feedId)}`);
  }
  const storeFeeds = [...new Set((await store.allRows('storeConn')).filter((c) => c.deleted === 0).map((c) => c.spaceId))].sort((a, b) => a.localeCompare(b));
  for (const feedId of storeFeeds) inputs.push(`r:${feedId}:${await store.countBySpace('receipt', feedId)}`);
  // an edit or a removal keeps the count: these small tables are read by their field stamps instead.
  // Events stay counted — their rows carry pictures, and the card itself refuses an archived or removed event.
  const [accounts, accountLinks, recurrings, categories] = await Promise.all([
    store.allRows('account'),
    store.allRows('accountLink'),
    store.allRows('recurring'),
    store.allRows('category'),
  ]);
  inputs.push(`e:${stampOf(accounts, BALANCE_FIELDS)},${stampOf(accountLinks)},${stampOf(recurrings)},${stampOf(categories)}`);
  return { inputs: `v${VERSION}|${inputs.join('|')}`, rows: rows.join('|') };
}

/** every bank sync moves these, and no suggestion reads them */
const BALANCE_FIELDS: ReadonlySet<string> = new Set(['balanceCents', 'balanceAsOf']);
const NO_FIELDS: ReadonlySet<string> = new Set();

function hash32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash;
}

/** the rows' field stamps folded order-free: any write to any field — a tombstone too — moves it */
function stampOf(rows: readonly (SyncEnvelope & { id: string })[], skip: ReadonlySet<string> = NO_FIELDS): string {
  let digest = 0;
  for (const row of rows) {
    for (const [field, version] of Object.entries(row.fieldVersions ?? {})) {
      if (!skip.has(field)) digest ^= hash32(`${row.id}|${field}|${version}`);
    }
  }
  return (digest >>> 0).toString(36);
}

export async function suggestionInputFingerprint(store: StorageBackend): Promise<string> {
  const { inputs, rows } = await fingerprints(store);
  return `${inputs}#${rows}`;
}

// a receipt is read, matched or attached, and its lines answered, after both it and the payment landed: none of that moves
// a count the fingerprint reads, so the few receipts the waiting rows hang on are looked at by themselves
/** the spaces where a waiting row's receipt is not what it was when the space was prepared */
export async function spacesWithNewReceipts(store: StorageBackend): Promise<string[]> {
  const moved: string[] = [];
  for (const space of await store.allRows('space')) {
    if (space.deleted !== 0 || !space.kind) continue;
    const seen = ((await store.metaGet(receiptsKey(space.id)))?.value as SeenReceipts | undefined) ?? {};
    const txIds = Object.keys(seen);
    if (txIds.length === 0) continue;
    const tied = await tiedReceipts(store, await store.bySpace('receiptLink', space.id), txIds);
    if (txIds.some((txId) => receiptStamp(tied.get(txId)) !== seen[txId])) moved.push(space.id);
  }
  return moved;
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
      if (preparedIds.length > 0) await options.apply?.(preparedIds, views).catch(() => undefined);
      if (!spaceIds) await afterAll(fingerprint);
    },
    { delayMs: options.delayMs ?? SUGGEST_DEBOUNCE_MS, idle: options.idle },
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
