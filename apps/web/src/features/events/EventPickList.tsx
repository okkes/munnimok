import { useState } from 'react';
import { localDate } from '@/domain/periods';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { eventViewSpace } from '@/application/eventStore';
import { sharedClaimsOf } from '@/application/events';
import { useQuery } from '@/db/useQuery';
import { visibleTransactions } from '@/db/joined';
import type { EventRow } from '@/db/types';
import { unitRefsIn, wholeEvent } from '@/domain/eventClaims';
import { eventNetText, eventTally, eventTotals } from '@/domain/events';
import { useRateBook } from '@/application/fxBook';
import { inSpaceAt } from '@/domain/trends';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { Icon } from '@/ui/Icon';
import { Pill } from '@/ui/primitives';
import { eventPicture, eventPictureStyle } from './EventsScreen';

// #537: all event pickers list alike (active first, archived labelled after, a peek before choosing);
// the peek lives inside the picker because a sheet never opens inside another
export function EventPickList({
  events,
  selectedId,
  selectedIds,
  onPick,
  testIdPrefix,
  variant = 'check',
  subOf,
  foldArchived = false,
  heldNote,
}: Readonly<{
  events: readonly EventRow[];
  selectedId?: string | null;
  /** 'multi': every chosen event */
  selectedIds?: ReadonlySet<string>;
  onPick: (eventId: string) => void;
  /** the pick button's testid is `${testIdPrefix}${event.id}` */
  testIdPrefix: string;
  /** 'check' trails a check on the one chosen; 'multi' leads with a tick box, several can be chosen (a split's events) */
  variant?: 'check' | 'multi';
  /** a second line under the dates — the space an event lives in, where the list crosses spaces */
  subOf?: (event: EventRow) => string | undefined;
  /** the archived events wait behind one "Show archived" row; a ticked one stays in view, or a linked event would hide */
  foldArchived?: boolean;
  /** why an event cannot be picked here: the row says so and does not pick */
  heldNote?: (event: EventRow) => string | undefined;
}>) {
  const { t } = useLang();
  const [peekId, setPeekId] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  // an archived event ticked while folded keeps its place above the fold: one the user unticks must not vanish under the finger
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());
  const isPicked = (event: EventRow) => (selectedIds ? selectedIds.has(event.id) : selectedId === event.id);
  const ordered = [...events].filter((e) => e.deleted === 0).sort((a, b) => (a.archived ?? 0) - (b.archived ?? 0));
  const isArchived = (event: EventRow) => event.archived === 1;
  if (foldArchived && !unfolded) {
    const fresh = ordered.filter((event) => isArchived(event) && isPicked(event) && !kept.has(event.id));
    if (fresh.length > 0) setKept(new Set([...kept, ...fresh.map((event) => event.id)]));
  }
  const inView = foldArchived ? ordered.filter((event) => !isArchived(event) || kept.has(event.id)) : ordered;
  const folded = foldArchived ? ordered.filter((event) => isArchived(event) && !kept.has(event.id)) : [];
  const row = (event: EventRow) => (
    <EventPickRow
      key={event.id}
      event={event}
      selected={isPicked(event)}
      peeking={peekId === event.id}
      onPick={() => onPick(event.id)}
      onPeek={() => setPeekId((id) => (id === event.id ? null : event.id))}
      testId={`${testIdPrefix}${event.id}`}
      variant={variant}
      sub={subOf?.(event)}
      held={heldNote?.(event)}
    />
  );
  return (
    <>
      {inView.map(row)}
      {folded.length > 0 && (
        <div className="border-b border-line-2 last:border-0">
          <button
            data-testid={`${testIdPrefix}archived-toggle`}
            aria-expanded={unfolded}
            onClick={() => setUnfolded((open) => !open)}
            className="m-tap flex w-full items-center gap-2 border-none bg-transparent px-1 py-3 text-left text-[12px] font-medium text-ink-3"
          >
            <Icon name={unfolded ? 'chevron-up' : 'chevron-down'} size={15} />
            {unfolded ? t('events.hideArchived') : t('events.showArchived', { n: folded.length })}
          </button>
        </div>
      )}
      {unfolded && folded.map(row)}
    </>
  );
}

function EventPickRow({
  event,
  selected,
  peeking,
  onPick,
  onPeek,
  testId,
  variant,
  sub,
  held,
}: Readonly<{
  event: EventRow;
  selected: boolean;
  peeking: boolean;
  onPick: () => void;
  onPeek: () => void;
  testId: string;
  variant: 'check' | 'multi';
  sub?: string;
  held?: string;
}>) {
  const { t, lang } = useLang();
  const day = (iso: string) => localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });
  const range = event.from && event.to ? `${day(event.from)} – ${day(event.to)}` : t('events.undated');
  const archived = event.archived === 1;
  return (
    <div className="border-b border-line-2 last:border-0" data-testid={`${testId}-row`}>
      <div className="flex items-center">
        <button
          data-testid={testId}
          onClick={onPick}
          aria-pressed={selected}
          disabled={!!held}
          className={`m-tap flex min-w-0 flex-1 items-center gap-3 border-none bg-transparent px-1 py-2.5 text-left ${held ? 'opacity-60' : ''}`}
        >
          {variant === 'multi' && (
            <Icon
              name={selected ? 'checkbox-marked' : 'checkbox-blank-outline'}
              size={22}
              color={selected ? 'var(--m-accent-deep)' : 'var(--m-ink-4)'}
            />
          )}
          <img
            src={eventPicture(event)}
            alt=""
            className={`h-9 w-9 shrink-0 rounded-lg object-cover ${archived ? 'opacity-60' : ''}`}
            style={eventPictureStyle(event)}
          />
          <span className="min-w-0 flex-1">
            <span className={`block truncate text-[14px] ${archived ? 'text-ink-3' : 'text-ink'}`}>{event.name}</span>
            <span className="block truncate text-[12px] text-ink-4">{sub ? `${range} · ${sub}` : range}</span>
          </span>
          {archived && <Pill testId={`${testId}-archived`}>{t('events.archivedPill')}</Pill>}
          {variant === 'check' && selected && <Icon name="check" size={17} color="var(--m-accent-deep)" />}
        </button>
        <button
          data-testid={`${testId}-peek`}
          aria-label={t('events.peek')}
          aria-expanded={peeking}
          onClick={onPeek}
          className="m-tap shrink-0 border-none bg-transparent p-2 text-ink-3"
        >
          <Icon name={peeking ? 'eye-off-outline' : 'eye-outline'} size={18} />
        </button>
      </div>
      {held && (
        <p className="-mt-1 px-1 pb-2.5 text-[11px] leading-snug text-ink-3" data-testid={`${testId}-held`}>
          {held}
        </p>
      )}
      {peeking && <EventPeek event={event} testId={`${testId}-preview`} />}
    </div>
  );
}

/** the unfolded event; its transactions are read from the open space when the event is in it, else from its own */
function EventPeek({ event, testId }: Readonly<{ event: EventRow; testId: string }>) {
  const { t } = useLang();
  const { store, spaceId: openSpace } = useData();
  const { fmt } = useDisplayMoney();
  const book = useRateBook();
  const summary = useQuery(
    store,
    async () => {
      const spaceId = await eventViewSpace(store, event.id, openSpace);
      if (!spaceId) return undefined;
      const [txs, space, claims] = await Promise.all([visibleTransactions(store, spaceId), store.get('space', spaceId), sharedClaimsOf(store, event.id)]);
      const count = txs.filter(
        (tx) => tx.deleted === 0 && (tx.eventId === event.id || (tx.splits ?? []).some((s) => s.eventId === event.id)),
      ).length;
      const currency = space?.currency ?? 'EUR';
      // a shared event counts every space's payments, a payment two spaces hold once
      const lens = { currency, book };
      const whole = wholeEvent(eventTotals(txs, event.id, inSpaceAt(lens)), unitRefsIn(txs, event.id), claims, spaceId, lens);
      const tally = eventTally(txs, event.id, lens);
      return {
        totals: whole.totals,
        count: count + whole.others.length,
        currency,
        estimated: tally.estimated || whole.estimated,
        leftOut: tally.missing.length + whole.uncounted,
      };
    },
    [event.id, openSpace, book],
  );
  return (
    <div className="mb-2.5 overflow-hidden rounded-card bg-bg" data-testid={testId}>
      <img src={eventPicture(event)} alt="" className="h-24 w-full object-cover" style={eventPictureStyle(event)} />
      <div className="px-3 py-2">
        {summary && (
          <span className="m-num block text-[13px] font-semibold text-ink">
            {t('events.peekTotal', { amount: markEstimated(eventNetText(summary.totals.netCents, summary.currency, fmt), summary.estimated), n: summary.count })}
          </span>
        )}
        {summary && <NotCountedNote count={summary.leftOut} testId={`${testId}-not-counted`} className="-mx-1" />}
        {event.note && <p className="mt-0.5 text-[12px] text-ink-3">{event.note}</p>}
      </div>
    </div>
  );
}
