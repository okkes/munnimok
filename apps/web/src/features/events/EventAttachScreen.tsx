import { ChoiceMark } from '@/ui/ChoiceMark';
import { SelectAllRow } from '@/ui/SelectAllRow';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { SpaceLens, useData } from '@/app/data';
import { useCanEdit, useSpaceRoles } from '@/app/useCanEdit';
import { sharedClaimsOf, useEventSpaces, useEvents, useSharedClaims } from '@/application/events';
import type { EventSpaceName } from '@/application/events';
import { nameState, spaceNameIn } from '@/application/spaceNames';
import type { SpaceName } from '@/application/spaceNames';
import { SpaceNameText, SpaceSentence } from '@/features/spaces/SpaceNameText';
import { eventsOfSpace } from '@/application/eventStore';
import { logActivity } from '@/application/activity';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import { setUnitsEvent } from '@/application/eventAttach';
import type { UnitPick } from '@/application/eventAttach';
import { visibleTransactions } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { EventRow, EventTxRow, TxSplit } from '@/db/types';
import { heldElsewhere, unitOfPart, unitRef, wholeUnit } from '@/domain/eventClaims';
import { eventNetText, isEventMoney, suggestableTxs } from '@/domain/events';
import { filterTxs } from '@/domain/txFilter';
import { partNetCents } from '@/domain/reimbursement';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { TxPeekSheet } from '@/features/transactions/TxPeekSheet';
import { useQuery } from '@/db/useQuery';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { MoreRows, PAGE_ROWS } from '@/ui/MoreRows';
import { Chip } from '@/ui/primitives';
import { ScrollRow } from '@/ui/ScrollRow';
import { SearchField } from '@/ui/SearchField';
import { TxRow } from '@/ui/TxRow';
import { TxPartRow } from '@/ui/TxPartRow';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { partEntries, partPickKey, suggestionKeysOf } from './EventDetailScreen';

const isOpenPart = (tx: SpaceTx, part: TxSplit, eventId: string): boolean =>
  isEventMoney(part.txType ?? tx.txType) && (part.eventId ?? tx.eventId) !== eventId;

/** #570: rows filed under another event count too (adding moves them); a split offers its open parts */
export function addableTxs<T extends SpaceTx>(txs: readonly T[], eventId: string): T[] {
  return txs
    .filter((tx) => {
      if (tx.deleted !== 0) return false;
      const entries = partEntries(tx);
      if (entries.length > 1) return entries.some((e) => isOpenPart(tx, e.part, eventId));
      return isEventMoney(tx.txType) && tx.eventId !== eventId;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

function offeredKeys(tx: SpaceTx, eventId: string, mode: 'range' | 'all'): { key: string; part?: TxSplit; ordinal?: number }[] {
  const entries = partEntries(tx);
  if (entries.length <= 1) return [{ key: tx.id }];
  return entries
    .map((e, ordinal) => ({ ...e, ordinal }))
    // the date-range review leaves parts filed anywhere alone; the add list only skips this event's
    .filter((e) => (mode === 'range' ? !e.part.eventId : isOpenPart(tx, e.part, eventId)))
    .map((e) => ({ key: partPickKey(tx.id, e.idx), part: e.part, ordinal: e.ordinal }));
}

/** the picks another space's different split of the same payment leaves no room for in the event, with that space */
function heldPicks(txs: readonly SpaceTx[] | undefined, claims: readonly EventTxRow[] | undefined, spaceId: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!txs || !claims?.length) return out;
  for (const tx of txs) {
    const entries = partEntries(tx);
    const units = entries.length > 1 ? entries.map((e) => ({ key: partPickKey(tx.id, e.idx), unit: unitOfPart(tx, e.idx) })) : [{ key: tx.id, unit: wholeUnit(tx) }];
    for (const { key, unit } of units) {
      const holder = unit && heldElsewhere(claims, spaceId, tx.id, unit, Math.abs(tx.amountCents));
      if (holder) out.set(key, holder.claimSpaceId);
    }
  }
  return out;
}

/** what one pick adds: the unit it is (a payment two spaces show is one unit), and its amount in its space's currency */
interface PickFacts {
  ref: string;
  cents: number;
  currency: string;
}

/** per space, its picks by pick key: a pick under another space's chip is that space's */
type Picks = ReadonlyMap<string, ReadonlyMap<string, PickFacts>>;

function factsOf(tx: SpaceTx, key: string, currency: string): PickFacts | undefined {
  const entries = partEntries(tx);
  if (entries.length <= 1) {
    const unit = wholeUnit(tx);
    return unit && { ref: unitRef(tx.id, unit.key), cents: -tx.amountCents, currency };
  }
  const entry = entries.find((e) => partPickKey(tx.id, e.idx) === key);
  const unit = entry && unitOfPart(tx, entry.idx);
  if (!entry || !unit) return undefined;
  const sign = tx.amountCents < 0 ? -1 : 1;
  return { ref: unitRef(tx.id, unit.key), cents: -(sign * partNetCents(entry.part)), currency };
}

const keysOfTx = (tx: SpaceTx): string[] => {
  const entries = partEntries(tx);
  return entries.length > 1 ? entries.map((e) => partPickKey(tx.id, e.idx)) : [tx.id];
};

function factsOfKeys(txs: readonly SpaceTx[], keys: ReadonlySet<string>, currency: string): Map<string, PickFacts> {
  const out = new Map<string, PickFacts>();
  for (const tx of txs) {
    for (const key of keysOfTx(tx)) {
      const facts = keys.has(key) ? factsOf(tx, key, currency) : undefined;
      if (facts) out.set(key, facts);
    }
  }
  return out;
}

/** what the picks of every space come to: a payment picked under two chips counts once, and an amount in another
 *  currency than the space looked from is left out of the total */
function pickedSum(picks: Picks, from: string, held: ReadonlyMap<string, string>, currency: string): { n: number; cents: number } {
  const seen = new Set<string>();
  let cents = 0;
  for (const [spaceId, ofSpace] of picks) {
    for (const [key, facts] of ofSpace) {
      if ((spaceId === from && held.has(key)) || seen.has(facts.ref)) continue;
      seen.add(facts.ref);
      if (facts.currency === currency) cents += facts.cents;
    }
  }
  return { n: seen.size, cents };
}

/** the unit keys of one payment its picks name; a unit already in the event (another space's attach reached it) is
 *  left as it is */
function unitKeysOf(tx: SpaceTx, wanted: (key: string) => boolean, eventId: string): string[] {
  const entries = partEntries(tx);
  // #143: multi-part rows attach part by part; the container stays bare
  if (entries.length > 1) {
    return entries.filter((e) => wanted(partPickKey(tx.id, e.idx)) && (e.part.eventId ?? tx.eventId) !== eventId).flatMap((e) => unitOfPart(tx, e.idx)?.key ?? []);
  }
  const unit = wanted(tx.id) && tx.eventId !== eventId ? wholeUnit(tx) : undefined;
  return unit ? [unit.key] : [];
}

/** the units a space's picks put into the event, read from the space's payments as they stand now */
function unitPicksOf(txs: readonly SpaceTx[], keys: ReadonlySet<string>, held: ReadonlyMap<string, string>, eventId: string): UnitPick[] {
  const wanted = (key: string) => keys.has(key) && !held.has(key);
  return txs.flatMap((tx) => {
    const unitKeys = unitKeysOf(tx, wanted, eventId);
    return unitKeys.length > 0 ? [{ tx, keys: unitKeys }] : [];
  });
}

/** each space's picks go in as that space's own word, exactly as an attach made in that space, with its history line */
async function attachPicks(repo: Repo, event: EventRow, picks: Picks, order: readonly string[]): Promise<void> {
  const { store } = repo;
  const claims = await sharedClaimsOf(store, event.id);
  for (const spaceId of order) {
    const keys = new Set(picks.get(spaceId)?.keys() ?? []);
    if (keys.size === 0) continue;
    const txs = await visibleTransactions(store, spaceId);
    const n = await setUnitsEvent(repo, unitPicksOf(txs, keys, heldPicks(txs, claims, spaceId), event.id), event.id);
    if (n > 0) await logActivity(store, repo, spaceId, 'txLink', `${event.name} +${n}`);
  }
}

/** the spaces whose payments the picker offers: the one it is opened from, then the event's other spaces this person
 *  holds and may write. Someone who only reads the space they look from adds nothing here, from any space */
export function pickerSpaces(linked: readonly EventSpaceName[], held: ReadonlySet<string>, canWrite: (spaceId: string) => boolean, here: string): EventSpaceName[] {
  const writable = linked.filter((space) => held.has(space.spaceId) && canWrite(space.spaceId));
  return writable.some((space) => space.spaceId === here) ? writable : [];
}

interface LookedSpace {
  txs: SpaceTx[];
  events: EventRow[];
  currency: string;
}

/** the payments, events and currency of the space the list shows: undefined until that very space's are read */
function useLookedSpace(from: string): LookedSpace | undefined {
  const { store, spaceId } = useData();
  const txs = useSpaceTransactions();
  const events = useEvents();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const other = useQuery(
    store,
    async () => {
      if (from === spaceId) return null;
      const [rows, ofSpace, row] = await Promise.all([visibleTransactions(store, from), eventsOfSpace(store, from), store.get('space', from)]);
      return { from, txs: rows, events: ofSpace, currency: row?.currency ?? 'EUR' };
    },
    [from, spaceId],
  );
  if (from !== spaceId) return other?.from === from ? other : undefined;
  return txs && events ? { txs, events, currency: space?.currency ?? 'EUR' } : undefined;
}

/** the event's spaces whose payments may be added, as the app's pressed-button picks: a filter of the list, not a step */
function SpaceChips({ spaces, current, onPick }: Readonly<{ spaces: readonly EventSpaceName[]; current: string; onPick: (spaceId: string) => void }>) {
  return (
    <ScrollRow testId="eventpick-spaces" className="mb-2" pressedFirst>
      {spaces.map((space) => (
        <Chip key={space.spaceId} selected={space.spaceId === current} onClick={() => onPick(space.spaceId)} testId={`eventpick-space-${space.spaceId}`}>
          <SpaceNameText name={nameState(space.name)} />
        </Chip>
      ))}
    </ScrollRow>
  );
}

interface PickListProps {
  rows: readonly SpaceTx[];
  eventId: string;
  mode: 'range' | 'all';
  picked: ReadonlySet<string>;
  held: ReadonlyMap<string, string>;
  /** the events of the space the rows are listed from */
  events: readonly EventRow[];
  money: (cents: number) => string;
  spaceNameOf: (spaceId: string) => SpaceName;
  filtered: boolean;
  onToggle: (tx: SpaceTx, key: string) => void;
  onPeek: (peek: { tx: SpaceTx; key: string; part?: TxSplit }) => void;
}

function PickList({ rows, eventId, mode, picked, held, events, money, spaceNameOf, filtered, onToggle, onPeek }: Readonly<PickListProps>) {
  const { t } = useLang();
  return (
    <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1" data-testid="eventpick-list">
      {rows.flatMap((tx) =>
        // #143: a split offers its parts, never the container; #570: a tap on a row peeks at it, the box picks
        offeredKeys(tx, eventId, mode).map(({ key, part, ordinal }) => {
          const checked = picked.has(key);
          const sign = tx.amountCents < 0 ? -1 : 1;
          const elsewhere = otherEventOf(tx, part, eventId, events);
          const heldBy = held.get(key);
          return (
            <div key={key} className="flex items-center gap-2">
              <button
                data-testid={part ? `eventpick-${tx.id}-part-${key.slice(tx.id.length + 1)}` : `eventpick-${tx.id}`}
                aria-label={tx.merchant}
                aria-pressed={checked}
                disabled={!!heldBy}
                onClick={() => onToggle(tx, key)}
                className={`m-tap ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-none bg-transparent p-0 ${heldBy ? 'opacity-40' : ''}`}
              >
                <ChoiceMark of="several" on={checked} />
              </button>
              <div className="min-w-0 flex-1">
                {part ? (
                  <TxPartRow tx={tx} part={part} index={ordinal ?? 0} amountText={money(sign * partNetCents(part))} onClick={() => onPeek({ tx, key, part })} showDate />
                ) : (
                  <TxRow tx={tx} showDate hideCategory={false} onClick={() => onPeek({ tx, key })} />
                )}
                {elsewhere && (
                  <span className="-mt-1.5 block truncate pb-1.5 pl-[3.25rem] text-[11px] text-ink-3" data-testid={`eventpick-elsewhere-${key}`}>
                    {t('events.inOther', { name: elsewhere.name })}
                  </span>
                )}
                {heldBy && (
                  <span className="-mt-1.5 block pb-1.5 pl-[3.25rem] text-[11px] leading-snug text-ink-3" data-testid={`eventpick-held-${key}`}>
                    <SpaceSentence k="events.other.heldPick" name={spaceNameOf(heldBy)} />
                  </span>
                )}
              </div>
            </div>
          );
        }),
      )}
      {rows.length === 0 && (
        <p className="px-1 py-3 text-[12px] text-ink-3" data-testid="eventpick-empty">
          {t(filtered ? 'tx.emptyFiltered' : 'events.pickEmpty')}
        </p>
      )}
    </div>
  );
}

interface PickerSpaces {
  /** none, or the space looked from and the event's other spaces this person may write */
  chips: EventSpaceName[];
  /** the space whose payments are listed */
  from: string;
  choose: (spaceId: string) => void;
  nameOf: (spaceId: string) => SpaceName;
}

function usePickerSpaces(eventId: string): PickerSpaces {
  const { store, repo, spaceId } = useData();
  const eventSpaces = useEventSpaces(eventId);
  // the roles as the server last named them: a role named anew takes a chip away, or gives one, at once
  const roles = useSpaceRoles();
  const held = useQuery(store, async () => new Set((await store.allRows('space')).filter((row) => row.deleted === 0).map((row) => row.id)), []);
  const [chosen, setChosen] = useState(spaceId);
  const chips = pickerSpaces(eventSpaces ?? [], held ?? new Set(), (id) => roles[id] !== 'reader' && repo.canWrite(id), spaceId);
  const nameOf = (id: string): SpaceName => spaceNameIn(store, eventSpaces, id);
  return { chips, from: chips.some((chip) => chip.spaceId === chosen) ? chosen : spaceId, choose: setChosen, nameOf };
}

interface PickState {
  picked: Picks;
  /** the picks of the space listed that may go in */
  here: ReadonlySet<string>;
  total: { n: number; cents: number };
  setHere: (next: ReadonlyMap<string, PickFacts>) => void;
  toggle: (tx: SpaceTx, key: string) => void;
}

/** the picks of every space, each space's seeded at render time the moment its suggestions exist so rows and checks land
 *  in one commit and no tap slips in between; later emissions never re-seed (LoanMatchSheet lesson). The add list
 *  starts empty */
function usePicks(from: string, suggestions: readonly SpaceTx[] | undefined, held: ReadonlyMap<string, string>, mode: 'range' | 'all', currencies: { listed: string; here: string }): PickState {
  const [picked, setPicked] = useState<Picks>(() => new Map());
  if (suggestions && !picked.has(from)) {
    const seed = mode === 'range' ? factsOfKeys(suggestions, new Set(suggestionKeysOf([...suggestions])), currencies.listed) : new Map<string, PickFacts>();
    setPicked(new Map(picked).set(from, seed));
  }
  const ofFrom = picked.get(from) ?? new Map<string, PickFacts>();
  const setHere = (next: ReadonlyMap<string, PickFacts>) => setPicked(new Map(picked).set(from, next));
  return {
    picked,
    here: new Set([...ofFrom.keys()].filter((key) => !held.has(key))),
    total: pickedSum(picked, from, held, currencies.here),
    setHere,
    toggle: (tx, key) => {
      const next = new Map(ofFrom);
      const facts = factsOf(tx, key, currencies.listed);
      if (next.has(key)) next.delete(key);
      else if (facts) next.set(key, facts);
      setHere(next);
    },
  };
}

function PeekToggle({ picked, held, onToggle }: Readonly<{ picked: boolean; held: boolean; onToggle: () => void }>) {
  const { t } = useLang();
  return (
    <Button className="w-full" variant={picked ? 'outline' : undefined} data-testid="eventpick-peek-toggle" disabled={held} onClick={onToggle}>
      {t(picked ? 'events.peekDeselect' : 'events.peekSelect')}
    </Button>
  );
}

export function EventAddScreen() {
  return <EventAttachScreen mode="all" />;
}

// #447: money received in the range is offered too; only a movement between the person's own accounts stays out
// #144: a full screen; the range review starts all selected (excluding is the review)
export function EventAttachScreen({ mode = 'range' }: Readonly<{ mode?: 'range' | 'all' }>) {
  const { t } = useLang();
  const navigate = useNavigate();
  const { store, repo, spaceId } = useData();
  const { eventId } = useParams({ strict: false }) as { eventId: string };
  const events = useEvents();
  const sharedClaims = useSharedClaims();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const { chips, from, choose, nameOf } = usePickerSpaces(eventId);
  const looked = useLookedSpace(from);
  const [attaching, setAttaching] = useState(false);
  const attachSave = useFormSave('event-attach', eventId);
  const [query, setQuery] = useState('');
  const [shownRows, setShownRows] = useState(PAGE_ROWS);
  const showMore = useCallback(() => setShownRows((n) => n + PAGE_ROWS), []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [peek, setPeek] = useState<{ tx: SpaceTx; key: string; part?: TxSplit } | null>(null);
  const canEdit = useCanEdit(); // #505

  const event = events?.find((e) => e.id === eventId);
  useEffect(() => {
    if (events && !event) void navigate({ to: '/events', replace: true });
  }, [events, event, navigate]);
  const currency = space?.currency ?? 'EUR';
  const listedCurrency = looked?.currency ?? currency;
  const { fmt } = useDisplayMoney();

  const suggestions = useMemo(() => {
    if (!event || !looked) return undefined;
    return mode === 'range' ? suggestableTxs(looked.txs, event.id, event.from, event.to) : addableTxs(looked.txs, event.id);
  }, [event, looked, mode]);
  // the search only narrows what is LISTED: picks a later search or another space's chip hides still attach
  const listed = useMemo(
    () => (suggestions && mode === 'all' && query ? filterTxs(suggestions, { query }) : suggestions),
    [suggestions, mode, query],
  );
  // a part another space's different split leaves no room for is listed, says so, and is never picked
  const held = useMemo(() => heldPicks(suggestions, sharedClaims?.get(eventId), from), [suggestions, sharedClaims, eventId, from]);
  const picks = usePicks(from, suggestions, held, mode, { listed: listedCurrency, here: currency });

  if (!event) return <div className="h-full" data-testid="screen-event-attach" />;

  const allKeys = suggestionKeysOf(suggestions).filter((key) => !held.has(key));
  const all = listed ?? [];
  const shown = mode === 'all' ? all.slice(0, shownRows) : all;
  const pickSpace = (id: string) => {
    choose(id);
    setShownRows(PAGE_ROWS);
    scrollRef.current?.scrollTo?.({ top: 0 });
  };

  const attachPicked = async () => {
    setAttaching(true);
    const order = chips.length > 0 ? chips.map((chip) => chip.spaceId) : [spaceId];
    await attachSave.save(
      () => repo.atomic((set) => attachPicks(set, event, picks.picked, order)),
      // replace, not push: back from the detail then leaves the event instead of re-opening the picker
      () => navigate({ to: '/events/$eventId', params: { eventId: event.id }, replace: true }),
    );
    setAttaching(false);
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-event-attach">
      <AppBar
        title={t(mode === 'all' ? 'events.addTitle' : 'events.pickTitle')}
        leading={
          <IconButton label={t('action.back')} testId="eventpick-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
      />
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {chips.length > 1 && <SpaceChips spaces={chips} current={from} onPick={pickSpace} />}
        {from !== spaceId && (
          <p className="mb-2 px-1 text-[12px] leading-snug text-ink-3" data-testid="eventpick-from-line">
            <SpaceSentence k="events.pickFrom" name={nameOf(from)} />
          </p>
        )}
        {mode === 'all' ? (
          <div className="mb-2">
            <SearchField
              testId="eventpick-search"
              value={query}
              onChange={(value) => {
                setQuery(value);
                setShownRows(PAGE_ROWS);
              }}
              placeholder={t('tx.searchPlaceholder')}
            />
          </div>
        ) : (
          <SelectAllRow
            total={allKeys.length}
            selected={picks.here.size}
            onChange={(next) => picks.setHere(next ? factsOfKeys(suggestions ?? [], new Set(allKeys), listedCurrency) : new Map())}
            testId="eventpick-all"
            className="mb-2"
          />
        )}
        {/* the rows name their categories, events and accounts as the space they are listed from does */}
        <SpaceLens spaceId={from}>
          <PickList
            rows={shown}
            eventId={event.id}
            mode={mode}
            picked={picks.here}
            held={held}
            events={looked?.events ?? []}
            money={(cents) => fmt(cents, listedCurrency)}
            spaceNameOf={nameOf}
            filtered={!!query}
            onToggle={picks.toggle}
            onPeek={setPeek}
          />
        </SpaceLens>
        {all.length > shown.length && <MoreRows rootRef={scrollRef} remaining={all.length - shown.length} onMore={showMore} testId="eventpick-more" />}
      </div>
      <div className="shrink-0 border-t border-line-2 bg-bg px-5 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
        <ReadOnlyNote className="mb-2" testId="eventpick-readonly-note" />
        <WriteFailedNote show={attachSave.failed} testId="eventpick-failed" className="mb-2" />
        <Button className="w-full" data-testid="eventpick-attach" disabled={attaching || picks.total.n === 0 || !canEdit} onClick={() => void attachPicked()}>
          {t('events.attachPicked', { n: picks.total.n, amount: eventNetText(picks.total.cents, currency, fmt) })}
        </Button>
      </div>
      <SpaceLens spaceId={from}>
        <TxPeekSheet
          tx={peek?.tx ?? null}
          part={peek?.part}
          onClose={() => setPeek(null)}
          action={
            peek && (
              <PeekToggle
                picked={picks.here.has(peek.key)}
                held={held.has(peek.key)}
                onToggle={() => {
                  picks.toggle(peek.tx, peek.key);
                  setPeek(null);
                }}
              />
            )
          }
        />
      </SpaceLens>
    </div>
  );
}

function otherEventOf(tx: SpaceTx, part: TxSplit | undefined, eventId: string, events: readonly EventRow[]): EventRow | undefined {
  const current = part ? (part.eventId ?? tx.eventId) : tx.eventId;
  return current && current !== eventId ? events.find((e) => e.id === current) : undefined;
}
