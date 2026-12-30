import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useSpaceAccounts, useSpaceHistoryTransactions, useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import { useEvents } from '@/application/events';
import { EventPickList } from '@/features/events/EventPickList';
import { AppBar, IconButton } from '@/ui/AppBar';
import { ChoiceMark } from '@/ui/ChoiceMark';
import { useDiscardGuard } from '@/ui/DiscardGuard';
import { REIMBURSED_ID, UNCATEGORIZED_ID, specialCatType } from '@/domain/categories';
import { NOT_BANK_SET } from '@/domain/entryMatch';
import { isKeptEntry, isOwnMint } from '@/domain/feedIds';
import { tickFields } from '@/domain/tickSet';
import { amountOnOtherSide, followOnOtherSide, otherSideOf } from '@/application/movementAmount';
import type { OtherSide } from '@/application/movementAmount';
import { catsAtAmount, resizeSplits } from '@/domain/txSlices';
import { withManualBalance, writeTxTransform, type SpaceAccount } from '@/db/joined';
import { useCounterAccounts } from '@/application/accounts';
import { counterTypesFor, pickedCounterCat } from '@/domain/txType';
import { defaultFamilyFor } from '@/domain/defaultAccounts';
import { useLang } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import { NO_HOLD, totalReimbursedCents } from '@/domain/reimbursement';
import type { ReimbursementHold } from '@/domain/reimbursement';
import { txTitle } from '@/lib/text';
import { recurringHoldOf, stillHeld, takeOutOfCosts } from '@/application/recurringHold';
import type { RecurringHold } from '@/application/recurringHold';
import { reimbursementHold, turnHeldBy } from '@/application/reimbursementHold';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { useQuery } from '@/db/useQuery';
import { logActivity } from '@/application/activity';
import { bankFitFor, linkEntry } from '@/application/entryLink';
import type { BankRowRef } from '@/application/entryLink';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { setSpaceAddAccountIntent } from '@/features/spaces/spaceAccountsHandoff';
import { applyHistoryMove } from '@/application/historyStart';
import { catName, catParts, useCategories } from '@/features/categories/useCategories';
import { localToday, useRecurrings } from '@/application/recurring';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import type { AmountProblem } from '@/lib/amountProblem';
import { centsToInput, fieldCents, fmtCents } from '@/lib/money';
import { legInOtherCurrency, mintOn } from '@/application/mirrorMint';
import { settleCounterEntry } from '@/application/counterEntry';
import { hasTurned, turnPartEntries, turnedWord } from '@/application/turnedPayment';
import { followInOtherSpaces, txAsStored, writeTxEdit } from '@/application/txRecord';
import type { RateBook } from '@/domain/fx';
import { useRateBook } from '@/application/fxBook';
import { suggestCounter } from '@/domain/counterAmount';
import type { CounterSuggestion } from '@/domain/counterAmount';
import { CounterAmountField } from '@/ui/CounterAmountField';
import { loanOwedOf, wouldOverpayCents } from '@/application/loanBalance';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { Chip } from '@/ui/primitives';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountRow, RecurringRow, TransactionRow, TxSplitCat } from '@/db/types';
import { RecurringVisual } from '@/features/recurring/RecurringVisual';
import { typeDef } from '@/features/accounts/accountTypes';
import { AmountInput } from '@/ui/AmountInput';
import { Button } from '@/ui/Button';
import { useFormField, useFormFill } from '@/ui/formFill';
import type { FormFill } from '@/ui/formFill';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { InfoHint } from '@/ui/InfoHint';
import { Sheet } from '@/ui/Sheet';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { CounterConflict } from './CounterConflict';
import { CatsSheet } from './PartCatsSheet';
import { ReimburseLinkPicker, StagedLinkRows, linkEntriesFor } from './ReimburseLinkScreen';
import type { PickedLink } from './ReimburseLinkScreen';
import { useReimburseLinks } from './useReimburseLinks';
import { minaSuggestedTx } from '@/features/mina/steps';
import { HeldNote, TurnHeldNote } from './TurnHeldNote';
import { CounterpartySheet } from './TxKindSheet';
import { readForm } from './txFormReading';
import type { TxFormReading } from './txFormReading';
import { editedTxFields, formEntry, heldCounter, movesTheLeg, newTxFields, storedValues, valuesOnRow } from './txFormSave';
import type { TxFiling, TxFormTouched, TxFormValues } from './txFormSave';

interface TxFormSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** the stored payment as this space reads it: its record may be another space's */
  tx?: SpaceTx;
  /** the debt detail's "add payment" door: the form opens as a transfer onto this counterparty */
  prefill?: { linkedAccountId: string; merchant?: string };
}

/** The counterparty's own entry takes over what the save changed of the payment, also with the same counterparty. The
 *  form writes the stored row and not through writeTxTransform, so its leg is followed here. */
async function followCounterLeg(
  set: Repo,
  saved: SpaceTx,
  before: SpaceTx | undefined,
  leg: { rates: RateBook; typed: { on: string; cents: number } | undefined },
): Promise<void> {
  const from = before?.linkedAccountId ?? undefined;
  if (!from && !saved.linkedAccountId) return;
  const typed = leg.typed && leg.typed.on === saved.linkedAccountId ? leg.typed.cents : undefined;
  await settleCounterEntry(set, saved, { from, make: typed === undefined ? 'linked' : 'asked', rates: leg.rates, cents: typed });
}

/** The parts of an entry taken apart add up to it and run its way: a corrected amount is shared out over them as they
 *  stood, and turned around each part's category and entry turn along */
async function followParts(set: Repo, saved: SpaceTx, before: SpaceTx, rates: RateBook): Promise<void> {
  const splits = resizeSplits(before.splits, Math.abs(saved.amountCents)) ?? before.splits;
  const turned = hasTurned(before, saved.amountCents);
  if (splits === before.splits && !turned) return;
  const word = turned ? await turnedWord(set.store, { ...saved, splits }) : { splits };
  await writeTxTransform(set, { id: saved.id, spaceId: saved.spaceId, feedSpaceId: before.feedSpaceId, needsReview: 0 }, word);
  if (turned) await turnPartEntries(set, { ...saved, ...word } as SpaceTx, rates);
}

/** still the movement it was: the same other side, in the same currency */
const sameMovement = (before: SpaceTx, saved: SpaceTx): boolean =>
  saved.adjustment !== 1 && saved.currency === before.currency && (saved.linkedAccountId ?? null) === (before.linkedAccountId ?? null);

/** a form says no cost was left behind until its person takes the payment out of one */
const NO_COSTS: readonly string[] = [];

type HeldAs = 'turn' | 'correction';

/** a turn into money coming in, or into a correction, that would drop the recurring cost: null where it drops none */
const dropsCostAs = (row: TransactionRow | undefined, read: TxFormReading, values: TxFormValues): HeldAs | null => {
  if (!row || isKeptEntry(row)) return null;
  if (turnsRow(row, read, values.isExpense)) return 'turn';
  return values.filing.adjustment && row.adjustment !== 1 ? 'correction' : null;
};

/** the person took the payment's own link off in the form */
const linkTakenOff = (touched: TxFormTouched, values: TxFormValues): boolean => touched.recurringId && !values.recurringId;

/** saving the editor confirms the payment: one that waits for its review is marked seen whatever was changed. A bank
 *  row the person said is another payment is kept apart from this one */
const confirmFields = (row: SpaceTx | undefined, apart: string | undefined) => ({
  ...(row?.needsReview === 1 ? { needsReview: 0 as const } : {}),
  ...tickFields(NOT_BANK_SET, apart ? [apart] : []),
});

/** the costs that keep the payment from becoming what the form says. A link the person took off in the form is let go
 *  already; a correction is this space's word and takes no other side along */
async function costHoldFor(store: StorageBackend, row: SpaceTx, as: HeldAs, linkOff: boolean, letGo: readonly string[]): Promise<RecurringHold | null> {
  const own = linkOff ? { ...row, recurringId: undefined } : row;
  const hold = stillHeld(await recurringHoldOf(store, own), letGo);
  if (as === 'turn' || !hold) return hold;
  const here = hold.here.filter((cost) => cost.txId === row.id && cost.recurringId === own.recurringId);
  return here.length > 0 ? { here, elsewhere: [] } : null;
}

const COST_TEXT = { turn: 'txform.recurringFlip', correction: 'txform.recurringCorrection' } as const;

function CostHeldNote({ hold, as, onTakeOut }: Readonly<{ hold: RecurringHold; as: HeldAs; onTakeOut: () => void }>) {
  const { t } = useLang();
  const here = hold.here.length > 0;
  const names = [...new Set(here ? hold.here.map((cost) => cost.name) : hold.elsewhere)].join(', ');
  return (
    <HeldNote
      testId="txform-recurring-held"
      text={t(here ? COST_TEXT[as] : 'txform.recurringFlipElsewhere', { name: names })}
      action={
        here && (
          <Button size="sm" variant="outline" data-testid="txform-recurring-take-out" onClick={onTakeOut}>
            {t('txform.recurringTakeOut')}
          </Button>
        )
      }
    />
  );
}

/** a payment that names a counterparty and no entry of it: the entry may never have been made */
const lacksEntry = (saved: SpaceTx): boolean => !!saved.linkedAccountId && !saved.transferPeerId;

function CounterAdjustRows({
  counterName,
  locked = false,
  disabled = false,
  adjustment,
  counterBlocker,
  counterNote,
  conflict,
  onCounter,
  onToggleAdjustment,
  noAdjustment = false,
}: Readonly<{
  /** a warning about the counterparty picked, under its row (#693) */
  counterNote?: string;
  /** #834: the counterparty was set elsewhere and does not go with the category confirmed here */
  conflict?: ReactNode;
  /** #547: a bank fills the account — its balance is the bank's, there is nothing to correct by hand */
  noAdjustment?: boolean;
  counterName: string | undefined;
  /** a balance correction has no other side */
  locked?: boolean;
  /** #348: an ordinary category has no other side: the row stands inert until the category makes it a movement */
  disabled?: boolean;
  adjustment: boolean;
  counterBlocker?: string;
  onCounter: () => void;
  onToggleAdjustment: () => void;
}>) {
  const { t } = useLang();
  return (
    <>
      <button
        data-testid="txform-counter"
        onClick={locked || disabled ? undefined : onCounter}
        disabled={disabled}
        aria-disabled={disabled}
        className={`m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[15px] text-ink${blockerRing(!!counterBlocker)}${disabled ? ' opacity-50' : ''}`}
      >
        <Icon name="bank-transfer" size={20} color={counterBlocker ? 'var(--m-negative)' : 'var(--m-ink-3)'} />
        <span className={`flex-1${counterBlocker ? ' text-negative' : ''}`}>{counterName ?? t('tx.counterNone')}</span>
        <span className="text-xs text-ink-3">{t('tx.counterparty')}</span>
        <Icon name={locked ? 'lock-outline' : 'chevron-right'} size={locked ? 14 : 18} color="var(--m-ink-4)" />
      </button>
      <FormBlockerNote show={!!counterBlocker} text={counterBlocker ?? ''} testId="txform-save-blocker" />
      {conflict}
      {counterNote && (
        <p className="flex items-start gap-1.5 px-1 text-[11px] leading-snug font-medium text-warning" data-testid="txform-loan-over">
          <Icon name="alert-outline" size={14} />
          <span>{counterNote}</span>
        </p>
      )}
      {!noAdjustment && (
        <button
          data-testid="txform-adjustment"
          aria-pressed={adjustment}
          onClick={onToggleAdjustment}
          className="m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-2.5 text-left text-[13px] text-ink-2"
        >
          <Icon name="tune-variant" size={18} color="var(--m-ink-3)" />
          <span className="flex-1">{t('txform.adjustment')}</span>
          <ChoiceMark of="several" on={adjustment} />
        </button>
      )}
    </>
  );
}

/** what a category confirmed in the sheet says of the counterparty: an account picked there is the person's own answer;
 *  else the one the sheet opened with stays, or goes with the category. One an earlier confirm let go still stands on the
 *  stored payment */
function confirmedBeside(answer: string | null, opened: string | null, before: TxFiling): { picked: string } | Pick<TxFiling, 'beside' | 'letsGo'> {
  if (answer && answer !== opened) return { picked: answer };
  const beside = opened === null && before.letsGo ? (before.beside ?? null) : opened;
  return { beside, letsGo: !answer };
}

/** what an empty form opens with; Mina's demo suggestion pre-fills, category included, and the act accepts any values */
/** the account shown in place of a counterparty that does not fit; none while it is being let go, or on a correction */
const besideOf = (filing: TxFiling): string | null => (filing.adjustment || filing.letsGo ? null : (filing.beside ?? null));

/** the category a payment is filed under as the form stands: a correction has its own */
const filedCat = (adjustment: boolean, catId: string): string => (adjustment ? 'balanceAdjustment' : catId);

/** what the untouched fields show: the stored payment's values, or those the form opened with */
const shownValues = (tx: SpaceTx | undefined, opening: TxFormValues, lang: Lang): TxFormValues => (tx ? storedValues(tx, lang) : opening);

function openingValues(prefill: TxFormSheetProps['prefill']): TxFormValues {
  const suggested = minaSuggestedTx();
  const catId = suggested?.catId ?? UNCATEGORIZED_ID;
  const linkedAccountId = prefill?.linkedAccountId ?? null;
  return {
    amount: suggested?.amount ?? '',
    isExpense: true,
    merchant: prefill?.merchant ?? suggested?.merchant ?? '',
    date: localToday(),
    accountId: null,
    filing: { catId, fromCounter: !!linkedAccountId && catId === UNCATEGORIZED_ID, cats: null, adjustment: false },
    linkedAccountId,
    recurringId: null,
    notes: '',
    eventId: null,
    countIn: true,
  };
}

/** a split container owns no category: the row states the parts and stays inert (#211) */
function FormCategoryRow({
  tx,
  cat,
  cats,
  stagedCats,
  bad,
  onOpen,
}: Readonly<{
  tx: TransactionRow | undefined;
  cat: ReturnType<ReturnType<typeof useCategories>['byId']>;
  cats: ReturnType<typeof useCategories>;
  stagedCats: TxSplitCat[] | null;
  bad: boolean;
  onOpen: () => void;
}>) {
  const { t } = useLang();
  if (tx?.splits?.length) {
    return (
      <div
        data-testid="txform-category-parts"
        className="flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[15px] text-ink-3"
      >
        <Icon name="call-split" size={20} color="var(--m-ink-4)" />
        <span className="flex-1">
          {t('split.partsSection')} · {tx.splits.filter((s) => s.catId !== REIMBURSED_ID).length}
        </span>
      </div>
    );
  }
  return (
    <button
      data-testid="txform-category"
      onClick={onOpen}
      data-invalid={bad || undefined}
      className={`m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[15px] text-ink${blockerRing(bad)}`}
    >
      <Icon name={cat.icon} size={20} color={cat.color ?? cats.byId(cat.parentId).color} />
      <span className="flex-1">
        {stagedCats && stagedCats.length > 1
          ? stagedCats.map((entry) => catParts(cats.byId(entry.catId), cats, t).name).join(' · ')
          : catParts(cat, cats, t).name}
      </span>
      <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
    </button>
  );
}

const askDefaultFamily = (catId: string | null) =>
  catId && specialCatType(catId) ? (defaultFamilyFor(catId) ?? undefined) : undefined;

const fieldBlocker = (field: string, current: string, text: string): string | undefined =>
  current === field ? text : undefined;

/** links already on an entry, on either side of them: corrected below what was paid back, the rest would stay used up
 *  and count nowhere */
function linkedBlockFor(
  t: TFunc,
  lang: Lang,
  entry: { linkedCents: number; linkedCurrency: string; cents: number | null; currency: string },
): string | undefined {
  if (entry.linkedCents <= 0) return undefined;
  // what was paid back is in the entry's own currency: no rate is at hand to weigh it against another
  if (entry.linkedCurrency !== entry.currency) return t('txform.linkedCurrency', { currency: entry.linkedCurrency });
  if (entry.cents === null || entry.linkedCents <= entry.cents) return undefined;
  return t('txform.linkedOver', { amount: fmtCents(entry.linkedCents, entry.currency, lang) });
}

/** what the form is open on: the payment it edits, a new one, or nothing while it is closed */
const openedOn = (open: boolean, tx: { id: string } | undefined): string | null => (open ? (tx?.id ?? 'new') : null);

/** #693: what the loan still owes reads its own rows too; only a new payment asks */
const asksDebtRows = (tx: unknown, adjustment: boolean, counter: { type?: string } | undefined): boolean =>
  !tx && !adjustment && (counter?.type === 'loan' || counter?.type === 'mortgage');

/** #348: the counterparty opens once the category makes the row a movement (or one is set) */
const opensCounter = (linkedAccountId: string | null | undefined, catId: string | undefined, staged: readonly { catId: string }[] | null | undefined): boolean =>
  !!linkedAccountId || !!specialCatType(catId) || !!staged?.some((e) => specialCatType(e.catId));

/** what holds the stored payment's side or amount up as the form reads now; `hold` is what the links in every space say */
const rowBlockFor = (
  t: TFunc,
  lang: Lang,
  { row, read, expense, hold }: { row: TransactionRow | undefined; read: TxFormReading; expense: boolean; hold: ReimbursementHold },
): string | undefined =>
  // munni's own entry is the other side of a payment: turned by itself, the two would run the same way
  (row && isKeptEntry(row) && expense !== (row.amountCents < 0) ? t('txform.entryFollows') : undefined) ??
  linkedBlockFor(t, lang, {
    linkedCents: Math.max(totalReimbursedCents(row ?? {}), hold.paidBackCents, hold.givenCents),
    linkedCurrency: row?.currency ?? read.currency,
    cents: read.cents,
    currency: read.currency,
  });

/** the money would run the other way than it is stored; a balance to land on can turn it as well as the switch does */
const turnsRow = (row: TransactionRow | undefined, read: TxFormReading, expense: boolean): boolean =>
  !!row && (read.adjustDelta === null ? expense !== row.amountCents < 0 : hasTurned(row, read.adjustDelta));

/** the other side of the movement holds the amount where it is; undefined where it follows, or keeps its own */
function movementBlockFor(t: TFunc, lang: Lang, row: SpaceTx | undefined, read: TxFormReading, other: OtherSide | null | undefined): string | undefined {
  // a correction has no other side, and an entry moved to another currency is weighed once it stands there
  if (!row || !other || read.adjustDelta !== null || read.currency !== row.currency || read.cents === null) return undefined;
  const outcome = amountOnOtherSide(row, read.signed, other);
  if (!('refused' in outcome)) return undefined;
  switch (outcome.refused) {
    case 'bankStated':
      return t('txform.otherStated', { amount: fmtCents(Math.abs(other.amountCents), other.currency, lang) });
    case 'partOfSplit':
      return t('txform.otherPart');
    case 'paidBack':
      return t('txform.otherPaidBack', { amount: fmtCents(other.paidBackCents, other.currency, lang) });
    case 'readOnly':
      return t('txform.otherReadOnly');
  }
}

/** The staged spread as the save will keep it: shared out over the amount as it reads now, each part keeping the percent
 *  it was typed as. Opened after the amount or its currency changed, the sheet showed figures of before. */
function spreadAtAmount(staged: TxSplitCat[] | null, catId: string, absCents: number): TxSplitCat[] | null {
  if (!staged || absCents <= 0) return staged;
  const shared = catsAtAmount(staged, catId, absCents);
  if (!shared) return staged;
  return shared.map((entry) => {
    const pct = staged.find((before) => before.catId === entry.catId)?.pct;
    return pct === undefined ? entry : { ...entry, pct };
  });
}

const optionRow = (selected: boolean, onClick: () => void, content: React.ReactNode, testId: string) => (
  <button
    key={testId}
    data-testid={testId}
    onClick={onClick}
    className="m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0"
  >
    {content}
    {selected && <Icon name="check" size={17} color="var(--m-accent-deep)" />}
  </button>
);

function RecurringPickSheet({
  open,
  onOpenChange,
  recurrings,
  recurringId,
  onPick,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recurrings: readonly Pick<RecurringRow, 'id' | 'name' | 'logo' | 'icon' | 'kind'>[];
  recurringId: string | null;
  onPick: (id: string | null) => void;
}>) {
  const { t } = useLang();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('recurring.linkTitle')} size="form" dragHandle>
      <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="txform-recurring-options">
        {optionRow(
          !recurringId,
          () => onPick(null),
          <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{t('recurring.linkNone')}</span>,
          'txform-recurring-none',
        )}
        {recurrings.map((r) =>
          optionRow(
            recurringId === r.id,
            () => onPick(r.id),
            <span className="flex min-w-0 flex-1 items-center gap-2.5">
              <RecurringVisual rec={r} size={16} active={false} />
              <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{r.name}</span>
            </span>,
            `txform-recurring-${r.id}`,
          ),
        )}
      </div>
    </Sheet>
  );
}

function AccountPickSheet({
  open,
  onOpenChange,
  accounts,
  selectedId,
  onPick,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: readonly AccountRow[];
  selectedId: string | null;
  onPick: (id: string) => void;
}>) {
  const { t } = useLang();
  const { fmtSensitive } = useDisplayMoney();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('txform.account')} size="form" dragHandle>
      <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="txform-account-options">
        {accounts.map((account) => (
          <button
            key={account.id}
            data-testid={`txform-account-${account.id}`}
            onClick={() => {
              onPick(account.id);
              onOpenChange(false);
            }}
            className="m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0"
          >
            <Icon name={typeDef(account.type).icon} size={18} color="var(--m-ink-2)" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] text-ink">{account.name}</span>
              <span className="block truncate text-[11px] text-ink-3">
                {t(typeDef(account.type).labelKey)}
                {account.iban ? ` · …${account.iban.slice(-4)}` : ''}
              </span>
            </span>
            <span className="m-num text-[12px] text-ink-3">{fmtSensitive(account.balanceCents, account.currency, { asRecorded: true })}</span>
            {selectedId === account.id && <Icon name="check" size={17} color="var(--m-accent-deep)" />}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

/** #228: removing the counterparty resets a special category */
const detachedCatFor = (catId: string): string => (specialCatType(catId) ? UNCATEGORIZED_ID : catId);

function AccountFieldRow({ account, onOpen, bad = false }: Readonly<{ account: AccountRow | undefined; onOpen: () => void; bad?: boolean }>) {
  const { t } = useLang();
  return (
    <button
      data-testid="txform-account"
      onClick={onOpen}
      // S6811: buttons take no aria-invalid; the ring and this flag signal the field instead
      data-invalid={bad || undefined}
      className={`m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[15px] text-ink${blockerRing(bad)}`}
    >
      <Icon name={account ? typeDef(account.type).icon : 'bank-outline'} size={20} color="var(--m-ink-3)" />
      <span className={`min-w-0 flex-1 truncate ${account ? '' : 'text-warning'}`}>{account?.name ?? t('txform.pickAccount')}</span>
      <span className="text-xs text-ink-3">{t('txform.account')}</span>
      <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
    </button>
  );
}

function manualBlockerFor(args: {
  attempted: boolean;
  valid: boolean;
  merchant: string;
  amountWrong: AmountProblem | null;
  lostCat: boolean;
  counterConflict: boolean;
  adjustNoop: boolean;
  effectiveAccount: string | null;
  counterMissing: boolean;
  startGateBlocking: string | undefined;
  futureOnBank: boolean;
  stagedOver?: string;
  /** said with its own button from the moment the payment is turned */
  turnHeld: boolean;
  linkedBlock?: string;
  /** the counterparty's side of the amount, said under its own field */
  legWrong: boolean;
  t: ReturnType<typeof useLang>['t'];
}): [string, string] {
  const { t } = args;
  if (!args.attempted || args.valid) return ['', ''];
  if (!args.merchant.trim()) return ['merchant', t('form.needName')];
  if (args.amountWrong) return ['amount', amountSays(t, args.amountWrong)];
  if (args.adjustNoop) return ['amount', t('txform.adjustNoop')];
  if (args.turnHeld) return ['amount', ''];
  if (args.linkedBlock) return ['amount', args.linkedBlock];
  if (!args.effectiveAccount) return ['account', t('form.needAccount')];
  if (args.futureOnBank) return ['date', t('txform.futureDate')];
  // these two are said under their field from the moment they are so, not only once a save was tried
  if (args.counterConflict) return ['counter', ''];
  if (args.lostCat) return ['category', ''];
  if (args.counterMissing) return ['counter', t('review.counterRequired')];
  if (args.legWrong) return ['counterAmount', ''];
  if (args.stagedOver) return ['reimb', t('txform.reimbOver', { amount: args.stagedOver })];
  if (args.startGateBlocking) return ['form', t('form.fixErrors')];
  return ['form', t('form.needFields')];
}

function AdjustmentPanel({
  show,
  adjustTarget,
  onMode,
  adjustDelta,
  adjustBase,
  currency,
}: Readonly<{
  show: boolean;
  adjustTarget: boolean;
  onMode: (target: boolean) => void;
  adjustDelta: number | null;
  adjustBase: number;
  currency: string;
}>) {
  const { t, lang } = useLang();
  // #530: the balance before and after hides with the sensitive figures; the change itself is the row
  const { fmtSensitive } = useDisplayMoney();
  if (!show) return null;
  return (
    <div className="flex flex-col gap-2 rounded-card border border-line bg-bg-2 px-4 py-3" data-testid="txform-adjust-panel">
      <div className="flex gap-1.5">
        <Chip testId="txform-adjust-mode-delta" selected={!adjustTarget} onClick={() => onMode(false)}>
          {t('txform.adjustModeDelta')}
        </Chip>
        <Chip testId="txform-adjust-mode-target" selected={adjustTarget} onClick={() => onMode(true)}>
          {t('txform.adjustModeTarget')}
        </Chip>
      </div>
      <p className="text-[12px] text-ink-3" data-testid="txform-adjust-impact">
        {adjustDelta === null
          ? t('txform.adjustImpactIdle')
          : t('txform.adjustImpact', {
              from: fmtSensitive(adjustBase, currency, { asRecorded: true }),
              to: fmtSensitive(adjustBase + adjustDelta, currency, { asRecorded: true }),
              delta: fmtCents(adjustDelta, currency, lang, { sign: true }),
            })}
      </p>
    </div>
  );
}

function FormCategorySlot({
  adjustment,
  tx,
  cat,
  cats,
  stagedCats,
  lostCatId,
  onOpen,
}: Readonly<{
  adjustment: boolean;
  tx: TransactionRow | undefined;
  cat: ReturnType<ReturnType<typeof useCategories>['byId']>;
  cats: ReturnType<typeof useCategories>;
  stagedCats: TxSplitCat[] | null;
  /** the category that stopped fitting when the payment was turned or moved */
  lostCatId: string | undefined;
  onOpen: () => void;
}>) {
  const { t } = useLang();
  if (!adjustment) {
    return (
      <>
        <FormCategoryRow tx={tx} cat={cat} cats={cats} stagedCats={stagedCats} bad={!!lostCatId} onOpen={onOpen} />
        <FormBlockerNote show={!!lostCatId} text={t('txform.categoryLost', { name: catParts(cats.byId(lostCatId), cats, t).name })} testId="txform-category-lost" />
      </>
    );
  }
  return (
    <div
      className="flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-[15px] text-ink-3"
      data-testid="txform-adjust-cat"
    >
      <Icon name="scale-balance" size={20} color="var(--m-ink-3)" />
      <span className="flex-1">{catName(cats.byId('balanceAdjustment'), t)}</span>
      <Icon name="lock-outline" size={14} color="var(--m-ink-4)" />
    </div>
  );
}

function RecurringLinkRow({
  adjustment,
  moneyIn,
  recurrings,
  recurringId,
  onOpen,
}: Readonly<{
  adjustment: boolean;
  /** #649: money coming in is no recurring cost */
  moneyIn: boolean;
  recurrings: readonly Pick<RecurringRow, 'id' | 'name'>[] | undefined;
  recurringId: string | null;
  onOpen: () => void;
}>) {
  const { t } = useLang();
  if (adjustment || moneyIn || (recurrings?.length ?? 0) === 0) return null;
  return (
    <button
      data-testid="txform-recurring"
      onClick={onOpen}
      className="m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[15px] text-ink"
    >
      <Icon name="autorenew" size={20} color="var(--m-ink-3)" />
      <span className={`flex-1 ${recurringId ? '' : 'text-ink-3'}`}>
        {recurrings?.find((r) => r.id === recurringId)?.name ?? t('recurring.linkNone')}
      </span>
      <span className="text-xs text-ink-3">{t('recurring.linkTitle')}</span>
      <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
    </button>
  );
}

interface TxFormHost {
  open: boolean;
  tx?: SpaceTx;
  prefill?: NonNullable<TxFormSheetProps['prefill']>;
  extended?: boolean;
  onClose: () => void;
  onSaved: (rowId: string) => void;
  /** #348: the reimbursement picker opens over the form; the picks wait on the form until Add */
  onLinkReimb?: () => void;
}

async function linkSavedEntry(store: StorageBackend, repo: Repo, spaceId: string, rowId: string, link: BankRowRef | undefined): Promise<void> {
  if (!link) return;
  const row = await store.get('transaction', rowId);
  if (row) await linkEntry(store, repo, spaceId, row, link, false);
}

function newEntryDraft(isNewEntry: boolean, accountId: string | null, date: string, isExpense: boolean, cents: number | null, merchant: string) {
  if (!isNewEntry || !accountId || cents === null) return null;
  return { accountId, date, amountCents: isExpense ? -cents : cents, merchant: merchant.trim() };
}

function BankEntryNote({
  canCount,
  balanceAsOf,
  countIn,
  onCountIn,
}: Readonly<{ canCount: boolean; balanceAsOf: string | undefined; countIn: boolean; onCountIn: (on: boolean) => void }>) {
  const { t } = useLang();
  return (
    <div className="flex flex-col gap-2 rounded-card bg-bg-2 px-3 py-2.5" data-testid="txform-bank-note">
      <p className="flex flex-wrap items-start gap-1.5 text-[12px] leading-snug text-ink-2">
        <span className="min-w-0 flex-1">{t('txform.bankNote')}</span>
        <InfoHint text={t('txform.bankHelp')} testId="txform-bank-help" />
      </p>
      <div className={`flex items-start gap-2 text-[12px] leading-snug ${canCount ? 'text-ink-2' : 'text-ink-3'}`}>
        <input
          id="txform-in-balance"
          type="checkbox"
          data-testid="txform-in-balance"
          className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--m-accent)]"
          checked={canCount && countIn}
          disabled={!canCount}
          aria-describedby="txform-in-balance-note"
          onChange={(e) => onCountIn(e.target.checked)}
        />
        <span className="min-w-0 flex-1">
          <label htmlFor="txform-in-balance" className="block">
            {t('txform.inBalance')}
          </label>
          <span id="txform-in-balance-note" className="block text-[11px] text-ink-3" data-testid="txform-in-balance-note">
            {canCount ? t('txform.inBalanceSub') : t('txform.inBalanceLocked', { date: balanceAsOf ?? '' })}
          </span>
        </span>
      </div>
    </div>
  );
}

function LinkAskSheet({ bank, onAnswer, onClose }: Readonly<{ bank: BankRowRef | null; onAnswer: (link: boolean) => void; onClose: () => void }>) {
  const { t, lang } = useLang();
  return (
    <Sheet open={bank !== null} onOpenChange={(next) => !next && onClose()} title={t('txform.linkAskTitle')} size="form">
      {bank && (
        <div className="flex flex-col gap-3 pt-1" data-testid="txform-link-ask">
          <p className="text-[13px] leading-snug text-ink-2">
            {t('txform.linkAskBody', { amount: fmtCents(bank.raw.amountCents, bank.raw.currency, lang), date: bank.raw.date, title: bank.raw.merchant })}
          </p>
          <Button data-testid="txform-link-yes" onClick={() => onAnswer(true)}>
            {t('txform.linkAskYes')}
          </Button>
          <Button variant="outline" data-testid="txform-link-no" onClick={() => onAnswer(false)}>
            {t('txform.linkAskNo')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

const DRAFT_TX_ID = 'tx:being-typed';

/** the record and how this space reads it, both as they are stored now */
async function storedPayment(store: StorageBackend, spaceId: string, txId: string): Promise<{ record?: TransactionRow; row?: SpaceTx }> {
  return { record: await store.get('transaction', txId), row: await txAsStored(store, spaceId, txId) };
}

/** a new payment is this space's own; a stored one is changed where it is kept */
async function writeTxRow(set: Repo, at: { spaceId: string; id: string; record?: TransactionRow; row?: SpaceTx }, fields: Partial<TransactionRow>): Promise<void> {
  if (at.record && at.row) await writeTxEdit(set, at.row, at.record, fields);
  else await set.upsert('transaction', at.spaceId, at.id, fields);
}

interface TypedTx {
  accountId: string | null;
  date: string;
  cents: number | null;
  isExpense: boolean;
  currency: string;
  merchant: string;
  catId: string;
  cats: TxSplitCat[] | null;
}

function reimbAnchorFor(active: boolean, spaceId: string, typed: TypedTx, fallbackTitle: string): SpaceTx | null {
  if (!active || !typed.cents) return null;
  return {
    id: DRAFT_TX_ID,
    spaceId,
    accountId: typed.accountId ?? '',
    date: typed.date,
    amountCents: typed.isExpense ? -typed.cents : typed.cents,
    currency: typed.currency,
    merchant: typed.merchant.trim() || fallbackTitle,
    catId: typed.catId,
    ...(typed.cats ? { cats: typed.cats } : {}),
    needsReview: 0,
    deleted: 0,
  } as unknown as SpaceTx;
}

/** #348: picks wait here and are written with the row on Add; a flipped sign drops them, a lowered amount blocks the save */
function useStagedReimbursements(args: {
  extended: boolean;
  adjustment: boolean;
  canEdit: boolean;
  resetKey: string;
  spaceId: string;
  typed: TypedTx;
  onOpen?: () => void;
}) {
  const { t, lang } = useLang();
  const [staged, setStaged] = useState<PickedLink[]>([]);
  const [asked, setAsked] = useState(false);
  const active = args.extended && !args.adjustment;
  const allTxs = useSpaceTransactions(active);
  const { linkManyIn } = useReimburseLinks(allTxs);
  useEffect(() => {
    setStaged([]);
    setAsked(false);
  }, [args.resetKey]);
  // a pick is sized in the currency it was made in: another currency lets the picks go, as a flipped sign does
  const [pickedIn, setPickedIn] = useState(args.typed.currency);
  if (pickedIn !== args.typed.currency) {
    setPickedIn(args.typed.currency);
    setStaged([]);
  }
  const held = active ? staged : [];
  const cents = held.reduce((sum, link) => sum + link.cents, 0);
  const anchor = reimbAnchorFor(active, args.spaceId, args.typed, t('txform.addTitle'));
  return {
    /** false where nothing may be saved, and where no host opens the picker (the edit sheet) */
    offered: args.canEdit && !!args.onOpen,
    staged: held,
    setStaged,
    allTxs,
    anchor,
    over: cents > (args.typed.cents ?? 0) ? fmtCents(cents, args.typed.currency, lang) : undefined,
    needsAmount: asked && !anchor ? t('txform.reimbNeedsAmount') : '',
    open: () => {
      setAsked(!anchor);
      if (anchor) args.onOpen?.();
    },
    unstage: (key: string) => setStaged((picks) => picks.filter((link) => link.key !== key)),
    /** a link runs from an expense to the money that pays it back: the other direction has other counterparts */
    onSign: (expense: boolean) => {
      if (expense !== args.typed.isExpense) setStaged([]);
    },
    /** inside the row's own set: a link never stands without its row, nor a row saved without the links it was given */
    write: async (set: Repo, saved: SpaceTx) => {
      if (held.length > 0) await linkManyIn(set, linkEntriesFor(saved, undefined, held));
    },
  };
}

/** #693: a new payment larger than what its loan still owes says so before it is saved — an entry being edited
 *  already sits in that balance, and a balance correction pays nobody. Nothing is said until the loan's rows are read */
function loanOverNoteFor(
  t: TFunc,
  lang: Lang,
  entry: {
    editing: boolean;
    adjustment: boolean;
    isExpense: boolean;
    cents: number | null;
    date: string;
    /** the payment's own currency: what it pays is converted into the loan's at its date */
    currency: string;
    loan: (Parameters<typeof wouldOverpayCents>[0] & { name: string; currency: string }) | undefined;
    rows: readonly SpaceTx[] | undefined;
    rates: RateBook;
  },
): string | undefined {
  const { loan, cents, rows, rates } = entry;
  if (entry.editing || entry.adjustment || !entry.isExpense || !loan || !cents || !rows) return undefined;
  const over = wouldOverpayCents(loan, { amountCents: -cents, date: entry.date, currency: entry.currency }, rows, rates);
  if (over <= 0) return undefined;
  return t('tx.loanWouldOverpay', {
    amount: fmtCents(over, loan.currency, lang),
    name: loan.name,
    owed: fmtCents(loanOwedOf(loan, rows, rates), loan.currency, lang),
  });
}

/** what the other side's field shows until the person types: the figure typed before, else the estimate */
function legShownText(typedBefore: number | undefined, suggestion: CounterSuggestion | null, currency: string, lang: Lang): string {
  if (typedBefore !== undefined) return centsToInput(typedBefore, currency, lang);
  return suggestion ? centsToInput(suggestion.cents, currency, lang) : '';
}

/** the figure this account's side keeps: one a person typed before, or any figure once the payment's own amount changes */
function figureKeptOn(leg: TransactionRow | undefined, on: SpaceAccount, amountChanged: boolean): number | undefined {
  const own = leg?.deleted === 0 && leg.accountId === on.id && leg.currency === on.currency;
  return own && (!leg.fx || amountChanged) ? Math.abs(leg.amountCents) : undefined;
}

/** what the other side's field holds now: nothing while it is untouched or empty, no amount when it reads as none */
function typedLegNow(text: string | null, currency: string, lang: Lang): { invalid: boolean; cents: number | undefined } {
  const now = text === null ? null : fieldCents(text, currency, lang);
  return {
    invalid: text !== null && text.trim() !== '' && (now === null || now <= 0),
    cents: now !== null && now > 0 ? now : undefined,
  };
}

/** the account whose side of the payment is typed in its own currency: never one the space only names, a pot, or a
 *  bank account on a day it cannot take an entry for */
function legAccountFor(account: SpaceAccount | undefined, currency: string, date: string): SpaceAccount | undefined {
  if (!account || account.outside || account.type === 'funding' || !legInOtherCurrency(account, currency)) return undefined;
  return account.source === 'manual' || date <= localToday() ? account : undefined;
}

/** the payment's entry on that account, and whether another row (one somebody picked, the bank's own) is its other side:
 *  that one states its own amount */
async function legStanding(store: StorageBackend, tx: SpaceTx, accountId: string): Promise<{ leg: TransactionRow | undefined; otherRow: boolean }> {
  const peerId = tx.transferPeerId ?? undefined;
  const leg = (await mintOn(store, tx.id, { id: accountId })) ?? undefined;
  const otherRow = !!peerId && peerId !== leg?.id && !isOwnMint(peerId, tx.id, accountId) && !isOwnMint(peerId, tx.id, tx.linkedAccountId) && (await store.get('transaction', peerId))?.deleted !== 1;
  return { leg, otherRow };
}

/** an account on the other side kept in another currency: a hand-kept one's leg is sized in that currency, by the
 *  estimate at the payment's date or by what the person types here; with neither there is no leg until the amount is
 *  known. One a bank or a statement fills gets an entry only by what is typed: its own row is on its way */
function useLegCounter(args: {
  form: FormFill;
  tx: SpaceTx | undefined;
  account: SpaceAccount | undefined;
  adjustment: boolean;
  cents: number | null;
  currency: string;
  date: string;
}) {
  const { t, lang } = useLang();
  const { store } = useData();
  const rates = useRateBook();
  const [typed, setTyped, touched] = useFormField<{ on: string; text: string } | null>(args.form, null);
  const { tx } = args;
  const legAccount = args.adjustment ? undefined : legAccountFor(args.account, args.currency, args.date);
  const legOn = legAccount?.id;
  const standing = useQuery(store, async () => (tx && legOn ? legStanding(store, tx, legOn) : undefined), [tx?.id, tx?.transferPeerId, tx?.linkedAccountId, legOn]);
  const leg = standing?.leg;
  if (!legAccount || standing?.otherRow) return { rates, typed: undefined, touched, invalid: false, field: null };
  const text = typed?.on === legAccount.id ? typed.text : null;
  const amountChanged = !!tx && args.cents !== null && args.cents !== Math.abs(tx.amountCents);
  const typedBefore = figureKeptOn(leg, legAccount, amountChanged);
  // an entry is made on a bank account only when its amount is typed: an estimate in the field would promise one
  const byHand = legAccount.source !== 'manual' && !leg;
  const suggestion = args.cents && !byHand ? suggestCounter({ cents: args.cents, currency: args.currency }, legAccount.currency, args.date, rates) : null;
  const { invalid, cents: typedCents } = typedLegNow(text, legAccount.currency, lang);
  // the other side keeps its figure when the payment's amount changes: it is shown to be checked
  const recheck = text === null && typedBefore !== undefined && amountChanged;
  const estimate = text === null && typedBefore === undefined && suggestion ? { rate: suggestion.rate, on: suggestion.on, source: suggestion.source } : null;
  const field = (
    <div className="flex flex-col gap-1 px-1" data-testid="txform-counter-amount">
      <span className="text-[12px] font-medium text-ink-3">{t('txform.counterSide', { name: legAccount.name })}</span>
      <CounterAmountField
        testId="txform-counter-cents"
        currency={legAccount.currency}
        value={text ?? legShownText(typedBefore, suggestion, legAccount.currency, lang)}
        onValue={(next) => setTyped({ on: legAccount.id, text: next })}
        estimate={estimate}
        noRate={!byHand && !suggestion && !text?.trim() && typedBefore === undefined}
        invalid={invalid}
        blocker={amountSays(t, amountProblem(text ?? '', { currency: legAccount.currency, lang }))}
      />
      {byHand && (
        <p className="text-[11px] leading-snug text-ink-3" data-testid="txform-counter-bank">
          {t('txform.bankNote')}
        </p>
      )}
      {recheck && (
        <p className="text-[11px] leading-snug text-warning" data-testid="txform-counter-recheck">
          {t('txform.counterRecheck', { name: legAccount.name })}
        </p>
      )}
    </div>
  );
  return { rates, typed: typedCents === undefined ? undefined : { on: legAccount.id, cents: typedCents }, touched, invalid, field };
}

/** what keeps a stored payment's money as it is while the form is open: links that read it as paid back, a direction
 *  its links hold, and the other side of a movement */
function useMoneyHolds(tx: SpaceTx | undefined, reading: TxFormReading, isExpense: boolean, typed: Readonly<{ amount: boolean; sign: boolean; account: boolean }>) {
  const { t, lang } = useLang();
  const { store, repo } = useData();
  // what another space reads as paid back holds the amount up as well: it is one amount for all of them
  const moneyMoved = typed.amount || typed.sign || typed.account;
  const linkHold = useQuery(store, async () => (tx && moneyMoved ? reimbursementHold(store, tx) : NO_HOLD), [tx, moneyMoved]) ?? NO_HOLD;
  const linkedBlockOn = (row: TransactionRow | undefined, read: TxFormReading, expense: boolean, hold = linkHold) =>
    rowBlockFor(t, lang, { row, read, expense, hold });
  const turns = !!tx && !isKeptEntry(tx) && turnsRow(tx, reading, isExpense);
  // the last answer stays until the next is read: turned back, nothing is held any more
  const heldNow = useQuery(store, async () => (tx && turns ? turnHeldBy(store, tx) : null), [tx, turns]);
  const turnHeld = turns ? heldNow : null;
  const amountMoved = !!tx && (typed.amount || typed.sign);
  const otherSide = useQuery(store, async () => (tx && amountMoved ? otherSideOf(repo, tx) : null), [tx, amountMoved]);
  const linkedBlock = linkedBlockOn(tx, reading, isExpense) ?? movementBlockFor(t, lang, tx, reading, otherSide);
  return { linkedBlockOn, turnHeld, linkedBlock };
}

/** #875: the recurring cost a change of the stored payment would drop. The person takes the payment out of it here; the
 *  save writes that together with the rest, so a form that is left changes nothing */
function useCostHold(form: FormFill, tx: SpaceTx | undefined, reading: TxFormReading, values: TxFormValues, linkOff: boolean, dropLink: () => void) {
  const { store } = useData();
  const [letGo, setLetGo, touched] = useFormField(form, NO_COSTS);
  const as = dropsCostAs(tx, reading, values);
  // the last answer stays until the next is read, as with the reimbursements
  const now = useQuery(store, async () => (tx && as ? costHoldFor(store, tx, as, linkOff, letGo) : null), [tx, as, linkOff, letGo]);
  const hold = as ? now : null;
  const takeOut = () => {
    if (!hold) return;
    setLetGo([...letGo, ...hold.here.map((cost) => cost.recurringId)]);
    if (hold.here.some((cost) => cost.recurringId === tx?.recurringId)) dropLink();
  };
  return { letGo, touched, held: !!hold, note: hold && as && <CostHeldNote hold={hold} as={as} onTakeOut={takeOut} /> };
}

function useTxForm({ open, tx, prefill, extended = false, onClose, onSaved, onLinkReimb }: TxFormHost) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, repo, spaceId } = useData();
  const canEdit = useCanEdit();
  const cats = useCategories();
  const events = useEvents();
  const form = useFormFill(openedOn(open, tx));
  // held for the whole opening: neither midnight nor Mina's next step changes a form somebody is filling in
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const opening = useMemo(() => openingValues(prefill), [form.opening]);
  const stored = shownValues(tx, opening, lang);
  const [amount, setAmount, amountTyped] = useFormField(form, stored.amount);
  const [isExpense, setIsExpense, signTyped] = useFormField(form, stored.isExpense);
  const [merchant, setMerchant, merchantTyped] = useFormField(form, stored.merchant);
  const [date, setDate, dateTyped] = useFormField(form, stored.date);
  const [accountId, setAccountId, accountTyped] = useFormField(form, stored.accountId);
  // #211: a spread stays ONE transaction; real splits are the detail's flow
  const [filing, setFiling, filingTyped] = useFormField(form, stored.filing);
  const [counterField, setLinkedAccountId, counterTyped] = useFormField(form, stored.linkedAccountId);
  const [recurringId, setRecurringId, recurringTyped] = useFormField(form, stored.recurringId);
  const [notes, setNotes, notesTyped] = useFormField(form, stored.notes);
  const [eventId, setEventId, eventTyped] = useFormField(form, stored.eventId);
  const [countIn, setCountIn, countInTyped] = useFormField(form, stored.countIn);
  // #269: what the typed number means while Adjustment is on: the transaction's value (default) or the balance to land on
  const [adjustTarget, setAdjustTarget, targetTyped] = useFormField(form, false);
  const values: TxFormValues = { amount, isExpense, merchant, date, accountId, filing, linkedAccountId: counterField, recurringId, notes, eventId, countIn };
  const touched: TxFormTouched = {
    amount: amountTyped,
    isExpense: signTyped,
    merchant: merchantTyped,
    date: dateTyped,
    accountId: accountTyped,
    filing: filingTyped,
    linkedAccountId: counterTyped,
    recurringId: recurringTyped,
    notes: notesTyped,
    eventId: eventTyped,
    countIn: countInTyped,
  };
  const { adjustment } = filing;
  const held = heldCounter(values, touched);
  const { linkedAccountId } = held.values;
  const [catsSheetOpen, setCatsSheetOpen] = useState(false);
  const [eventOpen, setEventOpen] = useState(false);
  const [counterOpen, setCounterOpen] = useState(false);
  const [recurringOpen, setRecurringOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [linkAsk, setLinkAsk] = useState<{ bank: BankRowRef } | null>(null);
  const [attempted, setAttempted] = useState(false);
  // the host stays up until the saved row's page is there: a second tap must not write the row again
  const saving = useRef(false);
  const saveFailure = useWriteFailure('tx-save');
  const startMove = useWriteFailure('space-history');

  const allAccounts = useSpaceAccounts();
  const counterAccounts = useCounterAccounts();
  const accounts = useMemo(() => allAccounts?.filter((a) => !a.archived), [allAccounts]);
  // manual rows before the space's history start would vanish behind the display gate (arc 5)
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  // #547: bank-filled accounts take hand entries too; #221: default accounts are system-managed, never a target,
  // except the cash wallet (#348)
  // a record another space (or a feed) keeps moves between that one's accounts only: on any other nobody would read it
  const keptIn = tx?.feedSpaceId;
  const writable = useMemo(
    () =>
      (accounts ?? [])
        .filter((a) => (a.source === 'manual' ? !a.defaultFor || a.defaultFor === 'cash' : a.type !== 'funding'))
        .filter((a) => !keptIn || a.spaceId === keptIn),
    [accounts, keptIn],
  );
  const recurrings = useRecurrings();

  useEffect(() => {
    if (!open) return;
    setAttempted(false);
    setLinkAsk(null);
    saving.current = false;
  }, [open, form.opening]);

  const facts = { accounts, writable, counterAccounts, cats, historyStartDate: space?.historyStartDate, adjustTarget, lang };
  const reading = readForm(formEntry(held), { ...facts, row: tx });
  const { onBank, futureOnBank, canCount, cents, catId, ownStamp, effectiveType, adjustBase, adjustDelta, adjustNoop, counterMissing } = reading;
  const { cats: stagedCats, lostCatId, counterConflict } = reading;
  const { accountId: effectiveAccount, account: selectedAccount, currency: formCurrency, linkedAccount, bookedCounter, amountWrong, startGateBlocking } = reading;
  const cat = cats.byId(catId);
  const loanRows = useSpaceHistoryTransactions(asksDebtRows(tx, adjustment, bookedCounter));
  const legCounter = useLegCounter({ form, tx, account: bookedCounter, adjustment, cents, currency: formCurrency, date });
  const loanOverNote = loanOverNoteFor(t, lang, {
    editing: !!tx, adjustment, isExpense, cents, date, currency: formCurrency, loan: bookedCounter, rows: loanRows, rates: legCounter.rates,
  });
  const reimb = useStagedReimbursements({
    extended,
    adjustment,
    canEdit,
    resetKey: `${open}:${tx?.id ?? ''}`,
    spaceId,
    typed: { accountId: effectiveAccount, date, cents, isExpense, currency: formCurrency, merchant, catId, cats: stagedCats },
    onOpen: onLinkReimb,
  });
  const { linkedBlockOn, turnHeld, linkedBlock } = useMoneyHolds(tx, reading, isExpense, { amount: amountTyped, sign: signTyped, account: accountTyped });
  const costHold = useCostHold(form, tx, reading, held.values, linkTakenOff(touched, held.values), () => setRecurringId(null));
  const valid = reading.valid && !reimb.over && !linkedBlock && !turnHeld && !costHold.held && !legCounter.invalid;
  const [blockerField, blockerText] = manualBlockerFor({
    attempted, valid, merchant, amountWrong, lostCat: !!lostCatId, counterConflict: !!counterConflict, adjustNoop, effectiveAccount, counterMissing, startGateBlocking, futureOnBank, t,
    stagedOver: reimb.over,
    turnHeld: !!turnHeld || costHold.held,
    linkedBlock,
    legWrong: legCounter.invalid,
  });

  /** the fields for the stored payment, or null where what the person changed no longer makes a sound one beside what
   *  another device wrote: the form then shows that row and says what is wrong with it */
  const editOf = async (set: Repo, row: SpaceTx | undefined): Promise<Partial<TransactionRow> | null> => {
    if (row?.deleted !== 0) return null;
    const { store } = set;
    const settled = heldCounter(valuesOnRow(values, touched, row, lang), touched);
    const now = settled.values;
    // the balance a correction lands on is the account's at this very moment
    const accountsNow = adjustTarget ? await Promise.all(writable.map((a) => (a.id === now.accountId ? withManualBalance(store, a) : a))) : writable;
    const read = readForm(formEntry(settled), { ...facts, writable: accountsNow, row });
    const money = touched.amount || touched.isExpense || touched.accountId;
    if (!read.valid || !read.accountId || linkedBlockOn(row, read, now.isExpense, money ? await reimbursementHold(store, row) : NO_HOLD)) return null;
    if (turnsRow(row, read, now.isExpense) && (await turnHeldBy(store, row))) return null;
    const drops = dropsCostAs(row, read, now);
    if (drops && (await costHoldFor(store, row, drops, linkTakenOff(touched, now), costHold.letGo))) return null;
    if ((touched.amount || touched.isExpense) && movementBlockFor(t, lang, row, read, await otherSideOf(set, row))) return null;
    // the number was typed beside another currency's code: it is shown in this one before it counts
    if (touched.amount && read.currency !== formCurrency) return null;
    return editedTxFields(now, settled.touched, { ...read, accountId: read.accountId }, row, adjustTarget);
  };

  /** the payment, its parts and its other side leave the costs the person named, where the save still turns it */
  const leaveCosts = async (set: Repo, row: SpaceTx | undefined): Promise<boolean> => {
    if (!row || costHold.letGo.length === 0 || !dropsCostAs(row, reading, held.values)) return false;
    const hold = await recurringHoldOf(set.store, row);
    const left = await takeOutOfCosts(set, spaceId, (hold?.here ?? []).filter((cost) => costHold.letGo.includes(cost.recurringId)));
    if (left) await logActivity(set.store, set, spaceId, 'txLink', txTitle(row));
    return left;
  };

  const writeEntry = async (set: Repo, rowId: string, bank: { link?: BankRowRef; apart?: string } | undefined): Promise<boolean> => {
    if (!effectiveAccount) return false;
    const asked = tx ? await storedPayment(set.store, spaceId, rowId) : {};
    const edit = tx ? await editOf(set, asked.row) : newTxFields(held.values, { ...reading, accountId: effectiveAccount });
    if (!edit) return false;
    const { record, row } = (await leaveCosts(set, asked.row)) ? await storedPayment(set.store, spaceId, rowId) : asked;
    const fields = { ...edit, ...confirmFields(row, bank?.apart) };
    const written = Object.keys(fields).length > 0;
    // saved as it was opened: nothing of the payment is written, and the history has nothing to tell
    if (!written && !legCounter.typed) return true;
    if (written) await writeTxRow(set, { spaceId, id: rowId, record, row }, fields);
    const saved = { ...row, ...fields, id: rowId, spaceId, deleted: 0 } as unknown as SpaceTx;
    if (row?.splits?.length) await followParts(set, saved, row, legCounter.rates);
    // the leg first: a link to the bank's row then retires the entry's leg and mints the bank row's, never both
    if (legCounter.typed || movesTheLeg(fields) || lacksEntry(saved)) await followCounterLeg(set, saved, row, legCounter);
    if (row && sameMovement(row, saved)) await followOnOtherSide(set, row, saved.amountCents, legCounter.rates);
    if (record) await followInOtherSpaces(set, spaceId, record, fields, legCounter.rates);
    // before the bank link, so the links move onto the bank's row with the rest of the entry's story
    await reimb.write(set, saved);
    await linkSavedEntry(set.store, set, spaceId, rowId, bank?.link);
    await logActivity(set.store, set, spaceId, tx ? 'txEdit' : 'txAdd', saved.merchant);
    return true;
  };

  const save = (bank?: { link?: BankRowRef; apart?: string }) => {
    if (!valid || !effectiveAccount || saving.current) return;
    saving.current = true;
    const rowId = tx?.id ?? repo.newId();
    let stands = false;
    // the entry, its parts, its counter leg, its paid-back links, its bank row and its history line stand or fall
    // together: a leg is never left without its payment, nor a payment without its leg, nor an unsaved entry told
    const landed = saveFailure.run(() =>
      repo.atomic(async (set) => {
        stands = await writeEntry(set, rowId, bank);
      }),
    );
    // the host leaves only once the set stands: a save that failed keeps the form as typed, its Add free again
    void landed.then((saved) => {
      if (saved && stands) {
        onSaved(rowId);
        return;
      }
      saving.current = false;
      if (saved) setAttempted(true);
    });
  };

  // what another device writes meanwhile is no change of the person's
  const dirty = open && [targetTyped, costHold.touched, legCounter.touched, ...Object.values(touched)].some(Boolean);
  const counterRelevant = opensCounter(linkedAccountId, catId, stagedCats);
  const empty = writable.length === 0 && !tx;
  const pickedEvent = events?.find((e) => e.id === eventId);
  const trySave = () => {
    if (!canEdit) return;
    if (!valid) {
      setAttempted(true);
      return;
    }
    // #547: the bank may already hold what is being typed: ask before it counts twice
    const draft = newEntryDraft(onBank && !tx, effectiveAccount, date, isExpense, cents, merchant);
    if (!draft) {
      save();
      return;
    }
    void bankFitFor(store, spaceId, draft)
      .catch(() => null)
      .then((fit) => (fit ? setLinkAsk({ bank: fit }) : save()));
  };
  const answerLinkAsk = (link: boolean) => {
    const asked = linkAsk;
    if (!asked) return;
    setLinkAsk(null);
    save(link ? { link: asked.bank } : { apart: asked.bank.raw.id });
  };

  // the account set elsewhere stays and names the category, or the one the category was confirmed with takes its place
  const keepElsewhere = () => {
    setLinkedAccountId(linkedAccountId);
    const next = pickedCounterCat(undefined, selectedAccount?.type, linkedAccount?.type ?? 'checking', isExpense ? -1 : 1);
    setFiling({ catId: next, fromCounter: true, cats: null, adjustment: false });
  };
  const shownBeside = besideOf(filing);
  const conflict = counterConflict && (
    <CounterConflict
      testId="txform-counter"
      name={linkedAccount?.name ?? t('tx.counterOutsideUnknown')}
      category={catParts(cats.byId(filedCat(adjustment, catId)), cats, t).name}
      shownName={counterAccounts?.find((a) => a.id === shownBeside)?.name}
      onKeep={keepElsewhere}
      onOther={() => setLinkedAccountId(shownBeside)}
    />
  );

  const flipSign = (expense: boolean) => {
    // the side it already stands on is no choice made: the sign goes on following the stored payment
    if (expense === isExpense) return;
    reimb.onSign(expense);
    setIsExpense(expense);
  };

  const saveButton = (
    <>
      <FormBlockerNote show={blockerField === 'form'} text={blockerText} testId="txform-save-blocker" />
      <WriteFailedNote show={saveFailure.failed} testId="txform-save-failed" className="pb-2" />
      <Button data-testid="txform-save" className="w-full" onClick={() => trySave()}>
        {tx ? t('action.save') : t('action.add')}
      </Button>
    </>
  );

  const fields = empty ? (
    <div className="flex flex-col items-center gap-3 px-4 pt-8 text-center" data-testid="txform-no-accounts">
      <Icon name="bank-plus" size={40} color="var(--m-ink-4)" />
      <p className="text-[15px] font-medium text-ink">{t('txform.noAccountsTitle')}</p>
      <p className="text-[13px] leading-relaxed text-ink-3">{t('txform.noAccountsBody')}</p>
      <Button
        className="mt-2 w-full"
        data-testid="txform-add-account"
        onClick={() => {
          onClose();
          // #179: straight to the space's accounts screen with the add sheet opening on arrival
          setSpaceAddAccountIntent();
          void navigate({ to: '/spaces/$spaceId/accounts', params: { spaceId } });
        }}
      >
        {t('txform.noAccountsCta')}
      </Button>
    </div>
  ) : (
        <>
          <div className="flex items-start gap-2">
            {/* #327: halves own their corners so the inset focus ring follows the group's rounding */}
            <div className="flex h-12 overflow-hidden rounded-input border border-line">
              <button
                data-testid="txform-expense"
                onClick={() => flipSign(true)}
                className={`m-tap rounded-l-input border-none px-3 text-[13px] font-medium ${isExpense ? 'bg-negative-soft text-negative' : 'bg-surface text-ink-3'}`}
              >
                −
              </button>
              <button
                data-testid="txform-income"
                onClick={() => flipSign(false)}
                className={`m-tap rounded-r-input border-none px-3 text-[13px] font-medium ${isExpense ? 'bg-surface text-ink-3' : 'bg-accent-soft text-accent-deep'}`}
              >
                +
              </button>
            </div>
            <AmountInput
              key={`${open}:${tx?.id ?? ''}`}
              testId="txform-amount"
              entry="decimal"
              label={t('txform.amount')}
              currency={formCurrency}
              value={amount}
              onValue={setAmount}
              placeholder={t('txform.amount')}
              invalid={attempted && !!amountWrong}
              wrapClassName="min-w-0 flex-1"
              className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(attempted && !!amountWrong)}`}
            />
          </div>
          <FormBlockerNote show={blockerField === 'amount'} text={blockerText} testId="txform-save-blocker" />
          {turnHeld && tx && <TurnHeldNote held={turnHeld} ownId={tx.id} />}
          {costHold.note}

          <input
            data-testid="txform-merchant"
            value={merchant}
            onChange={(e) => setMerchant(e.target.value)}
            placeholder={t('txform.merchant')}
            aria-invalid={attempted && !merchant.trim()}
            className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(attempted && !merchant.trim())}`}
          />
          <FormBlockerNote show={blockerField === 'merchant'} text={blockerText} testId="txform-save-blocker" />

          {/* the webview's date-picker indicator sat misaligned: hidden, our chevron drawn instead */}
          <div className="relative">
            <input
              data-testid="txform-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="h-12 w-full appearance-none rounded-input border border-line bg-surface px-4 pr-10 text-[15px] text-ink outline-none [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:opacity-0"
            />
            <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2">
              <Icon name="chevron-down" size={18} color="var(--m-ink-4)" />
            </span>
          </div>
          <FormBlockerNote show={blockerField === 'date'} text={blockerText} testId="txform-save-blocker" />
          {startGateBlocking && (
            <div className="flex flex-col gap-2 rounded-card border border-line bg-bg-2 px-4 py-3" data-testid="txform-before-start">
              <p className="text-[12px] text-negative">{t('txform.beforeStart', { date: startGateBlocking })}</p>
              <Button
                size="sm"
                variant="outline"
                data-testid="txform-move-start"
                onClick={() => {
                  // #259: the full move: every attachment's gate follows the space date (a bare space write left links behind)
                  void startMove.run(() => applyHistoryMove(store, repo, spaceId, date));
                }}
              >
                {t('txform.moveStart')}
              </Button>
              <WriteFailedNote show={startMove.failed} testId="txform-move-start-failed" />
            </div>
          )}

          {writable.length > 0 && (
            <AccountFieldRow account={selectedAccount} onOpen={() => setAccountOpen(true)} bad={attempted && !effectiveAccount} />
          )}
          <FormBlockerNote show={blockerField === 'account'} text={blockerText} testId="txform-save-blocker" />
          {onBank && <BankEntryNote canCount={canCount} balanceAsOf={selectedAccount?.balanceAsOf} countIn={countIn} onCountIn={setCountIn} />}
          {writable.length === 0 && (
            <p className="px-1 text-[12px] text-ink-3" data-testid="txform-no-manual-account">
              {t('txform.manualOnly')}
            </p>
          )}

          <FormCategorySlot adjustment={adjustment} tx={tx} cat={cat} cats={cats} stagedCats={stagedCats} lostCatId={lostCatId} onOpen={() => setCatsSheetOpen(true)} />

          {/* a manual counter's leg is always minted: the special account's ledger is the record */}
          <CounterAdjustRows
            counterName={linkedAccount?.name}
            locked={adjustment}
            disabled={!counterRelevant && !ownStamp && !adjustment}
            adjustment={adjustment}
            counterBlocker={fieldBlocker('counter', blockerField, blockerText)}
            counterNote={loanOverNote}
            conflict={conflict}
            noAdjustment={onBank}
            onCounter={() => setCounterOpen(true)}
            onToggleAdjustment={() => {
              setFiling((prev) => ({ ...prev, adjustment: !prev.adjustment, correctedBeside: counterField }));
              setAdjustTarget(false);
            }}
          />
          {legCounter.field}

          <AdjustmentPanel
            show={adjustment && !!selectedAccount}
            adjustTarget={adjustTarget}
            onMode={(target) => {
              setAdjustTarget(target);
              if (!target) return;
              // the number now names a balance no stored payment holds: number, side and correction are one choice, so
              // none of them follows another device any more. The balance to land on starts on the side the account is on
              const below = adjustBase < 0;
              reimb.onSign(below);
              setIsExpense(below);
              setAmount(amount);
              setFiling((prev) => prev);
            }}
            adjustDelta={adjustDelta}
            adjustBase={adjustBase}
            currency={formCurrency}
          />

          <RecurringLinkRow adjustment={adjustment} moneyIn={!isExpense} recurrings={recurrings} recurringId={recurringId} onOpen={() => setRecurringOpen(true)} />

          {extended && !adjustment && (
            <StoryRows
              eventName={pickedEvent?.name}
              onEvent={() => setEventOpen(true)}
              notes={notes}
              onNotes={setNotes}
              credit={!isExpense}
              canLinkReimb={reimb.offered}
              onLinkReimb={reimb.open}
              staged={reimb.staged}
              onUnstage={reimb.unstage}
              currency={formCurrency}
              blocker={[blockerField, blockerText]}
              needsAmount={reimb.needsAmount}
            />
          )}
        </>
      );

  const sheets = (
    <>
      <CounterpartySheet
        open={counterOpen}
        onOpenChange={setCounterOpen}
        excludeAccountId={effectiveAccount ?? ''}
        currentLinkedId={linkedAccountId ?? undefined}
        defaultFamily={askDefaultFamily(catId)}
        // a category that only followed the counterparty is no choice yet: any other account may still be picked
        counterTypes={counterTypesFor(filing.fromCounter ? undefined : catId, selectedAccount?.type, isExpense ? 'debit' : 'credit')}
        onChoose={(picked) => {
          setLinkedAccountId(picked.id);
          // #133/#228: a movement category the account can stand for stays, any other follows its kind; an uncategorized
          // row fills its special category, a deliberate plain one is left alone. On a stamped account naming one makes it a movement
          if (!ownStamp && !specialCatType(catId) && catId !== UNCATEGORIZED_ID) return;
          const chosen = filing.fromCounter ? undefined : catId;
          const next = pickedCounterCat(chosen, selectedAccount?.type, picked.type, isExpense ? -1 : 1);
          if (next !== chosen) setFiling((prev) => ({ ...prev, catId: next, fromCounter: true }));
        }}
        onDetach={() => {
          setLinkedAccountId(null);
          if (detachedCatFor(catId) !== catId) setFiling((prev) => ({ ...prev, catId: detachedCatFor(catId), fromCounter: false }));
        }}
      />

      <LinkAskSheet bank={linkAsk?.bank ?? null} onAnswer={answerLinkAsk} onClose={() => setLinkAsk(null)} />

      <AccountPickSheet
        open={accountOpen}
        onOpenChange={setAccountOpen}
        accounts={writable}
        selectedId={effectiveAccount}
        onPick={(id) => setAccountId(id)}
      />

      <RecurringPickSheet
        open={recurringOpen}
        onOpenChange={setRecurringOpen}
        recurrings={recurrings ?? []}
        recurringId={recurringId}
        onPick={(id) => {
          setRecurringId(id);
          setRecurringOpen(false);
        }}
      />

      {/* #228: a lone diamond pick asks its counterparty inside the editor */}
      <CatsSheet
        open={catsSheetOpen}
        onOpenChange={setCatsSheetOpen}
        subject={{
          id: tx?.id ?? 'new',
          label: merchant.trim() || undefined,
          catId,
          cats: spreadAtAmount(stagedCats, catId, Math.abs(cents ?? 0)) ?? undefined,
          amountCents: Math.abs(cents ?? 0),
          linkedAccountId: linkedAccountId ?? undefined,
        }}
        currency={formCurrency}
        direction={isExpense ? 'debit' : 'credit'}
        // #256: the resolved type gates the picker like the detail screen's: a brokerage row stops offering Groceries
        txType={effectiveType}
        title={t('split.catsTitle')}
        includePct
        excludeAccountId={effectiveAccount ?? ''}
        askDisabled={!!ownStamp}
        counterSettledByHost
        onApply={(entries, beside) => {
          // a single entry's link IS the row's counterparty; a bare entry clears it (#218), and the entries of a spread
          // carry none: a whole-row link moved into its entry when the spread was seeded
          const answer = entries.length === 1 ? (entries[0].linkedAccountId ?? null) : null;
          const said = confirmedBeside(answer, beside, filing);
          const on = 'picked' in said ? { beside: undefined, letsGo: undefined } : said;
          // where the person had already chosen a counterparty in this form, the sheet's answer is theirs as well
          if ('picked' in said || counterTyped) setLinkedAccountId(answer);
          if (entries.length === 1) {
            setFiling((prev) => ({ ...prev, ...on, catId: entries[0].catId, fromCounter: false, cats: null }));
            return;
          }
          const primary = entries.reduce((best, e) => (e.amountCents > best.amountCents ? e : best), entries[0]);
          setFiling((prev) => ({ ...prev, ...on, catId: primary.catId, fromCounter: false, cats: entries }));
        }}
      />

      <Sheet open={eventOpen} onOpenChange={setEventOpen} title={t('events.linkTitle')} size="form">
        <div className="pt-1" data-testid="txform-event-list">
          <button
            data-testid="txform-event-none"
            onClick={() => {
              setEventId(null);
              setEventOpen(false);
            }}
            className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-1 py-3 text-left text-[14px] text-ink-2"
          >
            <Icon name="close-circle-outline" size={18} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1 truncate">{t('events.linkNone')}</span>
            {!eventId && <Icon name="check" size={17} color="var(--m-accent-deep)" />}
          </button>
          <EventPickList
            events={events ?? []}
            selectedId={eventId}
            testIdPrefix="txform-event-"
            onPick={(id) => {
              setEventId(id);
              setEventOpen(false);
            }}
          />
        </div>
      </Sheet>
    </>
  );

  return { fields, saveButton, sheets, dirty, empty, reimbAnchor: reimb.anchor, staged: reimb.staged, setStaged: reimb.setStaged, allTxs: reimb.allTxs };
}

function StoryRows({
  eventName,
  onEvent,
  notes,
  onNotes,
  credit,
  canLinkReimb,
  onLinkReimb,
  staged,
  onUnstage,
  currency,
  blocker,
  needsAmount,
}: Readonly<{
  eventName: string | undefined;
  onEvent: () => void;
  notes: string;
  onNotes: (notes: string) => void;
  credit: boolean;
  canLinkReimb: boolean;
  onLinkReimb: () => void;
  staged: readonly PickedLink[];
  onUnstage: (key: string) => void;
  currency: string;
  blocker: readonly [string, string];
  needsAmount: string;
}>) {
  const { t, lang } = useLang();
  const stagedCents = staged.reduce((sum, link) => sum + link.cents, 0);
  const note = blocker[0] === 'reimb' ? blocker[1] : needsAmount;
  return (
    <>
      <button
        data-testid="txform-event"
        onClick={onEvent}
        className="m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[15px] text-ink"
      >
        <Icon name="party-popper" size={20} color="var(--m-ink-3)" />
        <span className={`min-w-0 flex-1 truncate ${eventName ? '' : 'text-ink-3'}`}>{eventName ?? t('events.linkNone')}</span>
        <span className="text-xs text-ink-3">{t('events.linkTitle')}</span>
        <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
      </button>
      <textarea
        data-testid="txform-notes"
        value={notes}
        onChange={(e) => onNotes(e.target.value)}
        placeholder={t('tx.notesPlaceholder')}
        rows={3}
        className="w-full resize-none rounded-input border border-line bg-surface px-4 py-3 text-[15px] text-ink outline-none placeholder:text-ink-3"
      />
      {canLinkReimb && (
        <div className="overflow-hidden rounded-input border border-line bg-surface" data-testid="txform-reimb">
          <button
            data-testid="txform-link-reimb"
            onClick={onLinkReimb}
            className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-4 py-3 text-left text-[15px] text-ink"
          >
            <Icon name="cash-refund" size={20} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{t(credit ? 'txform.reimbCredit' : 'txform.reimbExpense')}</span>
              <span className="block truncate text-[11px] text-ink-3" data-testid="txform-reimb-sub">
                {staged.length > 0 ? t('txform.reimbStaged', { n: staged.length, amount: fmtCents(stagedCents, currency, lang) }) : t('txform.reimbOnAdd')}
              </span>
            </span>
            <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
          </button>
          <StagedLinkRows staged={staged} currency={currency} testIdPrefix="txform-reimb" indentCls="pl-12" onUnstage={onUnstage} />
        </div>
      )}
      <FormBlockerNote show={canLinkReimb && !!note} text={note} testId="txform-reimb-note" />
    </>
  );
}

export function TxFormSheet({ open, onOpenChange, tx, prefill }: TxFormSheetProps) {
  const { t } = useLang();
  const form = useTxForm({ open, tx, prefill, onClose: () => onOpenChange(false), onSaved: () => onOpenChange(false) });
  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange} title={tx ? t('txform.editTitle') : t('txform.addTitle')} size="tall" dirty={form.dirty}>
        {form.empty ? (
          form.fields
        ) : (
          <div className="flex flex-col gap-3 pt-1">
            {form.fields}
            {form.saveButton}
          </div>
        )}
      </Sheet>
      {form.sheets}
    </>
  );
}

// #348: creating is a screen of its own, a sheet was too cramped;
// a caller may stage a payment onto a counterparty (?counter=&title=)
export function TxCreateScreen() {
  const { t } = useLang();
  const navigate = useNavigate();
  const canEdit = useCanEdit();
  const search = useSearch({ strict: false }) as { counter?: string; title?: string; link?: string };
  const prefill = useMemo(
    () => (search.counter ? { linkedAccountId: search.counter, merchant: search.title } : undefined),
    [search.counter, search.title],
  );
  const form = useTxForm({
    open: true,
    prefill,
    extended: true,
    onClose: () => undefined,
    onSaved: (rowId) => {
      // the new row's own page replaces this screen; back returns to the opener
      void navigate({ to: '/transactions/$txId', params: { txId: rowId }, replace: true });
    },
    // #348: the picker is a history entry of its own: the form stays as typed beneath, and Back returns with nothing saved
    onLinkReimb: () => void navigate({ to: '/transactions/new', search: { ...search, link: '1' } }),
  });
  const { guardedBack, sheet: discardSheet } = useDiscardGuard(form.dirty);
  const linking = search.link === '1' && !!form.reimbAnchor;
  const router = useRouter();
  return (
    <>
      {linking && form.reimbAnchor && (
        <ReimburseLinkPicker
          tx={form.reimbAnchor}
          allTxs={form.allTxs}
          initial={form.staged}
          onConfirm={(picks) => {
            form.setStaged(picks);
            router.history.back();
          }}
          onBack={() => router.history.back()}
        />
      )}
    <div className={linking ? 'hidden' : 'm-fade flex h-full flex-col'} data-testid="screen-tx-create">
      <AppBar
        title={t('txform.addTitle')}
        leading={
          <IconButton label={t('action.back')} testId="txform-back" onClick={guardedBack}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <div className="flex flex-col gap-3 pt-1">{form.fields}</div>
      </div>
      {!form.empty && (
        <div className="shrink-0 border-t border-line-2 bg-bg px-5 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
          {/* #505: a space this identity only reads takes no new transaction */}
          {canEdit ? form.saveButton : <ReadOnlyNote testId="txform-readonly-note" />}
        </div>
      )}
      {form.sheets}
      {discardSheet}
    </div>
    </>
  );
}
