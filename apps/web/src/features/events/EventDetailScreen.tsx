import { useEffect, useMemo, useRef, useState } from 'react';
import { localDate } from '@/domain/periods';
import { useQuery } from '@/db/useQuery';
import { useNavigate, useParams } from '@tanstack/react-router';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit, useCanEditEvent } from '@/app/useCanEdit';
import { useEventSpaceName, useEvents, useSharedClaims } from '@/application/events';
import type { SpaceName } from '@/application/spaceNames';
import { SpaceNameText, SpaceSentence } from '@/features/spaces/SpaceNameText';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useSpaceTransactions } from '@/application/transactions';
import { unitRefsIn, wholeEvent } from '@/domain/eventClaims';
import type { OtherPayment } from '@/domain/eventClaims';
import { eventBudgetIn, eventCategoryBreakdown, eventFlowsEstimated, eventNetText, eventPerDayCents, eventSubcategoryBreakdown, eventTally, eventTotals, eventTxInCategory, suggestableTxs } from '@/domain/events';
import { catName, useCategories } from '@/features/categories/useCategories';
import { useRateBook } from '@/application/fxBook';
import { inSpaceAt } from '@/domain/trends';
import { inLens } from '@/domain/spaceLens';
import type { SpaceLens } from '@/domain/spaceLens';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Chip, ProgressBar } from '@/ui/primitives';
import { TxRow } from '@/ui/TxRow';
import { TxPartRow } from '@/ui/TxPartRow';
import { EventFormSheet, eventPicture, eventPictureStyle } from './EventsScreen';
import { EventSpacesBlock } from './EventShareSheet';
import { SplitEventSummary } from '@/features/splits/SplitEventSummary';
import { REIMBURSED_ID } from '@/domain/categories';
import { givenByCredit as givenByCreditOf, partNetCents } from '@/domain/reimbursement';
import type { EventTxRow, TransactionRow, TxSplit } from '@/db/types';

/** the breakdown's and the filter's key for another space's payments */
const FROM = 'from:';

/** another space's payment in this event: what it is, when, how much, and whose; it opens that space's details read-only */
function OtherPaymentRow({ claim, spaceName, onOpen }: Readonly<{ claim: EventTxRow; spaceName: SpaceName; onOpen: () => void }>) {
  const { lang } = useLang();
  const { fmt } = useDisplayMoney();
  const day = localDate(claim.date).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' });
  return (
    <button
      type="button"
      onClick={onOpen}
      className="m-tap flex w-full items-start gap-3 border-none bg-transparent px-1 py-2.5 text-left md:py-2"
      data-testid={`eventdetail-other-${claim.id}`}
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-bg-2">
        <Icon name="account-group-outline" size={19} color="var(--m-ink-3)" />
      </span>
      <span className="flex min-h-10 min-w-0 flex-1 flex-col justify-center">
        <span className="block text-[14px] font-medium wrap-anywhere text-ink">{claim.title}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-4">
          <span className="shrink-0">{day}</span>
          <span className="inline-block min-w-0 truncate rounded-full bg-bg-2 px-1.5 py-0.5 text-[10px] font-semibold text-ink-2" data-testid={`eventdetail-other-space-${claim.id}`}>
            <SpaceNameText name={spaceName} />
          </span>
        </span>
      </span>
      <span className={`m-num shrink-0 text-[14px] leading-10 font-semibold ${claim.amountCents > 0 ? 'text-accent-deep' : 'text-ink'}`}>
        {fmt(claim.amountCents, claim.currency, { sign: true, date: claim.date })}
      </span>
      <span className="flex h-10 shrink-0 items-center">
        <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
      </span>
    </button>
  );
}

/** the other spaces' payments, after this space's own */
function OtherPayments({ others, nameOf, onOpen }: Readonly<{ others: readonly OtherPayment[]; nameOf: (spaceId: string) => SpaceName; onOpen: (claimId: string) => void }>) {
  const { t } = useLang();
  if (others.length === 0) return null;
  return (
    <div data-testid="eventdetail-others">
      <div className="m-cap mt-4 mb-1 px-1">{t('events.other.title')}</div>
      <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1">
        {others.map(({ claim }) => (
          <OtherPaymentRow key={claim.id} claim={claim} spaceName={nameOf(claim.claimSpaceId)} onOpen={() => onOpen(claim.id)} />
        ))}
      </div>
    </div>
  );
}

/** the figures other spaces' payments put a converted amount in: a payment counted from another currency went through a rate */
function othersEstimated(others: readonly OtherPayment[], lens: SpaceLens): { spent: boolean; received: boolean; spaces: Set<string> } {
  const seen = { spent: false, received: false, spaces: new Set<string>() };
  for (const { claim, counted } of others) {
    if (!counted || inLens(lens, claim.spentCents, claim.currency, claim.date).kind !== 'estimated') continue;
    seen.spent ||= claim.spentCents !== 0;
    seen.received ||= claim.receivedCents !== 0;
    if (claim.txType === 'expense' && claim.spentCents !== 0) seen.spaces.add(claim.claimSpaceId);
  }
  return seen;
}

/** one slice per other space in the breakdown: its payments are its own, so they stand apart from this space's categories */
function FromSpaceSlices({
  slices,
  estimated,
  drillMain,
  nameOf,
  money,
  onDrill,
}: Readonly<{ slices: readonly { spaceId: string; spentCents: number }[]; estimated: ReadonlySet<string>; drillMain: string | null; nameOf: (spaceId: string) => SpaceName; money: (cents: number) => string; onDrill: (key: string | null) => void }>) {
  return (
    <>
      {slices.map(({ spaceId, spentCents }) => {
        const key = `${FROM}${spaceId}`;
        const active = drillMain === key;
        return (
          <div key={key} className="border-b border-line-2 last:border-0">
            <button
              data-testid={`eventdetail-from-${spaceId}`}
              onClick={() => onDrill(active ? null : key)}
              className={`m-tap flex w-full items-center gap-3 border-none bg-transparent py-2.5 text-left ${active ? 'text-accent-deep' : ''}`}
            >
              <Icon name="account-group-outline" size={17} color="var(--m-ink-3)" />
              <span className="min-w-0 flex-1 truncate text-[14px] text-ink">
                <SpaceSentence k="events.other.from" name={nameOf(spaceId)} />
              </span>
              <span className="m-num text-[14px] font-semibold text-ink">{markEstimated(money(spentCents), estimated.has(spaceId))}</span>
              {active && <Icon name="check" size={15} color="var(--m-accent)" />}
            </button>
          </div>
        );
      })}
    </>
  );
}

/** a row's pickable parts keyed by their ORIGINAL splits index: legacy flat spreads may lack part ids */
export function partEntries(tx: TransactionRow): { part: TxSplit; idx: number }[] {
  return (tx.splits ?? []).map((part, idx) => ({ part, idx })).filter((e) => e.part.catId !== REIMBURSED_ID);
}
export const partPickKey = (txId: string, idx: number): string => `${txId}#${idx}`;

export interface EventListUnit<T> {
  key: string;
  date: string;
  rows: T[];
}

type UnitTx = Pick<TransactionRow, 'id' | 'date' | 'reimbursements' | 'splits'>;

// #493: an expense and the credits that paid it back are one story: they stand together, at the expense's day,
// wherever the credit's own day falls. A split shows its parts and is never the head of one
export function eventListUnits<T extends UnitTx>(list: readonly T[]): EventListUnit<T>[] {
  const byId = new Map(list.map((tx) => [tx.id, tx]));
  const member = new Set<string>();
  const creditsOf = new Map<string, T[]>();
  for (const tx of list) {
    if (member.has(tx.id) || (tx.splits ?? []).filter((s) => s.catId !== REIMBURSED_ID).length > 1) continue;
    const credits = new Set<T>();
    for (const link of tx.reimbursements ?? []) {
      const credit = byId.get(link.txId);
      if (credit && credit.id !== tx.id && !member.has(credit.id) && !creditsOf.has(credit.id)) credits.add(credit);
    }
    if (credits.size === 0) continue;
    creditsOf.set(tx.id, [...credits]);
    for (const credit of credits) member.add(credit.id);
  }
  return list.filter((tx) => !member.has(tx.id)).map((tx) => ({ key: tx.id, date: tx.date, rows: [tx, ...(creditsOf.get(tx.id) ?? [])] }));
}

// the fold survives the detour into a transaction and back; a reload starts folded again
const linkedApartByEvent = new Map<string, boolean>();

/** the units under their day, in the order they came */
export function unitsByDay<T>(units: readonly EventListUnit<T>[]): [string, EventListUnit<T>[]][] {
  const days = new Map<string, EventListUnit<T>[]>();
  for (const unit of units) days.set(unit.date, [...(days.get(unit.date) ?? []), unit]);
  return [...days.entries()];
}
export function suggestionKeysOf(txs: readonly TransactionRow[] | undefined): string[] {
  return (txs ?? []).flatMap((tx) => {
    const entries = partEntries(tx);
    if (entries.length > 1) return entries.filter((e) => !e.part.eventId).map((e) => partPickKey(tx.id, e.idx));
    return [tx.id];
  });
}

export function EventDetailScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, spaceId } = useData();
  const { eventId } = useParams({ strict: false }) as { eventId: string };
  const events = useEvents();
  const txs = useSpaceTransactions();
  const sharedClaims = useSharedClaims();
  const spaceNameOf = useEventSpaceName(eventId);
  const cats = useCategories();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  // every tap on Edit is an opening of its own; the form reads the live row, so what a save wrote is what it shows next
  const [editOpening, setEditOpening] = useState<number | null>(null);
  const openings = useRef(0);
  // the attach controls follow the role in this space; the event's own controls the role in any of its spaces
  const canEdit = useCanEdit(); // #505
  const canEditEvent = useCanEditEvent(eventId);
  const [drillMain, setDrillMain] = useState<string | null>(null);
  const [drillSub, setDrillSub] = useState<string | null>(null);
  const [linkedApart, setLinkedApart] = useState(() => linkedApartByEvent.get(eventId) ?? false);

  const event = events?.find((e) => e.id === eventId);
  // deleted here or on another device: leave the orphaned detail
  useEffect(() => {
    if (events && !event) void navigate({ to: '/events', replace: true });
  }, [events, event, navigate]);
  const currency = space?.currency ?? 'EUR';
  const { fmt } = useDisplayMoney();
  const book = useRateBook();
  const lens = useMemo(() => ({ currency, book }), [currency, book]);
  const inSpace = useMemo(() => inSpaceAt(lens), [lens]);
  const money = (cents: number) => fmt(cents, currency);
  // with no rate the budget is named as it was set and nothing is measured against it
  const budget = event ? eventBudgetIn(event, currency, book) : null;
  const budgetText = budget && (budget.cents === null ? fmt(budget.own.cents, budget.own.currency) : markEstimated(money(budget.cents), budget.estimated));

  // #493: a credit nets out what it paid back, struck through like the expense it settled
  const givenByCredit = useMemo(() => givenByCreditOf(txs ?? []), [txs]);

  const view = useMemo(() => {
    if (!event || !txs) return undefined;
    // #143: membership is per-slice — a row belongs when it (or any of
    // its parts) carries the event
    const list = txs
      .filter(
        (tx) =>
          tx.deleted === 0 &&
          (tx.eventId === event.id || (tx.splits ?? []).some((s) => s.catId !== REIMBURSED_ID && s.eventId === event.id)),
      )
      .sort((a, b) => b.date.localeCompare(a.date));
    // #448: what went out AND what came in - the headline is the net; a shared event counts every space's payments,
    // a payment two spaces hold once, as this space's
    const whole = wholeEvent(eventTotals(txs, event.id, inSpace), unitRefsIn(txs, event.id), sharedClaims?.get(event.id), spaceId, lens);
    const ownFlows = eventFlowsEstimated(txs, event.id, lens);
    const fromOthers = othersEstimated(whole.others, lens);
    return {
      list,
      whole,
      totals: whole.totals,
      perDay: eventPerDayCents(whole.totals.spentCents, event.from, event.to),
      breakdown: eventCategoryBreakdown(txs, event.id, cats, lens),
      suggestions: suggestableTxs(txs, event.id, event.from, event.to),
      tally: eventTally(txs, event.id, lens),
      spentEstimated: ownFlows.spent || fromOthers.spent,
      receivedEstimated: ownFlows.received || fromOthers.received,
      fromSpacesEstimated: fromOthers.spaces,
    };
  }, [event, txs, cats, sharedClaims, spaceId, currency, inSpace, lens]);

  if (!event || !view) return <div className="h-full" data-testid="screen-event-detail" />;

  const fromSpace = drillMain?.startsWith(FROM) ? drillMain.slice(FROM.length) : null;
  const filteredList = view.list.filter((tx) => {
    if (!drillMain) return true;
    if (fromSpace) return false;
    return eventTxInCategory(tx, event.id, cats, drillMain, drillSub);
  });
  // another space's payments carry no category of this space: a category filter leaves them out
  const filteredOthers = view.whole.others.filter(({ claim }) => !drillMain || claim.claimSpaceId === fromSpace);
  const drillLabel = fromSpace ? <SpaceSentence k="events.other.from" name={spaceNameOf(fromSpace)} /> : catName(cats.byId(drillSub ?? drillMain ?? undefined), t);

  const fmtDate = (iso: string) => localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtDay = (iso: string) => new Intl.DateTimeFormat(LOCALES[lang], { weekday: 'short', day: 'numeric', month: 'short' }).format(localDate(iso));
  const units = eventListUnits(filteredList);
  const hasLinked = units.some((unit) => unit.rows.length > 1);
  const days = unitsByDay(units);
  const toggleLinkedApart = () => {
    linkedApartByEvent.set(eventId, !linkedApart);
    setLinkedApart(!linkedApart);
  };
  const linkedNoteOf = (n: number): string | undefined => {
    if (n === 0) return undefined;
    return n === 1 ? t('events.linkedOne') : t('events.linkedMany', { n });
  };
  const canFindMore = canEdit && view.suggestions.length > 0 && view.list.length > 0;
  // a row in a linked unit names its own day when that is not the day it stands under
  const renderTx = (tx: (typeof filteredList)[number], showDate: boolean, linkedNote?: string) => {
    const entries = partEntries(tx);
    if (entries.length > 1) {
      const sign = tx.amountCents < 0 ? -1 : 1;
      return entries
        .map((e, ordinal) => ({ ...e, ordinal }))
        .filter((e) => (e.part.eventId ?? tx.eventId) === event.id)
        .map((e) => (
          <TxPartRow
            key={partPickKey(tx.id, e.idx)}
            tx={tx}
            part={e.part}
            index={e.ordinal}
            amountText={money(sign * partNetCents(e.part))}
            onClick={() => void navigate({ to: '/transactions/$txId', params: { txId: tx.id }, search: { part: e.part.id } })}
            showDate={showDate}
          />
        ));
    }
    return (
      <TxRow
        key={tx.id}
        tx={tx}
        showDate={showDate}
        linkedNote={linkedNote}
        givenCents={givenByCredit.get(tx.id) ?? 0}
        onClick={() => void navigate({ to: '/transactions/$txId', params: { txId: tx.id } })}
      />
    );
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-event-detail">
      <AppBar
        title={event.name}
        leading={
          <IconButton label={t('action.back')} testId="eventdetail-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          canEditEvent && (
            <IconButton
              label={t('events.edit')}
              testId="eventdetail-edit"
              onClick={() => {
                openings.current += 1;
                setEditOpening(openings.current);
              }}
            >
              <Icon name="pencil-outline" size={20} />
            </IconButton>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ReadOnlyNote className="mb-3" testId="eventdetail-readonly-note" />
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="eventdetail-hero">
          <div className="relative h-36 w-full">
            <img src={eventPicture(event)} alt="" className="h-full w-full object-cover" style={eventPictureStyle(event)} />
            <span className="absolute right-3 bottom-2 rounded-lg bg-black/45 px-2.5 py-1 backdrop-blur-sm">
              <span className="m-num text-[20px] font-semibold text-white" data-testid="eventdetail-total">
                {markEstimated(eventNetText(view.totals.netCents, currency, fmt), view.tally.estimated || view.whole.estimated)}
              </span>
            </span>
          </div>
          <div className="px-4 py-3">
            <span className="block text-[12px] text-ink-3" data-testid="eventdetail-dates">
              {event.from && event.to && `${fmtDate(event.from)} – ${fmtDate(event.to)}`}
              {view.perDay !== null && ` · ${t('events.perDay', { amount: markEstimated(money(view.perDay), view.spentEstimated) })}`}
            </span>
            {/* #448: once money came in the headline is a net; show out and in so a plus reads as a surplus */}
            {view.totals.receivedCents > 0 && (
              <span className="mt-0.5 block text-[12px] text-ink-3" data-testid="eventdetail-flows">
                {t('events.spentReceived', {
                  spent: markEstimated(money(view.totals.spentCents), view.spentEstimated),
                  received: markEstimated(money(view.totals.receivedCents), view.receivedEstimated),
                })}
              </span>
            )}
            <NotCountedNote count={view.tally.missing.length} testId="eventdetail-not-counted" className="mt-0.5" />
            {view.whole.uncounted > 0 && (
              <span className="mt-0.5 block text-[12px] text-ink-3" data-testid="eventdetail-other-currency">
                {view.whole.uncounted === 1 ? t('events.other.currencyOne') : t('events.other.currencyMany', { n: view.whole.uncounted })}
              </span>
            )}
            {event.note && (
              <p className="mt-1 text-[13px] text-ink-2" data-testid="eventdetail-note">
                {event.note}
              </p>
            )}
            {budget && (
              <>
                {budget.cents !== null && budget.cents > 0 && (
                  <ProgressBar
                    className="mt-2"
                    value={Math.max(view.totals.netCents, 0) / budget.cents}
                    tone={view.totals.netCents > budget.cents ? 'negative' : 'accent'}
                  />
                )}
                <div className="mt-1.5 text-[11px] text-ink-3" data-testid="eventdetail-budget">
                  {t('events.estimateOf', { amount: budgetText ?? '' })}
                </div>
              </>
            )}
          </div>
        </div>

        <EventSpacesBlock event={event} canEditEvent={canEditEvent} />

        <SplitEventSummary eventId={eventId} />

        {/* #379: loud only while nothing is attached; afterwards a quiet "find more" sits with the payments header */}
        {canEdit && view.suggestions.length > 0 && view.list.length === 0 && (
          <div className="mt-3 flex items-center gap-3 rounded-card border border-accent bg-accent-soft/40 px-4 py-3" data-testid="eventdetail-suggest">
            <Icon name="creation" size={17} color="var(--m-accent-deep)" />
            <span className="min-w-0 flex-1 text-[13px] text-ink-2">
              {t('events.suggestAttach', { n: view.suggestions.length })}
            </span>
            <Button
              size="sm"
              data-testid="eventdetail-attach-all"
              onClick={() => void navigate({ to: '/events/$eventId/attach', params: { eventId: event.id } })}
            >
              {t('events.reviewSuggested')}
            </Button>
          </div>
        )}

        {view.breakdown.length + view.whole.fromSpaces.length > 0 && (
          <>
            <div className="m-cap mt-5 mb-1 px-1">{t('screen.categories')}</div>
            <div className="rounded-card border border-line bg-surface px-4 py-1" data-testid="eventdetail-cats">
              {view.breakdown.map(({ catId, totalCents, estimated }) => {
                const cat = cats.byId(catId);
                const active = drillMain === catId;
                const subs = active ? eventSubcategoryBreakdown(txs ?? [], event.id, cats, catId, lens) : [];
                return (
                  <div key={catId} className="border-b border-line-2 last:border-0">
                    <button
                      data-testid={`eventdetail-cat-${catId}`}
                      onClick={() => {
                        setDrillMain(active ? null : catId);
                        setDrillSub(null);
                      }}
                      className={`m-tap flex w-full items-center gap-3 border-none bg-transparent py-2.5 text-left ${
                        active ? 'text-accent-deep' : ''
                      }`}
                    >
                      <Icon name={cat.icon} size={17} color={cat.color ?? 'var(--m-ink-3)'} />
                      <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{catName(cat, t)}</span>
                      <span className="m-num text-[14px] font-semibold text-ink">{markEstimated(money(totalCents), estimated)}</span>
                      <Icon name={active ? 'chevron-up' : 'chevron-down'} size={15} color="var(--m-ink-4)" />
                    </button>
                    {active &&
                      subs.map((sub) => {
                        const subCat = cats.byId(sub.catId);
                        const subActive = drillSub === sub.catId;
                        return (
                          <button
                            key={sub.catId}
                            data-testid={`eventdetail-subcat-${sub.catId}`}
                            onClick={() => setDrillSub(subActive ? null : sub.catId)}
                            className={`m-tap flex w-full items-center gap-3 border-none bg-transparent py-2 pl-7 text-left ${
                              subActive ? 'text-accent-deep' : ''
                            }`}
                          >
                            <Icon name={subCat.icon} size={15} color={subCat.color ?? cat.color ?? 'var(--m-ink-4)'} />
                            <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{catName(subCat, t)}</span>
                            <span className="m-num text-[13px] text-ink-2">{markEstimated(money(sub.totalCents), sub.estimated)}</span>
                            {subActive && <Icon name="check" size={14} color="var(--m-accent)" />}
                          </button>
                        );
                      })}
                  </div>
                );
              })}
              <FromSpaceSlices
                slices={view.whole.fromSpaces}
                estimated={view.fromSpacesEstimated}
                drillMain={drillMain}
                nameOf={spaceNameOf}
                money={money}
                onDrill={(key) => {
                  setDrillMain(key);
                  setDrillSub(null);
                }}
              />
            </div>
          </>
        )}

        <div className="m-cap mt-5 mb-1 flex items-center gap-2 px-1">
          <span>
            {t('overview.payments')} · {(linkedApart ? filteredList.length : units.length) + filteredOthers.length}
          </span>
          {drillMain && (
            <button
              data-testid="eventdetail-filter-clear"
              onClick={() => {
                setDrillMain(null);
                setDrillSub(null);
              }}
              className="m-tap flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] normal-case"
            >
              {drillLabel}
              <Icon name="close" size={11} />
            </button>
          )}
          {canEdit && (
            <button
              data-testid="eventdetail-add"
              onClick={() => void navigate({ to: '/events/$eventId/add', params: { eventId: event.id } })}
              className="m-tap ml-auto flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-accent-deep normal-case"
            >
              <Icon name="plus" size={13} />
              {t('events.addTxs')}
            </button>
          )}
        </div>
        {/* #493: an offer, not a second action beside Add: payments of these days that are not on the event yet */}
        {canFindMore && (
          <button
            data-testid="eventdetail-find-more"
            onClick={() => void navigate({ to: '/events/$eventId/attach', params: { eventId: event.id } })}
            className="m-tap mb-1 flex w-full items-center gap-2.5 rounded-card border border-dashed border-line bg-surface px-3 py-2.5 text-left"
          >
            <Icon name="magnify" size={16} color="var(--m-accent-deep)" />
            <span className="min-w-0 flex-1 text-[12px] text-ink-2">
              {view.suggestions.length === 1 ? t('events.findMoreOne') : t('events.findMoreMany', { n: view.suggestions.length })}
            </span>
            <Icon name="chevron-right" size={15} color="var(--m-ink-4)" />
          </button>
        )}
        {/* #493: an expense stands for the payments that paid it back — where the money went; this shows them all */}
        {hasLinked && (
          <div className="mb-1 flex px-1">
            <Chip testId="eventdetail-filter-linked" selected={linkedApart} onClick={toggleLinkedApart}>
              <Icon name="swap-horizontal" size={14} />
              {t('tx.counterFilter')}
            </Chip>
          </div>
        )}
        {filteredList.length > 0 && (
          <div data-testid="eventdetail-txs">
            {days.map(([date, units]) => (
              <div key={date} data-testid={`eventdetail-day-${date}`}>
                <div className="m-cap sticky top-0 z-10 -mx-1 mt-3 mb-1 bg-bg px-2 py-1">{fmtDay(date)}</div>
                <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1">
                  {units.map((unit) =>
                    unit.rows.length > 1 && linkedApart ? (
                      <div key={unit.key} className="py-1.5" data-testid={`eventdetail-linked-${unit.key}`}>
                        <div className="mb-0.5 flex items-center gap-1.5 px-1 text-[10px] font-semibold tracking-wide text-accent-deep uppercase">
                          <Icon name="cash-refund" size={12} color="var(--m-accent-deep)" />
                          {t('tx.linkedReimbursement')}
                        </div>
                        <div className="rounded-card bg-bg px-2">{unit.rows.map((tx) => renderTx(tx, tx.date !== date))}</div>
                      </div>
                    ) : (
                      renderTx(unit.rows[0], false, linkedNoteOf(unit.rows.length - 1))
                    ),
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <OtherPayments
          others={filteredOthers}
          nameOf={spaceNameOf}
          onOpen={(claimId) => void navigate({ to: '/events/$eventId/payment/$claimId', params: { eventId: event.id, claimId } })}
        />
        {filteredList.length + filteredOthers.length === 0 && (
          <p className="px-1 text-[12px] text-ink-4" data-testid="eventdetail-empty">
            {t('events.noTxs')}
          </p>
        )}
      </div>

      <EventFormSheet initial={editOpening === null ? null : event} opening={editOpening ?? undefined} onClose={() => setEditOpening(null)} />
    </div>
  );
}
