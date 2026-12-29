import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { EventFileRow, EventRow, EventSpaceRow, SpaceRow } from '@/db/types';
import { withoutEvent } from '@/domain/eventClaims';
import { eventScopeId, eventSpaceId } from '@/domain/eventIds';
import { heldSpaceIds } from '@/sync/held';
import { purgeSpaceData } from '@/sync/purge';
import { heldScopeIds } from '@/sync/scopes';
import { reportError } from '@/lib/report';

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

/** the link row of an event in a space, written only where none is live */
async function linkEvent(repo: Repo, eventId: string, spaceId: string): Promise<void> {
  const linkId = eventSpaceId(eventId, spaceId);
  if ((await repo.store.get('eventSpace', linkId))?.deleted === 0) return;
  const name = (await repo.store.get('space', spaceId))?.name;
  await repo.upsert('eventSpace', eventScopeId(eventId), linkId, { eventId, linkedSpaceId: spaceId, ...(typeof name === 'string' ? { spaceName: name } : {}) });
}

/** an event's own facts; a space it is not in yet is linked first, so the event never stands in a scope without one */
export async function saveEvent(repo: Repo, spaceId: string, eventId: string | null, fields: EventFields): Promise<string> {
  const id = eventId ?? repo.newId();
  await repo.together(async (set) => {
    await linkEvent(set, id, spaceId);
    await set.upsert('eventInfo', eventScopeId(id), id, fields);
  });
  return id;
}

/** the spaces an event may join: held and live, written by this identity, and not holding the event yet */
export async function shareTargets(repo: Repo, eventId: string): Promise<SpaceRow[]> {
  const linked = new Set((await eventLinks(repo.store, eventId)).map((link) => link.linkedSpaceId));
  return (await repo.store.allRows('space'))
    .filter((space) => space.deleted === 0 && !linked.has(space.id) && repo.canWrite(space.id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** the event joins one more space: a link row in its scope, the event itself unchanged */
export async function shareEvent(repo: Repo, eventId: string, spaceId: string): Promise<void> {
  await linkEvent(repo, eventId, spaceId);
}

/** what this space attached to the event lets go of it (the same fields a detach of one payment writes); the payments
 *  stay as they are otherwise */
async function detachSpacePayments(repo: Repo, eventId: string, spaceId: string): Promise<void> {
  for (const row of await repo.store.bySpace('transaction', spaceId)) {
    const fields = row.deleted === 0 ? withoutEvent(row, eventId) : null;
    if (fields) await repo.upsert('transaction', spaceId, row.id, fields);
  }
  // a bank payment's event is the space's own overlay of it; another space's overlay of the same payment is not touched
  for (const meta of await repo.store.bySpace('txMeta', spaceId)) {
    const fields = meta.deleted === 0 ? withoutEvent(meta, eventId) : null;
    if (fields) await repo.upsert('txMeta', spaceId, meta.id, fields);
  }
}

/** the live pictures of claims: a claim that ends takes them with it */
export async function claimFiles(store: StorageBackend, scope: string, claimIds: readonly string[]): Promise<EventFileRow[]> {
  const ids = new Set(claimIds);
  return (await store.bySpace('eventFile', scope)).filter((file) => file.deleted === 0 && ids.has(file.claimId));
}

/** the space's claims in the event end, their pictures with them */
async function endClaims(repo: Repo, eventId: string, spaceId: string): Promise<void> {
  const scope = eventScopeId(eventId);
  const claims = (await repo.store.bySpace('eventTx', scope)).filter((claim) => claim.deleted === 0 && claim.eventId === eventId && claim.claimSpaceId === spaceId);
  if (claims.length === 0) return;
  for (const file of await claimFiles(repo.store, scope, claims.map((claim) => claim.id))) await repo.remove('eventFile', scope, file.id);
  for (const claim of claims) await repo.remove('eventTx', scope, claim.id);
}

/** the link goes; out of its last space the event goes with it */
async function unlinkEvent(repo: Repo, eventId: string, spaceId: string): Promise<'kept' | 'deleted'> {
  const scope = eventScopeId(eventId);
  const others = (await eventLinks(repo.store, eventId)).filter((link) => link.linkedSpaceId !== spaceId);
  // the event's own row first: a removal cut short leaves no event standing without a space
  if (others.length === 0) await repo.remove('eventInfo', scope, eventId);
  else await endClaims(repo, eventId, spaceId);
  await repo.remove('eventSpace', scope, eventSpaceId(eventId, spaceId));
  return others.length === 0 ? 'deleted' : 'kept';
}

/** the event leaves the space and the space's payments leave the event; out of its last space it is removed altogether */
export async function removeEventFromSpace(repo: Repo, eventId: string, spaceId: string, history: (set: Repo) => Promise<void> = async () => undefined): Promise<void> {
  await repo.atomic(async (set) => {
    // written while this space still reaches the event, and gone with the rest when the removal fails
    await history(set);
    await detachSpacePayments(set, eventId, spaceId);
    await unlinkEvent(set, eventId, spaceId);
  });
  // the event has left already: what is not cleared away here goes at the next start
  await dropUnlinkedScopes(repo.store).catch((err: unknown) => reportError('eventScopes', err));
}

export interface SpaceEventFates {
  /** events that stay in their other spaces */
  kept: EventRow[];
  /** events this space was the last space of */
  deleted: EventRow[];
}

/** what deleting a space does to its events, before it happens */
export async function spaceEventFates(store: StorageBackend, spaceId: string): Promise<SpaceEventFates> {
  const fates: SpaceEventFates = { kept: [], deleted: [] };
  for (const event of await eventsOfSpace(store, spaceId)) {
    const others = (await eventLinks(store, event.id)).filter((link) => link.linkedSpaceId !== spaceId);
    (others.length > 0 ? fates.kept : fates.deleted).push(event);
  }
  return fates;
}

/** a space about to be deleted lets go of its events first, so an event that is in another space stays there; the
 *  space's own payments go with the space, so they are left as they are */
export async function unlinkEventsOfSpace(repo: Repo, spaceId: string): Promise<SpaceEventFates> {
  const fates = await spaceEventFates(repo.store, spaceId);
  for (const event of [...fates.kept, ...fates.deleted]) await unlinkEvent(repo, event.id, spaceId);
  return fates;
}

/** a scope no held, live space links leaves the device, unless something of it still waits to be sent: the queue is how
 *  the server learns of the unlink, and what is held there waits for the person's word. `keepQueued: false` where nothing will ever be sent again */
export async function dropUnlinkedScopes(store: StorageBackend, { keepQueued = true }: { keepQueued?: boolean } = {}): Promise<number> {
  const scopes = await heldScopeIds(store);
  if (scopes.length === 0) return 0;
  const held = new Set((await store.allRows('space')).filter((space) => space.deleted === 0).map((space) => space.id));
  const linked = new Set((await liveLinks(store)).filter((link) => held.has(link.linkedSpaceId)).map((link) => link.spaceId));
  const queued = new Set(keepQueued ? [...(await store.outboxSpaceIds()), ...(await heldSpaceIds(store))] : []);
  let dropped = 0;
  for (const scope of scopes) {
    if (linked.has(scope) || queued.has(scope)) continue;
    await purgeSpaceData(store, scope);
    dropped += 1;
  }
  return dropped;
}
