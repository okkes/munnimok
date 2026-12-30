import { localDate } from '@/domain/periods';
import { ChoiceMark, MARK_TARGET } from '@/ui/ChoiceMark';
import { SelectAllRow } from '@/ui/SelectAllRow';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useSpaceAccount, useSpaceAccounts, useSpaceHistoryTransactions, useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import { writeTxTransform } from '@/db/joined';
import { useCounterAccounts } from '@/application/accounts';
import type { TxTransformFields } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { useReviewedSettle } from './useReviewedSettle';
import { BulkLinkWalk, ReviewReimbRow, useReviewReimbursements } from './ReviewReimbursements';
import { useReviewReceiptLines } from './useReviewReceiptLines';
import { requestReviewSuggestions, suggestionFor, useReviewSuggestions } from '@/application/reviewSuggestions';
import type { ReviewSuggestion, ReviewSuggestions } from '@/application/reviewSuggestions';
import { fileRememberedCounter, storyBasis } from '@/domain/reviewSuggest';
import { linkAsEntry, linkedTxIds, useProposedMatches, useTxReceiptEntries } from '@/application/receiptLinks';
import { useReceiptConverter } from '@/application/receiptMatching';
import { useAttachableReceipts } from '@/application/connections';
import type { AttachableReceipts } from '@/application/connections';
import { isTwin, logReceiptNotes, receiptLinkOpsIn, useReceiptOps } from '@/application/receipts';
import type { ReceiptNote } from '@/application/receipts';
import { attachedElsewhere, candidatesFor, describeTxFor, markedGap, markedSum, receiptName, suggestionsFor } from '@/features/shopping/receiptPick';
import { ReceiptPickSheet } from '@/features/shopping/ReceiptPickSheet';
import { ReceiptPeekSheet } from '@/features/shopping/ReceiptPeekSheet';
import { receiptFigureText } from '@/features/shopping/ReceiptFigure';
import { receiptStateText } from '@/features/shopping/ReceiptState';
import { useReceiptCurrencyOf } from '@/features/shopping/useReceiptCurrency';
import { knownTotal, receiptSetFor } from '@/domain/storeReceipts';
import type { ConvertOnDay } from '@/domain/storeReceipts';
import { ReceiptShotsStep, useReceiptShots } from '@/features/shopping/ReceiptShots';
import { OfferedTwinNote } from '@/features/shopping/ReceiptDuplicate';
import { BulkReceiptQueue } from '@/features/shopping/BulkReceiptQueue';
import { receiptsToVerify } from '@/features/shopping/receiptWalk';
import { useRecurringOps, useRecurrings } from '@/application/recurring';
import { useEvents } from '@/application/events';
import { EventFormSheet } from '@/features/events/EventsScreen';
import { EventPickList } from '@/features/events/EventPickList';
import { RecurringFormSheet, formFromTx } from '@/features/recurring/RecurringFormSheet';
import type { FormState as RecurringFormState } from '@/features/recurring/RecurringFormSheet';
import { merchantKey } from '@/domain/merchantKey';
import { draftReady, initDraft, withCategory, withCats, withKind, withLinkedAccount, withSplits, withType } from '@/domain/reviewDraft';
import { EXPECTED_REIMBURSE_ID, RECEIVED_REIMBURSE_ID, REIMBURSED_ID, UNCATEGORIZED_ID, isMovementCat, specialCatType } from '@/domain/categories';
import { stillOwnFill } from '@/domain/autoFill';
import { directionOfTx } from '@/domain/categoryRules';
import { accountStamp, counterTypesFor, pickedCounterCat } from '@/domain/txType';
import { partNetCents } from '@/domain/reimbursement';
import { defaultFamilyFor } from '@/domain/defaultAccounts';
import type { DefaultFamily } from '@/application/defaultAccounts';
import { hapticNotify } from '@/lib/platform';
import { measure } from '@/lib/perf';
import { StruckGross, TxRow } from '@/ui/TxRow';
import { fetchSettlementCandidates, settlementFor } from '@/features/splits/settlementCandidates';
import type { SettlementCandidate } from '@/features/splits/settlementCandidates';
import { useSession } from '@/app/session';
import type { DraftCatalog, ReviewDraft } from '@/domain/reviewDraft';
import type { AccountType, EventRow, LinkedReceipt, ReceiptRow, RecurringEvery, RecurringRow, TxSplit, TxSplitCat, TxType } from '@/db/types';
import { useQuery } from '@/db/useQuery';
import { setChooserLoanPrefill } from '@/features/accounts/AddAccountChooser';
import { resolveSplitsFor, splitsArePct } from '@/domain/splits';
import { partsForSibling } from '@/domain/txSlices';
import { cardRowGates } from './cardRows';
import { canBeRecurringCost, recurringCurrency } from '@/domain/recurring';
import { LOCALES, useLang } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import { loanOwedOf, overpaidByPayment, wouldOverpayCents } from '@/application/loanBalance';
import { useData } from '@/app/data';
import { logActivity } from '@/application/activity';
import { letCounterGo, pairWithExistingRow, releasePeerLeg } from '@/application/counterPair';
import { linkWalkTargets, takesMovement } from '@/features/transactions/similarRows';
import { clearCounterPayments, clearCounterRow, showsFundedPurchases } from '@/domain/counterMatch';
import { CatSaid } from '@/features/categories/CatSaid';
import { catParts, useCategories } from '@/features/categories/useCategories';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import { centsToInput, fieldCents, fmtCents } from '@/lib/money';
import { settleCounterEntry } from '@/application/counterEntry';
import { legInOtherCurrency } from '@/application/mirrorMint';
import { txAsStored } from '@/application/txRecord';
import { useRateBook } from '@/application/fxBook';
import { suggestCounter } from '@/domain/counterAmount';
import type { RateBook } from '@/domain/fx';
import { isOwnMint } from '@/domain/feedIds';
import { CounterAmountField } from '@/ui/CounterAmountField';
import { cleanBankText, orDefaultLabel, txTitle } from '@/lib/text';
import { HelpButton } from '@/features/help/HelpButton';
import { IntroCard } from '@/features/help/IntroCard';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Chip } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { EntryReviewRow } from '@/features/transactions/EntryLinkSection';
import { SplitEditorSheet } from '@/features/transactions/SplitEditorSheet';
import { HeldNote } from '@/features/transactions/TurnHeldNote';
import { CatsSheet, catsAroundSingle, partCatsApplyPatch } from '@/features/transactions/PartCatsSheet';
import { TitleSearchButton } from '@/features/transactions/TitleSearch';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useCanEdit } from '@/app/useCanEdit';
import type { CatsApplyEntry } from '@/features/transactions/PartCatsSheet';
import { RecurringVisual, cadenceLabel } from '@/features/recurring/RecurringVisual';
import { TX_TYPE_VISUAL } from '@/features/transactions/TxTypeSheet';
import { BulkCounterQueue, CounterMatchSheet, CounterpartySheet } from '@/features/transactions/TxKindSheet';
import { setReviewReturn, takeReviewReturn } from './reviewReturn';
import { AUTO_DAYS, AUTO_STAGE, cardReceipts, receiptSettlement, sheetMarks, stageOf } from './reviewReceipt';
import type { ReceiptStage } from './reviewReceipt';
import { keepFiledPicks, useReceiptFiled } from './useReceiptFiled';

// the height of a full card: a title, two description lines, every row, the notes and the bulk strip under it
const CARD_ROOM_MD = 'md:min-h-[594px]';

const REASON_KEYS = {
  history: 'review.reasonHistory',
  'history-amount': 'review.reasonAmount',
  keyword: 'review.reasonKeyword',
} as const;

function cardReason(filedByReceipt: boolean, shown: ReviewSuggestion | undefined, t: ReturnType<typeof useLang>['t']): string | null {
  if (filedByReceipt) return t('receiptcats.autoNote');
  return shown?.source ? t(REASON_KEYS[shown.source], { n: shown.evidence ?? 1 }) : null;
}

// the card's counterparty row: detach resets the category too, counterparty and category are one fact (#228)
function buildCounterRowDoors(args: {
  draft: ReviewDraft | null;
  locked: boolean;
  amountCents: number | undefined;
  cats: DraftCatalog;
  setCounterAskCat: (v: string | null) => void;
  counterFallback: { current: ReviewDraft | null };
  setCounterOpen: (v: boolean) => void;
  counterChosen: { current: boolean };
  setStagedDraft: (d: ReviewDraft) => void;
}): { onEdit?: () => void; onDetach?: () => void } {
  const { draft } = args;
  if (!draft || args.locked) return {};
  const onEdit = () => {
    args.setCounterAskCat(draft.catId && specialCatType(draft.catId) ? draft.catId : null);
    args.counterFallback.current = null;
    args.setCounterOpen(true);
  };
  const onDetach = draft.linkedAccountId
    ? () => {
        args.counterChosen.current = true;
        args.setStagedDraft({ ...withKind(draft, 'standard', args.amountCents ?? 0, args.cats), catId: undefined });
      }
    : undefined;
  return { onEdit, onDetach };
}

// held while the card is up: a finishing pass must not reshuffle it; a row changed elsewhere no longer matches
function useCardSuggestion(tx: SpaceTx | undefined, map: ReviewSuggestions | undefined): ReviewSuggestion | undefined {
  const held = useRef<{ txId?: string; value?: ReviewSuggestion }>({});
  const current = held.current;
  const stillHolds = current.txId === tx?.id && !!current.value && !!tx && current.value.basis === storyBasis(tx);
  if (!stillHolds) held.current = { txId: tx?.id, value: suggestionFor(map, tx) };
  return held.current.value;
}

const unpreparedStates = (queue: readonly SpaceTx[] | undefined, map: ReviewSuggestions | undefined): string[] =>
  (queue ?? []).filter((item) => !suggestionFor(map, item)).map((item) => `${item.id}:${storyBasis(item)}`);

function askOnce(asked: Set<string>, states: readonly string[]): boolean {
  const fresh = states.some((state) => !asked.has(state));
  for (const state of states) asked.add(state);
  return fresh;
}

function progressState(initial: number | null, queueLen: number | undefined, skippedCount: number) {
  const total = initial ?? 1;
  const confirmed = initial === null ? 0 : Math.max(0, initial - (queueLen ?? 0));
  const done = confirmed + skippedCount;
  return {
    progress: initial ? done / initial : 0,
    sub: (queueLen ?? 0) > 0 ? `${Math.min(done + 1, total)} / ${total}` : undefined,
  };
}

function replacing<K extends string, T>(key: K, next: T | undefined, had: boolean): Partial<Record<K, T>> {
  if (next !== undefined) return { [key]: next } as Partial<Record<K, T>>;
  // explicit null clears the synced field (undefined would be dropped)
  return had ? ({ [key]: null } as unknown as Partial<Record<K, T>>) : {};
}

async function pairReviewPicks(
  deps: { store: ReturnType<typeof useData>['store']; repo: ReturnType<typeof useData>['repo']; spaceId: string },
  tx: SpaceTx,
  pickedPeerTxId: string | undefined,
  partPeers: readonly TxSplit[],
): Promise<void> {
  if (pickedPeerTxId) await pairWithExistingRow(deps.store, deps.repo, deps.spaceId, tx, pickedPeerTxId);
  for (const part of partPeers) {
    await pairWithExistingRow(
      deps.store,
      deps.repo,
      deps.spaceId,
      { id: tx.id, accountId: tx.accountId, amountCents: (tx.amountCents < 0 ? -1 : 1) * Math.abs(part.amountCents) },
      part.transferPeerId!,
    );
  }
}

// the leg's amount wears the LEG's currency: a $35.88 PayPal leg read as €35.88 next to its €32.63 debit
function counterTxFaceFor(
  peer: SpaceTx | undefined,
  bankFed: boolean,
  currency: string,
  lang: ReturnType<typeof useLang>['lang'],
  t: ReturnType<typeof useLang>['t'],
): string {
  if (peer) return `${txTitle(peer)} · ${fmtCents(peer.amountCents, peer.currency || currency, lang)}`;
  return t(bankFed ? 'review.counterAwaitFeed' : 'review.counterWillCreate');
}

export const partRecurringPrefill = (tx: SpaceTx, part: TxSplit | undefined, lang: Lang): RecurringFormState => {
  const base = formFromTx({ ...tx, amountCents: part?.amountCents ?? tx.amountCents }, lang);
  const withCat = { ...base, catId: stagedRealCatId(part?.catId) };
  return part?.label ? { ...withCat, name: part.label } : withCat;
};

const stagedRealCatId = (catId: string | undefined): string | undefined =>
  catId && catId !== UNCATEGORIZED_ID ? catId : undefined;

// the field has a border (border-box): the frame's two edges ride on top of the content-only scrollHeight
const autoGrowNotes = (el: HTMLTextAreaElement): void => {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
};

/** the card's note and each part's: one line that grows while typed */
function CardNotesRow({
  value,
  testId,
  className,
  onChange,
  onBlur,
}: Readonly<{ value: string; testId: string; className: string; onChange: (value: string) => void; onBlur?: (value: string) => void }>) {
  const { t } = useLang();
  return (
    <div className={`flex w-full items-start gap-2.5 py-2.5 ${className}`}>
      <Icon name="note-text-outline" size={18} color="var(--m-ink-3)" style={{ marginTop: 8 }} />
      <textarea
        data-testid={testId}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          autoGrowNotes(e.currentTarget);
        }}
        onBlur={onBlur ? (e) => onBlur(e.target.value) : undefined}
        placeholder={t('tx.notesPlaceholder')}
        rows={1}
        className="min-w-0 flex-1 resize-none rounded-input border border-line bg-surface px-3 py-2 text-[14px] leading-snug text-ink outline-none placeholder:text-ink-3"
      />
      <span className="text-[11px] text-ink-3" style={{ marginTop: 10 }}>{t('tx.notes')}</span>
    </div>
  );
}

/** near-monthly = every gap 25–35 days; anything else stays unguessed */
export function guessCadence(dates: readonly string[]): RecurringEvery | undefined {
  const stamps = [...new Set(dates)].sort((a, b) => a.localeCompare(b)).map((d) => Date.parse(d));
  if (stamps.length < 2) return undefined;
  const dayMs = 86_400_000;
  const monthly = stamps.slice(1).every((ms, i) => {
    const gap = Math.round((ms - stamps[i]) / dayMs);
    return gap >= 25 && gap <= 35;
  });
  return monthly ? 'month' : undefined;
}

const partSignedCents = (containerCents: number, partAbsCents: number): number =>
  (containerCents < 0 ? -1 : 1) * partAbsCents;

// pointing at ONE existing row is specific to its card: a standing bulk offer asks first, then stands down (#237)
const stageWithBulkWarning = (
  similarCount: number,
  stage: () => void,
  warn: (ask: { n: number; stage: () => void }) => void,
): void => {
  if (similarCount > 0) warn({ n: similarCount, stage });
  else stage();
};

const shownCard = (held: SpaceTx | null, remaining: SpaceTx[] | undefined): SpaceTx | undefined =>
  held ?? remaining?.[0];

// a container carries no note of its own
/** #814: a Confirm that links money that came in brings its ticked similar rows up to be linked too */
function linkWalkFor(container: boolean, staged: boolean, rows: SpaceTx[] | undefined, tx: SpaceTx, bulk: readonly SpaceTx[]): SpaceTx[] {
  if (!container || !staged) return [];
  const ticked = new Set(bulk.map((item) => item.id));
  return linkWalkTargets(rows, tx).filter((item) => ticked.has(item.id));
}

function stagedNoteFor(noteDraft: string | null, container: boolean, current: string | undefined): string | undefined {
  const staged = noteDraft?.trim();
  if (!container || staged === undefined) return undefined;
  return staged === (current ?? '') ? undefined : staged;
}

const rowOff = (enabled: boolean): string => (enabled ? '' : ' opacity-50');

// a stamped account's parts name no counterparty (R1)
function partRowGates(part: TxSplit, rowType: TxType, counter: { type: AccountType } | undefined, lockedKind: boolean, moneyIn: boolean) {
  const gates = cardRowGates(
    { catId: part.catId, txType: part.txType ?? rowType },
    { recurringOwnsCategory: false, loanCounter: counter?.type === 'loan' || counter?.type === 'mortgage', moneyIn },
  );
  return { ...gates, counter: gates.counter && !lockedKind };
}

// the ring draws INSET: the card's overflow-hidden clipped a box-edge ring at both sides (#316)
const counterRowRing = (required: boolean | undefined): string =>
  required ? ` rounded-lg${blockerRing(true)} ring-inset` : '';

function counterValueTone(required: boolean | undefined, linkedAccountId: string | undefined): string {
  if (required) return 'text-negative';
  return linkedAccountId ? '' : 'text-ink-3';
}

const heldDeckProps = (held: boolean): { marker: '1' | undefined; inertCls: string } =>
  held ? { marker: '1', inertCls: ' pointer-events-none' } : { marker: undefined, inertCls: '' };

function queuedCounterBulk(
  pickedPeer: { txId: string; linkedId: string } | null,
  bulk: SpaceTx[],
  draft: ReviewDraft,
  accounts: readonly { id: string; name: string }[] | undefined,
  recurringId: string | undefined,
  eventId: string | undefined,
  note: string | undefined,
): { items: SpaceTx[]; draft: ReviewDraft; recurringId?: string; eventId?: string; note?: string; target: { id: string; name: string } } | null {
  if (!pickedPeer || bulk.length === 0 || !draft.linkedAccountId) return null;
  const linkedId = draft.linkedAccountId;
  return {
    items: bulk,
    draft,
    recurringId,
    eventId,
    note,
    target: { id: linkedId, name: accounts?.find((a) => a.id === linkedId)?.name ?? '' },
  };
}

// reads the whole space again (Confirm stalled 3–4 s): runs idle, off the tap's path; idempotent
function runWhenIdle(task: () => void): void {
  const host = globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
  if (typeof host.requestIdleCallback === 'function') host.requestIdleCallback(task, { timeout: 2_000 });
  else setTimeout(task, 600);
}

function logConfirmActivity(
  deps: { store: ReturnType<typeof useData>['store']; repo: ReturnType<typeof useData>['repo']; spaceId: string },
  tx: SpaceTx,
  picked: boolean,
  bulkLen: number,
): void {
  const bulkN = picked ? 0 : bulkLen;
  void logActivity(deps.store, deps.repo, deps.spaceId, 'review', bulkN ? `${txTitle(tx)} +${bulkN}` : txTitle(tx));
}

const resetPickDoor = (bankFed: boolean, wantBank: boolean, clear: () => void): (() => void) | undefined =>
  bankFed === wantBank ? clear : undefined;

// the split's Done drops imported/predicted categories like hand-picked ones: read the visible story (#330)
const splitWouldReset = (args: {
  draft: ReviewDraft | null;
  staged: ReviewDraft | null;
  recurringId: string | undefined;
  eventPick: string | null;
  note: string;
  reimbStaged: boolean;
}): boolean =>
  args.staged !== null ||
  args.reimbStaged ||
  args.recurringId !== undefined ||
  args.eventPick !== null ||
  args.note.trim() !== '' ||
  !!args.draft?.cats?.length ||
  !!args.draft?.splits?.length ||
  !!args.draft?.linkedAccountId ||
  (!!args.draft?.catId && args.draft.catId !== UNCATEGORIZED_ID);

// a STORED pair is the person's to change: the tap re-points or releases it on confirm; none on a funding pot
function counterTxDescriptor(
  tx: SpaceTx | undefined,
  counterAcct: { type: AccountType } | undefined,
  peer: SpaceTx | undefined,
  bankFed: boolean,
  lang: ReturnType<typeof useLang>['lang'],
  t: ReturnType<typeof useLang>['t'],
  onEdit: () => void,
): { face: string; onEdit?: () => void } | undefined {
  if (!tx || !counterAcct || counterAcct.type === 'funding') return undefined;
  const face = counterTxFaceFor(peer, bankFed, tx.currency, lang, t);
  return { face, onEdit };
}

/** #802: a receipt stays the card's while it is on no payment yet (suggested, asked about) or on this one (being
 *  attached, attached): the list of receipts says so before the card's own read of its attachment does */
function holdsReceipt(receipts: AttachableReceipts | undefined, txId: string, receiptId: string): boolean {
  if (!receipts) return true;
  const on = receipts.attachedTo.get(receiptId);
  return on ? on.includes(txId) : receipts.rows.some((row) => row.id === receiptId);
}

/** #802: the walk asks what each similar card would have asked, munni's own answers included: a receipt the matcher put on
 *  a sibling that still waits (`auto`) — even one the fill pass took from a proposal a moment before — is asked about
 *  like the proposal it was. Read before the bulk writes, while the siblings still wait */
async function walkedReceipts(store: StorageBackend, spaceId: string, bulk: readonly SpaceTx[], asked: readonly SpaceTx[]): Promise<SpaceTx[]> {
  const waiting = new Set(bulk.filter((tx) => tx.needsReview === 1).map((tx) => tx.id));
  const ids = new Set(asked.map((tx) => tx.id));
  for (const link of await store.bySpace('receiptLink', spaceId)) {
    if (link.deleted === 0 && link.auto === 1) for (const txId of linkedTxIds(link)) if (waiting.has(txId)) ids.add(txId);
  }
  return bulk.filter((tx) => ids.has(tx.id));
}

async function writeConfirmation(args: {
  tx: SpaceTx;
  draft: ReviewDraft;
  recurringId: string | undefined;
  eventId: string | undefined;
  /** #324 (user): the staged note — undefined leaves the row's own alone */
  note?: string;
  bulk: SpaceTx[];
  /** the confirm's set: the card and its similar rows are written in it */
  set: Repo;
  pairPeerId?: string;
  /** a stored pair released on the card: the row forgets its peer; the peer leg was released beforehand */
  releasePeer?: boolean;
  /** #745: a similar row's own plain other side, by row id — it rides that row's write like the card's does */
  bulkPeers?: ReadonlyMap<string, string>;
  spaceId: string;
  rows: SpaceTx[] | undefined;
}): Promise<void> {
  const { draft } = args;
  // cleared fields on a tx that had them need an explicit null; a landed split always writes cats null so the
  // container is version-stamped and its parts never read as legacy slices on a fresh device (#211)
  const splitsField = replacing('splits', draft.splits?.length ? draft.splits : undefined, !!args.tx.splits?.length);
  const draftCatEntries = draft.cats?.length ? draft.cats : undefined;
  const catsField = draft.splits?.length
    ? { cats: null as never }
    : replacing('cats', draftCatEntries, !!args.tx.cats?.length);
  const linkField = replacing('linkedAccountId', draft.linkedAccountId, !!args.tx.linkedAccountId);
  // confirm logs its own richer 'review' line (with bulk count)
  await writeTxTransform(args.set, args.tx, {
    catId: draft.catId,
    needsReview: 0,
    ...splitsField,
    ...catsField,
    ...linkField,
    // a pick-existing peer rides the SAME write: the choke sees the incoming peer and mints nothing (#237)
    ...peerWriteFor(args.pairPeerId, args.releasePeer),
    ...replacing('recurringId', args.recurringId, !!args.tx.recurringId),
    ...replacing('eventId', args.eventId, !!args.tx.eventId),
    ...(args.note !== undefined ? { notes: args.note } : {}),
  });
  for (const item of args.bulk) {
    const fields: TxTransformFields = bulkFieldsFor(item, draft, args.recurringId, args.eventId, args.note);
    // #814: a decision that names no account ends a similar row's own, as it ends the card's; a split's parts carry theirs
    const freed = draft.linkedAccountId || draft.splits?.length ? {} : await letCounterGo(args.set, args.spaceId, item, args.rows);
    await writeTxTransform(args.set, item, { ...freed, ...fields, ...peerWriteFor(args.bulkPeers?.get(item.id), false) });
  }
}

/** #745: without a pick of the person's own, each similar row takes its own plain other side along — on a wallet's
 *  feed only, where a payment of the same amount is the other side */
function bulkCounterPeers(args: {
  picked: boolean;
  walletFeed: boolean;
  counterAcct: { id: string; type: AccountType } | undefined;
  rows: SpaceTx[] | undefined;
  bulk: SpaceTx[];
  cardPeerId: string | undefined;
}): Map<string, string> {
  const { counterAcct } = args;
  if (args.picked || !args.walletFeed || !counterAcct || counterAcct.type === 'funding') return new Map();
  const taken = args.cardPeerId ? [args.cardPeerId] : [];
  return clearCounterPayments(args.rows ?? [], counterAcct.id, args.bulk, taken);
}

async function pairBulkPeers(
  deps: { store: ReturnType<typeof useData>['store']; repo: ReturnType<typeof useData>['repo']; spaceId: string },
  bulk: readonly SpaceTx[],
  peers: ReadonlyMap<string, string>,
  rows: SpaceTx[] | undefined,
): Promise<void> {
  for (const item of bulk) {
    const peerId = peers.get(item.id);
    if (peerId) await pairWithExistingRow(deps.store, deps.repo, deps.spaceId, item, peerId, rows);
  }
}

function peerWriteFor(pairPeerId: string | undefined, releasePeer: boolean | undefined): { transferPeerId?: string } {
  if (pairPeerId) return { transferPeerId: pairPeerId };
  // an explicit null clears the stored pointer (the transform's write shape, as the detail screen does it)
  return releasePeer ? { transferPeerId: null as never } : {};
}

/** a stored pair re-pointed, released or orphaned lets its old peer leg go first */
function pairReleasePlan(
  tx: Pick<SpaceTx, 'transferPeerId'>,
  draft: Pick<ReviewDraft, 'linkedAccountId'>,
  pickedPeer: { txId: string } | null,
  releaseStored: boolean,
): { releasePeer: boolean; pairNew: string | undefined } {
  const repointed = !!pickedPeer && pickedPeer.txId !== tx.transferPeerId;
  const releasePeer = !!tx.transferPeerId && (releaseStored || repointed || !draft.linkedAccountId);
  const pairNew = pickedPeer && (repointed || !tx.transferPeerId) ? pickedPeer.txId : undefined;
  return { releasePeer, pairNew };
}

function ReviewReceiptRow({
  row,
  onLook,
  onAsk,
  testIdPrefix = 'review-receipt',
  label,
  inDeck = false,
}: Readonly<{
  row: ReturnType<typeof receiptRowFor>;
  onLook: (receipt: ReceiptRow) => void;
  onAsk: () => void;
  testIdPrefix?: string;
  label?: string;
  /** a split part's card: its rows sit closer to the edge */
  inDeck?: boolean;
}>) {
  const { t } = useLang();
  const { receipt } = row;
  const edge = inDeck ? 'px-3' : 'px-4';
  // #786: one target: a receipt on the row is shown first, with the way to another one on its sheet; none opens the list
  return (
    <button
      data-testid={`${testIdPrefix}-row`}
      onClick={() => (receipt ? onLook(receipt) : onAsk())}
      className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent py-2.5 ${edge} text-left text-[14px] text-ink`}
    >
      <Icon name="receipt-text-outline" size={18} color={row.asks ? 'var(--m-accent-deep)' : 'var(--m-ink-3)'} />
      {/* the line wraps between its facts and cuts none: an order's state at its end is what says it is no purchase yet */}
      <span className={`min-w-0 flex-1 leading-snug break-words ${receipt || row.asks ? '' : 'text-ink-3'}`}>
        {row.facts.map((fact, i) => (
          <span key={fact} className={i ? 'whitespace-nowrap' : undefined}>
            {i < row.facts.length - 1 ? `${fact} · ` : fact}
          </span>
        ))}
      </span>
      <span className="text-[11px] text-ink-3">{label ?? t('receipt.title')}</span>
      <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />
    </button>
  );
}

/** #542: the row stands on every card so a photo can always be added; `receipt` is what a tap on it shows (#786) */
function receiptRowFor(
  state: {
    attached: readonly ReceiptRow[];
    proposal: LinkedReceipt | undefined;
    stage: ReceiptStage;
    auto: ReceiptRow | null;
  },
  currencyOf: (receipt: ReceiptRow) => string | undefined,
  money: { currency: string; convert: ConvertOnDay },
  lang: ReturnType<typeof useLang>['lang'],
  t: ReturnType<typeof useLang>['t'],
): { facts: string[]; receipt?: ReceiptRow; asks: boolean } {
  const { attached, proposal, stage, auto } = state;
  const name = (r: ReceiptRow) => {
    const who = receiptName(r, t('receipt.sourcePhoto'));
    const shownIn = currencyOf(r);
    const figure = shownIn ? receiptFigureText(knownTotal(r), r.totalSure, shownIn, lang, t) : '';
    return [who, figure, receiptStateText(r.orderState, t)].filter(Boolean);
  };
  // #806: several receipts are named by their count and sum; a tap opens the sheet that lists them
  const many = (rows: readonly ReceiptRow[]) => {
    const count = t('receipt.markedN', { n: rows.length });
    const sum = markedSum(rows, money.currency, money.convert);
    if (sum !== null) return [count, fmtCents(sum, money.currency, lang)];
    return [t(markedGap(rows, money.currency, money.convert) === 'rate' ? 'receipt.markedNoRate' : 'receipt.markedUnknown', { count })];
  };
  const none = { facts: [t('review.receiptNone')], asks: false };
  if (stage.kind === 'picked') {
    const [only] = stage.receipts;
    return stage.receipts.length > 1 ? { facts: many(stage.receipts), asks: true } : { facts: name(only), receipt: only, asks: true };
  }
  if (stage.kind === 'none') return none;
  if (attached.length > 1) return { facts: many(attached), asks: false };
  if (attached.length === 1) return { facts: name(attached[0]), receipt: attached[0], asks: false };
  if (proposal) {
    const asked = linkAsEntry(proposal).data;
    return { facts: [...name(asked), t('receipts.proposedBadge')], receipt: asked, asks: true };
  }
  return auto ? { facts: [...name(auto), t('review.receiptAuto')], receipt: auto, asks: true } : none;
}

/** % entries rescale to the sibling's amount; exact euros travel only when the sum still fits */
function catsForSibling(item: SpaceTx, entries: TxSplitCat[]): TxSplitCat[] | undefined {
  if (entries.every((e) => e.pct != null)) {
    const resolved = resolveSplitsFor(item.amountCents, entries.map((e) => ({ catId: e.catId, amountCents: 0, pct: e.pct })));
    return resolved.map((s) => ({ catId: s.catId, amountCents: Math.abs(s.amountCents), ...(s.pct !== undefined ? { pct: s.pct } : {}) }));
  }
  const sum = entries.reduce((total, e) => total + e.amountCents, 0);
  return sum === Math.abs(item.amountCents) ? entries.map((e) => ({ catId: e.catId, amountCents: e.amountCents })) : undefined;
}

/** the whole decision rides to every sibling; a partition travels whole: parts clear a spread and vice versa (#211) */
function bulkFieldsFor(item: SpaceTx, draft: ReviewDraft, recurringId: string | undefined, eventId: string | undefined, note?: string) {
  // a sibling's copy must never point at the same existing row (#237)
  const splits = draft.splits?.length
    ? partsForSibling(item.amountCents, draft.splits).map((s) => ({ ...s, transferPeerId: undefined }))
    : undefined;
  const catEntries = !splits && draft.cats?.length ? catsForSibling(item, draft.cats) : undefined;
  const linkedId = draft.linkedAccountId;
  return {
    catId: draft.catId,
    needsReview: 0 as const,
    ...(splits ? { splits, cats: null as never } : {}),
    ...(catEntries ? { cats: catEntries, ...(item.splits?.length ? { splits: null as never } : {}) } : {}),
    ...(linkedId ? { linkedAccountId: linkedId } : {}),
    ...(recurringId && canBeRecurringCost(item.amountCents) ? { recurringId } : {}),
    ...(eventId ? { eventId } : {}),
    // an untouched or emptied note never blanks a sibling's own note
    ...(note ? { notes: note } : {}),
  };
}

/** an incoming settlement is money from a person, not an account: transfer is strictly account-to-account (R2) */
function stageAsSettlement(draft: ReviewDraft, cats: ReturnType<typeof useCategories>): ReviewDraft {
  return withCategory(withType({ ...draft, linkedAccountId: undefined }, 'income', cats), RECEIVED_REIMBURSE_ID, cats);
}

const partAt = (parts: readonly TxSplit[], index: number | null): TxSplit | undefined =>
  index === null ? undefined : parts[index];

function partCounterTxFaceOf(
  part: TxSplit,
  counterAcct: { type: AccountType; source?: string } | undefined,
  allTxs: readonly SpaceTx[] | undefined,
  currency: string,
  lang: ReturnType<typeof useLang>['lang'],
  t: ReturnType<typeof useLang>['t'],
): string | undefined {
  if (!counterAcct || counterAcct.type === 'funding') return undefined;
  const peer = part.transferPeerId ? allTxs?.find((r) => r.id === part.transferPeerId) : undefined;
  return counterTxFaceFor(peer, (counterAcct.source ?? 'manual') !== 'manual', currency, lang, t);
}

function partCounterAsk(
  part: TxSplit | undefined,
  ledger: AccountType | undefined,
  direction: 'debit' | 'credit',
): { defaultFamily?: DefaultFamily; counterTypes?: readonly AccountType[] } {
  if (!part || !specialCatType(part.catId)) return {};
  return { defaultFamily: defaultFamilyFor(part.catId) ?? undefined, counterTypes: counterTypesFor(part.catId, ledger, direction) };
}

function playDeckFlip(
  flip: { tappedRect: DOMRect; activeRect: DOMRect },
  card: HTMLElement | null,
  oldStrip: HTMLElement | undefined,
): void {
  const ease = 'cubic-bezier(0.32, 0.72, 0, 1)';
  const travel = (el: HTMLElement | null | undefined, from: DOMRect) => {
    if (!el) return;
    const to = el.getBoundingClientRect();
    if (!to.width || !to.height) return;
    el.animate?.(
      [
        {
          transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
          transformOrigin: 'top left',
          opacity: 0.85,
        },
        { transform: 'none', transformOrigin: 'top left', opacity: 1 },
      ],
      { duration: 220, easing: ease },
    );
  };
  travel(card, flip.tappedRect);
  travel(oldStrip, flip.activeRect);
}

const multiPartSplits = (draft: ReviewDraft | null): boolean =>
  (draft?.splits ?? []).filter((s) => s.catId !== REIMBURSED_ID).length > 1;

function sliceStory(
  slice: TxSplit,
  index: number,
  splits: readonly TxSplit[] | undefined,
  rowType: TxType | undefined,
  cats: ReturnType<typeof useCategories>,
  t: ReturnType<typeof useLang>['t'],
): { label?: string; type?: TxType; spread?: string } {
  const typed = (splits?.length ?? 0) > 1;
  return {
    label: typed ? (slice.label ?? t('split.partN', { n: index + 1 })) : undefined,
    type: slice.txType && slice.txType !== rowType ? slice.txType : undefined,
    spread: slice.cats?.length ? slice.cats.map((c) => catParts(cats.byId(c.catId), cats, t).name).join(' · ') : undefined,
  };
}

/** #693: the card's payment is more than the loan it names still owes — said before the card is confirmed, because
 *  confirming is what moves the loan. A card filed in parts says nothing: no part is the whole payment. Nothing is
 *  said until the loan's rows are read: without them a borrowing its balance never counted would read as not owed */
function loanOverNote(
  t: TFunc,
  lang: Lang,
  loan: Parameters<typeof wouldOverpayCents>[0] & { name: string; currency: string } | undefined,
  tx: Pick<SpaceTx, 'id' | 'amountCents' | 'date' | 'currency' | 'transferPeerId' | 'loanCounted' | 'linkedAccountId'>,
  draft: ReviewDraft | null,
  rows: readonly SpaceTx[] | undefined,
  rates: RateBook,
): string | undefined {
  if (!loan || !rows || draft?.linkedAccountId !== loan.id || draft.splits?.length || draft.cats?.length) return undefined;
  // #565: a payment munni linked when it landed has moved the loan already — the card says what it did, not what it would do
  if (tx.linkedAccountId === loan.id) {
    const steps = overpaidByPayment(loan, rows, rates);
    const beyond = steps.get(tx.id) ?? (tx.transferPeerId ? steps.get(tx.transferPeerId) : undefined) ?? 0;
    return beyond > 0 ? t('tx.loanOverpaid', { amount: fmtCents(beyond, loan.currency, lang), name: loan.name }) : undefined;
  }
  const over = wouldOverpayCents(loan, tx, rows, rates);
  if (over <= 0) return undefined;
  return t('tx.loanWouldOverpay', { amount: fmtCents(over, loan.currency, lang), name: loan.name, owed: fmtCents(loanOwedOf(loan, rows, rates), loan.currency, lang) });
}

/** the amount the person typed on the card for a hand-kept account kept in another currency: the leg the confirm made
 *  by a rate takes it, or is made with it when no rate was known */
async function typeLegOnConfirm(set: Repo, tx: SpaceTx, linkedId: string, rates: RateBook, typed: number): Promise<void> {
  const stored = await txAsStored(set.store, tx.spaceId, tx.id);
  if (stored?.deleted !== 0 || stored.linkedAccountId !== linkedId) return;
  await settleCounterEntry(set, stored, { from: linkedId, make: 'asked', rates, cents: typed });
}

// a row picked for the other side, or the bank's own there, states its own amount: nothing is typed for it
const peerIsOwnRow = (tx: SpaceTx, pickedId: string | null | undefined): boolean =>
  !!pickedId || (!!tx.transferPeerId && !isOwnMint(tx.transferPeerId, tx.id, tx.linkedAccountId));

/** a hand-kept account on the other side kept in another currency: the card shows the estimate for that side, or says
 *  the amount is needed, and takes a typed amount along with the confirm */
function useReviewLegAmount(args: {
  tx: SpaceTx;
  account: { id: string; name: string; currency: string; source?: string; type: AccountType } | undefined;
  filedWhole: boolean;
  otherPeer: boolean;
}) {
  const { t, lang } = useLang();
  const rates = useRateBook();
  const [text, setText] = useState<string | null>(null);
  const { tx, account } = args;
  useEffect(() => {
    setText(null);
  }, [tx.id, account?.id]);
  const shows = !!account && account.source === 'manual' && account.type !== 'funding' && args.filedWhole && !args.otherPeer && legInOtherCurrency(account, tx.currency);
  if (!shows) return { rates, typed: undefined, field: null };
  const suggestion = suggestCounter({ cents: Math.abs(tx.amountCents), currency: tx.currency }, account.currency, tx.date, rates);
  const typedNow = text === null ? null : fieldCents(text, account.currency, lang);
  const typed = typedNow !== null && typedNow > 0 ? typedNow : undefined;
  const field = (
    <div className="flex flex-col gap-1 px-4 pb-2.5" data-testid="review-leg-amount">
      {!suggestion && !text?.trim() && (
        <p className="text-[12px] leading-snug text-ink-3" data-testid="review-leg-needed">
          {t('tx.counterAmountNeeded', { name: account.name })}
        </p>
      )}
      <CounterAmountField
        testId="review-leg-cents"
        currency={account.currency}
        value={text ?? (suggestion ? centsToInput(suggestion.cents, account.currency, lang) : '')}
        onValue={setText}
        estimate={text === null && suggestion ? { rate: suggestion.rate, on: suggestion.on, source: suggestion.source } : null}
        // the line above asks for the amount already
        noRate={false}
        invalid={text !== null && text.trim() !== '' && typed === undefined}
        blocker={amountSays(t, amountProblem(text ?? '', { currency: account.currency, lang }))}
      />
    </div>
  );
  return { rates, typed, field };
}

/** rows that belong together, ruled off from what stands above them; a group without rows leaves no rule behind */
function RowGroup({ testId, children }: Readonly<{ testId: string; children: ReactNode }>) {
  return (
    <div className="border-t border-line py-1 empty:hidden" data-testid={testId}>
      {children}
    </div>
  );
}

/** the settled Reimbursed slice is not a part and keeps its own row either way */
function CardCategoryRows({
  draft,
  fallbackCat,
  fallbackColor,
  currency,
  onOpenCategories,
}: Readonly<{
  draft: ReviewDraft | null;
  fallbackCat: ReturnType<ReturnType<typeof useCategories>['byId']>;
  fallbackColor: string | undefined;
  currency: string;
  onOpenCategories: () => void;
}>) {
  const { t, lang } = useLang();
  const cats = useCategories();
  const slices = draft?.splits ?? [];
  const parts = slices.filter((s) => s.catId !== REIMBURSED_ID);
  const spreadEntries = (draft?.cats ?? []).filter((e) => e.catId !== REIMBURSED_ID);
  const settled = [...slices, ...(draft?.cats ?? [])].filter((s) => s.catId === REIMBURSED_ID);
  const multi = parts.length > 1;
  const single = parts.length === 1 ? parts[0] : null;
  const singleCat = single ? cats.byId(single.catId) : fallbackCat;
  const singleColor = single ? (singleCat.color ?? cats.byId(singleCat.parentId ?? '').color) : fallbackColor;
  const spread = single ? sliceStory(single, 0, slices, draft?.txType, cats, t).spread : undefined;
  const catRow = (catId: string, amountCents: number, key: string) => (
    <button
      key={key}
      data-testid={`review-cat-${catId}`}
      onClick={onOpenCategories}
      className="m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-4 py-2.5 text-left text-[14px] font-medium text-ink"
    >
      <Icon
        name={cats.byId(catId).icon}
        size={18}
        color={cats.byId(catId).color ?? cats.byId(cats.byId(catId).parentId ?? '').color ?? 'var(--m-ink-3)'}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate">
          <CatSaid said={catParts(cats.byId(catId), cats, t)} />
        </span>
      </span>
      <span className="m-num text-[12px] text-ink-2">{fmtCents(amountCents, currency, lang)}</span>
      <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />
    </button>
  );
  return (
    <>
      {/* multi-part: the deck under the card carries every story; a spread's rows are regular categories (#126, #228) */}
      {!multi &&
        spreadEntries.length > 1 &&
        spreadEntries.map((entry, i) => catRow(entry.catId, entry.amountCents, `${entry.catId}-${i}`))}
      {!multi && spreadEntries.length <= 1 && (
        <button
          data-testid={single ? `review-cat-${single.catId}` : 'review-category-chip'}
          onClick={onOpenCategories}
          className="m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-4 py-2.5 text-left text-[14px] font-medium text-ink"
        >
          <Icon name={singleCat.icon} size={18} color={singleColor ?? 'var(--m-ink-3)'} />
          <span className="min-w-0 flex-1 truncate">
            {single || draft?.catId ? (
              <>
                <CatSaid said={catParts(singleCat, cats, t)} />
                {spread && <span className="block truncate text-[11px] font-normal text-ink-3">{spread}</span>}
              </>
            ) : (
              t('review.pickPrompt')
            )}
          </span>
          {single && <span className="m-num text-[12px] text-ink-2">{fmtCents(single.amountCents, currency, lang)}</span>}
          <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />
        </button>
      )}
      {settled.map((slice) => catRow(slice.catId, slice.amountCents, `settled-${slice.catId}`))}
    </>
  );
}

/** who the money went to or came from; a row stands on every card, disabled where the filing has no counterparty (#565) */
function CardCounterRows({
  linkedAccountId,
  onEdit,
  required,
  note,
  counterTx,
}: Readonly<{
  linkedAccountId: string | undefined;
  onEdit?: () => void;
  required?: boolean;
  /** a warning about the counterparty picked, under its row */
  note?: string;
  counterTx?: { face: string; onEdit?: () => void };
}>) {
  const { t } = useLang();
  // #815: the person's accounts outside the space can be named too, and say so
  const linked = useCounterAccounts()?.find((a) => a.id === linkedAccountId);
  return (
    <>
      <button
        data-testid="review-counter-row"
        onClick={onEdit}
        disabled={!onEdit}
        aria-disabled={!onEdit}
        className={'m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-4 py-2.5 text-left text-[14px] text-ink' + counterRowRing(required) + rowOff(!!onEdit)}
      >
        <Icon name="bank-transfer" size={18} color={required ? 'var(--m-negative)' : 'var(--m-ink-3)'} />
        <span className="min-w-0 flex-1">
          <span className={`block truncate ${counterValueTone(required, linkedAccountId)}`}>{linked?.name ?? t('tx.counterNone')}</span>
          {linked?.outside && (
            <span className="block truncate text-[11px] text-ink-3" data-testid="review-counter-outside">
              {t('tx.counterOutsideMark')}
            </span>
          )}
        </span>
        <span className="text-[11px] text-ink-3">{t('tx.counterAccount')}</span>
        {onEdit && <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />}
      </button>
      <FormBlockerNote show={!!required} text={t('review.counterRequired')} testId="review-counter-required" className="px-4 pb-2" />
      {note && (
        <p className="flex items-start gap-1.5 px-4 pb-2 text-[11px] leading-snug font-medium text-warning" data-testid="review-loan-over">
          <Icon name="alert-outline" size={14} />
          <span>{note}</span>
        </p>
      )}
      <button
        data-testid="review-countertx-row"
        onClick={counterTx?.onEdit}
        disabled={!counterTx?.onEdit}
        aria-disabled={!counterTx?.onEdit}
        className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-4 py-2.5 text-left text-[14px] text-ink${rowOff(!!counterTx)}`}
      >
        <Icon name="swap-horizontal" size={18} color="var(--m-ink-3)" />
        <span className={`min-w-0 flex-1 leading-snug break-words ${counterTx ? '' : 'text-ink-3'}`}>{counterTx?.face ?? t('review.counterTxNone')}</span>
        <span className="shrink-0 text-[11px] text-ink-3">{t('tx.counterTxRow')}</span>
        {counterTx?.onEdit && <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />}
      </button>
    </>
  );
}

/** the parts as a deck: one expanded, the rest slim; the amount opens the values editor (amounts are a partition) */
export function ReviewPartDeck({
  splits,
  rowType,
  tx,
  activeEvents,
  allowedCatIds,
  lockedKind = false,
  recurrings,
  attention = false,
  onOpenValues,
  onSplits,
  onPickExisting,
  renderPartRows,
  netOf,
}: Readonly<{
  splits: readonly TxSplit[] | undefined;
  /** the container's type: what untyped parts inherit */
  rowType: TxType;
  tx: SpaceTx;
  activeEvents: readonly EventRow[];
  allowedCatIds?: readonly string[];
  /** R1: a stamped account types every row — parts included */
  lockedKind?: boolean;
  recurrings: readonly Pick<RecurringRow, 'id' | 'name' | 'logo' | 'icon' | 'kind'>[];
  attention?: boolean;
  onOpenValues: () => void;
  onSplits: (next: TxSplit[]) => void;
  /** a part pointed at an existing row: the screen may warn (bulk turns off) before `stage` runs (#237) */
  onPickExisting?: (stage: () => void) => void;
  /** rows only the host can answer (the payment's receipt, a part's reimbursements): they stand above the note */
  renderPartRows?: (part: TxSplit, index: number) => ReactNode;
  /** what a part comes to once its reimbursements count (a magnitude): shown with its own amount struck through */
  netOf?: (part: TxSplit) => number;
}>) {
  const { t, lang } = useLang();
  const cats = useCategories();
  const accounts = useSpaceAccounts();
  const counterAccounts = useCounterAccounts();
  const allTxs = useSpaceTransactions();
  const [expanded, setExpanded] = useState(0);
  const [counterForIdx, setCounterForIdx] = useState<number | null>(null);
  const [counterTxForIdx, setCounterTxForIdx] = useState<number | null>(null);
  const [eventFor, setEventFor] = useState<number | null>(null);
  const [recFor, setRecFor] = useState<number | null>(null);
  const [recCreateFor, setRecCreateFor] = useState<number | null>(null);
  const [eventCreateFor, setEventCreateFor] = useState<number | null>(null);
  const [spreadFor, setSpreadFor] = useState<number | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const stripRefs = useRef(new Map<number, HTMLElement>());
  const flipRef = useRef<{ tappedRect: DOMRect; activeRect: DOMRect; prevIdx: number } | null>(null);
  const slices = splits ?? [];
  const parts = slices.filter((s) => s.catId !== REIMBURSED_ID);
  const openIdx = Math.min(expanded, parts.length - 1);
  useLayoutEffect(() => {
    const flip = flipRef.current;
    flipRef.current = null;
    if (!flip) return;
    playDeckFlip(flip, cardRef.current, stripRefs.current.get(flip.prevIdx));
  }, [openIdx]);
  if (parts.length <= 1) return null;

  // no restriction on a split beyond the amounts; incompleteness is the attention badges' job
  const patchPart = (index: number, patch: Partial<TxSplit>) => {
    const target = parts[index];
    onSplits(slices.map((s) => (s === target ? { ...s, ...patch } : s)));
  };
  const counterPart = counterForIdx === null ? undefined : parts[counterForIdx];
  const deckLedger = accounts?.find((a) => a.id === tx.accountId)?.type;
  const deckDirection: 'debit' | 'credit' = tx.amountCents < 0 ? 'debit' : 'credit';
  const counterAsk = partCounterAsk(counterPart, deckLedger, deckDirection);
  const partLabel = (slice: TxSplit, i: number) =>
    orDefaultLabel(slice.label, `${txTitle(tx)} – ${t('split.partN', { n: i + 1 })}`);
  const swapTo = (i: number) => {
    if (i === openIdx) return;
    const strip = stripRefs.current.get(i);
    if (strip && cardRef.current) {
      flipRef.current = {
        tappedRect: strip.getBoundingClientRect(),
        activeRect: cardRef.current.getBoundingClientRect(),
        prevIdx: openIdx,
      };
    }
    setExpanded(i);
  };

  const active = parts[openIdx];
  const activeRealCats = (active.cats ?? []).filter((c) => c.catId !== REIMBURSED_ID);
  const activeEventFace = activeEvents.find((event) => event.id === active.eventId)?.name ?? t('events.linkNone');
  const activeRecFace = recurrings.find((rec) => rec.id === active.recurringId)?.name ?? t('recurring.linkNone');
  // a stamped account owns its parts' story (#565)
  const partCounterAcct = accounts?.find((a) => a.id === active.linkedAccountId);
  // #815: named only: it gates nothing and has no counter transaction
  const partOutsideAcct = partCounterAcct ? undefined : counterAccounts?.find((a) => a.outside && a.id === active.linkedAccountId);
  const partGates = partRowGates(active, rowType, partCounterAcct, lockedKind, !canBeRecurringCost(tx.amountCents));
  const partCounterTxFace = partCounterTxFaceOf(active, partCounterAcct, allTxs, tx.currency, lang, t);
  const peeking = parts.map((slice, i) => ({ slice, i })).filter(({ i }) => i !== openIdx);
  const needsAttention = (slice: TxSplit) => attention && slice.catId === UNCATEGORIZED_ID;
  const faceOf = (slice: TxSplit): { cents: number; struck?: number } => {
    const net = netOf?.(slice);
    return net === undefined || net === Math.abs(slice.amountCents) ? { cents: slice.amountCents } : { cents: net, struck: slice.amountCents };
  };
  const activeFace = faceOf(active);

  return (
    <div className="mt-3" data-testid="review-part-deck">
      <div className="flex items-center justify-between px-1">
        <span className="flex items-center gap-2 text-[14px] font-semibold text-ink">
          <Icon name="call-split" size={17} color="var(--m-accent-deep)" />
          {t('split.title')}
        </span>
        <button
          data-testid="review-manage-splits"
          onClick={onOpenValues}
          className="m-tap flex items-center gap-1.5 rounded-card border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-accent-deep"
        >
          <Icon name="tune" size={14} />
          {t('review.manageSplits')}
        </button>
      </div>
      <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] text-ink-3">
        <Icon name="layers-outline" size={13} color="var(--m-ink-4)" />
        {t('review.splitsCount', { n: parts.length })}
      </div>

      <div className="mt-2">
        {peeking.map(({ slice, i }) => {
          const sliceCat = cats.byId(slice.catId);
          return (
            <button
              key={slice.id ?? `p${i}`}
              ref={(el) => {
                if (el) stripRefs.current.set(i, el);
                else stripRefs.current.delete(i);
              }}
              data-testid={`deck-part-${i}`}
              onClick={() => swapTo(i)}
              className="m-tap -mb-1.5 flex w-full items-center gap-2.5 rounded-t-card border border-line bg-surface px-4 pt-2 pb-3.5 text-left"
            >
              <span className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-bg-2 text-[11px] font-semibold text-ink-3">
                {i + 1}
                {needsAttention(slice) && (
                  <span
                    data-testid={`deck-attn-${i}`}
                    className="absolute -top-1 -right-1 flex h-3 w-3 items-center justify-center rounded-full bg-negative text-[8px] font-bold text-on-negative"
                  >
                    !
                  </span>
                )}
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                {partLabel(slice, i)}
                <span className="text-[11px] font-normal text-ink-3"> · {catParts(sliceCat, cats, t).name}</span>
              </span>
              <span className="m-num text-[12px] text-ink-2">{fmtCents(faceOf(slice).cents, tx.currency, lang)}</span>
            </button>
          );
        })}
        <div
          key={active.id ?? `p${openIdx}`}
          ref={cardRef}
          data-testid={`deck-part-${openIdx}`}
          className="relative rounded-card border-2 border-accent-deep bg-surface shadow-[0_8px_20px_rgba(0,0,0,0.10)]"
        >
          <div className="flex items-center gap-2 px-3 pt-3 pb-1">
            <span className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-deep text-[12px] font-semibold text-on-brand">
              {openIdx + 1}
              {needsAttention(active) && (
                <span
                  data-testid={`deck-attn-${openIdx}`}
                  className="absolute -top-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-negative text-[9px] font-bold text-on-negative"
                >
                  !
                </span>
              )}
            </span>
            <input
              data-testid={`deck-label-${openIdx}`}
              value={active.label ?? ''}
              placeholder={partLabel(active, openIdx)}
              onChange={(e) => patchPart(openIdx, { label: e.target.value || undefined })}
              // a whitespace-only label settles back to the derived default on blur
              onBlur={(e) => {
                const trimmed = e.target.value.trim();
                if (trimmed !== e.target.value) patchPart(openIdx, { label: trimmed || undefined });
              }}
              className="h-9 min-w-0 flex-1 rounded-input border border-line bg-bg-2 px-3 text-[13px] text-ink outline-none placeholder:text-ink-3"
            />
            <span data-testid={`deck-amount-${openIdx}`} className="m-num text-right text-[14px] font-semibold text-ink">
              {fmtCents(activeFace.cents, tx.currency, lang)}
              {activeFace.struck !== undefined && <StruckGross text={fmtCents(activeFace.struck, tx.currency, lang)} />}
            </span>
          </div>
          <RowGroup testId={`deck-group-cats-${openIdx}`}>
            {(activeRealCats.length ? activeRealCats : [null]).map((entry, entryIdx) => {
              const rowCat = cats.byId(entry?.catId ?? active.catId);
              const rowColor = rowCat.color ?? cats.byId(rowCat.parentId ?? '').color;
              return (
                <button
                  key={entry ? `${entry.catId}-${entryIdx}` : 'single'}
                  data-testid={entryIdx === 0 ? `deck-cat-${openIdx}` : `deck-cat-${openIdx}-${entryIdx}`}
                  onClick={() => setSpreadFor(openIdx)}
                  className="m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-3 py-2.5 text-left text-[14px] font-medium text-ink"
                >
                  <Icon name={rowCat.icon} size={18} color={rowColor ?? 'var(--m-ink-3)'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">
                      <CatSaid said={catParts(rowCat, cats, t)} />
                    </span>
                  </span>
                  <span className="m-num text-[12px] font-normal text-ink-2">
                    {fmtCents(entry ? entry.amountCents : partNetCents(active), tx.currency, lang)}
                  </span>
                  <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />
                </button>
              );
            })}
          </RowGroup>
          <RowGroup testId={`deck-group-actions-${openIdx}`}>
            <button
              data-testid={`deck-counter-${openIdx}`}
              onClick={() => setCounterForIdx(openIdx)}
              disabled={!partGates.counter}
              aria-disabled={!partGates.counter}
              className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-3 py-2.5 text-left text-[14px] text-ink${rowOff(partGates.counter)}`}
            >
              <Icon name="bank-transfer" size={18} color="var(--m-ink-3)" />
              <span className="min-w-0 flex-1">
                <span className={`block truncate ${active.linkedAccountId ? '' : 'text-ink-3'}`}>
                  {(partCounterAcct ?? partOutsideAcct)?.name ?? t('tx.counterNone')}
                </span>
                {partOutsideAcct && (
                  <span className="block truncate text-[11px] text-ink-3" data-testid={`deck-counter-outside-${openIdx}`}>
                    {t('tx.counterOutsideMark')}
                  </span>
                )}
              </span>
              <span className="text-[11px] text-ink-3">{t('tx.counterAccount')}</span>
              {partGates.counter && <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />}
            </button>
            <button
              data-testid={`deck-countertx-${openIdx}`}
              onClick={() => setCounterTxForIdx(openIdx)}
              disabled={!partCounterTxFace}
              aria-disabled={!partCounterTxFace}
              className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-3 py-2.5 text-left text-[14px] text-ink${rowOff(!!partCounterTxFace)}`}
            >
              <Icon name="swap-horizontal" size={18} color="var(--m-ink-3)" />
              <span className={`min-w-0 flex-1 leading-snug break-words ${partCounterTxFace ? '' : 'text-ink-3'}`}>{partCounterTxFace ?? t('review.counterTxNone')}</span>
              <span className="shrink-0 text-[11px] text-ink-3">{t('tx.counterTxRow')}</span>
              {partCounterTxFace && <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />}
            </button>
            <button
              data-testid={`deck-rec-${openIdx}`}
              onClick={() => setRecFor(openIdx)}
              disabled={!partGates.recurring}
              aria-disabled={!partGates.recurring}
              className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-3 py-2.5 text-left text-[14px] text-ink${rowOff(partGates.recurring)}`}
            >
              <Icon name="autorenew" size={18} color="var(--m-ink-3)" />
              <span className="min-w-0 flex-1 truncate">{partGates.recurring ? activeRecFace : t('recurring.linkNone')}</span>
              <span className="text-[11px] text-ink-3">{t('recurring.linkTitle')}</span>
              {partGates.recurring && <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />}
            </button>
            <button
              data-testid={`deck-event-${openIdx}`}
              onClick={() => setEventFor(openIdx)}
              disabled={!partGates.event}
              aria-disabled={!partGates.event}
              className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-3 py-2.5 text-left text-[14px] text-ink${rowOff(partGates.event)}`}
            >
              <Icon name="party-popper" size={18} color="var(--m-ink-3)" />
              <span className="min-w-0 flex-1 truncate">{partGates.event ? activeEventFace : t('events.linkNone')}</span>
              <span className="text-[11px] text-ink-3">{t('events.linkTitle')}</span>
              {partGates.event && <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />}
            </button>
            {renderPartRows?.(active, openIdx)}
          </RowGroup>
          <RowGroup testId={`deck-group-note-${openIdx}`}>
            <CardNotesRow
              testId={`deck-notes-${openIdx}`}
              className="px-3"
              value={active.notes ?? ''}
              onChange={(value) => patchPart(openIdx, { notes: value || undefined })}
              // a whitespace-only note settles back to none on blur, as the part's own page does
              onBlur={(value) => {
                const trimmed = value.trim();
                if (trimmed !== value) patchPart(openIdx, { notes: trimmed || undefined });
              }}
            />
          </RowGroup>
        </div>
      </div>

      {attention && parts.some((slice) => slice.catId === UNCATEGORIZED_ID) && (
        <p className="mt-2 rounded-card bg-negative-soft px-3 py-2 text-[12px] leading-relaxed text-negative" data-testid="deck-attention">
          {t('split.attentionNote')}
        </p>
      )}

      <CounterpartySheet
        open={counterForIdx !== null}
        onOpenChange={(next) => {
          if (!next) setCounterForIdx(null);
        }}
        excludeAccountId={tx.accountId}
        currentLinkedId={counterPart?.linkedAccountId}
        amountCents={counterPart ? partSignedCents(tx.amountCents, Math.abs(counterPart.amountCents)) : undefined}
        defaultFamily={counterAsk.defaultFamily}
        counterTypes={counterAsk.counterTypes}
        onChoose={(account) => {
          if (counterForIdx === null) return;
          const index = counterForIdx;
          const part = parts[index];
          const derived = pickedCounterCat(part.catId, deckLedger, account.type, (tx.amountCents < 0 ? -1 : 1) * Math.abs(part.amountCents));
          patchPart(index, {
            catId: derived,
            txType: specialCatType(derived),
            linkedAccountId: account.id,
            // a (re-)pick resets any standing leg pick: it was bound to the previous counter account
            transferPeerId: undefined,
            cats: catsAroundSingle(part, derived),
          });
        }}
        onDetach={
          counterPart?.linkedAccountId
            ? () => {
                if (counterForIdx === null) return;
                const part = parts[counterForIdx];
                patchPart(counterForIdx, {
                  catId: UNCATEGORIZED_ID,
                  txType: undefined,
                  linkedAccountId: undefined,
                  transferPeerId: undefined,
                  cats: catsAroundSingle(part, UNCATEGORIZED_ID),
                });
              }
            : undefined
        }
      />
      {(() => {
        const matchPart = counterTxForIdx === null ? undefined : parts[counterTxForIdx];
        const matchAcct = accounts?.find((a) => a.id === matchPart?.linkedAccountId);
        const matchBankFed = (matchAcct?.source ?? 'manual') !== 'manual';
        const clearPick = () => {
          if (counterTxForIdx !== null) patchPart(counterTxForIdx, { transferPeerId: undefined });
        };
        return (
          <CounterMatchSheet
            open={counterTxForIdx !== null}
            onOpenChange={(next) => {
              if (!next) setCounterTxForIdx(null);
            }}
            target={matchAcct ? { id: matchAcct.id, name: matchAcct.name } : null}
            anchor={{
              id: tx.id,
              amountCents: matchPart ? partSignedCents(tx.amountCents, Math.abs(matchPart.amountCents)) : tx.amountCents,
              date: tx.date,
            }}
            rows={allTxs ?? []}
            onCreate={!matchBankFed ? clearPick : undefined}
            onWait={matchBankFed ? clearPick : undefined}
            onPick={(pickedId) => {
              if (counterTxForIdx === null) return;
              const index = counterTxForIdx;
              const stage = () => patchPart(index, { transferPeerId: pickedId });
              if (onPickExisting) onPickExisting(stage);
              else stage();
            }}
          />
        );
      })()}
      <Sheet
        open={eventFor !== null}
        onOpenChange={(next) => {
          if (!next) setEventFor(null);
        }}
        title={t('events.linkTitle')}
        size="form"
        dragHandle
      >
        <div className="pt-1" data-testid="deck-event-list">
          <button
            data-testid="deck-event-none"
            onClick={() => {
              if (eventFor !== null) patchPart(eventFor, { eventId: undefined });
              setEventFor(null);
            }}
            className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-1 py-3 text-left text-[14px] text-ink-2"
          >
            <Icon name="close-circle-outline" size={18} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1 truncate">{t('events.linkNone')}</span>
          </button>
          <EventPickList
            events={activeEvents}
            selectedId={eventFor === null ? null : parts[eventFor]?.eventId}
            testIdPrefix="deck-event-"
            onPick={(id) => {
              if (eventFor !== null) patchPart(eventFor, { eventId: id });
              setEventFor(null);
            }}
          />
          <button
            data-testid="deck-event-create"
            onClick={() => {
              setEventCreateFor(eventFor);
              setEventFor(null);
            }}
            className="m-tap flex w-full items-center gap-3 px-1 py-3 text-left text-[14px] font-medium text-accent-deep"
          >
            <Icon name="plus" size={18} />
            {t('events.new')}
          </button>
        </div>
      </Sheet>
      <Sheet
        open={recFor !== null}
        onOpenChange={(next) => {
          if (!next) setRecFor(null);
        }}
        title={t('recurring.linkTitle')}
        size="form"
        dragHandle
      >
        <div className="pt-1" data-testid="deck-rec-list">
          <button
            data-testid="deck-rec-none"
            onClick={() => {
              if (recFor !== null) patchPart(recFor, { recurringId: undefined });
              setRecFor(null);
            }}
            className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-1 py-3 text-left text-[14px] text-ink-2"
          >
            <Icon name="close-circle-outline" size={18} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1 truncate">{t('recurring.linkNone')}</span>
          </button>
          {recurrings.map((rec) => (
            <button
              key={rec.id}
              data-testid={`deck-rec-${rec.id}`}
              onClick={() => {
                if (recFor !== null) patchPart(recFor, { recurringId: rec.id });
                setRecFor(null);
              }}
              className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-1 py-3 text-left text-[14px] text-ink"
            >
              <RecurringVisual rec={rec} size={18} />
              <span className="min-w-0 flex-1 truncate">{rec.name}</span>
              {recFor !== null && parts[recFor]?.recurringId === rec.id && (
                <Icon name="check" size={17} color="var(--m-accent-deep)" />
              )}
            </button>
          ))}
          <button
            data-testid="deck-rec-create"
            onClick={() => {
              setRecCreateFor(recFor);
              setRecFor(null);
            }}
            className="m-tap flex w-full items-center gap-3 px-1 py-3 text-left text-[14px] font-medium text-accent-deep"
          >
            <Icon name="plus" size={18} />
            {t('recurring.add')}
          </button>
        </div>
      </Sheet>
      {recCreateFor !== null && (
        <RecurringFormSheet
          initial={partRecurringPrefill(tx, parts[recCreateFor], lang)}
          onSaved={(id) => patchPart(recCreateFor, { recurringId: id })}
          onClose={() => setRecCreateFor(null)}
        />
      )}
      {eventCreateFor !== null && (
        <EventFormSheet
          initial="new"
          onSaved={(id) => patchPart(eventCreateFor, { eventId: id })}
          onClose={() => setEventCreateFor(null)}
        />
      )}
      <CatsSheet
        open={spreadFor !== null}
        onOpenChange={(next) => {
          if (!next) setSpreadFor(null);
        }}
        subject={partAt(parts, spreadFor)}
        currency={tx.currency}
        direction={deckDirection}
        txType={rowType}
        allowedCatIds={allowedCatIds}
        includePct
        excludeAccountId={tx.accountId}
        askDisabled={lockedKind}
        onApply={(entries) => {
          if (spreadFor !== null) patchPart(spreadFor, partCatsApplyPatch(partAt(parts, spreadFor), entries));
        }}
      />
    </div>
  );
}

// the prediction chain lives in domain/reviewSuggest.ts; #565 prepares it when the row lands, the card only reads it

function BulkTxPeek({ tx }: Readonly<{ tx: SpaceTx }>) {
  const { t, lang } = useLang();
  const cats = useCategories();
  const account = useSpaceAccount(tx.accountId);
  const cat = cats.byId(tx.catId);
  const catColor = cat.color ?? cats.byId(cat.parentId ?? '').color;
  const factRow = (label: string, value: string, icon: string, color?: string) => (
    <div className="flex items-center gap-3 border-b border-line-2 px-4 py-2.5 last:border-0">
      <Icon name={icon} size={18} color={color ?? 'var(--m-ink-3)'} />
      <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{value}</span>
      <span className="text-xs text-ink-3">{label}</span>
    </div>
  );
  return (
    <div className="flex flex-col gap-3 pt-1" data-testid="review-bulk-detail">
      <div className="m-num text-center text-[26px] text-ink">
        {fmtCents(tx.amountCents, tx.currency, lang, { sign: true })}
      </div>
      <p className="text-center text-[12px] text-ink-3">
        {localDate(tx.date).toLocaleDateString(LOCALES[lang], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
      </p>
      <div className="overflow-hidden rounded-card border border-line bg-surface">
        {factRow(t('screen.categories'), catParts(cat, cats, t).name, cat.icon, catColor)}
        {factRow(t('tx.type'), t(`tx.type.${tx.txType}`), TX_TYPE_VISUAL[tx.txType].icon, TX_TYPE_VISUAL[tx.txType].color)}
        {account && factRow(t('txform.account'), account.name, 'bank-outline')}
        {tx.counterIban && factRow(t('tx.counterparty'), tx.counterIban, 'swap-horizontal')}
      </div>
      {tx.description && (
        <p className="rounded-xl bg-bg-2 px-3 py-2.5 font-mono text-[11px] break-words text-ink-3">
          {cleanBankText(tx.description)}
        </p>
      )}
    </div>
  );
}

function BulkConfirmSection({
  similar,
  selected,
  onChange,
}: Readonly<{ similar: SpaceTx[]; selected: ReadonlySet<string>; onChange: (next: ReadonlySet<string>) => void }>) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  if (similar.length === 0) return null;

  const all = similar.every((s) => selected.has(s.id));
  const detail = detailId ? similar.find((s) => s.id === detailId) : undefined;
  const toggleOne = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  // an emptied selection gets its own line: "Also apply to 0 similar" read odd (#325)
  const countLine = selected.size === 0 ? t('review.bulkNoneSelected') : t('review.alsoApply', { n: selected.size });

  return (
    <div className="mt-3 overflow-hidden rounded-card border border-line bg-surface" data-testid="review-bulk">
      {/* the whole bar opens the sheet; the checkbox is the one carve-out: two sibling buttons, no nesting */}
      <div className="flex items-stretch pr-4 pl-1">
        <button
          data-testid="review-bulk-toggle"
          aria-label={t('review.alsoApply', { n: similar.length })}
          aria-pressed={all}
          onClick={() => onChange(all ? new Set() : new Set(similar.map((s) => s.id)))}
          className={MARK_TARGET}
        >
          <ChoiceMark of="several" on={all} />
        </button>
        <button
          data-testid="review-bulk-expand"
          onClick={() => setOpen(true)}
          className="m-tap flex min-h-11 min-w-0 flex-1 items-center gap-3 border-none bg-transparent p-0 text-left"
        >
          <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{countLine}</span>
          <span className="flex items-center gap-1 text-[12px] text-ink-3">
            {t('review.bulkViewAll')}
            <Icon name="chevron-right" size={15} />
          </span>
        </button>
      </div>

      <Sheet open={open} onOpenChange={setOpen} title={countLine} height={760} dragHandle>
        <SelectAllRow
          total={similar.length}
          selected={similar.filter((s) => selected.has(s.id)).length}
          onChange={(next) => onChange(next ? new Set(similar.map((s) => s.id)) : new Set())}
          testId="review-bulk-select-all"
          className="mb-1"
        />
        {/* fixed px so the list scrolls INSIDE the sheet (sheet rules) */}
        <div className="max-h-[620px] overflow-y-auto overscroll-contain" data-testid="review-bulk-list">
          {similar.map((item) => {
            const checked = selected.has(item.id);
            return (
              <div key={item.id} className="flex items-center border-b border-line-2 last:border-0">
                <button
                  data-testid={`review-bulk-${item.id}`}
                  aria-label={cleanBankText(item.merchant)}
                  aria-pressed={checked}
                  onClick={() => toggleOne(item.id)}
                  className={MARK_TARGET}
                >
                  <ChoiceMark of="several" on={checked} />
                </button>
                <div className="flex min-w-0 flex-1 items-center gap-1" data-testid={`review-bulk-open-${item.id}`}>
                  <div className="min-w-0 flex-1">
                    {/* every row here is unreviewed by definition — the badge is noise */}
                    <TxRow tx={item} showDate hideUnreviewed onClick={() => setDetailId(item.id)} />
                  </div>
                  <Icon name="chevron-right" size={15} color="var(--m-ink-4)" />
                </div>
              </div>
            );
          })}
        </div>
      </Sheet>

      {/* shorter than the list sheet so its top edge stays visible against the parent (the stacked-sheet cue) */}
      <Sheet
        open={detailId !== null}
        onOpenChange={(next) => !next && setDetailId(null)}
        title={detail ? cleanBankText(detail.merchant) : ''}
        height={600}
      >
        {detail && <BulkTxPeek tx={detail} />}
      </Sheet>
    </div>
  );
}

/** disabled where the filing takes no recurring cost: a debt payment (the counter row names the loan, #236) */
function DebtOrRecurringRow({
  enabled,
  recMatch,
  linkRecurring,
  manualRec,
  amountCents,
  currency,
  onEdit,
}: Readonly<{
  enabled: boolean;
  recMatch: RecurringRow | undefined;
  linkRecurring: boolean;
  manualRec: RecurringRow | undefined;
  amountCents: number;
  currency: string;
  onEdit: () => void;
}>) {
  const { t, lang } = useLang();
  const delta = recMatch ? Math.abs(Math.abs(amountCents) - recMatch.amountCents) : 0;
  const linked = recMatch && linkRecurring ? recMatch : manualRec;
  const chosen = enabled && chosenRecurringId(recMatch, linkRecurring, manualRec?.id ?? null) ? linked : undefined;
  return (
    <>
      <button
        data-testid="review-recurring-row"
        onClick={onEdit}
        disabled={!enabled}
        aria-disabled={!enabled}
        className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-4 py-2.5 text-left text-[14px] text-ink${rowOff(enabled)}`}
      >
        {chosen ? (
          <span data-testid="review-recurring-visual" className="flex shrink-0 items-center justify-center">
            <RecurringVisual rec={chosen} size={18} />
          </span>
        ) : (
          <Icon name="autorenew" size={18} color="var(--m-ink-3)" />
        )}
        <span className="min-w-0 flex-1 truncate">{enabled ? recurringRowLabel(recMatch, linkRecurring, manualRec, t) : t('recurring.linkNone')}</span>
        <span className="text-[11px] text-ink-3">{t('recurring.linkTitle')}</span>
        {enabled && <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />}
      </button>
      {enabled && recMatch && linkRecurring && delta >= 50 && (
        <div className="flex items-center gap-1 px-4 pb-1 text-[11px] text-warning" data-testid="review-rec-delta">
          <Icon name={Math.abs(amountCents) > recMatch.amountCents ? 'trending-up' : 'trending-down'} size={12} />
          {t(Math.abs(amountCents) > recMatch.amountCents ? 'review.recDeltaMore' : 'review.recDeltaLess', {
            amount: fmtCents(delta, currency, lang),
          })}
        </div>
      )}
    </>
  );
}

function recurringRowLabel(
  recMatch: RecurringRow | undefined,
  linkRecurring: boolean,
  manualRec: RecurringRow | undefined,
  t: ReturnType<typeof useLang>['t'],
): string {
  const linked = recMatch && linkRecurring ? recMatch : manualRec;
  if (!chosenRecurringId(recMatch, linkRecurring, manualRec?.id ?? null)) return t('recurring.linkNone');
  return linked?.name ?? t('recurring.linkTitle');
}

/** what a Confirm writes as the payment's recurring cost: a link it has stays where the card cannot offer another, for
 *  money that came in and while the costs are still being read */
function confirmedRecurringId(card: { container: boolean; open: boolean; moneyIn: boolean; loaded: boolean; stored: string | null | undefined; chosen: string | undefined }): string | undefined {
  if (!card.container) return undefined;
  if (card.stored && (card.moneyIn || !card.loaded)) return card.stored;
  return card.open ? card.chosen : undefined;
}

/** #875: a debt payment or a correction carries no recurring cost, and the one the payment has goes by the person's
 *  word only: the cost that keeps a Confirm back while the card's recurring row is closed */
function heldCostOf(stored: string | null | undefined, match: RecurringRow | undefined, card: { link: boolean; moneyIn: boolean; parts: boolean; open: boolean }): RecurringRow | undefined {
  const stands = !!stored && match?.id === stored && card.link && !card.moneyIn && !card.parts && !card.open;
  return stands ? match : undefined;
}

function CostHeldRow({ name, correction, onTakeOut }: Readonly<{ name: string; correction: boolean; onTakeOut: () => void }>) {
  const { t } = useLang();
  return (
    <div className="px-4 pb-2">
      <HeldNote
        testId="review-recurring-held"
        text={t(correction ? 'txform.recurringCorrection' : 'txform.recurringDebt', { name })}
        action={
          <Button size="sm" variant="outline" data-testid="review-recurring-take-out" onClick={onTakeOut}>
            {t('txform.recurringTakeOut')}
          </Button>
        }
      />
    </div>
  );
}

function chosenRecurringId(recMatch: RecurringRow | undefined, linkRecurring: boolean, manualRecId: string | null): string | undefined {
  if (recMatch) return linkRecurring ? recMatch.id : undefined;
  return manualRecId ?? undefined;
}

function RecurringPickSheet({
  open,
  onOpenChange,
  recurrings,
  selectedId,
  currency,
  onPick,
  onCreate,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recurrings: RecurringRow[];
  selectedId: string | null;
  currency: string;
  onPick: (id: string | null) => void;
  onCreate: () => void;
}>) {
  const { t, lang } = useLang();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('review.linkRecurringPick')} size="form" dragHandle>
      <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="recpick-list">
        <button
          data-testid="recpick-none"
          onClick={() => onPick(null)}
          className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-4 py-3 text-left"
        >
          <Icon name="close-circle-outline" size={18} color="var(--m-ink-3)" />
          <span className="min-w-0 flex-1 text-[14px] text-ink-2">{t('review.recNone')}</span>
          {!selectedId && <Icon name="check" size={17} color="var(--m-accent-deep)" />}
        </button>
        {recurrings.map((rec) => (
          <button
            key={rec.id}
            data-testid={`recpick-${rec.id}`}
            onClick={() => onPick(rec.id)}
            className="m-tap flex w-full items-center gap-3 border-t border-line-2 px-4 py-3 text-left"
          >
            <RecurringVisual rec={rec} size={18} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] text-ink">{rec.name}</span>
              <span className="block text-[11px] text-ink-3">{cadenceLabel(rec, t)}</span>
            </span>
            <span className="m-num text-[13px] text-ink-2">{fmtCents(rec.amountCents, recurringCurrency(rec, currency), lang)}</span>
            {selectedId === rec.id && <Icon name="check" size={17} color="var(--m-accent-deep)" />}
          </button>
        ))}
        <button
          data-testid="recpick-create"
          onClick={onCreate}
          className="m-tap flex w-full items-center gap-3 border-t border-line-2 px-4 py-3 text-left text-[14px] font-medium text-accent-deep"
        >
          <Icon name="plus" size={18} />
          {t('recurring.add')}
        </button>
      </div>
    </Sheet>
  );
}

const loanCounterOf = (counter: { type: string; name: string } | undefined): { name: string } | undefined =>
  counter && ['loan', 'mortgage'].includes(counter.type) ? { name: counter.name } : undefined;

/** every ask pins its default: the ATM pair the cash wallet, not the default bank account (#221) */
const askDefaultFamily = (catId: string | null): DefaultFamily | undefined =>
  catId ? (defaultFamilyFor(catId) ?? undefined) : undefined;
type Cats = ReturnType<typeof useCategories>;

const familyColor = (cats: Cats, cat: ReturnType<Cats['byId']>) => (cat.parentId ? cats.byId(cat.parentId).color : cat.color);

/** a prediction's reason is said only while the card still shows, untouched, what was predicted */
const standingSuggestion = <S extends { source?: unknown; predictedCatId?: string | null }>(
  suggestion: S | null | undefined,
  card: { staged: boolean; catId: string | null | undefined },
): S | undefined => (!card.staged && !!suggestion?.source && suggestion.predictedCatId === card.catId ? suggestion : undefined);

type CounterBulk = NonNullable<ReturnType<typeof queuedCounterBulk>>;

/** SP5: the open split settlements owed to this person, asked once per visit */
function useSettlementCandidates(): SettlementCandidate[] {
  const identity = useSession((s) => s.identity);
  const [settlements, setSettlements] = useState<SettlementCandidate[]>([]);
  useEffect(() => {
    if (identity?.kind !== 'user') return;
    void fetchSettlementCandidates().then(setSettlements);
  }, [identity]);
  return settlements;
}

/** read for the whole walk: a card that asked them itself would ask again on every card, and its rows would pop in */
function useDeckReads() {
  const { store, spaceId } = useData();
  return {
    allTxs: useSpaceTransactions(),
    // prepared when the row lands (application/reviewSuggestions); the deck waits for the map so nothing pops in later (#565)
    suggestions: useReviewSuggestions(),
    cats: useCategories(),
    spaceAccounts: useSpaceAccounts(),
    recurrings: useRecurrings(),
    events: useEvents(),
    attachableReceipts: useAttachableReceipts(),
    receiptProposals: useProposedMatches(),
    convertReceipt: useReceiptConverter(),
    settlements: useSettlementCandidates(),
    // a recurring cost is kept in the space's currency, whatever the card is paid in
    space: useQuery(store, async () => store.get('space', spaceId), [spaceId]),
  };
}

type DeckReads = ReturnType<typeof useDeckReads>;

/** what the walk lends a card: its place in the deck and the doors out of it */
interface CardWalk {
  queue: readonly SpaceTx[] | undefined;
  skipped: ReadonlySet<string>;
  /** a queue after the confirm holds the deck on this card (#268) */
  held: boolean;
  /** a second tap while the confirm's writes run must not re-enter (it re-armed the ghost and wrote twice) */
  confirming: RefObject<boolean>;
  /** the room the exit flight copies */
  cardRef: RefObject<HTMLDivElement | null>;
  leavingHtml: string | null;
  /** the reimbursement picker stands in for the whole screen, so it is drawn outside it */
  pickerHost: HTMLElement | null;
  onPicking: (picking: boolean) => void;
  skip: (txId: string) => void;
  /** arms the exit flight: it takes off when the next card is up */
  leave: () => void;
  hold: (tx: SpaceTx | null) => void;
  startBulkWalks: (queued: CounterBulk | null, receiptWalk: SpaceTx[], linkWalk: SpaceTx[]) => void;
  /** the create-category detour comes back to its card with the editor open (#275) */
  takeReopenCats: (txId: string) => boolean;
}

export function ReviewScreen() {
  const { t } = useLang();
  const { store, repo, spaceId } = useData();
  const deck = useDeckReads();
  const { allTxs, suggestions } = deck;
  const suggestionsReady = suggestions !== undefined;

  const [counterBulk, setCounterBulk] = useState<CounterBulk | null>(null);
  // the bulk siblings' receipts walk after the counter queue (only the siblings it settled), else at once (#495)
  const [receiptBulk, setReceiptBulk] = useState<SpaceTx[] | null>(null);
  const pendingReceiptBulk = useRef<SpaceTx[] | null>(null);
  // #814: the similar rows to link one by one, after the other two walks
  const [linkBulk, setLinkBulk] = useState<SpaceTx[] | null>(null);
  const pendingLinkBulk = useRef<SpaceTx[] | null>(null);
  const counterSettled = useRef(new Set<string>());
  // the deck must not advance behind the counter queue: the just-confirmed card stays frozen until it is done (#268)
  const [heldTx, setHeldTx] = useState<SpaceTx | null>(null);
  // per-visit only: leaving review and coming back starts the deck from the top; the exception is the
  // create-category detour, whose stash restores the skipped set (#275)
  const returnState = useRef(takeReviewReturn());
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set(returnState.current?.skippedIds ?? []));
  // only ARMED on Confirm; the flight starts with the swap, else the ghost and the card flew in two flights
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [leavingHtml, setLeavingHtml] = useState<string | null>(null);
  const armedLeaving = useRef<{ html: string; fromId: string } | null>(null);
  const ghostTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captureLeaving = () => {
    if (!cardRef.current) return;
    const fromId = cardRef.current.dataset.cardId ?? '';
    // strip testids so the decorative ghost never doubles a live element
    armedLeaving.current = { html: cardRef.current.innerHTML.replaceAll(/data-testid="[^"]*"/g, ''), fromId };
  };
  const confirming = useRef(false);
  const [initialCount, setInitialCount] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickerHost, setPickerHost] = useState<HTMLDivElement | null>(null);

  const queue = useMemo(
    () => (suggestionsReady ? allTxs?.filter((item) => item.needsReview === 1).sort((a, b) => a.date.localeCompare(b.date)) : undefined),
    [allTxs, suggestionsReady],
  );
  useReviewedSettle(queue?.length);
  // a row nobody prepared, or one changed since (e.g. sent back by a heal), asks the pass, never the card; once per state
  const askedFor = useRef(new Set<string>());
  useEffect(() => {
    if (askOnce(askedFor.current, unpreparedStates(queue, suggestions))) requestReviewSuggestions(spaceId);
  }, [queue, suggestions, spaceId]);
  useEffect(() => {
    if (queue && initialCount === null) setInitialCount(queue.length || 1);
  }, [queue, initialCount]);

  const remaining = useMemo(() => queue?.filter((item) => !skipped.has(item.id)), [queue, skipped]);
  const tx = shownCard(heldTx, remaining);
  // the armed ghost takes off only when another card is up
  const shownId = tx?.id;
  useEffect(() => {
    const armed = armedLeaving.current;
    if (!armed || armed.fromId === shownId) return;
    armedLeaving.current = null;
    setLeavingHtml(armed.html);
    if (ghostTimer.current) clearTimeout(ghostTimer.current);
    ghostTimer.current = setTimeout(() => setLeavingHtml(null), 260);
  }, [shownId]);
  useEffect(
    () => () => {
      if (ghostTimer.current) clearTimeout(ghostTimer.current);
    },
    [],
  );

  const resolveCounterBulk = async (item: SpaceTx, peerId: string | null) => {
    if (!counterBulk) return;
    // the similar row and the counter row picked for it are written together or not at all
    await repo.atomic(async (set) => {
      await writeTxTransform(set, item, {
        ...bulkFieldsFor(item, counterBulk.draft, counterBulk.recurringId, counterBulk.eventId, counterBulk.note),
        ...(peerId ? { transferPeerId: peerId } : {}),
      });
      if (peerId) await pairWithExistingRow(set.store, set, spaceId, item, peerId, allTxs);
    });
    counterSettled.current.add(item.id);
  };

  // the link walk comes last; with none left the hold is released: the deferred exit flight plays and the deck advances (#268)
  const endWalks = () => {
    const links = pendingLinkBulk.current;
    pendingLinkBulk.current = null;
    if (links) {
      setLinkBulk(links);
      return;
    }
    captureLeaving();
    setHeldTx(null);
  };

  const walk: CardWalk = {
    queue,
    skipped,
    held: !!counterBulk || !!receiptBulk || !!linkBulk,
    confirming,
    cardRef,
    leavingHtml,
    pickerHost,
    onPicking: setPicking,
    skip: (txId) => {
      captureLeaving();
      setSkipped((prev) => new Set([...prev, txId]));
    },
    leave: captureLeaving,
    hold: setHeldTx,
    // the counter queue first: the receipt walk then takes the siblings it settled (#268, #495)
    startBulkWalks: (queued, receiptWalk, linkWalk) => {
      pendingLinkBulk.current = linkWalk.length > 0 ? linkWalk : null;
      if (queued) {
        counterSettled.current = new Set();
        pendingReceiptBulk.current = receiptWalk.length > 0 ? receiptWalk : null;
        setCounterBulk(queued);
      } else if (receiptWalk.length > 0) setReceiptBulk(receiptWalk);
      else endWalks();
    },
    takeReopenCats: (txId) => {
      const back = returnState.current;
      if (back?.txId !== txId) return false;
      returnState.current = null;
      return !!back.reopenCats;
    },
  };

  const { progress, sub } = progressState(initialCount, queue?.length, skipped.size);

  const emptyBecauseSkipped = queue && queue.length > 0 && remaining?.length === 0;

  return (
    <>
    <div ref={setPickerHost} className="contents" />
    <div className={picking ? 'hidden' : 'm-fade flex h-full flex-col'} data-testid="screen-review">
      <AppBar
        title={t('review.title')}
        sub={sub}
        leading={
          <IconButton label={t('action.back')} testId="review-back" onClick={() => window.history.back()}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
        trailing={<HelpButton tourId="review" />}
      />
      <div className="h-0.5 shrink-0 bg-bg-2">
        <div className="h-full bg-accent transition-[width]" style={{ width: `${progress * 100}%` }} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-6">
        {/* the first-time nudge comes BEFORE the user works the deck; one dismissible line, never returns */}
        <IntroCard tourId="review" />
        <ReadOnlyNote className="mt-3" testId="review-readonly-note" />
        {!tx && queue && !emptyBecauseSkipped && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center" data-testid="review-empty">
            <Icon name="check-circle-outline" size={48} color="var(--m-accent)" />
            <div className="m-h3 text-ink">{t('review.noTxs')}</div>
            <p className="max-w-[260px] text-sm text-ink-3">{t('review.noTxsSub')}</p>
          </div>
        )}
        {emptyBecauseSkipped && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center" data-testid="review-skipped-note">
            <Icon name="debug-step-over" size={40} color="var(--m-warning)" />
            <p className="max-w-[260px] text-sm text-ink-2">{t('review.skippedRemain', { n: skipped.size })}</p>
            <Button variant="outline" data-testid="review-reset-skipped" onClick={() => setSkipped(() => new Set())}>
              {t('review.reviewSkipped')}
            </Button>
          </div>
        )}
        {/* one subtree per payment: whatever a card or a sheet it opens holds — a search, a chip, a switch — is gone
            on the next card, Confirm and Skip alike, without anyone listing it (#733) */}
        {tx && <ReviewCard key={tx.id} tx={tx} walk={walk} deck={deck} />}
      </div>

      {counterBulk && (
        <BulkCounterQueue
          queue={counterBulk.items}
          target={counterBulk.target}
          rows={allTxs ?? []}
          onResolve={(item, peerId) => resolveCounterBulk(item as SpaceTx, peerId)}
          onDone={(resolved) => {
            if (resolved > 0) void logActivity(store, repo, spaceId, 'review', `+${resolved}`);
            setCounterBulk(null);
            // the receipt walk follows over the siblings the queue settled; the hold stays (#495)
            const walkOn = (pendingReceiptBulk.current ?? []).filter((item) => counterSettled.current.has(item.id));
            pendingReceiptBulk.current = null;
            if (walkOn.length > 0) {
              setReceiptBulk(walkOn);
              return;
            }
            endWalks();
          }}
        />
      )}
      {receiptBulk && (
        <BulkReceiptQueue
          queue={receiptBulk}
          onDone={() => {
            setReceiptBulk(null);
            endWalks();
          }}
        />
      )}
    </div>
    {linkBulk && (
      <BulkLinkWalk
        queue={linkBulk}
        allTxs={allTxs}
        host={pickerHost}
        onPicking={setPicking}
        onDone={() => {
          setLinkBulk(null);
          captureLeaving();
          setHeldTx(null);
        }}
      />
    )}
    </>
  );
}

function ReviewCard({ tx, walk, deck }: Readonly<{ tx: SpaceTx; walk: CardWalk; deck: DeckReads }>) {
  const { t, lang } = useLang();
  const { store, repo, spaceId } = useData();
  const { allTxs, suggestions, cats, spaceAccounts, recurrings, events, attachableReceipts, receiptProposals, convertReceipt, settlements } = deck;
  const { queue, skipped, onPicking } = walk;
  const recurringOps = useRecurringOps();
  const confirmFailure = useWriteFailure('review-confirm');
  // #505 (user): a space this identity only reads shows its cards, never confirms them
  const canEdit = useCanEdit();
  const readOnlyRegion = canEdit ? undefined : true;

  const [splitOpen, setSplitOpen] = useState(false);
  // the category chip opens the split-categories editor (the row's own spread); the split doors open the parts editor (#211)
  const [catsOpen, setCatsOpen] = useState(false);
  const [partsAttention, setPartsAttention] = useState(false);
  const [counterRequired, setCounterRequired] = useState(false);
  const [catRequired, setCatRequired] = useState(false);
  // splitting resets the card's own decisions, so staged edits get a warning first; continue only ARMS the reset,
  // the split editor's Done lands it and cancelling keeps everything (#330)
  const [splitResetOpen, setSplitResetOpen] = useState(false);
  const splitResetArmed = useRef(false);
  const requestSplit = () => {
    // warn on the FIRST press: the card's shown story (row/prediction fills included) is what the split resets (#330)
    const wouldReset = splitWouldReset({
      draft,
      staged: stagedDraft,
      recurringId: chosenRecurringId(recMatch, linkRecurring, manualRecId),
      eventPick,
      note: noteDraft ?? tx.notes ?? '',
      reimbStaged: reimbs.wholeStaged,
    });
    if (wouldReset) {
      setSplitResetOpen(true);
      return;
    }
    setSplitOpen(true);
  };
  const confirmSplitReset = () => {
    splitResetArmed.current = true;
    setSplitResetOpen(false);
    setSplitOpen(true);
  };
  // a user-picked transfer requires a counterparty: dismissing the picker without a choice rolls the kind back
  // the ask is keyed by the picked category: its default pin and account types derive from the bijection (#133, #221)
  const [counterAskCat, setCounterAskCat] = useState<string | null>(null);
  const [counterOpen, setCounterOpen] = useState(false);
  const counterFallback = useRef<ReviewDraft | null>(null);
  const counterChosen = useRef(false);
  // a pick of an existing row is specific to this card: the bulk offer stands down, the warning asks first (#237)
  const [pickedPeer, setPickedPeer] = useState<{ txId: string; linkedId: string } | null>(null);
  // the create/wait door on a STORED pair means release it: the card shows the default again until confirm
  const [releaseStored, setReleaseStored] = useState(false);
  // #745: the counter account for which the person said "not that one" (a door of the picker): nothing is linked by itself there
  const [autoPeerOffFor, setAutoPeerOffFor] = useState<string | null>(null);
  const [pickWarn, setPickWarn] = useState<{ n: number; stage: () => void } | null>(null);
  const [counterTxOpen, setCounterTxOpen] = useState(false);
  // user edits live here, only Confirm writes; null = untouched, follow tx + prediction live
  const [stagedDraft, setStagedDraft] = useState<ReviewDraft | null>(null);
  const [descExpanded, setDescExpanded] = useState(false);
  // null = untouched: the field shows the row's own note (#324)
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [bulkSelected, setBulkSelected] = useState<ReadonlySet<string>>(new Set());
  const [linkRecurring, setLinkRecurring] = useState(true);
  const [manualRecId, setManualRecId] = useState<string | null>(null);
  const [recPickOpen, setRecPickOpen] = useState(false);
  const [eventPick, setEventPick] = useState<string | null>(null);
  const [eventPickOpen, setEventPickOpen] = useState(false);
  // #161: the user's own event gesture outranks the memory's offer
  const eventTouched = useRef(false);
  const [recCreating, setRecCreating] = useState(false);
  const [eventCreating, setEventCreating] = useState(false);

  useEffect(() => {
    if (walk.takeReopenCats(tx.id)) setCatsOpen(true);
    // once, as the card comes up
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const suggestion = useCardSuggestion(tx, suggestions);

  // the deck's accounts answer at once; the card's own read is the fallback for a row they do not list
  const ownAccount = useSpaceAccount(tx.accountId);
  const cardAccount = spaceAccounts?.find((a) => a.id === tx.accountId) ?? ownAccount;
  // the row's account stamps its type: the kind row locks and a counterparty pick keeps the stamp (R1)
  const ownStamp = accountStamp(cardAccount?.type);
  // a row nobody prepared shows its own facts; a remembered counterparty still files the category its kind means
  const spreadDraft = useMemo(() => {
    const own = initDraft(tx, undefined, cats);
    return suggestion?.draft ?? fileRememberedCounter(own, spaceAccounts, cats, tx.amountCents, cardAccount?.type) ?? own;
  }, [tx, suggestion, cats, spaceAccounts, cardAccount?.type]);
  const receiptEntries = useTxReceiptEntries(tx.id);
  // one attached elsewhere says so under its row and stays pickable: several payments can share one receipt
  const receiptElsewhere = useMemo(() => attachedElsewhere(attachableReceipts?.attachedTo, tx.id), [attachableReceipts, tx.id]);
  const describeReceiptTx = useMemo(() => describeTxFor(allTxs, lang, tx.currency), [allTxs, lang, tx.currency]);
  const receiptOps = useReceiptOps();
  const [receiptPickOpen, setReceiptPickOpen] = useState(false);
  // #722: the pictures of one receipt, taken before it is kept; not kept, they go with the sheet — the card stays as it was
  const receiptShots = useReceiptShots();
  const { clear: clearReceiptShots } = receiptShots;
  // #726: the receipt that already holds a picture taken again
  const [receiptTwin, setReceiptTwin] = useState<ReceiptRow | null>(null);
  useEffect(() => {
    if (receiptPickOpen) return;
    clearReceiptShots();
    setReceiptTwin(null);
  }, [receiptPickOpen, clearReceiptShots]);
  // the receipt on show is kept apart from the open flag: it outlives the close (#496)
  const [receiptLook, setReceiptLook] = useState<ReceiptRow | null>(null);
  const [receiptLookOpen, setReceiptLookOpen] = useState(false);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [receiptStage, setReceiptStage] = useState<ReceiptStage>(AUTO_STAGE);
  const attachedReceipts = useMemo(() => (receiptEntries ?? []).map((one) => one.data), [receiptEntries]);
  const attachedIds = attachedReceipts.map((receipt) => receipt.id);
  const receiptProposal = useMemo(
    () => (attachedReceipts.length > 0 ? undefined : (receiptProposals ?? []).find((l) => l.proposedTxId === tx.id)),
    [attachedReceipts, receiptProposals, tx.id],
  );
  // the suggestions come from the unmatched receipts, never one taken off this transaction (#496)
  const receiptCandidates = useMemo(
    () => candidatesFor(tx, attachableReceipts, receiptProposal?.receiptId, convertReceipt),
    [tx, attachableReceipts, receiptProposal?.receiptId, convertReceipt],
  );
  // a receipt that lands while the card is up joins it: the card only checks the prepared best fit is still free (#565)
  const preparedReceiptId = suggestionFor(suggestions, tx)?.receiptId ?? suggestion?.receiptId;
  const autoReceipt = useMemo(
    () =>
      !receiptProposal && attachedReceipts.length === 0 && preparedReceiptId
        ? (receiptCandidates.find((r) => r.id === preparedReceiptId) ?? null)
        : null,
    [receiptProposal, attachedReceipts, receiptCandidates, preparedReceiptId],
  );
  // #806: a set that only together is the payment is marked in the sheet alone: the Confirm takes it once the person did
  const togetherReceipts = useMemo(
    () => (!receiptProposal && attachedReceipts.length === 0 && !autoReceipt ? (receiptSetFor(tx, receiptCandidates, AUTO_DAYS) ?? []) : []),
    [receiptProposal, attachedReceipts, autoReceipt, tx, receiptCandidates],
  );
  const receiptMarks = sheetMarks(receiptStage, attachedReceipts, autoReceipt, togetherReceipts, receiptCandidates);
  const filingReceipts = useMemo(
    () => cardReceipts(receiptStage, attachedReceipts, receiptProposal, autoReceipt),
    [receiptStage, attachedReceipts, receiptProposal, autoReceipt],
  );
  const receiptFiled = useReceiptFiled(tx, spreadDraft, stagedDraft, filingReceipts, cats);
  const linesBase = stagedDraft ?? spreadDraft;
  const receiptOnCard = useCallback(
    (receiptId: string) => receiptStage.kind === 'auto' && holdsReceipt(attachableReceipts, tx.id, receiptId),
    [receiptStage.kind, attachableReceipts, tx.id],
  );
  const lines = useReviewReceiptLines({
    tx,
    base: linesBase,
    staged: stagedDraft,
    receipts: filingReceipts,
    entries: receiptEntries ?? [],
    holds: receiptOnCard,
    autoFiled: receiptFiled,
    settledEntry: linesBase.cats?.find((e) => e.catId === REIMBURSED_ID),
    mayFile: canEdit,
    cats,
    ops: receiptOps,
    onFiled: () => setStagedDraft(null),
  });
  const { filed } = lines;
  const draft = stagedDraft ?? filed?.draft ?? spreadDraft;
  const receiptCurrencyOf = useReceiptCurrencyOf(
    [...attachedReceipts, ...(receiptStage.kind === 'picked' ? receiptStage.receipts : []), receiptProposal ? { id: receiptProposal.receiptId, currency: receiptProposal.currency } : null, autoReceipt],
    tx.currency,
  );
  const receiptRow = receiptRowFor(
    { attached: attachedReceipts, proposal: receiptProposal, stage: receiptStage, auto: autoReceipt },
    receiptCurrencyOf,
    { currency: tx.currency, convert: convertReceipt },
    lang,
    t,
  );
  const lookAtReceipt = (receipt: ReceiptRow) => {
    setReceiptLook(receipt);
    setReceiptLookOpen(true);
  };
  /** #542: pictures kept on the card attach at once (Skip must not throw them away); #806: beside the receipts it holds */
  const attachReceiptPhoto = async (files: File[]) => {
    setReceiptBusy(true);
    try {
      const kept = await receiptOps.attachPhoto(tx, files);
      if (isTwin(kept)) {
        clearReceiptShots();
        setReceiptTwin(kept.twinOf);
        return;
      }
      setReceiptStage(AUTO_STAGE);
      setReceiptPickOpen(false);
    } finally {
      setReceiptBusy(false);
    }
  };
  const counterAcct = spaceAccounts?.find((a) => a.id === draft.linkedAccountId);
  const readCounterAcct = useSpaceAccount(draft.linkedAccountId);
  // #815: a loan outside the space is only named: what it still owes is not this card's to say
  const ownCounterAcct = readCounterAcct?.outside ? undefined : readCounterAcct;
  // a loan/mortgage counterparty makes it a DEBT payment: the account IS the loan, so the recurring row retires —
  // a payoff transfer is not a recurring cost
  const isLoanCounter = loanCounterOf(counterAcct ?? ownCounterAcct) !== undefined;
  // #693: every row of the loan, as its page reads them — one borrowed before the space's start is still owed
  const loanRows = useSpaceHistoryTransactions(isLoanCounter);
  const counterBankFed = (counterAcct?.source ?? 'manual') !== 'manual';
  const walletFeed = useMemo(() => !!counterAcct && !!allTxs && showsFundedPurchases(allTxs, counterAcct), [counterAcct, allTxs]);
  // #745: a counter row that is plainly this row's other side is linked without asking, shown on the card like a pick.
  // Unlike the person's own pick it is not specific to this card: the similar rows find theirs the same way
  const autoPeerId = useMemo(() => {
    if (pickedPeer || tx.transferPeerId || !allTxs || !counterAcct || counterAcct.type === 'funding') return undefined;
    // a split's parts carry their own counterparties: the row itself has no other side
    if (autoPeerOffFor === counterAcct.id || multiPartSplits(draft)) return undefined;
    return clearCounterRow(allTxs, counterAcct.id, tx, walletFeed)?.id;
  }, [pickedPeer, tx, allTxs, counterAcct, autoPeerOffFor, draft, walletFeed]);
  const peerFaceRow = useMemo(
    () => {
      const standingPeerId = pickedPeer?.txId ?? (releaseStored ? undefined : tx.transferPeerId) ?? autoPeerId;
      return standingPeerId ? allTxs?.find((r) => r.id === standingPeerId) : undefined;
    },
    [tx.transferPeerId, pickedPeer, releaseStored, allTxs, autoPeerId],
  );
  const counterTxRow = counterTxDescriptor(tx, counterAcct, peerFaceRow, counterBankFed, lang, t, () => setCounterTxOpen(true));
  const legAmount = useReviewLegAmount({
    tx,
    account: ownCounterAcct ? counterAcct : undefined,
    filedWhole: !draft.splits?.length,
    otherPeer: peerIsOwnRow(tx, pickedPeer?.txId ?? autoPeerId),
  });
  const activeEvents = useMemo(() => (events ?? []).filter((e) => e.archived !== 1), [events]);
  const pickedEvent = (events ?? []).find((e) => e.id === eventPick);
  // the row's own event stands (archived or not); else the memory's offer, an ACTIVE event of this space only,
  // until the user touches the event row (#161)
  const predictedEventId = useMemo(() => {
    if (tx.eventId) return tx.eventId;
    const offered = suggestion?.eventId;
    return offered && activeEvents.some((e) => e.id === offered) ? offered : null;
  }, [tx.eventId, suggestion?.eventId, activeEvents]);
  useEffect(() => {
    if (!eventTouched.current) setEventPick(predictedEventId);
  }, [predictedEventId]);
  const cat = cats.byId(draft.catId);
  const parentColor = familyColor(cats, cat);
  const multiPart = (draft.splits?.filter((s) => s.catId !== REIMBURSED_ID).length ?? 0) > 1;
  const reimbs = useReviewReimbursements({
    tx,
    draft,
    multiPart,
    allTxs,
    // the detail files a linked credit as reimbursed unless the person chose its category: here that choice is on the card
    onCreditPicked: () => {
      if (stagedDraft && catChosen) return;
      stageSingleCategory(RECEIVED_REIMBURSE_ID);
    },
  });
  useLayoutEffect(() => {
    onPicking(reimbs.picking);
    return () => onPicking(false);
  }, [onPicking, reimbs.picking]);

  // the recurring the row is linked to (the auto-linker's, kept while paused), else the one prepared for it (#565)
  const recMatch = useMemo(() => {
    const stored = tx.recurringId || undefined;
    const id = stored ?? suggestion?.recurringId;
    return id ? recurrings?.find((r) => r.id === id && (r.id === stored || r.active === 1)) : undefined;
  }, [tx.recurringId, suggestion?.recurringId, recurrings]);
  const activeRecs = useMemo(() => (recurrings ?? []).filter((r) => r.active === 1), [recurrings]);
  const manualRec = activeRecs.find((r) => r.id === manualRecId);

  // SP5: an incoming amount exactly matching an open split settlement to me is likely that person paying back
  const settleMatch = useMemo(() => settlementFor(settlements, tx), [tx, settlements]);

  // absolute partitions only fit exact twins (same amount); percentage ones scale to any amount (#211)
  const draftSplits = draft.splits;
  const draftCats = draft.cats;
  const draftCatId = draft.catId;
  const draftCounterId = draft.linkedAccountId;
  const similar = useMemo(() => {
    // a filing made from this card's receipt is this payment's alone: similar payments have receipts of their own
    if (!queue || filed) return [] as SpaceTx[];
    const key = merchantKey(tx.merchant);
    const mustMatchAmount =
      (!!draftSplits?.length && !splitsArePct(draftSplits)) ||
      (!!draftCats?.length && !draftCats.every((e) => e.pct != null));
    // skipped cards left the deck on purpose: bulk must not drag them back in
    return queue.filter(
      (item) =>
        item.id !== tx.id &&
        !skipped.has(item.id) &&
        // forward only (#268): the deck walks oldest to newest, so an older row syncing in mid-card never joins a decision
        item.date >= tx.date &&
        // decisions are sign-bound: a -€1000 sibling must never inherit a "received reimbursement" decision made on +€1000
        Math.sign(item.amountCents) === Math.sign(tx.amountCents) &&
        merchantKey(item.merchant) === key &&
        takesMovement(item, tx, { catId: draftCatId, linkedAccountId: draftCounterId }, spaceAccounts) &&
        (!mustMatchAmount || item.amountCents === tx.amountCents),
    );
  }, [tx, queue, draftSplits, draftCats, draftCatId, draftCounterId, spaceAccounts, skipped, filed]);

  // the pick is bound to ITS counter account: re-picking or detaching the counterparty drops it
  useEffect(() => {
    if (pickedPeer && draft.linkedAccountId !== pickedPeer.linkedId) setPickedPeer(null);
  }, [draft.linkedAccountId, pickedPeer]);
  useEffect(() => {
    if (draft.linkedAccountId) setCounterRequired(false);
  }, [draft.linkedAccountId]);
  // keyed on MEMBERSHIP, not array identity: the native SQL backend re-emits unchanged rows every sync cycle (#340);
  // nothing is ticked until the person ticks it, and a tick goes with a payment that leaves the list
  const similarKey = useMemo(() => similar.map((s) => s.id).sort((a, b) => a.localeCompare(b)).join(','), [similar]);
  useEffect(() => {
    const ids = new Set(similarKey ? similarKey.split(',') : []);
    setBulkSelected((sel) => ([...sel].every((id) => ids.has(id)) ? sel : new Set([...sel].filter((id) => ids.has(id)))));
  }, [similarKey]);

  // quick-creating the counterparty mid-review: the card stages title, currency, payment, due day and a monthly plan (#326)
  useEffect(() => {
    setChooserLoanPrefill({
      name: txTitle(tx),
      currency: tx.currency,
      paymentCents: Math.abs(tx.amountCents),
      paymentDay: Math.min(28, Number(tx.date.slice(8, 10)) || 1),
      paymentEvery: guessCadence([tx.date, ...similar.map((s) => s.date)]),
    });
    return () => setChooserLoanPrefill(null);
    // similarKey stands in for the similar array's identity churn
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tx.id, similarKey]);

  // the recurring owns the category: linking one stages it, and the editor then only offers it or expected reimbursement
  const debtFiled = isLoanCounter || specialCatType(draft.catId) === 'debtPayment';
  const moneyIn = !canBeRecurringCost(tx.amountCents);
  const chosenRec = useMemo(() => {
    if (debtFiled || moneyIn) return undefined; // neither a debt payment nor money coming in carries a recurring link
    const id = chosenRecurringId(recMatch, linkRecurring, manualRecId);
    return id ? (recurrings ?? []).find((r) => r.id === id) : undefined;
  }, [recMatch, linkRecurring, manualRecId, recurrings, debtFiled, moneyIn]);
  useEffect(() => {
    if (!chosenRec?.catId) return;
    // a split container never takes the recurring's category: the parts own theirs
    if (multiPartSplits(draft)) return;
    if (draft.catId === chosenRec.catId || draft.catId === EXPECTED_REIMBURSE_ID) return;
    // the recurring owns ONE category: a staged spread steps aside too
    setStagedDraft(withCategory(withSplits({ ...draft, cats: undefined }, undefined), chosenRec.catId, cats));
    // once per selection — the pick itself is the trigger, not the draft
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenRec?.id, chosenRec?.catId]);
  const recurringAllowedCats = chosenRec?.catId ? [chosenRec.catId, EXPECTED_REIMBURSE_ID] : undefined;

  const catChosen = !!draft.catId && draft.catId !== UNCATEGORIZED_ID;
  const gates = cardRowGates(draft, { recurringOwnsCategory: !!recurringAllowedCats, loanCounter: isLoanCounter, moneyIn });
  const costHeld = heldCostOf(tx.recurringId, recMatch, { link: linkRecurring, moneyIn, parts: !!multiPartSplits(draft), open: gates.recurring });
  const counterRowDoors = buildCounterRowDoors({
    draft,
    locked: !gates.counter,
    amountCents: tx.amountCents,
    cats,
    setCounterAskCat,
    counterFallback,
    setCounterOpen,
    counterChosen,
    setStagedDraft,
  });

  const reasonLine = cardReason(!!filed, standingSuggestion(suggestion, { staged: !!stagedDraft, catId: draft.catId }), t);

  // the cats editor spreads the NET money: a settled `reimbursed` entry is held aside, re-attached on stage (#211)
  const spreadRowCount = draft.cats?.filter((e) => e.catId !== REIMBURSED_ID).length ?? 0;
  const settledCatEntry = draft.cats?.find((e) => e.catId === REIMBURSED_ID);
  const settledCatsCents = settledCatEntry?.amountCents ?? 0;

  const settledCatsFor = (catId: string) =>
    settledCatEntry
      ? [
          ...(Math.abs(tx.amountCents) - settledCatsCents > 0
            ? [{ catId, amountCents: Math.abs(tx.amountCents) - settledCatsCents }]
            : []),
          settledCatEntry,
        ]
      : undefined;

  /** the armed split reset lands at the editor's Done: drops staged event/recurring/note picks, returns the baseline (#330) */
  const takeSplitResetBase = (): ReviewDraft | null => {
    if (!splitResetArmed.current) return null;
    splitResetArmed.current = false;
    eventTouched.current = true; // a conscious reset — the offer stays down
    setEventPick(null);
    setManualRecId(null);
    setNoteDraft(null);
    reimbs.dropWhole();
    return spreadDraft;
  };

  const stageSingleCategory = (catId: string, from?: ReviewDraft | null) => {
    const src = from ?? draft;
    const family = specialCatType(catId);
    // a Transfer pick stages NOTHING yet: the mandatory counterparty answers it (dismiss = rollback); an unlinked transfer
    // is unrepresentable (#133)
    if (family === 'transfer' && !ownStamp) {
      counterFallback.current = src;
      setCounterAskCat(catId);
      setCounterOpen(true);
      return;
    }
    const next = { ...withCategory(withSplits(src, undefined), catId, cats), cats: settledCatsFor(catId) };
    // a REGULAR pick ends any movement story: the counterparty clears with it (#228)
    setStagedDraft(family || ownStamp ? next : { ...next, linkedAccountId: undefined });
    // a family pick asks the counterparty right away (bare is legal; Confirm links the default, #221); Funding asks
    // WHICH funding account, its shared pot pinned (#152)
    const asks = !next.linkedAccountId && !ownStamp && counterTypesFor(catId, cardAccount?.type, directionOfTx(tx))?.length !== 0;
    if (family && family !== 'transfer' && asks) {
      setCounterAskCat(catId);
      counterFallback.current = null;
      setCounterOpen(true);
    }
  };

  /** the editor answered its counterparty already; a BARE entry clears the row link too (#218, #228) */
  const stageSingleEntry = (entry: CatsApplyEntry) => {
    const next = { ...withCategory(withSplits(draft, undefined), entry.catId, cats), cats: settledCatsFor(entry.catId) };
    setStagedDraft({ ...next, linkedAccountId: entry.linkedAccountId });
  };

  const pointAtBlocker = (blocked: ReviewDraft) => {
    if (multiPartSplits(blocked)) setPartsAttention(true);
    else if (!catChosen) setCatRequired(true);
    else setCounterRequired(true);
  };

  /** #802: what the Confirm settles about the card's receipt is written in the Confirm's own set */
  const settleReceiptIn = async (set: Repo, notes: ReceiptNote[]) => {
    const ops = { ...receiptOps, ...receiptLinkOpsIn(set, spaceId, notes) };
    const plan = receiptSettlement(receiptStage, attachedReceipts, receiptProposal, autoReceipt);
    const held = receiptEntries ?? [];
    if (plan.kind === 'accept') await ops.acceptMatch(plan.proposal);
    else if (plan.kind === 'reject') await ops.rejectMatch(plan.proposal);
    else if (plan.kind === 'pick') {
      if (plan.reject) await ops.rejectMatch(plan.reject);
      await ops.holdReceipts(tx.id, held.flatMap((one) => (one.linkId ? [one.linkId] : [])), plan.receipts);
    }
    await keepFiledPicks(ops, spaceId, tx.id, filed, held.map((one) => ({ receiptId: one.data.id, linkId: one.linkId })));
  };

  /** what stops a Confirm before anything is written; where something is missing the card points at it */
  const confirmStopped = (): boolean => {
    // a held deck accepts no further confirms (#268), nor a space read-only to this identity (#505)
    if (walk.held || walk.confirming.current || !canEdit) return true;
    if (!draftReady(draft)) {
      pointAtBlocker(draft);
      return true;
    }
    // a movement category REQUIRES its counterparty, a debt payment its loan: no silent default (#309, #555)
    if (isMovementCat(draft.catId) && !draft.linkedAccountId && !draft.cats?.length && !draft.splits?.length) {
      setCounterRequired(true);
      return true;
    }
    return !!costHeld;
  };

  // one 'review.confirm' span carries every write, so a slow Confirm shows in GlitchTip's Performance view with its waterfall
  const runConfirm = async () => {
    if (confirmStopped()) return;
    // a split container carries no recurring/event of its own: the parts do
    const container = !multiPartSplits(draft);
    // a pick on any PART is specific to this transaction: bulk stands down; a ROW-level pick keeps bulk (#237, #268)
    const partPeers = (draft.splits ?? []).filter((s) => s.transferPeerId && s.catId !== REIMBURSED_ID);
    const bulk = partPeers.length > 0 ? [] : similar.filter((s) => bulkSelected.has(s.id));
    // a disabled row writes nothing (#565)
    const recurringId = confirmedRecurringId({
      container, open: gates.recurring, moneyIn, loaded: !!recurrings, stored: tx.recurringId, chosen: chosenRecurringId(recMatch, linkRecurring, manualRecId),
    });
    const eventId = container && gates.event ? (eventPick ?? undefined) : undefined;
    const note = stagedNoteFor(noteDraft, container, tx.notes);
    const queued = queuedCounterBulk(pickedPeer, bulk, draft, spaceAccounts, recurringId, eventId, note);
    // read now, while the siblings' review flag still stands (#495)
    const receiptWalk = container ? await walkedReceipts(store, spaceId, bulk, receiptsToVerify(bulk, attachableReceipts, receiptProposals)) : [];
    const linkWalk = linkWalkFor(container, reimbs.wholeStaged, allTxs, tx, bulk);
    // a coming queue freezes the deck on this card; the exit flight plays when it finishes (#268)
    if (queued || receiptWalk.length > 0 || linkWalk.length > 0) walk.hold(tx);
    else walk.leave();
    walk.confirming.current = true;
    try {
      // the gate above guarantees every movement confirm carries its picked link (#309); a stored pair re-pointed,
      // released or orphaned lets its peer leg go first, else a stale peer keeps collapsing the pair in the list
      const { releasePeer, pairNew } = pairReleasePlan(tx, draft, pickedPeer, releaseStored);
      const bulkPeers = bulkCounterPeers({ picked: !!pickedPeer, walletFeed, counterAcct, rows: allTxs, bulk, cardPeerId: autoPeerId });
      // the card, its similar rows and every pairing stand or fall together: a failed write leaves them as they were
      const writeSet = async (set: Repo): Promise<void> => {
        if (releasePeer) await releasePeerLeg(set.store, set, spaceId, tx, allTxs);
        await writeConfirmation({
          tx,
          draft,
          recurringId,
          eventId,
          note,
          bulk: pickedPeer ? [] : bulk,
          set,
          pairPeerId: pickedPeer?.txId ?? autoPeerId,
          releasePeer: releasePeer && !pickedPeer,
          bulkPeers,
          spaceId,
          rows: allTxs,
        });
        if (legAmount.typed !== undefined && draft.linkedAccountId) await typeLegOnConfirm(set, tx, draft.linkedAccountId, legAmount.rates, legAmount.typed);
        await pairReviewPicks({ store: set.store, repo: set, spaceId }, tx, pairNew ?? autoPeerId, partPeers);
        await pairBulkPeers({ store: set.store, repo: set, spaceId }, bulk, bulkPeers, allTxs);
        await reimbs.writeStaged(set);
        await settleReceiptIn(set, receiptNotes);
      };
      const receiptNotes: ReceiptNote[] = [];
      // the confirm's writes are one burst, so the screens refresh once when all has landed (Confirm took 3–4 s)
      const landed = await repo.batch(async () => {
        const written = await confirmFailure.run(() => repo.atomic(writeSet));
        if (!written) return false;
        // a picture's own work (its files) is no part of the set: it waits for nothing but the store
        await lines.settlePhoto();
        return true;
      });
      if (!landed) {
        walk.hold(null);
        return;
      }
      walk.startBulkWalks(queued, receiptWalk, linkWalk);
      // other billing cycles of a linked recurring adopt the link in an idle moment, off the tap's path (#554)
      if (recurringId || draft.splits?.some((s) => !!s.recurringId)) runWhenIdle(() => void recurringOps.reconcile().catch(() => undefined));
      // what this card taught reaches the cards still waiting: no stored input shows that the memory moved
      if ((queue?.length ?? 0) > 1) requestReviewSuggestions(spaceId);
      logConfirmActivity({ store, repo, spaceId }, tx, !!pickedPeer, bulk.length);
      logReceiptNotes(store, repo, spaceId, receiptNotes);
      if (tx.recurringId && container && !recurringId) void logActivity(store, repo, spaceId, 'txLink', txTitle(tx));
      hapticNotify('SUCCESS');
    } finally {
      walk.confirming.current = false;
    }
  };
  const confirm = () => measure('review.confirm', runConfirm);

  // desktop: Enter confirms, ←/→ skips — never while a sheet is open or the focus sits in an input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (walk.held || reimbs.picking) return;
      if (document.querySelector('dialog[open], [role="dialog"]')) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void confirm();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        walk.skip(tx.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const heldDeck = heldDeckProps(walk.held);

  return (
    <>
      {walk.pickerHost && reimbs.picker ? createPortal(reimbs.picker, walk.pickerHost) : null}
      {/* desktop starts where the SIDEBAR does (md), not lg: 900px kept the mobile bottom-pinned buttons;
          TOP-anchored, since vertical centering floated the card mid-screen (#151) */}
      <div
        /* a held deck is inert: the queue sheet owns the screen (#268) */
        className={`relative flex min-h-0 flex-1 flex-col md:mx-auto md:w-[520px] md:max-w-full md:flex-none md:pb-10${heldDeck.inertCls}`}
      >
        {walk.leavingHtml && (
          <div
            aria-hidden
            className="m-card-out pointer-events-none absolute inset-x-0 top-0 z-10"
            // our own just-rendered markup, snapshotted for the exit flight
            dangerouslySetInnerHTML={{ __html: walk.leavingHtml }} // NOSONAR
          />
        )}
        {/* #666: beside the sidebar the buttons hang under the card, so every card would move them: a description line
            more, the bulk strip coming or going. The room of a full card is kept, and they stand still */}
        <div ref={walk.cardRef} data-card-id={tx.id} data-testid="review-card-room" className={`m-card-in ${CARD_ROOM_MD}`}>
        <div
          className="mt-4 overflow-hidden rounded-card border border-line bg-surface"
          data-testid="review-card"
          data-held={heldDeck.marker}
        >
          <div className="px-4 pt-3 pb-2.5">
            <div className="text-[11px] text-ink-3" data-testid="review-card-meta">
              {new Intl.DateTimeFormat(LOCALES[lang], { weekday: 'long', day: 'numeric', month: 'long' }).format(localDate(tx.date))}
              {cardAccount && <span> · {cardAccount.name}</span>}
            </div>
            {/* the title wraps instead of truncating; the amount stays aligned to the first line (#339) */}
            <div className="mt-0.5 flex items-start justify-between gap-3">
              <span className="min-w-0 flex-1 text-[16px] leading-snug font-semibold break-words text-ink" data-testid="review-card-title">
                {txTitle(tx)}
                <TitleSearchButton query={txTitle(tx)} testId="review-search-web" />
              </span>
              {/* what the picked reimbursements make of it, before Confirm writes anything: the list's net, the gross struck */}
              <span className="m-num shrink-0 text-right text-[18px] leading-snug text-ink" data-testid="review-card-amount">
                {fmtCents(reimbs.netCents, tx.currency, lang, { sign: true })}
                {reimbs.netCents !== tx.amountCents && (
                  <StruckGross text={fmtCents(tx.amountCents, tx.currency, lang, { sign: true })} testId="review-card-gross" />
                )}
              </span>
            </div>
            {tx.description && (
              // tap to read everything — the clamp sits on an INNER
              // span (display on the button kills -webkit-box)
              <button
                data-testid="review-description"
                aria-expanded={descExpanded}
                onClick={() => setDescExpanded((v) => !v)}
                className="m-tap mt-1 block w-full border-none bg-transparent p-0 text-left font-mono text-[11px] text-ink-3"
              >
                <span data-testid="review-description-text" className={descExpanded ? '' : 'line-clamp-2'}>
                  {cleanBankText(tx.description)}
                </span>
              </button>
            )}
          </div>
          {/* multi-part: these rows vanish, each part carries its own story (#126); inert where the space is read-only (#505) */}
          <div data-testid="review-cats" inert={readOnlyRegion}>
            <RowGroup testId="review-group-cats">
              <CardCategoryRows
                draft={draft}
                fallbackCat={cat}
                fallbackColor={parentColor}
                currency={tx.currency}
                onOpenCategories={() => setCatsOpen(true)}
              />
              <FormBlockerNote show={catRequired && !catChosen} text={t('review.catRequired')} testId="review-cat-required" className="px-4 pb-2" />
              {/* a recurring cost owns the card's one category: its lines cannot spread it */}
              {!multiPart && !recurringAllowedCats && lines.door}
              {/* no "between your own accounts" chip: the category row names the link, detaching lives in the ask (#219, #218) */}
              {settleMatch && (
                <div className="px-4 pt-1 pb-2">
                  <Chip
                    testId="review-settle-match"
                    selected={draft.txType === 'transfer'}
                    onClick={() => setStagedDraft(stageAsSettlement(draft, cats))}
                  >
                    <Icon name="handshake-outline" size={13} />
                    {t('review.settleMatch', {
                      name: settleMatch.fromName ?? t('review.settleSomeone'),
                      split: settleMatch.splitName,
                    })}
                  </Chip>
                </div>
              )}
            </RowGroup>

            {/* rows stand on every card, disabled where the filing cannot use them (#565); recurring is open pre-category (#525) */}
            <RowGroup testId="review-group-actions">
              {!multiPart && (
                <>
                  <button
                    data-testid="review-split-row"
                    onClick={requestSplit}
                    className="m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-4 py-2.5 text-left text-[14px] text-ink"
                  >
                    <Icon name="call-split" size={18} color="var(--m-ink-3)" />
                    <span className="min-w-0 flex-1 truncate">{t('split.title')}</span>
                    <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />
                  </button>
                  <CardCounterRows
                    linkedAccountId={draft.linkedAccountId}
                    onEdit={counterRowDoors.onEdit}
                    required={counterRequired}
                    note={loanOverNote(t, lang, counterAcct, tx, draft, loanRows, legAmount.rates)}
                    counterTx={counterTxRow}
                  />
                  {legAmount.field}
                  <DebtOrRecurringRow
                    enabled={gates.recurring}
                    recMatch={recMatch}
                    linkRecurring={linkRecurring}
                    manualRec={manualRec}
                    amountCents={tx.amountCents}
                    currency={tx.currency}
                    onEdit={() => setRecPickOpen(true)}
                  />
                  {costHeld && <CostHeldRow name={costHeld.name} correction={draft.txType === 'adjustment'} onTakeOut={() => setLinkRecurring(false)} />}
                  <button
                    data-testid="review-event-row"
                    onClick={() => setEventPickOpen(true)}
                    disabled={!gates.event}
                    aria-disabled={!gates.event}
                    className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-4 py-2.5 text-left text-[14px] text-ink${rowOff(gates.event)}`}
                  >
                    <Icon name="party-popper" size={18} color="var(--m-ink-3)" />
                    <span className="min-w-0 flex-1 truncate">{(gates.event ? pickedEvent?.name : undefined) ?? t('events.linkNone')}</span>
                    <span className="text-[11px] text-ink-3">{t('events.linkTitle')}</span>
                    {gates.event && <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />}
                  </button>
                  <ReviewReceiptRow row={receiptRow} onLook={lookAtReceipt} onAsk={() => setReceiptPickOpen(true)} />
                  {reimbs.card && (
                    <ReviewReimbRow
                      card={reimbs.card}
                      staged={reimbs.stagedFor()}
                      allTxs={allTxs ?? []}
                      onOpen={() => reimbs.open()}
                      onUnstage={(key) => reimbs.unstage(undefined, key)}
                      testIdPrefix="review-reimb"
                    />
                  )}
                </>
              )}
              <EntryReviewRow tx={tx} />
            </RowGroup>

            <RowGroup testId="review-group-note">
              {!multiPart && (
                <CardNotesRow testId="review-notes" className="px-4" value={noteDraft ?? tx.notes ?? ''} onChange={setNoteDraft} />
              )}
            </RowGroup>
          </div>
        </div>

        <div inert={readOnlyRegion}>
        <ReviewPartDeck
          splits={draft.splits}
          rowType={draft.txType}
          tx={tx}
          activeEvents={events ?? []}
          // parts pick freely: a split confirm never carries the recurring link (container-only) (#289)
          allowedCatIds={undefined}
          lockedKind={!!ownStamp}
          recurrings={activeRecs}
          attention={partsAttention}
          onOpenValues={() => setSplitOpen(true)}
          onSplits={(next) => setStagedDraft(withSplits(draft, next))}
          onPickExisting={(stage) => stageWithBulkWarning(similar.length, stage, setPickWarn)}
          netOf={reimbs.partNetCents}
          renderPartRows={(part, index) => (
            <>
              {/* a receipt proves the whole payment: every part shows the one receipt, and a pick on any part is the payment's */}
              <ReviewReceiptRow
                row={receiptRow}
                onLook={lookAtReceipt}
                onAsk={() => setReceiptPickOpen(true)}
                testIdPrefix={`deck-receipt-${index}`}
                label={t('split.receiptAllParts')}
                inDeck
              />
              {/* a part links its own reimbursements; a part stored without an id has nothing a link could name */}
              {part.id && reimbs.card && (
                <ReviewReimbRow
                  card={reimbs.card}
                  partId={part.id}
                  staged={reimbs.stagedFor(part.id)}
                  allTxs={allTxs ?? []}
                  onOpen={() => reimbs.open(part.id)}
                  onUnstage={(key) => reimbs.unstage(part.id, key)}
                  testIdPrefix={`deck-reimb-${index}`}
                  inDeck
                />
              )}
            </>
          )}
        />

        {/* a PART-level pick silences the bulk offer; a row-level pick keeps it (#237, #268) */}
        {!(draft.splits ?? []).some((s) => s.transferPeerId) && (
          <BulkConfirmSection similar={similar} selected={bulkSelected} onChange={setBulkSelected} />
        )}
        </div>
        </div>

        {/* mobile: pinned to the thumb at the bottom; md+: attached to the card */}
        <div className="mt-auto pt-4 md:mt-0">
        <WriteFailedNote show={confirmFailure.failed} testId="review-confirm-failed" className="pb-2" />
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="w-28"
            data-testid="review-skip-btn"
            onClick={() => walk.skip(tx.id)}
          >
            {t('review.skip')}
          </Button>
          <Button
            variant="primary"
            className="min-w-0 flex-1"
            data-testid="review-confirm-btn"
            // stays TAPPABLE: the tap marks what blocks (#410); never where the space is read-only (#505)
            disabled={!canEdit}
            onClick={() => void confirm()}
          >
            <span className="truncate">
              {draft.catId && !draft.splits?.length && spreadRowCount <= 1
                ? t('review.confirmAs', { name: catParts(cat, cats, t).name })
                : t('review.confirm')}
            </span>
          </Button>
        </div>
        </div>
      </div>

      <SplitEditorSheet
        open={splitOpen}
        // closing without Done stands the armed reset down (#330)
        onOpenChange={(next) => {
          setSplitOpen(next);
          if (!next) splitResetArmed.current = false;
        }}
        tx={tx}
        // empty value: the editor seeds the current category with the full amount plus one fresh row
        value={draft.splits}
        seedSingle
        seedCatId={draft.catId}
        onApply={(splits) => {
          setStagedDraft(withSplits(takeSplitResetBase() ?? draft, splits ?? undefined));
        }}
        onApplySingle={(catId) => stageSingleCategory(catId, takeSplitResetBase())}
      />
      {/* a spread drops the row-level link; a lone ◆ pick asks its counterparty inside the editor (#211, #228) */}
      <CatsSheet
        open={catsOpen}
        onOpenChange={setCatsOpen}
        subject={{
          id: tx.id,
          label: txTitle(tx),
          catId: draft.catId,
          // the FULL partition rides in: the sheet pins settled bookkeeping read-only and nets the gross (#228)
          cats: draft.cats?.length ? draft.cats : undefined,
          amountCents: Math.abs(tx.amountCents),
          linkedAccountId: draft.linkedAccountId,
          transferPeerId: tx.transferPeerId,
        }}
        currency={tx.currency}
        direction={directionOfTx(tx)}
        txType={draft.txType}
        allowedCatIds={recurringAllowedCats}
        title={t('split.catsTitle')}
        reason={reasonLine}
        includePct
        excludeAccountId={tx.accountId}
        askDisabled={!!ownStamp}
        // munni's own guess landing while the sheet is open is no answer of a person
        counterSettledByHost={stillOwnFill(tx)}
        // the create-category detour stashes the deck's place and returns to this card with the editor reopened (#275)
        onCreateCustomNav={() => setReviewReturn({ skippedIds: [...skipped], txId: tx.id, reopenCats: true })}
        // pick-by-counter: counter-able accounts as filter chips (#339)
        counterPickAccounts={(spaceAccounts ?? [])
          .filter((a) => a.id !== tx.accountId && !a.archived)
          .map((a) => ({ id: a.id, name: a.name, type: a.type }))}
        onApply={(entries) => {
          if (entries.length === 1) {
            stageSingleEntry(entries[0]);
            return;
          }
          const full = settledCatEntry ? [...entries, settledCatEntry] : entries;
          const primary = entries.reduce((best, e) => (e.amountCents > best.amountCents ? e : best), entries[0]);
          setStagedDraft({ ...withCats(draft, full), catId: primary.catId, linkedAccountId: undefined });
        }}
      />
      {/* splitting resets the card's own decisions: a conscious continue, never a silent drop */}
      <Sheet open={splitResetOpen} onOpenChange={setSplitResetOpen} title={t('split.resetWarnTitle')} size="compact">
        <div className="flex flex-col gap-3 pt-1">
          <p className="text-[13px] leading-relaxed text-ink-2">{t('split.resetWarnBody')}</p>
          <Button data-testid="split-reset-continue" onClick={confirmSplitReset}>
            {t('split.resetContinue')}
          </Button>
          <Button variant="outline" data-testid="split-reset-cancel" onClick={() => setSplitResetOpen(false)}>
            {t('action.cancel')}
          </Button>
        </div>
      </Sheet>
      {/* pointing at an EXISTING counter transaction turns bulk off: the siblings' counterparts can't be predicted (#237) */}
      <Sheet
        open={pickWarn !== null}
        onOpenChange={(next) => {
          if (!next) setPickWarn(null);
        }}
        title={t('review.pickBulkTitle')}
        size="form"
      >
        <p className="pb-4 text-[13px] leading-relaxed text-ink-2" data-testid="review-pick-warn">
          {t('review.pickBulkBody', { n: pickWarn?.n ?? 0 })}
        </p>
        <div className="flex flex-col gap-2">
          <Button
            data-testid="review-pick-continue"
            onClick={() => {
              pickWarn?.stage();
              setPickWarn(null);
            }}
          >
            {t('review.pickBulkGo')}
          </Button>
          <Button variant="outline" data-testid="review-pick-cancel" onClick={() => setPickWarn(null)}>
            {t('action.cancel')}
          </Button>
        </div>
      </Sheet>
      <CounterpartySheet
        open={counterOpen}
        onOpenChange={(open) => {
          setCounterOpen(open);
          if (!open) {
            // dismissed without a pick: a user-chosen transfer rolls
            // back — an unlinked transfer is unrepresentable
            if (!counterChosen.current && counterFallback.current) setStagedDraft(counterFallback.current);
            counterFallback.current = null;
            counterChosen.current = false;
            setCounterAskCat(null);
          }
        }}
        excludeAccountId={tx.accountId}
        currentLinkedId={draft.linkedAccountId}
        amountCents={tx.amountCents}
        defaultFamily={askDefaultFamily(counterAskCat)}
        counterTypes={counterTypesFor(counterAskCat ?? undefined, cardAccount?.type, directionOfTx(tx))}
        // ONE tap, no fork sheet after the pick: the Counter-transaction row owns the leg question (#237)
        onChoose={(account) => {
          counterChosen.current = true;
          setStagedDraft(withLinkedAccount(draft, account, cats, tx.amountCents, cardAccount?.type));
        }}
        // removal resets the pick: the counterparty and the category are one fact (#228)
        onDetach={counterRowDoors.onDetach}
      />
      {/* picker shared with the transaction detail; a pick stages it for the confirm; pictures attach once kept (#542) */}
      <ReceiptPickSheet
        open={receiptPickOpen}
        onOpenChange={setReceiptPickOpen}
        title={t('receipt.attach')}
        testIdPrefix="review-receipt"
        jumpDate={tx.date}
        proposal={receiptProposal}
        candidates={suggestionsFor(receiptMarks.leading, receiptCandidates)}
        all={attachableReceipts?.rows ?? []}
        selectedIds={receiptMarks.marked}
        attachedIds={attachedIds}
        several
        together={togetherReceipts}
        paymentCents={Math.abs(tx.amountCents)}
        noneSelected={receiptStage.kind === 'none'}
        currency={tx.currency}
        attachedTo={receiptElsewhere}
        describeTx={describeReceiptTx}
        onAccept={(link) => { void receiptOps.acceptMatch(link); setReceiptPickOpen(false); }}
        onReject={(link) => { void receiptOps.rejectMatch(link); setReceiptPickOpen(false); }}
        onPick={(rows) => { setReceiptStage(stageOf(rows)); setReceiptPickOpen(false); }}
      >
        {receiptTwin && (
          <OfferedTwinNote
            twin={receiptTwin}
            testIdPrefix="review-receipt"
            attachedIds={attachedIds}
            offered={attachableReceipts?.rows}
            onUse={() => {
              setReceiptStage(stageOf([...filingReceipts.filter((r) => r.id !== receiptTwin.id), receiptTwin]));
              setReceiptPickOpen(false);
            }}
          />
        )}
        <ReceiptShotsStep
          testIdPrefix="review-receipt"
          shots={receiptShots}
          busy={receiptBusy}
          doneLabel={t('receipt.shots.keep')}
          onDone={(files) => void attachReceiptPhoto(files)}
        />
      </ReceiptPickSheet>
      {lines.sheet}
      {/* the card mounts with every payment: the look and its reads wait for the first look */}
      {receiptLook && (
        <ReceiptPeekSheet
          open={receiptLookOpen}
          onOpenChange={setReceiptLookOpen}
          receipt={receiptLook}
          currency={tx.currency}
          onChange={() => {
            setReceiptLookOpen(false);
            setReceiptPickOpen(true);
          }}
          testIdPrefix="review-receipt-look"
        />
      )}
      {/* a held deck folds it away: the queue's own match sheet is the only one on screen (#268) */}
      {counterAcct && !walk.held && (
        <CounterMatchSheet
          open={counterTxOpen}
          onOpenChange={setCounterTxOpen}
          target={{ id: counterAcct.id, name: counterAcct.name }}
          anchor={{ id: tx.id, amountCents: tx.amountCents, date: tx.date }}
          rows={allTxs ?? []}
          onCreate={resetPickDoor(counterBankFed, false, () => { setPickedPeer(null); setReleaseStored(!!tx.transferPeerId); setAutoPeerOffFor(counterAcct.id); })}
          onWait={resetPickDoor(counterBankFed, true, () => { setPickedPeer(null); setReleaseStored(!!tx.transferPeerId); setAutoPeerOffFor(counterAcct.id); })}
          onPick={(pickedId) => {
            setReleaseStored(false);
            setPickedPeer({ txId: pickedId, linkedId: counterAcct.id });
          }}
        />
      )}
      <RecurringPickSheet
        open={recPickOpen}
        onOpenChange={setRecPickOpen}
        recurrings={activeRecs}
        selectedId={chosenRecurringId(recMatch, linkRecurring, manualRecId) ?? null}
        currency={deck.space?.currency ?? 'EUR'}
        onPick={(id) => {
          // the auto-match keeps toggle semantics: picking it re-arms the link, "no link" disarms; anything else is a manual pick
          if (id !== null && id === recMatch?.id) {
            setLinkRecurring(true);
            setManualRecId(null);
          } else {
            if (recMatch) setLinkRecurring(false);
            setManualRecId(id);
          }
          setRecPickOpen(false);
        }}
        onCreate={() => {
          setRecCreating(true);
          setRecPickOpen(false);
        }}
      />
      {/* onSaved carries the new id: sniffing the live-query list after close was a lost race, so "create" never attached */}
      {recCreating && (
        <RecurringFormSheet
          initial={{ ...formFromTx(tx, lang), catId: stagedRealCatId(draft.catId) }}
          onSaved={(id) => {
            if (recMatch) setLinkRecurring(false);
            setManualRecId(id);
          }}
          onClose={() => setRecCreating(false)}
        />
      )}
      <Sheet open={eventPickOpen} onOpenChange={setEventPickOpen} title={t('events.linkTitle')} size="form" dragHandle>
        <div className="pt-1" data-testid="review-event-list">
          <button
            data-testid="review-event-none"
            onClick={() => {
              eventTouched.current = true;
              setEventPick(null);
              setEventPickOpen(false);
            }}
            className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-1 py-3 text-left text-[14px] text-ink-2"
          >
            <Icon name="close-circle-outline" size={18} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1 truncate">{t('events.linkNone')}</span>
            {!eventPick && <Icon name="check" size={17} color="var(--m-accent-deep)" />}
          </button>
          <EventPickList
            events={events ?? []}
            selectedId={eventPick}
            testIdPrefix="review-event-"
            onPick={(id) => {
              eventTouched.current = true;
              setEventPick(id);
              setEventPickOpen(false);
            }}
          />
          <button
            data-testid="review-event-create"
            onClick={() => {
              setEventCreating(true);
              setEventPickOpen(false);
            }}
            className="m-tap flex w-full items-center gap-3 px-1 py-3 text-left text-[14px] font-medium text-accent-deep"
          >
            <Icon name="plus" size={18} />
            {t('events.new')}
          </button>
        </div>
      </Sheet>
      {eventCreating && (
        <EventFormSheet
          initial="new"
          onSaved={(id) => {
            eventTouched.current = true;
            setEventPick(id);
          }}
          onClose={() => setEventCreating(false)}
        />
      )}
    </>
  );
}
