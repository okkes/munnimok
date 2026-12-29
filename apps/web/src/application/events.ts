import { useMemo } from 'react';
import { useData } from '@/app/data';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import { useQuery } from '@/db/useQuery';
import { heldElsewhere, unitsOf } from '@/domain/eventClaims';
import { eventScopeId } from '@/domain/eventIds';
import { reportError } from '@/lib/report';
import { logActivity, logRowActivity } from './activity';
import { followEvents } from './eventFollow';
import { dropUnlinkedScopes, eventLinks, eventsOfSpace, removeEventFromSpace, saveEvent, shareEvent, unlinkEventsOfSpace } from './eventStore';
import type { EventFields } from './eventStore';
import { readSpaceNames, spaceNameIn } from './spaceNames';
import type { EventSpaceName, SpaceName } from './spaceNames';
import type { EventRow, EventTxRow, TransactionRow } from '@/db/types';

export type { EventSpaceName } from './spaceNames';

export function useEvents(): EventRow[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const rows = await eventsOfSpace(store, spaceId);
      rows.sort((a, b) => (a.archived ?? 0) - (b.archived ?? 0) || (b.from ?? '').localeCompare(a.from ?? '') || a.name.localeCompare(b.name));
      return rows;
    },
    [spaceId],
    undefined,
    `events:${spaceId}`, // #361: remount cache
  );
}

const byName = (a: EventSpaceName, b: EventSpaceName): number => (a.name ?? '').localeCompare(b.name ?? '');

/** the spaces an event is in, the one it is looked at from first */
export function useEventSpaces(eventId: string): EventSpaceName[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const names = await readSpaceNames(store, await eventLinks(store, eventId));
      return [...names.filter((n) => n.spaceId === spaceId), ...names.filter((n) => n.spaceId !== spaceId).sort(byName)];
    },
    [eventId, spaceId],
  );
}

/** the name of one of an event's spaces, by space id: loading until the event's spaces are read, unless an earlier read
 *  this session named it */
export function useEventSpaceName(eventId: string): (spaceId: string) => SpaceName {
  const { store } = useData();
  const read = useEventSpaces(eventId);
  return (spaceId) => spaceNameIn(store, read, spaceId);
}

/** per event of this space, the other spaces it is in */
export function useEventsElsewhere(): ReadonlyMap<string, EventSpaceName[]> | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const out = new Map<string, EventSpaceName[]>();
      for (const event of await eventsOfSpace(store, spaceId)) {
        const others = (await eventLinks(store, event.id)).filter((link) => link.linkedSpaceId !== spaceId);
        if (others.length > 0) out.set(event.id, (await readSpaceNames(store, others)).sort(byName));
      }
      return out;
    },
    [spaceId],
  );
}

/** an event's claims of its spaces as they stand: only while it is in two or more spaces, else none are read */
export async function sharedClaimsOf(store: StorageBackend, eventId: string): Promise<EventTxRow[] | undefined> {
  const links = await eventLinks(store, eventId);
  if (links.length < 2) return undefined;
  const linked = new Set(links.map((link) => link.linkedSpaceId));
  return (await store.bySpace('eventTx', eventScopeId(eventId))).filter((claim) => claim.deleted === 0 && claim.eventId === eventId && linked.has(claim.claimSpaceId));
}

/** per event of this space that is in two or more spaces, the live claims of its spaces */
export function useSharedClaims(): ReadonlyMap<string, EventTxRow[]> | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const out = new Map<string, EventTxRow[]>();
      for (const event of await eventsOfSpace(store, spaceId)) {
        const claims = await sharedClaimsOf(store, event.id);
        if (claims) out.set(event.id, claims);
      }
      return out;
    },
    [spaceId],
  );
}

/** per shared event of this space that another space holds the payment in, split differently so that no unit of it
 *  fits here: that space's name (undefined when it has none to show) */
export function useEventsHolding(tx: TransactionRow | undefined): ReadonlyMap<string, string | undefined> {
  const { spaceId } = useData();
  const shared = useSharedClaims();
  const elsewhere = useEventsElsewhere();
  return useMemo(() => {
    const out = new Map<string, string | undefined>();
    // the names are read apart from the claims: no holder is listed before both are in, or a space with a name would
    // be called "another space" first
    if (tx?.deleted !== 0 || !shared || !elsewhere) return out;
    for (const [eventId, claims] of shared) {
      const units = unitsOf(tx).filter((unit) => unit.eventId !== eventId);
      const holder = units.map((unit) => heldElsewhere(claims, spaceId, tx.id, unit, Math.abs(tx.amountCents))).find((claim) => !!claim);
      if (holder) out.set(eventId, elsewhere?.get(eventId)?.find((space) => space.spaceId === holder.claimSpaceId)?.name);
    }
    return out;
  }, [tx, shared, elsewhere, spaceId]);
}

export interface EventOps {
  save: (id: string | null, fields: EventFields) => Promise<string>;
  /** out of this space; out of its last space the event is deleted */
  remove: (id: string) => Promise<void>;
  /** into one more space */
  share: (id: string, targetSpaceId: string) => Promise<void>;
}

const spaceName = async (store: StorageBackend, spaceId: string): Promise<string | undefined> => (await store.get('space', spaceId))?.name;

export function useEventOps(): EventOps {
  const { store, repo, spaceId } = useData();
  return {
    save: async (id, fields) => {
      const rowId = await saveEvent(repo, spaceId, id, fields);
      // the event's history is its scope's: every space it is in shows it
      void logRowActivity(store, repo, eventScopeId(rowId), 'eventInfo', rowId, id ? 'eventEdit' : 'eventAdd', fields.name);
      return rowId;
    },
    remove: async (id) => {
      const shared = (await eventLinks(store, id)).some((link) => link.linkedSpaceId !== spaceId);
      const name = (await store.get('eventInfo', id))?.name;
      const figures = { detail2: await spaceName(store, spaceId) };
      await removeEventFromSpace(repo, id, spaceId, async (set) => {
        if (shared) {
          // the space keeps its own line of it too
          await logActivity(set.store, set, eventScopeId(id), 'eventUnshare', name, figures);
          await logActivity(set.store, set, spaceId, 'eventUnshare', name, figures);
        } else {
          // the space keeps this line: the scope goes with the event's last space
          await logActivity(set.store, set, spaceId, 'eventRemove', name);
        }
      });
    },
    share: async (id, targetSpaceId) => {
      await shareEvent(repo, id, targetSpaceId);
      const name = (await store.get('eventInfo', id))?.name;
      await logActivity(store, repo, eventScopeId(id), 'eventShare', name, { detail2: await spaceName(store, targetSpaceId) });
      // now shared: each space this device writes says what it holds there, and takes the payments it shows too
      await followEvents(store, repo.upkeep(), [id]).catch((err: unknown) => reportError('eventFollow', err));
    },
  };
}

/** a space that is deleted lets go of its events with it: one that is in another space stays there, and that space's
 *  members read in its history which space it left */
export async function removeSpaceWithEvents(repo: Repo, spaceId: string): Promise<void> {
  await repo.atomic(async (set) => {
    const { store } = set;
    const name = await spaceName(store, spaceId);
    for (const event of await eventsOfSpace(store, spaceId)) {
      if ((await eventLinks(store, event.id)).some((link) => link.linkedSpaceId !== spaceId)) {
        await logActivity(store, set, eventScopeId(event.id), 'eventUnshare', event.name, { detail2: name });
      }
    }
    await unlinkEventsOfSpace(set, spaceId);
    await set.remove('space', spaceId, spaceId);
  });
  // the space is gone already: what is not cleared away here goes at the next start
  await dropUnlinkedScopes(repo.store).catch((err: unknown) => reportError('eventScopes', err));
}
