import { localDate } from '@/domain/periods';
import { ScrollRow } from '@/ui/ScrollRow';
import { useMemo, useRef, useState } from 'react';
import { attachScrollMemory } from '@/lib/scrollMemory';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import { LOCALES, useLang } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import { answeredSpaceName } from '@/features/spaces/SpaceNameText';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { useEventOps, useEvents, useEventSpaces, useEventsElsewhere, useSharedClaims } from '@/application/events';
import type { EventSpaceName } from '@/application/events';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useSpaceTransactions } from '@/application/transactions';
import { unitRefsIn, wholeEvent } from '@/domain/eventClaims';
import { eventBudgetIn, eventNetText, eventTally, eventTotals } from '@/domain/events';
import type { EventRow } from '@/db/types';
import { focusStyle } from '@/lib/imageFocus';
import type { ImageFocus } from '@/lib/imageFocus';
import { ImageFocusFrame } from '@/ui/ImageFocusFrame';
import { downscaleImage, ownPicture } from '@/lib/image';
import { usePictureSource } from '@/ui/PictureSource';
import { amountPlaceholder, centsToInput, parseCents } from '@/lib/money';
import { useRateBook } from '@/application/fxBook';
import { inSpaceAt } from '@/domain/trends';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { HelpButton } from '@/features/help/HelpButton';
import { IntroCard } from '@/features/help/IntroCard';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { useFormField, useFormFill } from '@/ui/formFill';
import { Icon } from '@/ui/Icon';
import { Pill, ProgressBar } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { WebcamCaptureSheet, useWebcamDoor } from '@/ui/WebcamCaptureSheet';
import { DecimalInput } from '@/ui/DecimalInput';

/** bundled, offline-ready defaults (public/events/*.jpg, Unsplash license) */
export const EVENT_PICTURES = [
  '/events/beach.jpg',
  '/events/city.jpg',
  '/events/wedding.jpg',
  '/events/party.jpg',
  '/events/racing.jpg',
  '/events/winter.jpg',
  '/events/nature.jpg',
  '/events/baby.jpg',
  '/events/dinner.jpg',
  '/events/concert.jpg',
] as const;

export const eventPicture = (event: Pick<EventRow, 'picture'>): string => ownPicture(event.picture) ?? EVENT_PICTURES[0];

/** #446: the card, hero and Home tile each crop their own frame at the ONE stored focus */
export const eventPictureStyle = (event: Pick<EventRow, 'pictureFocus'>): ReturnType<typeof focusStyle> => focusStyle(event.pictureFocus);

const spaceList = (spaces: readonly EventSpaceName[], lang: Lang, t: TFunc): string =>
  new Intl.ListFormat(LOCALES[lang], { type: 'conjunction' }).format(spaces.map((space) => answeredSpaceName(space.name, t)));

/** the red button: an event in other spaces too leaves only this one; out of its last space it is deleted */
function EventRemoveControl({ event, confirming, onRemove }: Readonly<{ event: EventRow; confirming: boolean; onRemove: () => void }>) {
  const { t, lang } = useLang();
  const { spaceId } = useData();
  // taking an event out of a space is that space's writers' call, whoever else may change the event
  const canEditSpace = useCanEdit();
  const spaces = useEventSpaces(event.id);
  if (!spaces || !canEditSpace) return null;
  const here = answeredSpaceName(spaces.find((space) => space.spaceId === spaceId)?.name, t);
  const others = spaces.filter((space) => space.spaceId !== spaceId);
  const shared = others.length > 0;
  const idle = shared ? t('events.share.removeFrom', { space: here }) : t('action.delete');
  const note = shared
    ? t('events.share.removeConfirm', { event: event.name, space: here, others: spaceList(others, lang, t) })
    : t('events.share.deleteConfirm');
  return (
    <>
      {confirming && (
        <p className="px-1 text-[13px] leading-snug text-ink-2" data-testid="eventform-remove-note">
          {note}
        </p>
      )}
      <Button variant="danger" data-testid="eventform-delete" onClick={onRemove}>
        {confirming ? t('action.confirm') : idle}
      </Button>
    </>
  );
}

export function EventFormSheet({
  initial,
  opening,
  onClose,
  onSaved,
}: Readonly<{
  initial: EventRow | 'new' | null;
  /** a host that opens the form again while it is still open counts its openings: a write's late close then spares the new one */
  opening?: number;
  onClose: () => void;
  /** create-and-return hosts get the saved row's id here: sniffing the live-query list after close is a lost race */
  onSaved?: (id: string) => void;
}>) {
  const { t, lang } = useLang();
  const ops = useEventOps();
  const { store, spaceId } = useData();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const editing = initial !== 'new' && initial !== null ? initial : null;
  // an event's estimate is kept in its space's currency; a shared one's stays in the currency it was set in, whichever
  // space edits it. Unknown until the space is read, unless the event names it
  const knownCurrency = editing?.budgetCurrency ?? space?.currency;
  const budgetCurrency = knownCurrency ?? 'EUR';
  const openingRef = useRef(opening);
  openingRef.current = opening;
  // the close that follows a write belongs to the opening the write was made in
  const closeAfter = async (work: Promise<unknown>): Promise<void> => {
    const madeIn = openingRef.current;
    await work;
    if (openingRef.current === madeIn) onClose();
  };
  const storedEstimate = editing?.budgetCents && knownCurrency ? centsToInput(editing.budgetCents, knownCurrency, lang) : '';
  const fill = useFormFill(initial === null ? null : `${editing?.id ?? 'new'}:${opening ?? ''}`);
  const [name, setName] = useFormField(fill, editing?.name ?? '');
  const [picture, setPicture] = useFormField<string>(fill, editing?.picture ?? EVENT_PICTURES[0]);
  // #446: the part of an uploaded picture that shows; null = the centre
  const [focus, setFocus] = useFormField<ImageFocus | null>(fill, editing?.pictureFocus ?? null);
  const [from, setFrom] = useFormField(fill, editing?.from ?? '');
  const [to, setTo] = useFormField(fill, editing?.to ?? '');
  const [estimate, setEstimate, estimateTyped] = useFormField(fill, storedEstimate);
  const [note, setNote] = useFormField(fill, editing?.note ?? '');
  const [confirmDelete, setConfirmDelete] = useFormField(fill, false);
  // #195: tappable — an invalid tap names the blocker
  const [attempted, setAttempted] = useFormField(fill, false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const webcamDoor = useWebcamDoor();
  const [webcamOpen, setWebcamOpen] = useState(false);


  const onUpload = async (file: File | undefined) => {
    if (!file) return;
    // wide enough for the hero, small enough to sync as a field
    setPicture(await downscaleImage(file, 1080, 0.72));
    setFocus(null);
  };

  const { pick: pickPhoto, sheet: pictureSheet } = usePictureSource((file) => void onUpload(file), () => uploadRef.current?.click(), name.trim());

  const write = async (): Promise<void> => {
    // a save made before the space is read waits for its currency
    const savedIn = knownCurrency ?? (await store.get('space', spaceId))?.currency ?? 'EUR';
    const budgetCents = estimateTyped ? parseCents(estimate, savedIn, lang) : editing?.budgetCents;
    // null, not undefined: JSON drops an undefined field, so a cleared value would come back from the person's other devices
    const cleared = editing ? (null as never) : undefined;
    const savedId = await ops.save(editing?.id ?? null, {
      name: name.trim(),
      picture,
      // #446: a focus belongs to an uploaded picture only; null, not absent, so a cleared focus reaches other devices
      pictureFocus: picture.startsWith('data:') ? (focus ?? null) : null,
      from: from || cleared,
      to: to || cleared,
      budgetCents: budgetCents && budgetCents > 0 ? budgetCents : cleared,
      budgetCurrency: budgetCents && budgetCents > 0 ? savedIn : cleared,
      note: note.trim() || cleared,
      archived: editing?.archived ?? 0,
    });
    onSaved?.(savedId);
  };

  // a second tap while this opening's save is written would write a second event; the form opened again may save
  const savingIn = useRef<number | null>(null);
  const save = async () => {
    if (!name.trim() || savingIn.current === fill.opening) return;
    savingIn.current = fill.opening;
    try {
      await closeAfter(write());
    } finally {
      if (savingIn.current === fill.opening) savingIn.current = null;
    }
  };

  // a second tap on Confirm while the removal is written would log it twice
  const removing = useRef(false);
  const removeEvent = async () => {
    if (!editing || removing.current) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    removing.current = true;
    try {
      await closeAfter(ops.remove(editing.id));
    } finally {
      removing.current = false;
    }
  };

  // the picture stays out of dirty: picking a bundled one is reversible and uploads are rare
  const dirty =
    initial !== null &&
    (name !== (editing?.name ?? '') ||
      from !== (editing?.from ?? '') ||
      to !== (editing?.to ?? '') ||
      estimate !== storedEstimate ||
      note !== (editing?.note ?? ''));

  return (
    <>
    <Sheet open={initial !== null} onOpenChange={(open) => !open && onClose()} title={editing ? t('events.edit') : t('events.new')} size="tall" dirty={dirty}>
      <div className="flex flex-col gap-3 pt-1">
        <ScrollRow testId="eventform-pictures">
          <button
            data-testid="eventform-upload"
            onClick={pickPhoto}
            className="m-tap flex h-16 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line bg-surface text-[10px] text-ink-3"
          >
            <Icon name="image-plus" size={18} />
            {t('events.uploadPicture')}
          </button>
          {webcamDoor && (
            <button
              data-testid="eventform-webcam"
              onClick={() => setWebcamOpen(true)}
              className="m-tap flex h-16 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line bg-surface text-[10px] text-ink-3"
            >
              <Icon name="camera-outline" size={18} />
              {t('webcam.use')}
            </button>
          )}
          {EVENT_PICTURES.map((candidate) => (
            <button
              key={candidate}
              data-testid={`eventform-pic-${candidate.split('/').pop()?.replace('.jpg', '')}`}
              onClick={() => {
                setPicture(candidate);
                setFocus(null); // the bundled pictures were composed for the centre
              }}
              className={`m-tap h-16 w-24 shrink-0 overflow-hidden rounded-xl border-2 p-0 ${
                picture === candidate ? 'border-accent' : 'border-transparent'
              }`}
            >
              <img src={candidate} alt="" loading="lazy" className="h-full w-full object-cover" />
            </button>
          ))}
        </ScrollRow>
        {/* #446: an own picture is framed here; bundled ones were composed for the centre */}
        {picture.startsWith('data:') && (
          <ImageFocusFrame src={picture} focus={focus} onFocus={setFocus} zoom zoomLabel={t('image.zoom')} hint={t('events.dragToFrame')} testId="eventform-focus" />
        )}
        {pictureSheet}
        <input ref={uploadRef} type="file" accept="image/*" className="hidden" data-testid="eventform-upload-input" onChange={(e) => void onUpload(e.target.files?.[0])} />

        <input
          data-testid="eventform-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('events.namePlaceholder')}
          aria-invalid={attempted && !name.trim()}
          className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(attempted && !name.trim())}`}
        />
        <FormBlockerNote show={attempted && !name.trim()} text={t('form.needName')} testId="eventform-save-blocker" />
        <div className="flex items-end gap-2">
          <label className="relative min-w-0 flex-1 text-[12px] text-ink-3">
            {t('events.from')}
            <input
              data-testid="eventform-from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1 h-12 w-full appearance-none rounded-input border border-line bg-surface px-3 pr-8 text-[14px] text-ink outline-none [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-date-and-time-value]:text-left"
            />
          </label>
          <label className="relative min-w-0 flex-1 text-[12px] text-ink-3">
            {t('events.to')}
            <input
              data-testid="eventform-to"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="mt-1 h-12 w-full appearance-none rounded-input border border-line bg-surface px-3 pr-8 text-[14px] text-ink outline-none [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-date-and-time-value]:text-left"
            />
          </label>
        </div>
        <label className="text-[12px] text-ink-3">
          {t('events.estimate')}
          {!space || budgetCurrency === space.currency ? null : <span data-testid="eventform-budget-currency">{` · ${budgetCurrency}`}</span>}
          <DecimalInput
            data-testid="eventform-budget"
            value={estimate}
            onValue={setEstimate}
            placeholder={amountPlaceholder(budgetCurrency, lang)}
            className="mt-1 h-11 w-full rounded-input border border-line bg-surface px-3 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3"
          />
        </label>
        <label className="text-[12px] text-ink-3">
          {t('events.note')}
          <input
            data-testid="eventform-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('events.notePlaceholder')}
            className="mt-1 h-11 w-full rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none placeholder:text-ink-3"
          />
        </label>
        {editing && (
          <button
            data-testid="eventform-archive"
            onClick={() => void closeAfter(ops.save(editing.id, { archived: editing.archived === 1 ? 0 : 1 }))}
            className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left text-[14px] text-ink"
          >
            <Icon name={editing.archived === 1 ? 'archive-arrow-up-outline' : 'archive-outline'} size={18} />
            {t(editing.archived === 1 ? 'events.unarchive' : 'events.archive')}
          </button>
        )}
        <Button
          data-testid="eventform-save"
          onClick={() => {
            if (!name.trim()) {
              setAttempted(true);
              return;
            }
            void save();
          }}
        >
          {editing ? t('action.save') : t('action.create')}
        </Button>
        {editing && <EventRemoveControl event={editing} confirming={confirmDelete} onRemove={() => void removeEvent()} />}
      </div>
    </Sheet>
    <WebcamCaptureSheet open={webcamOpen} onOpenChange={setWebcamOpen} onCapture={(file) => void onUpload(file)} />
    </>
  );
}

export function EventsScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, spaceId } = useData();
  const events = useEvents();
  const txs = useSpaceTransactions();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const currency = space?.currency ?? 'EUR';
  const { fmt } = useDisplayMoney();
  const book = useRateBook();
  const lens = useMemo(() => ({ currency, book }), [currency, book]);
  const inSpace = useMemo(() => inSpaceAt(lens), [lens]);
  const [formInitial, setFormInitial] = useState<EventRow | 'new' | null>(null);
  const canEdit = useCanEdit(); // #505
  const elsewhere = useEventsElsewhere();
  const sharedClaims = useSharedClaims();
  const alsoIn = (spaces: readonly EventSpaceName[]) => spaceList(spaces, lang, t);

  const fmtRange = (event: EventRow) => {
    if (!event.from) return null;
    const f = (iso: string) => localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' });
    return event.to ? `${f(event.from)} – ${f(event.to)}` : f(event.from);
  };

  const renderCard = (event: EventRow) => {
    // a shared event's card counts every space's payments, a payment two spaces hold once
    const own = eventTotals(txs ?? [], event.id, inSpace);
    const tally = eventTally(txs ?? [], event.id, lens);
    const { totals, estimated, uncounted } = wholeEvent(own, unitRefsIn(txs ?? [], event.id), sharedClaims?.get(event.id), spaceId, lens);
    const cost = Math.max(totals.netCents, 0);
    // with no rate the budget is named as it was set and nothing is measured against it
    const budget = eventBudgetIn(event, currency, book);
    const budgetCents = budget?.cents ?? null;
    const overBudget = budgetCents !== null && totals.netCents > budgetCents;
    const budgetText = budget && (budgetCents === null ? fmt(budget.own.cents, budget.own.currency) : markEstimated(fmt(budgetCents, currency), budget.estimated));
    return (
      <button
        key={event.id}
        data-testid={`event-card-${event.id}`}
        onClick={() => void navigate({ to: '/events/$eventId', params: { eventId: event.id } })}
        className={`m-tap w-full overflow-hidden rounded-card border border-line bg-surface p-0 text-left ${event.archived === 1 ? 'opacity-60' : ''}`}
      >
        <div className="relative h-24 w-full">
          <img src={eventPicture(event)} alt="" loading="lazy" className="h-full w-full object-cover" style={eventPictureStyle(event)} />
          <span className="absolute right-3 bottom-2 rounded-lg bg-black/45 px-2 py-0.5 backdrop-blur-sm">
            <span className="m-num text-[14px] font-semibold text-white" data-testid={`event-total-${event.id}`}>
              {markEstimated(eventNetText(totals.netCents, currency, fmt), tally.estimated || estimated)}
            </span>
          </span>
        </div>
        <div className="px-4 py-3">
          <span className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[15px] font-semibold text-ink">{event.name}</span>
              {/* #537: a dimmed card alone did not say why it was dim */}
              {event.archived === 1 && <Pill testId={`event-archived-${event.id}`}>{t('events.archivedPill')}</Pill>}
            </span>
            {budgetText ? (
              <span className="shrink-0 text-[11px] text-ink-3" data-testid={`event-budget-${event.id}`}>
                {t('budgets.of', { amount: budgetText })}
              </span>
            ) : null}
          </span>
          <span className="block text-[11px] text-ink-3">{fmtRange(event) ?? t('events.undated')}</span>
          {elsewhere?.has(event.id) && (
            <span className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-3" data-testid={`event-also-${event.id}`}>
              <Icon name="share-variant-outline" size={12} color="var(--m-ink-4)" />
              <span className="min-w-0 truncate">{t('events.share.alsoIn', { spaces: alsoIn(elsewhere.get(event.id) ?? []) })}</span>
            </span>
          )}
          {budgetCents !== null && budgetCents > 0 && <ProgressBar className="mt-2" value={cost / budgetCents} tone={overBudget ? 'negative' : 'accent'} testId={`event-progress-${event.id}`} />}
          <NotCountedNote count={tally.missing.length + uncounted} testId={`event-not-counted-${event.id}`} className="mt-1" />
        </div>
      </button>
    );
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-events">
      <AppBar
        title={t('events.title')}
        leading={
          <IconButton label={t('action.back')} testId="events-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          <>
            <HelpButton tourId="events" />
            {canEdit && (
              <IconButton label={t('events.new')} testId="events-add" onClick={() => setFormInitial('new')}>
                <Icon name="plus" size={22} />
              </IconButton>
            )}
          </>
        }
      />
      <div ref={(el) => attachScrollMemory(el, 'events')} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <IntroCard tourId="events" />
        <ReadOnlyNote className="mb-2.5" testId="events-readonly-note" />
        <div className="flex flex-col gap-2.5 pt-1">{(events ?? []).map(renderCard)}</div>
        {events?.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 pt-16 text-center" data-testid="events-empty">
            <Icon name="party-popper" size={34} color="var(--m-ink-4)" />
            <p className="text-[14px] font-medium text-ink-2">{t('events.emptyTitle')}</p>
            <p className="text-[12px] text-ink-3">{t('events.emptyBody')}</p>
          </div>
        )}
      </div>
      <EventFormSheet initial={formInitial} onClose={() => setFormInitial(null)} />
    </div>
  );
}
