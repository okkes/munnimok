import { useEffect, useState } from 'react';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useSpaceRoles } from '@/app/useCanEdit';
import type { SplitDetail } from '@/application/splitsApi';
import { allEvents } from '@/application/eventStore';
import { EventPickList } from '@/features/events/EventPickList';
import { writeTxTransform } from '@/db/joined';
import type { EventRow } from '@/db/types';
import { eventScopeId } from '@/domain/eventIds';
import { useQuery } from '@/db/useQuery';
import { fmtCents } from '@/lib/money';
import { txTitle } from '@/lib/text';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import type { EntrySeed } from './SplitEntrySheet';
import { boundEvents, eventSuggestions, nameBonds, pickSplitEvent, skipSuggestion } from './splitEvents';
import type { EventSuggestion, SplitPick } from './splitEvents';

type Translate = ReturnType<typeof useLang>['t'];

const CARD = 'overflow-hidden rounded-card border border-line bg-surface';
const QUIET = 'm-tap shrink-0 border-none bg-transparent p-0 text-[12px] font-medium';

function SuggestionRow({
  suggestion,
  primary,
  onPrimary,
  onIgnore,
}: Readonly<{ suggestion: EventSuggestion; primary: string; onPrimary: () => void; onIgnore?: () => void }>) {
  const { t, lang } = useLang();
  const { tx } = suggestion;
  return (
    <div className="flex items-center gap-3 border-b border-line-2 px-4 py-2.5 last:border-0" data-testid={`split-suggest-${tx.id}`}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-ink">{txTitle(tx)}</span>
        <span className="m-num block text-[11px] text-ink-4">{fmtCents(Math.abs(tx.amountCents), tx.currency, lang)}</span>
      </span>
      <button className={`${QUIET} text-accent-deep`} data-testid={`split-suggest-add-${tx.id}`} onClick={onPrimary}>
        {primary}
      </button>
      {onIgnore && (
        <button className={`${QUIET} text-ink-3`} data-testid={`split-suggest-ignore-${tx.id}`} onClick={onIgnore}>
          {t('splits.events.ignore')}
        </button>
      )}
    </div>
  );
}

/** what the sheet says after a tap: why nothing changed, or which event the split left */
function pickLine(picked: SplitPick, t: Translate): { text: string; refused: boolean } | null {
  if (picked.outcome === 'refused') return { text: t(picked.reason === 'held' ? 'splits.events.held' : 'splits.events.readOnly', { event: picked.event }), refused: true };
  if (picked.outcome === 'linked' && picked.movedFrom.length > 0) return { text: t('splits.events.moved', { event: picked.movedFrom.join(', ') }), refused: false };
  return null;
}

export function SplitEventsSection({ detail, onAddToSplit }: Readonly<{ detail: SplitDetail; onAddToSplit: (seed: EntrySeed) => void }>) {
  const { t } = useLang();
  const { store, repo } = useData();
  const roles = useSpaceRoles();
  const { id: splitId, name: splitName } = detail.split;
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState<{ text: string; refused: boolean } | null>(null);
  const all = useQuery(
    store,
    async () => {
      const spaces = new Map((await store.allRows('space')).filter((space) => space.deleted === 0).map((space) => [space.id, space.name]));
      const held = (await allEvents(store)).sort((a, b) => a.event.name.localeCompare(b.event.name));
      // the spaces an event is in, where the list crosses spaces
      const homes = new Map(held.map(({ event, spaceIds }) => [event.id, spaceIds.map((id) => spaces.get(id)).join(', ')]));
      return { spaces, events: held.map(({ event }) => event), homes, bound: await boundEvents(store, splitId) };
    },
    [splitId],
  );
  const suggestions = useQuery(
    store,
    async () => eventSuggestions(store, splitId, await boundEvents(store, splitId), detail.entries, (spaceId) => repo.canWrite(spaceId)),
    [splitId, detail.entries, roles],
  );
  useEffect(() => {
    void nameBonds(store, repo, [{ id: splitId, name: splitName }]).catch(() => undefined);
  }, [store, repo, splitId, splitName]);

  const writable = (eventId: string) => roles[eventScopeId(eventId)] !== 'reader';
  const toEvent = (suggestion: EventSuggestion) => writeTxTransform(repo, suggestion.tx, { eventId: suggestion.event.id });
  const ignoreOf = (suggestion: EventSuggestion) =>
    writable(suggestion.event.id) ? () => void skipSuggestion(store, repo, suggestion.event.id, splitId, suggestion.tx.id) : undefined;
  const seedOf = ({ tx }: EventSuggestion): EntrySeed => ({ description: txTitle(tx), amountCents: Math.abs(tx.amountCents), date: tx.date, currency: tx.currency, sourceTxId: tx.id, sourceSpaceId: tx.spaceId });
  const severalSpaces = (all?.spaces.size ?? 0) > 1;
  const bound = all?.bound ?? [];
  const names = bound.map((event) => event.name).join(', ');
  const chosen = new Set(bound.map((event) => event.id));
  const subOf = (event: EventRow) => {
    const parts = [severalSpaces ? all?.homes.get(event.id) : undefined, writable(event.id) ? undefined : t('splits.events.readOnlyTag')];
    return parts.filter(Boolean).join(' · ') || undefined;
  };
  const pick = async (eventId: string) => setSaid(pickLine(await pickSplitEvent(store, repo, { id: splitId, name: splitName }, eventId), t));
  const showSheet = (shown: boolean) => {
    if (shown) setSaid(null);
    setOpen(shown);
  };

  return (
    <>
      <div className="m-cap mt-5 mb-1 px-1">{t('splits.events.cap')}</div>
      <button data-testid="split-event-row" onClick={() => showSheet(true)} className={`${CARD} m-tap flex w-full items-center gap-3 px-4 py-3 text-left`}>
        <Icon name="calendar-star" size={19} color="var(--m-ink-3)" />
        <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{names || t('splits.events.none')}</span>
        <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
      </button>

      {(suggestions?.toEvent.length ?? 0) > 0 && (
        <div data-testid="split-suggest-to-event">
          <div className="mt-3 mb-1 flex items-center px-1">
            <span className="m-cap min-w-0 flex-1">{t('splits.events.toEvent', { event: suggestions?.toEvent[0].event.name ?? '' })}</span>
            {(suggestions?.toEvent.length ?? 0) > 1 && (
              <button className={`${QUIET} text-accent-deep`} data-testid="split-suggest-add-all" onClick={() => void Promise.all((suggestions?.toEvent ?? []).map(toEvent))}>
                {t('splits.events.addAll')}
              </button>
            )}
          </div>
          <div className={CARD}>
            {suggestions?.toEvent.map((suggestion) => (
              <SuggestionRow key={suggestion.tx.id} suggestion={suggestion} primary={t('splits.events.add')} onPrimary={() => void toEvent(suggestion)} onIgnore={ignoreOf(suggestion)} />
            ))}
          </div>
        </div>
      )}
      {(suggestions?.toSplit.length ?? 0) > 0 && detail.split.status === 'open' && detail.split.state === 'active' && (
        <div data-testid="split-suggest-to-split">
          <div className="m-cap mt-3 mb-1 px-1">{t('splits.events.toSplit', { event: suggestions?.toSplit[0].event.name ?? '' })}</div>
          <div className={CARD}>
            {suggestions?.toSplit.map((suggestion) => (
              <SuggestionRow key={suggestion.tx.id} suggestion={suggestion} primary={t('splits.events.addToSplit')} onPrimary={() => onAddToSplit(seedOf(suggestion))} onIgnore={ignoreOf(suggestion)} />
            ))}
          </div>
        </div>
      )}

      {/* steady: unfolding the archived events scrolls inside the dialog on desktop too, it never grows or shrinks */}
      <Sheet open={open} onOpenChange={showSheet} title={t('splits.events.cap')} size="tall" steady>
        <div className="flex flex-col gap-3 pt-1" data-testid="split-events-sheet">
          <p className="text-[12px] leading-snug text-ink-4">{t('splits.events.hint')}</p>
          {said && (
            <output className={`block text-[12px] leading-snug ${said.refused ? 'text-warning' : 'text-ink-3'}`} data-testid={said.refused ? 'split-events-refused' : 'split-events-moved'}>
              {said.text}
            </output>
          )}
          {/* #537: the list every event picker shows; here the archived ones fold away behind one row, while the one-event
              pickers keep them in line with their label */}
          <div className={`${CARD} px-3`}>
            <EventPickList events={all?.events ?? []} selectedIds={chosen} onPick={(eventId) => void pick(eventId)} testIdPrefix="split-event-" subOf={subOf} foldArchived />
            {all?.events.length === 0 && <div className="py-6 text-center text-[13px] text-ink-4">{t('splits.events.empty')}</div>}
          </div>
          <Button variant="outline" data-testid="split-events-done" onClick={() => showSheet(false)}>
            {t('action.done')}
          </Button>
        </div>
      </Sheet>
    </>
  );
}
