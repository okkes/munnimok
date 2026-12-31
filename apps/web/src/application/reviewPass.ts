import type { StorageBackend } from '@/db/backend';
import { spaceAccountLinks, txRederiver, visibleAccounts } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import { fnv1a } from '@/db/repo';
import { opinionBeforeFill, stillOwnFill, withGuessedCategory } from '@/domain/autoFill';
import type { Opinion } from '@/domain/autoFill';
import { MAINS_OFF_SET, buildCatalog, visibleCategoryRows } from '@/domain/catalog';
import { normalizeIban, receiptLinkId } from '@/domain/feedIds';
import { merchantKey } from '@/domain/merchantKey';
import { isPaypalAccount, isPaypalFunding } from '@/domain/paypal';
import { guessScope, predictTx } from '@/domain/predictCategory';
import type { GuessScope } from '@/domain/predictCategory';
import { canBeRecurringCost, recurringAmountMatches, recurringCurrency } from '@/domain/recurring';
import { storyBasis, suggestDraft } from '@/domain/reviewSuggest';
import { receiptsFiling } from '@/domain/receiptCats';
import { NO_LINE_PREFERENCES } from '@/domain/linePreferences';
import type { LinePreferences, LineReading } from '@/domain/linePreferences';
import { linePreferencesOf } from './linePreferenceRows';
import { compareFits, expensesByCost, foreignReceiptDays, rateDaysOf, receiptFit } from '@/domain/storeReceipts';
import type { ConvertOnDay } from '@/domain/storeReceipts';
import { withCategory, withCats } from '@/domain/reviewDraft';
import type { DraftCatalog, ReviewDraft } from '@/domain/reviewDraft';
import { tickedIn } from '@/domain/tickSet';
import { EXPECTED_REIMBURSE_ID, UNCATEGORIZED_ID, specialCatType } from '@/domain/categories';
import type { SyncEnvelope } from '@/sync/merge';
import type { AccountRow, AccountType, ReceiptLinkRow, ReceiptPick, ReceiptRow, RecurringRow } from '@/db/types';
import { cardRowGates } from '@/features/review/cardRows';
import { AUTO_DAYS, autoReceiptFor } from '@/features/review/reviewReceipt';
import type { ForeignMoney } from '@/features/review/reviewReceipt';
import { candidatesFor } from '@/features/shopping/receiptPick';
import { attachableReceiptsOf, isLinkedTo, linkedReceipts, linkedTxIds, proposedFor } from './receiptLinkRows';
import type { AttachableReceipts } from './receiptLinkRows';
import { outsideAccounts } from './outsideAccounts';
import { eventsOfSpace } from './eventStore';
import { buildSpaceMerchantMemory, storedCatalogDoc } from './prediction';
import type { SpaceViews } from './prediction';
import { serverGuessed } from './serverGuess';
import { buildTitleMemory, rememberedTitle } from './titleMemory';

// #802: the review's suggestion pass with nothing of the page in it, so the service worker runs the very same pass

/** the rates a receipt in another currency is told by, on the days asked for */
export type ReceiptRates = (store: StorageBackend, days: readonly string[]) => Promise<ConvertOnDay>;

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
  /** composed over the server's keyword guess: it says nothing about a row whose category is somebody's own by now */
  overGuess?: true;
  /** what the row should hold: the draft's filing — by the lines of its receipt where those say it — and the recurring
   *  cost and event where that filing can carry them */
  fill?: Opinion;
  /** the fill's categories come from the lines of a receipt: what each line was filed under stays with its link */
  /** #806: one entry per receipt the row is filed by */
  filing?: { linkId: string; picks: ReceiptPick[] }[];
}

export type ReviewSuggestions = Record<string, ReviewSuggestion>;

/** bumped whenever the stored shape or the rules change — an older map is simply prepared again */
const VERSION = 11;
const keyFor = (spaceId: string) => `reviewSuggest:${spaceId}`;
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

/** what the space's people corrected such lines to, line by line */
const preferredStamp = (receipt: ReceiptRow, preferences: LinePreferences): string =>
  preferences === NO_LINE_PREFERENCES ? '' : (receipt.items ?? []).map((item) => preferences.of(receipt, item) ?? '').join(',');

/** moves when a row gets, loses or is asked about a receipt, when that is read, when its lines get an answer, and when
 *  the space comes to file such lines elsewhere */
const receiptStamp = (tied: TiedReceipt | undefined, preferences: LinePreferences): string =>
  tied && tied.how !== 'fits'
    ? [tied.how, ...tied.all.flatMap(({ receipt }) => [receipt.id, ...ANSWER_FIELDS.map((field) => receipt.fieldVersions[field] ?? ''), preferredStamp(receipt, preferences)])].join('|')
    : '';

export async function prepareSpaceMap(store: StorageBackend, spaceId: string, views: SpaceViews, rates: ReceiptRates): Promise<ReviewSuggestions> {
  return (await prepareSpace(store, spaceId, views, rates)).byTx;
}

async function prepareSpace(store: StorageBackend, spaceId: string, views: SpaceViews, rates: ReceiptRates): Promise<{ byTx: ReviewSuggestions; receipts: SeenReceipts }> {
  const all = await views(spaceId);
  const queue = all.filter(queued);
  if (queue.length === 0) return { byTx: {}, receipts: {} };
  const [accounts, outside, spaces, categories, doc, recurrings, events, memory, receipts, links, rederive, preferences, guessed] = await Promise.all([
    visibleAccounts(store, spaceId),
    outsideAccounts(store, spaceId),
    store.allRows('space'),
    store.allRows('category'),
    storedCatalogDoc(store),
    store.bySpace('recurring', spaceId),
    eventsOfSpace(store, spaceId),
    buildSpaceMerchantMemory(store, spaceId, views),
    attachableReceiptsOf(store, spaceId),
    store.bySpace('receiptLink', spaceId),
    txRederiver(store, spaceId),
    linePreferencesOf(store, spaceId),
    serverGuessed(store, spaceId, queue),
  ]);
  const visible = visibleCategoryRows(spaces, categories, spaceId);
  const cats = buildCatalog(visible.rows, visible.sharedScope, visible.hiddenMains, doc);
  const typeOf = new Map(accounts.map((a) => [a.id, a.type]));
  const liveRecurrings = recurrings.filter((r) => r.deleted === 0 && r.active === 1 && !!r.merchantKey);
  const spaceCurrency = spaces.find((s) => s.id === spaceId)?.currency ?? 'EUR';
  const liveEvents = new Set(events.filter((e) => e.deleted === 0 && e.archived !== 1).map((e) => e.id));
  const tied = await tiedReceipts(store, links, queue.map((tx) => tx.id));
  const tiedDays = queue.flatMap((tx) => (tied.get(tx.id)?.all ?? []).flatMap(({ receipt }) => rateDaysOf(receipt, tx.currency)));
  const foreign = await foreignMoney(store, receipts, queue, all, tiedDays, rates);
  for (const [txId, receipt] of fittingReceipts(queue.filter((tx) => !tied.has(tx.id)), receipts, foreign)) {
    const linkId = receiptLinkId(spaceId, receipt.id);
    tied.set(txId, { receipt, linkId, how: 'fits', all: [{ receipt, linkId }] });
  }

  const known = (catId: string) => catId !== UNCATEGORIZED_ID && cats.byId(catId).id === catId;
  const reading: LineReading = { known, preferences };
  const ctx: RowContext = { memory, scope: guessScope(cats, doc), titles: buildTitleMemory(all), cats, reading, accounts, reachable: [...accounts, ...outside.map((entry) => entry.account)], typeOf, liveRecurrings, spaceCurrency, liveEvents, tied, rederive, guessed, foreign };
  return {
    byTx: Object.fromEntries(queue.map((tx) => [tx.id, suggestRow(tx, ctx)])),
    receipts: Object.fromEntries(queue.map((tx) => [tx.id, receiptStamp(tied.get(tx.id), preferences)])),
  };
}

/** the receipt of a waiting row: the one it holds, the one the matcher asks about, or the one that fits it */
interface TiedReceipt {
  receipt: ReceiptRow;
  linkId: string;
  how: 'holds' | 'asked' | 'fits';
  /** #806: every receipt the row holds, by receipt day then id, as the payment's page lists them; else the one named above */
  all: readonly { receipt: ReceiptRow; linkId: string }[];
}

async function tiedReceipts(store: StorageBackend, links: readonly ReceiptLinkRow[], txIds: readonly string[]): Promise<Map<string, TiedReceipt>> {
  const asked = new Set(txIds);
  const joined = await linkedReceipts(store, links.filter((link) => [...linkedTxIds(link), link.proposedTxId].some((id) => !!id && asked.has(id))));
  const tied = new Map<string, TiedReceipt>();
  if (joined.length === 0) return tied;
  for (const txId of txIds) {
    const held = joined.filter((link) => isLinkedTo(link, txId)).sort((a, b) => a.date.localeCompare(b.date) || a.receiptId.localeCompare(b.receiptId));
    const links = held.length > 0 ? held : joined.filter((l) => proposedFor(l) === txId).slice(0, 1);
    const all = links.map((link) => ({ receipt: link.receipt, linkId: link.id }));
    if (all.length > 0) tied.set(txId, { ...all[0], how: held.length > 0 ? 'holds' : 'asked', all });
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
  rates: ReceiptRates,
): Promise<ForeignMoney | undefined> {
  const open = receipts.rows.filter((row) => !receipts.attachedTo.has(row.id));
  const days = [...new Set([...foreignReceiptDays(open, queue, AUTO_DAYS), ...tiedDays])];
  if (days.length === 0) return undefined;
  const convert = await rates(store, days);
  const near = expensesByCost(all.filter((tx) => !receipts.heldTxIds.has(tx.id)));
  return { convert, paymentsNear: (receipt) => near(receipt, convert) };
}

interface RowContext {
  memory: Awaited<ReturnType<typeof buildSpaceMerchantMemory>>;
  scope: GuessScope;
  titles: ReadonlyMap<string, string>;
  cats: DraftCatalog;
  /** a category this space's catalogue holds */
  reading: LineReading;
  accounts: Awaited<ReturnType<typeof visibleAccounts>>;
  /** the space's accounts, then the person's others: an account number names either */
  reachable: readonly AccountRow[];
  typeOf: ReadonlyMap<string, AccountType>;
  liveRecurrings: readonly RecurringRow[];
  /** the currency a recurring cost that names none is in */
  spaceCurrency: string;
  liveEvents: ReadonlySet<string>;
  tied: ReadonlyMap<string, TiedReceipt>;
  rederive: (row: SpaceTx) => SpaceTx;
  /** the rows that wear the server's keyword guess */
  guessed: ReadonlySet<string>;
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
  const guessed = ctx.guessed.has(row.id);
  const tx = beforeOwnFill(guessed ? withGuessedCategory(row) : row, ctx);
  const sourceType = ctx.typeOf.get(tx.accountId);
  const title = rememberedTitle(ctx.titles, tx);
  const prediction = predictTx({
    memory: ctx.memory,
    merchant: tx.merchant,
    titleOverride: tx.titleOverride || title,
    description: tx.description,
    amountCents: tx.amountCents,
    scope: ctx.scope,
    sourceAccountType: sourceType,
  });
  const own = ownCounterFor(tx, ctx.reachable);
  const composed = suggestDraft(tx, {
    cats: ctx.cats,
    accounts: ctx.accounts,
    sourceType,
    ownCounter: own && { id: own.id, type: own.type },
    prediction,
  });
  const key = merchantKey(tx.merchant);
  const counterType = composed.linkedAccountId ? ctx.typeOf.get(composed.linkedAccountId) : undefined;
  const debtPayment = counterType === 'loan' || counterType === 'mortgage' || specialCatType(composed.catId) === 'debtPayment';
  const recurring = debtPayment
    ? undefined // a debt payment is no recurring cost (user 2026-07-29)
    : ctx.liveRecurrings.find(
        // no rate book: the card's guess may be filled in by itself, so it names only a cost in the payment's own currency
        (r) => r.merchantKey === key && recurringAmountMatches({ amountCents: r.amountCents, currency: recurringCurrency(r, ctx.spaceCurrency) }, tx, null),
      );
  // the recurring cost owns its category (user rule 2026-07-28) — the card opens filed by it
  const draft = withRecurringCategory(composed, recurring, ctx.cats);
  const tied = ctx.tied.get(tx.id);
  // as on the card: the lines file what the draft leaves open, and a recurring cost with a category keeps its own
  const filing =
    recurring?.catId || !tied
      ? null
      : receiptsFiling({ ...draft, amountCents: tx.amountCents, currency: tx.currency }, tied.all.map(({ receipt }) => receipt), ctx.reading, ctx.foreign?.convert);
  const eventId = prediction?.eventId && ctx.liveEvents.has(prediction.eventId) ? prediction.eventId : undefined;
  return {
    // of the row as it is stored: that is what the card is asked for
    basis: storyBasis(row),
    draft,
    title,
    overGuess: guessed || undefined,
    predictedCatId: prediction?.catId,
    source: prediction?.source,
    evidence: prediction?.evidence,
    eventId,
    recurringId: recurring?.id,
    receiptId: tied?.how === 'fits' ? tied.receipt.id : undefined,
    proposalId: tied?.how === 'asked' ? tied.linkId : undefined,
    fill: fillOf(row, filing ? withCats(draft, filing.cats) : draft, counterType, recurring?.id, eventId),
    filing: filing && tied ? tied.all.map(({ linkId }, at) => ({ linkId, picks: filing.picks[at] })) : undefined,
  };
}

export interface SuggestPassOutcome {
  prepared: number;
  rows: number;
}

/** how one pass prepares: `spaceIds` (absent = every space), the names it must prepare whatever their inputs say
 *  (`always`), who hears what was prepared, the rows it reads and the rates of a receipt in another currency */
export interface PassHow {
  spaceIds?: readonly string[];
  always: readonly string[];
  preparedIds?: string[];
  views: SpaceViews;
  rates: ReceiptRates;
  /** false: prepared without all the page knows (the service worker has no rates): the page's next pass prepares it again */
  whole: boolean;
}

// a space asked for BY NAME is always prepared: the asker (the review after a Confirm) knows the memory moved.
// `always` carries the names into a pass over every space: the scheduler folds a named ask into such a pass.
// Any other space prepared on today's inputs and speaking for every row in its review is left alone (#554).
// `preparedIds` hears which spaces were prepared (the fill writes only those), `views` shares the pass's row reads
export async function preparePass(store: StorageBackend, { spaceIds, always, preparedIds, views, rates, whole }: PassHow): Promise<SuggestPassOutcome> {
  const spaces = (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind && (!spaceIds || spaceIds.includes(s.id)));
  const { inputs } = await fingerprints(store);
  const outcome: SuggestPassOutcome = { prepared: 0, rows: 0 };
  for (const space of spaces) {
    const stored = (await store.metaGet(keyFor(space.id)))?.value as StoredSuggestions | undefined;
    const current = !spaceIds && !always.includes(space.id) && stored?.v === VERSION && stored.inputs === inputs;
    if (current && (await speaksForAll(store, space.id, stored.byTx, (await views(space.id)).filter(queued)))) continue;
    const { byTx, receipts } = await prepareSpace(store, space.id, views, rates);
    await store.metaPut(keyFor(space.id), { v: VERSION, inputs: whole ? inputs : undefined, byTx } satisfies StoredSuggestions);
    await store.metaPut(receiptsKey(space.id), receipts);
    preparedIds?.push(space.id);
    outcome.prepared += 1;
    outcome.rows += Object.keys(byTx).length;
  }
  return outcome;
}

async function speaksForAll(store: StorageBackend, spaceId: string, map: ReviewSuggestions, queue: readonly SpaceTx[]): Promise<boolean> {
  const guessed = await serverGuessed(store, spaceId, queue);
  return queue.every((tx) => {
    const suggestion = suggestionFor(map, tx);
    return !!suggestion && !!suggestion.overGuess === guessed.has(tx.id);
  });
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
    inputs.push(`${space.id}:${eventCount}:${links.length}:${tickedIn(space, MAINS_OFF_SET).join(',')}`);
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
  inputs.push(`k:${(await storedCatalogDoc(store))?.version ?? ''}`);
  return { inputs: `v${VERSION}|${inputs.join('|')}`, rows: rows.join('|') };
}

/** every bank sync moves these, and no suggestion reads them */
const BALANCE_FIELDS: ReadonlySet<string> = new Set(['balanceCents', 'balanceAsOf']);
const NO_FIELDS: ReadonlySet<string> = new Set();

/** the rows' field stamps folded order-free: any write to any field — a tombstone too — moves it */
function stampOf(rows: readonly (SyncEnvelope & { id: string })[], skip: ReadonlySet<string> = NO_FIELDS): string {
  let digest = 0;
  for (const row of rows) {
    for (const [field, version] of Object.entries(row.fieldVersions ?? {})) {
      if (!skip.has(field)) digest ^= fnv1a(`${row.id}|${field}|${version}`);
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
    const preferences = await linePreferencesOf(store, space.id);
    if (txIds.some((txId) => receiptStamp(tied.get(txId), preferences) !== seen[txId])) moved.push(space.id);
  }
  return moved;
}

