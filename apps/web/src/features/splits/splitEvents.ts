import type { SplitEntry } from '@/application/splitsApi';
import { allEvents, eventLinks } from '@/application/eventStore';
import type { StorageBackend } from '@/db/backend';
import { visibleTransactions } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { EventRow, EventSplitRow } from '@/db/types';
import { writeTicks } from '@/application/ticks';
import { eventScopeId, eventSplitId } from '@/domain/eventIds';
import { IGNORED_SET } from '@/domain/events';
import { tickFields, tickedIn } from '@/domain/tickSet';

// a bond is a row of the event's scope, shared by whoever reaches the event: an event carries any number of splits, a split
// one of the events a PERSON sees (another person's may differ). Nothing moves by itself: a suggestion is added or ignored

const ownBond = (bond: EventSplitRow): boolean => bond.deleted === 0 && bond.spaceId === eventScopeId(bond.eventId);

const byName = (a: { name?: string; id: string }, b: { name?: string; id: string }): number =>
  (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id);

/** the Splitser events an event carries */
export async function eventSplits(store: StorageBackend, eventId: string): Promise<EventSplitRow[]> {
  return (await store.bySpace('eventSplit', eventScopeId(eventId))).filter((bond) => ownBond(bond) && bond.eventId === eventId).sort(byName);
}

/** the events this person can see that carry a split: one, or more where links from before the one-event rule remain */
export async function boundEvents(store: StorageBackend, splitId: string): Promise<EventRow[]> {
  const bound = new Set((await store.allRows('eventSplit')).filter((bond) => ownBond(bond) && bond.splitId === splitId).map((bond) => bond.eventId));
  return (await allEvents(store))
    .map(({ event }) => event)
    .filter((event) => bound.has(event.id))
    .sort(byName);
}

export interface SplitNamed {
  id: string;
  name: string;
}

export type SplitPick =
  | { outcome: 'linked'; movedFrom: string[] }
  | { outcome: 'unlinked' }
  | { outcome: 'refused'; reason: 'readOnly' | 'held'; event: string }
  | { outcome: 'none' };

const canWriteEvent = (repo: Repo, eventId: string): boolean => repo.canWrite(eventScopeId(eventId));

/** a tap on an event in a split's list: its link comes or goes; a link elsewhere in view moves here, unless the event
 *  it is on is one this person only reads */
export async function pickSplitEvent(store: StorageBackend, repo: Repo, split: SplitNamed, eventId: string): Promise<SplitPick> {
  const target = (await allEvents(store)).find(({ event }) => event.id === eventId)?.event;
  if (!target) return { outcome: 'none' };
  if (!canWriteEvent(repo, eventId)) return { outcome: 'refused', reason: 'readOnly', event: target.name };
  const bound = await boundEvents(store, split.id);
  if (bound.some((event) => event.id === eventId)) {
    await repo.remove('eventSplit', eventScopeId(eventId), eventSplitId(eventId, split.id));
    return { outcome: 'unlinked' };
  }
  const held = bound.find((event) => !canWriteEvent(repo, event.id));
  if (held) return { outcome: 'refused', reason: 'held', event: held.name };

  // the payments ignored for the split go along: an earlier link of this very event, and the link that moves
  const rows = await store.getMany('eventSplit', [target, ...bound].map((event) => eventSplitId(event.id, split.id)));
  const ignored = tickFields(IGNORED_SET, rows.flatMap((row) => tickedIn(row, IGNORED_SET)));
  await repo.atomic(async (set) => {
    const now = { eventId, splitId: split.id, name: split.name, ...ignored };
    await writeTicks(set, 'eventSplit', eventScopeId(eventId), eventSplitId(eventId, split.id), { now, held: new Map() });
    for (const event of bound) await set.remove('eventSplit', eventScopeId(event.id), eventSplitId(event.id, split.id));
  });
  return { outcome: 'linked', movedFrom: bound.map((event) => event.name) };
}

/** the event's people who are not in the split read only its name from the link: a member's device keeps it current */
export async function nameBonds(store: StorageBackend, repo: Repo, splits: readonly SplitNamed[]): Promise<void> {
  const names = new Map(splits.map((split) => [split.id, split.name]));
  if (names.size === 0) return;
  const seen = new Set((await allEvents(store)).map(({ event }) => event.id));
  const stale = (await store.allRows('eventSplit')).filter(
    (bond) => ownBond(bond) && seen.has(bond.eventId) && names.has(bond.splitId) && bond.name !== names.get(bond.splitId),
  );
  // a follow-up, not the person's edit: an event they only read keeps its link as it is
  const upkeep = repo.upkeep();
  for (const bond of stale) await upkeep.upsert('eventSplit', bond.spaceId, bond.id, { name: names.get(bond.splitId) });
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
  return new Set(bond?.deleted === 0 ? tickedIn(bond, IGNORED_SET) : []);
}

/** the payments of the event's spaces by id: a bank payment two of them show is one payment, as each space has it */
async function paymentsOf(store: StorageBackend, eventId: string): Promise<Map<string, SpaceTx[]>> {
  const copies = new Map<string, SpaceTx[]>();
  for (const { linkedSpaceId } of await eventLinks(store, eventId)) {
    for (const tx of await visibleTransactions(store, linkedSpaceId)) copies.set(tx.id, [...(copies.get(tx.id) ?? []), tx]);
  }
  return copies;
}

type Offer = { to: keyof EventSuggestions; tx: SpaceTx };

function offerOf(copies: readonly SpaceTx[], eventId: string, splitId: string, inSplit: boolean, writable: (spaceId: string) => boolean): Offer | undefined {
  if (inSplit) {
    // in an event anywhere is filed already; adding writes the copy of a space this person may change
    if (copies.some((copy) => copy.eventId)) return undefined;
    const tx = copies.find((copy) => writable(copy.spaceId));
    return tx && { to: 'toEvent', tx };
  }
  const tx = copies.find((copy) => copy.eventId === eventId && copy.amountCents < 0);
  if (!tx || copies.some((copy) => copy.splitRef?.splitId === splitId)) return undefined;
  return { to: 'toSplit', tx };
}

export async function eventSuggestions(
  store: StorageBackend,
  splitId: string,
  events: readonly EventRow[],
  entries: readonly SplitEntry[],
  writable: (spaceId: string) => boolean = () => true,
): Promise<EventSuggestions> {
  const mine = new Set(entries.map((entry) => entry.sourceTxId).filter((id): id is string => !!id));
  const out: EventSuggestions = { toEvent: [], toSplit: [] };
  // a payment is asked about once, whichever space or bound event shows it first
  const asked = new Set<string>();
  for (const event of events) {
    const skipped = await skippedFor(store, event.id, splitId);
    for (const [txId, copies] of await paymentsOf(store, event.id)) {
      if (asked.has(txId) || skipped.has(txId)) continue;
      const offer = offerOf(copies, event.id, splitId, mine.has(txId), writable);
      if (!offer) continue;
      asked.add(txId);
      out[offer.to].push({ event, tx: offer.tx });
    }
  }
  return out;
}

export async function skipSuggestion(store: StorageBackend, repo: Repo, eventId: string, splitId: string, txId: string): Promise<void> {
  const id = eventSplitId(eventId, splitId);
  const bond = await store.get('eventSplit', id);
  if (bond?.deleted !== 0) return;
  await repo.upsert('eventSplit', eventScopeId(eventId), id, tickFields(IGNORED_SET, [txId]));
}
