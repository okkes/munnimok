import type { SplitEntry } from '@/application/splitsApi';
import { allEvents, eventLinks } from '@/application/eventStore';
import type { StorageBackend } from '@/db/backend';
import { visibleTransactions } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { EventRow, EventSplitRow } from '@/db/types';
import { eventScopeId, eventSplitId } from '@/domain/eventIds';

// a split binds to regular events through a row in the event's own scope, so whoever reaches the event shares the bond,
// and several events in several spaces can name one split. Nothing moves by itself: a suggestion is added or ignored

const ownBond = (bond: EventSplitRow): boolean => bond.deleted === 0 && bond.spaceId === eventScopeId(bond.eventId);

/** the Splitser events an event is linked to */
export async function eventSplits(store: StorageBackend, eventId: string): Promise<EventSplitRow[]> {
  return (await store.bySpace('eventSplit', eventScopeId(eventId))).filter((bond) => ownBond(bond) && bond.eventId === eventId);
}

/** the ids of the events linked to a split */
export async function boundEventIds(store: StorageBackend, splitId: string): Promise<Set<string>> {
  return new Set((await store.allRows('eventSplit')).filter((bond) => ownBond(bond) && bond.splitId === splitId).map((bond) => bond.eventId));
}

export async function boundEvents(store: StorageBackend, splitId: string): Promise<EventRow[]> {
  const bound = await boundEventIds(store, splitId);
  return (await allEvents(store))
    .map(({ event }) => event)
    .filter((event) => bound.has(event.id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** one Splitser event per regular event: another one takes the first one's place, with the payments ignored for it */
export async function bindSplit(store: StorageBackend, repo: Repo, eventId: string, splitId: string | null): Promise<void> {
  const scope = eventScopeId(eventId);
  const bonds = await eventSplits(store, eventId);
  for (const bond of bonds) if (bond.splitId !== splitId) await repo.remove('eventSplit', scope, bond.id);
  if (!splitId || bonds.some((bond) => bond.splitId === splitId)) return;
  const id = eventSplitId(eventId, splitId);
  const skips = new Set([...((await store.get('eventSplit', id))?.skips ?? []), ...bonds.flatMap((bond) => bond.skips ?? [])]);
  await repo.upsert('eventSplit', scope, id, { eventId, splitId, ...(skips.size > 0 ? { skips: [...skips] } : {}) });
}

export interface EventSuggestion {
  event: EventRow;
  tx: SpaceTx;
}

export interface EventSuggestions {
  toEvent: EventSuggestion[];
  toSplit: EventSuggestion[];
}

async function skippedFor(store: StorageBackend, eventId: string, splitId: string): Promise<Set<string>> {
  const bond = await store.get('eventSplit', eventSplitId(eventId, splitId));
  return new Set(bond?.deleted === 0 ? (bond.skips ?? []) : []);
}

export async function eventSuggestions(store: StorageBackend, splitId: string, events: readonly EventRow[], entries: readonly SplitEntry[]): Promise<EventSuggestions> {
  const mine = new Set(entries.map((entry) => entry.sourceTxId).filter((id): id is string => !!id));
  const out: EventSuggestions = { toEvent: [], toSplit: [] };
  const spacesSeen = new Set<string>();
  for (const event of events) {
    const skipped = await skippedFor(store, event.id, splitId);
    for (const { linkedSpaceId: spaceId } of await eventLinks(store, event.id)) {
      const asked = (await visibleTransactions(store, spaceId)).filter((tx) => !skipped.has(tx.id));
      // one event per space is asked about a payment that sits in none: two bound events must not both claim it
      if (!spacesSeen.has(spaceId)) {
        spacesSeen.add(spaceId);
        out.toEvent.push(...asked.filter((tx) => mine.has(tx.id) && !tx.eventId).map((tx) => ({ event, tx })));
      }
      const missing = asked.filter((tx) => tx.eventId === event.id && tx.amountCents < 0 && !mine.has(tx.id) && tx.splitRef?.splitId !== splitId);
      out.toSplit.push(...missing.map((tx) => ({ event, tx })));
    }
  }
  return out;
}

export async function skipSuggestion(store: StorageBackend, repo: Repo, eventId: string, splitId: string, txId: string): Promise<void> {
  const id = eventSplitId(eventId, splitId);
  const bond = await store.get('eventSplit', id);
  if (bond?.deleted !== 0) return;
  await repo.upsert('eventSplit', eventScopeId(eventId), id, { skips: [...new Set([...(bond.skips ?? []), txId])] });
}
