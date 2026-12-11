import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { eventScopeId, eventSpaceId } from '@/domain/eventIds';
import { HlcClock } from '@/sync/hlc';
import { allEvents, dropUnlinkedScopes, eventLinks, eventViewSpace, eventsOfSpace, removeEventFromSpace, saveEvent } from './eventStore';

let seq = 0;
const opened: MunniDB[] = [];
afterEach(async () => {
  for (const db of opened.splice(0)) await db.delete();
});

async function device(trackOutbox = false) {
  const db = new MunniDB(`event_store_${++seq}`);
  opened.push(db);
  const store = new DexieBackend(db);
  const repo = new Repo(store, new HlcClock('dev'), { trackOutbox });
  for (const [id, name] of [['home', 'Home'], ['family', 'Family']]) {
    await repo.upsert('space', id, id, { name, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  }
  return { db, store, repo };
}

describe('where an event lives', () => {
  it('a new event is born in its own scope with a link to the space it was made in; an edit only changes the event', async () => {
    const { db, store, repo } = await device();
    const id = await saveEvent(repo, 'home', null, { name: 'Ski trip', budgetCents: 50_000 });
    expect(await store.get('eventInfo', id)).toMatchObject({ spaceId: eventScopeId(id), name: 'Ski trip', budgetCents: 50_000 });
    expect(await eventLinks(store, id)).toMatchObject([{ id: eventSpaceId(id, 'home'), eventId: id, linkedSpaceId: 'home', spaceName: 'Home' }]);
    const linkStamp = (await db.eventSpaces.get(eventSpaceId(id, 'home')))?.fieldVersions.linkedSpaceId;

    await saveEvent(repo, 'home', id, { archived: 1 });
    expect((await store.get('eventInfo', id))?.archived).toBe(1);
    expect((await db.eventSpaces.get(eventSpaceId(id, 'home')))?.fieldVersions.linkedSpaceId).toBe(linkStamp);
  });

  it('a space lists the events its links name, and nothing of another space or a removed event', async () => {
    const { store, repo } = await device();
    const trip = await saveEvent(repo, 'home', 'trip', { name: 'Trip' });
    await saveEvent(repo, 'family', 'fair', { name: 'Fair' });
    await saveEvent(repo, 'home', 'gone', { name: 'Gone' });
    await repo.remove('eventInfo', eventScopeId('gone'), 'gone');
    // a row in one scope that names another event is no link of that event
    await repo.upsert('eventSpace', eventScopeId('fair'), 'stray', { eventId: 'trip', linkedSpaceId: 'family' });
    expect((await eventsOfSpace(store, 'home')).map((event) => event.id)).toEqual([trip]);
    expect((await eventsOfSpace(store, 'family')).map((event) => event.id)).toEqual(['fair']);
    expect((await allEvents(store)).map(({ event, spaceIds }) => [event.id, spaceIds])).toEqual([
      ['fair', ['family']],
      ['trip', ['home']],
    ]);
    expect(await eventViewSpace(store, 'trip', 'family')).toBe('home');
    expect(await eventViewSpace(store, 'trip', 'home')).toBe('home');
  });

  it('removed from its last space the event is gone, and a device that never syncs lets go of its scope at once', async () => {
    const { db, store, repo } = await device();
    await saveEvent(repo, 'home', 'trip', { name: 'Trip' });
    await repo.upsert('activity', eventScopeId('trip'), 'line', { kind: 'eventAdd', detail: 'Trip', at: '2026-07-01T10:00:00Z' });
    await removeEventFromSpace(repo, 'trip', 'home');
    expect(await eventsOfSpace(store, 'home')).toEqual([]);
    expect(await db.eventInfos.count()).toBe(0);
    expect(await db.eventSpaces.count()).toBe(0);
    expect(await db.activities.where('spaceId').equals(eventScopeId('trip')).count()).toBe(0);
  });

  it('a syncing device keeps a removed event’s scope until its removal is sent', async () => {
    const { db, store, repo } = await device(true);
    await saveEvent(repo, 'home', 'trip', { name: 'Trip' });
    await removeEventFromSpace(repo, 'trip', 'home');
    expect((await db.eventInfos.get('trip'))?.deleted).toBe(1);
    expect((await db.eventSpaces.get(eventSpaceId('trip', 'home')))?.deleted).toBe(1);
    expect((await db.outbox.toArray()).filter((op) => op.spaceId === eventScopeId('trip')).length).toBeGreaterThan(0);
    await db.outbox.clear();
    expect(await dropUnlinkedScopes(store)).toBe(1);
    expect(await db.eventInfos.count()).toBe(0);
  });

  it('a scope stays while a held space links it, and goes once that space is gone or nothing waits to be sent', async () => {
    const { db, store, repo } = await device(true);
    await saveEvent(repo, 'home', 'trip', { name: 'Trip' });
    await saveEvent(repo, 'family', 'fair', { name: 'Fair' });
    expect(await dropUnlinkedScopes(store)).toBe(0);
    await repo.remove('space', 'family', 'family');
    // still queued: kept until the server has it, unless nothing will ever be sent again
    expect(await dropUnlinkedScopes(store)).toBe(0);
    expect(await dropUnlinkedScopes(store, { keepQueued: false })).toBe(1);
    expect((await eventsOfSpace(store, 'home')).map((event) => event.id)).toEqual(['trip']);
    expect(await db.eventInfos.get('fair')).toBeUndefined();
  });
});
