import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { EventRow, EventSpaceRow } from '@/db/types';
import { eventScopeId, eventSpaceId } from '@/domain/eventIds';
import { purgeSpaceData } from '@/sync/purge';
import { heldScopeIds } from '@/sync/scopes';

// every reader of events goes through here: "the events of a space" means the links of that space, everywhere

export type EventFields = Partial<Omit<EventRow, 'id' | 'spaceId' | 'fieldVersions' | 'deleted'>>;

// a row of one scope that names another event is no link of this event: the server refuses one, a device never trusts one
const inOwnScope = (row: { spaceId: string; eventId: string }): boolean => row.spaceId === eventScopeId(row.eventId);

async function liveLinks(store: StorageBackend): Promise<EventSpaceRow[]> {
  return (await store.allRows('eventSpace')).filter((link) => link.deleted === 0 && inOwnScope(link));
}

async function liveInfos(store: StorageBackend, ids: readonly string[]): Promise<EventRow[]> {
  if (ids.length === 0) return [];
  const rows = await store.getMany('eventInfo', [...new Set(ids)]);
  return rows.filter((event) => event.deleted === 0 && event.spaceId === eventScopeId(event.id));
}

/** the live events a space reaches */
export async function eventsOfSpace(store: StorageBackend, spaceId: string): Promise<EventRow[]> {
  const ids = (await liveLinks(store)).filter((link) => link.linkedSpaceId === spaceId).map((link) => link.eventId);
  return liveInfos(store, ids);
}

export interface HeldEvent {
  event: EventRow;
  /** the spaces this device holds that the event is in */
  spaceIds: string[];
}

/** every live event a space this device holds reaches, with those spaces */
export async function allEvents(store: StorageBackend): Promise<HeldEvent[]> {
  const held = new Set((await store.allRows('space')).filter((space) => space.deleted === 0).map((space) => space.id));
  const spacesOf = new Map<string, string[]>();
  for (const link of await liveLinks(store)) {
    if (held.has(link.linkedSpaceId)) spacesOf.set(link.eventId, [...(spacesOf.get(link.eventId) ?? []), link.linkedSpaceId]);
  }
  return (await liveInfos(store, [...spacesOf.keys()])).map((event) => ({ event, spaceIds: spacesOf.get(event.id) ?? [] }));
}

/** the spaces an event is in */
export async function eventLinks(store: StorageBackend, eventId: string): Promise<EventSpaceRow[]> {
  return (await store.bySpace('eventSpace', eventScopeId(eventId))).filter((link) => link.deleted === 0 && link.eventId === eventId);
}

/** the space an event is looked at from: this one when the event is in it, else the first of its spaces this device holds */
export async function eventViewSpace(store: StorageBackend, eventId: string, preferred: string): Promise<string | undefined> {
  const linked = (await eventLinks(store, eventId)).map((link) => link.linkedSpaceId);
  if (linked.includes(preferred)) return preferred;
  for (const spaceId of linked) if ((await store.get('space', spaceId))?.deleted === 0) return spaceId;
  return undefined;
}

/** an event's own facts; a space it is not in yet is linked first, so the event never stands in a scope without one */
export async function saveEvent(repo: Repo, spaceId: string, eventId: string | null, fields: EventFields): Promise<string> {
  const id = eventId ?? repo.newId();
  const scope = eventScopeId(id);
  const linkId = eventSpaceId(id, spaceId);
  if ((await repo.store.get('eventSpace', linkId))?.deleted !== 0) {
    const name = (await repo.store.get('space', spaceId))?.name;
    await repo.upsert('eventSpace', scope, linkId, { eventId: id, linkedSpaceId: spaceId, ...(typeof name === 'string' ? { spaceName: name } : {}) });
  }
  await repo.upsert('eventInfo', scope, id, fields);
  return id;
}

/** the event leaves the space; out of its last space it is removed altogether */
export async function removeEventFromSpace(repo: Repo, eventId: string, spaceId: string): Promise<void> {
  const scope = eventScopeId(eventId);
  const others = (await eventLinks(repo.store, eventId)).filter((link) => link.linkedSpaceId !== spaceId);
  // the event's own row first: a removal cut short leaves no event standing without a space
  if (others.length === 0) await repo.remove('eventInfo', scope, eventId);
  await repo.remove('eventSpace', scope, eventSpaceId(eventId, spaceId));
  await dropUnlinkedScopes(repo.store);
}

/** a scope no held, live space links leaves the device, unless something of it still waits to be sent: the queue is how
 *  the server learns of the unlink. `keepQueued: false` where nothing will ever be sent again */
export async function dropUnlinkedScopes(store: StorageBackend, { keepQueued = true }: { keepQueued?: boolean } = {}): Promise<number> {
  const scopes = await heldScopeIds(store);
  if (scopes.length === 0) return 0;
  const held = new Set((await store.allRows('space')).filter((space) => space.deleted === 0).map((space) => space.id));
  const linked = new Set((await liveLinks(store)).filter((link) => held.has(link.linkedSpaceId)).map((link) => link.spaceId));
  const queued = new Set(keepQueued ? await store.outboxSpaceIds() : []);
  let dropped = 0;
  for (const scope of scopes) {
    if (linked.has(scope) || queued.has(scope)) continue;
    await purgeSpaceData(store, scope);
    dropped += 1;
  }
  return dropped;
}
