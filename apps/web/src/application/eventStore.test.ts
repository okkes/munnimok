import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { eventScopeId, eventSpaceId } from '@/domain/eventIds';
import { txMetaId } from '@/domain/feedIds';
import { HlcClock } from '@/sync/hlc';
import {
  allEvents,
  dropUnlinkedScopes,
  eventLinks,
  eventViewSpace,
  eventsOfSpace,
  removeEventFromSpace,
  saveEvent,
  shareEvent,
  shareTargets,
  spaceEventFates,
  unlinkEventsOfSpace,
} from './eventStore';

let seq = 0;
const opened: MunniDB[] = [];
afterEach(async () => {
  for (const db of opened.splice(0)) await db.delete();
});

async function device(trackOutbox = false, readOnly: readonly string[] = []) {
  const db = new MunniDB(`event_store_${++seq}`);
  opened.push(db);
  const store = new DexieBackend(db);
  const seeder = new Repo(store, new HlcClock('seed'), { trackOutbox: false });
  for (const [id, name] of [['home', 'Home'], ['family', 'Family'], ['club', 'Club']]) {
    await seeder.upsert('space', id, id, { name, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  }
  const repo = new Repo(store, new HlcClock('dev'), { trackOutbox, readOnly: (spaceId) => readOnly.includes(spaceId) });
  return { db, store, repo, seeder };
}

const payment = (over: Record<string, unknown>) => ({
  accountId: 'acc', date: '2026-07-02', amountCents: -2_500, currency: 'EUR', merchant: 'Harbour kiosk', catId: 'restaurants', needsReview: 0 as const, ...over,
});

const claim = (eventId: string, txId: string, claimSpaceId: string) => ({
  eventId, txId, key: '2500#0', claimSpaceId, home: 'feed-1', txAbsCents: 2_500, absCents: 2_500, at: '2026-07-03T10:00:00Z',
  title: 'Harbour kiosk', date: '2026-07-02', amountCents: -2_500, currency: 'EUR', txType: 'expense', spentCents: 2_500, receivedCents: 0,
});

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

  it('an event is offered to the spaces this identity writes that do not hold it yet, and shared it is in both', async () => {
    const { db, store, repo } = await device(false, ['club']);
    await saveEvent(repo, 'home', 'trip', { name: 'Trip' });
    await saveEvent(repo, 'home', 'fair', { name: 'Fair' });
    const targets = async (eventId: string) => (await shareTargets(repo, eventId)).map((space) => space.id);
    // Club is only read here; Home holds the event already
    expect(await targets('trip')).toEqual(['family']);

    await shareEvent(repo, 'trip', 'family');
    expect((await eventsOfSpace(store, 'family')).map((event) => event.id)).toEqual(['trip']);
    expect((await eventsOfSpace(store, 'home')).map((event) => event.id).sort((a, b) => a.localeCompare(b))).toEqual(['fair', 'trip']);
    expect(await db.eventSpaces.get(eventSpaceId('trip', 'family'))).toMatchObject({ spaceId: eventScopeId('trip'), eventId: 'trip', linkedSpaceId: 'family', spaceName: 'Family', deleted: 0 });
    expect(await targets('trip')).toEqual([]);

    await repo.remove('space', 'family', 'family');
    expect(await targets('fair')).toEqual([]);
  });

  it('removed from one of its spaces the event stays in the other; this space’s payments and claims let go of it, the other’s keep it', async () => {
    const { db, store, repo, seeder } = await device();
    await saveEvent(repo, 'home', 'trip', { name: 'Trip' });
    await shareEvent(repo, 'trip', 'family');
    await seeder.upsert('transaction', 'home', 'own-1', payment({ eventId: 'trip' }));
    await seeder.upsert('transaction', 'home', 'own-2', payment({ splits: [{ id: 'a', catId: 'restaurants', amountCents: 1_500, eventId: 'trip' }, { id: 'b', catId: 'groceries', amountCents: 1_000 }] }));
    await seeder.upsert('transaction', 'home', 'own-3', payment({ eventId: 'elsewhere' }));
    // one bank payment both spaces show: each space's overlay holds its own attachment
    await seeder.upsert('txMeta', 'home', txMetaId('home', 'bank-1'), { txId: 'bank-1', eventId: 'trip' });
    await seeder.upsert('txMeta', 'family', txMetaId('family', 'bank-1'), { txId: 'bank-1', eventId: 'trip' });
    const scope = eventScopeId('trip');
    await seeder.upsert('eventTx', scope, 'claim-home', claim('trip', 'bank-1', 'home'));
    await seeder.upsert('eventTx', scope, 'claim-family', claim('trip', 'bank-1', 'family'));
    await seeder.upsert('eventFile', scope, 'file-home', { eventId: 'trip', claimId: 'claim-home', dataUrl: 'data:image/jpeg;base64,AAAA' });

    await removeEventFromSpace(repo, 'trip', 'home');

    expect(await eventsOfSpace(store, 'home')).toEqual([]);
    expect((await eventsOfSpace(store, 'family')).map((event) => event.id)).toEqual(['trip']);
    expect((await db.eventInfos.get('trip'))?.deleted).toBe(0);
    expect((await db.transactions.get('own-1'))?.eventId).toBe('');
    expect((await db.transactions.get('own-2'))?.splits?.map((part) => part.eventId)).toEqual([undefined, undefined]);
    expect((await db.transactions.get('own-2'))?.splits?.map((part) => part.amountCents)).toEqual([1_500, 1_000]);
    expect((await db.transactions.get('own-3'))?.eventId).toBe('elsewhere');
    expect((await db.txMeta.get(txMetaId('home', 'bank-1')))?.eventId).toBe('');
    expect((await db.txMeta.get(txMetaId('family', 'bank-1')))?.eventId).toBe('trip');
    expect((await db.eventTxs.get('claim-home'))?.deleted).toBe(1);
    expect((await db.eventFiles.get('file-home'))?.deleted).toBe(1);
    expect((await db.eventTxs.get('claim-family'))?.deleted).toBe(0);
  });

  it('a space about to be deleted lets go of its events: one in another space stays there, its last space’s event is deleted', async () => {
    const { db, store, repo } = await device();
    await saveEvent(repo, 'home', 'trip', { name: 'Trip' });
    await shareEvent(repo, 'trip', 'family');
    await saveEvent(repo, 'home', 'fair', { name: 'Fair' });
    await saveEvent(repo, 'family', 'party', { name: 'Party' });

    const before = await spaceEventFates(store, 'home');
    expect([before.kept.map((event) => event.id), before.deleted.map((event) => event.id)]).toEqual([['trip'], ['fair']]);
    await unlinkEventsOfSpace(repo, 'home');
    await repo.remove('space', 'home', 'home');
    await dropUnlinkedScopes(store);

    expect((await eventsOfSpace(store, 'family')).map((event) => event.id).sort((a, b) => a.localeCompare(b))).toEqual(['party', 'trip']);
    expect(await eventLinks(store, 'trip')).toMatchObject([{ linkedSpaceId: 'family' }]);
    expect(await db.eventInfos.get('fair')).toBeUndefined();
  });

  it('a scope stays while a held space links it, and goes once that space is gone or nothing waits to be sent', async () => {
    const { db, store, repo } = await device(true);
    await saveEvent(repo, 'home', 'trip', { name: 'Trip' });
    await saveEvent(repo, 'family', 'fair', { name: 'Fair' });
    expect(await dropUnlinkedScopes(store)).toBe(0);
    await repo.remove('space', 'family', 'family');
    // still queued: kept until the server has it, unless nothing will ever be sent again
    expect(await dropUnlinkedScopes(store)).toBe(0);
    // the same for a change held since the server was set back
    const scope = (await db.eventInfos.get('fair'))?.spaceId as string;
    const ops = await store.outboxBySpace(scope);
    await store.outboxDeleteBySpace(scope);
    await store.metaPut(`heldOps_${scope}`, { ops, lacking: [], mine: true });
    expect(await dropUnlinkedScopes(store)).toBe(0);
    expect(await dropUnlinkedScopes(store, { keepQueued: false })).toBe(1);
    expect((await eventsOfSpace(store, 'home')).map((event) => event.id)).toEqual(['trip']);
    expect(await db.eventInfos.get('fair')).toBeUndefined();
  });
});
