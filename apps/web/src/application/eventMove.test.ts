// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { LegacyEventRow } from '@/db/types';
import { eventScopeId, eventSpaceId, eventSplitId } from '@/domain/eventIds';
import { HlcClock } from '@/sync/hlc';
import { eventMoveWrites, moveEventScopes } from './eventMove';
import { eventsOfSpace } from './eventStore';

// the sample both writers pin: the server's EventScopeFoldTests writes exactly these changes for this row
const E = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const X = 'space-family';
const S1 = '0mj4k2a10-0000-devA';
const S2 = '0mj4k2a20-0001-devA';
const S3 = '0mj4k2a30-0000-devB';
const S4 = '0mj4k2a40-0000-devA';
const S5 = '0mj4k2a50-0000-devB';
const S6 = '0mj4k2a60-0003-devB';
const SCOPE = 'ev-0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const LINK = 'a1fb92df-1b7f-5fb9-800b-9ae264afaaf6';
const BOND = '533bb7a1-cbd2-5fe7-99e9-b35a98aa0871';

const sample = (): LegacyEventRow => ({
  id: E,
  spaceId: X,
  name: 'Beach week',
  icon: 'beach',
  from: '2026-07-01',
  to: '2026-07-08',
  color: 'teal',
  picture: '/events/beach.jpg',
  pictureFocus: { x: 50, y: 40 },
  note: 'Ferry and camping',
  budgetCents: 120_000,
  archived: 0,
  splitId: 'split-0001',
  splitSkips: ['tx-0002'],
  fieldVersions: { name: S1, icon: S1, from: S1, to: S1, color: S1, picture: S2, pictureFocus: S2, note: S3, budgetCents: S3, archived: S4, splitId: S5, splitSkips: S6 },
  deleted: 0,
});

let seq = 0;
const opened: MunniDB[] = [];
afterEach(async () => {
  for (const db of opened.splice(0)) await db.delete();
});

function device(options: { trackOutbox?: boolean; readOnly?: string[] } = {}) {
  const db = new MunniDB(`event_move_${++seq}`);
  opened.push(db);
  const store = new DexieBackend(db);
  const repo = new Repo(store, new HlcClock('devC'), {
    trackOutbox: options.trackOutbox ?? true,
    readOnly: (spaceId) => (options.readOnly ?? []).includes(spaceId),
  });
  return { db, store, repo };
}

async function holdOldShape(db: MunniDB, row: LegacyEventRow = sample()) {
  await db.spaces.put({ id: X, spaceId: X, name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1, fieldVersions: { name: S1 }, deleted: 0 } as never);
  await db.events.put(row);
}

describe('the move of an event into its own scope', () => {
  it('writes exactly the changes the server writes for the shared sample', () => {
    const move = eventMoveWrites(sample(), 'Family');
    expect(move.scopeId).toBe(SCOPE);
    expect(move.scopeWrites).toEqual([
      { entity: 'eventInfo', entityId: E, opId: '9ccd97ce-ba13-5b26-b119-dd5882a401c1', hlc: `${S1}~`, asWritten: true, fields: { color: 'teal', from: '2026-07-01', icon: 'beach', name: 'Beach week', to: '2026-07-08' } },
      { entity: 'eventInfo', entityId: E, opId: '9a76e685-23fd-58d1-9dca-f5cb6b3f313f', hlc: `${S2}~`, asWritten: true, fields: { picture: '/events/beach.jpg', pictureFocus: { x: 50, y: 40 } } },
      { entity: 'eventInfo', entityId: E, opId: 'b64bf7f9-6fb4-5147-99f8-416ca8472b38', hlc: `${S3}~`, asWritten: true, fields: { budgetCents: 120_000, note: 'Ferry and camping' } },
      { entity: 'eventInfo', entityId: E, opId: '842007bf-a665-5e97-9b7b-c7d785c6b7f9', hlc: `${S4}~`, asWritten: true, fields: { archived: 0 } },
      { entity: 'eventSpace', entityId: LINK, opId: 'fc3a0a23-4e30-551a-90cc-8a48068c8070', hlc: `${S1}~`, fields: { eventId: E, linkedSpaceId: X, spaceName: 'Family' } },
      { entity: 'eventSplit', entityId: BOND, opId: '43c952b5-ffd7-58f7-9f9e-fb60a87fb3d4', hlc: `${S5}~`, asWritten: true, fields: { eventId: E, splitId: 'split-0001' } },
      { entity: 'eventSplit', entityId: BOND, opId: '54af1ce7-100f-505e-9e49-46130bcac5d6', hlc: `${S6}~`, asWritten: true, fields: { skips: ['tx-0002'] } },
    ]);
    expect(move.gone).toEqual({ entity: 'event', entityId: E, opId: 'bb36db1d-71c0-5205-9ee1-d21036122097', hlc: `${S6}~`, fields: {}, deleted: true });
    expect(eventScopeId(E)).toBe(SCOPE);
    expect(eventSpaceId(E, X)).toBe(LINK);
    expect(eventSplitId(E, 'split-0001')).toBe(BOND);
  });

  it('a space with no name, a row without a Splitser event and a value never sent leave those out', () => {
    const row = { ...sample(), splitId: null, splitSkips: undefined, note: undefined };
    const move = eventMoveWrites(row, undefined);
    const names = move.scopeWrites.flatMap((write) => Object.keys(write.fields));
    expect(names).not.toContain('spaceName');
    expect(names).not.toContain('note');
    expect(move.scopeWrites.some((write) => write.entity === 'eventSplit')).toBe(false);
    // the change a group of values makes is named by what it carries: one value fewer is another change
    expect(move.scopeWrites.find((write) => write.hlc === `${S3}~`)?.fields).toEqual({ budgetCents: 120_000 });
  });

  it('a writer’s device queues the move, shows the same event in its space, and a second start changes nothing', async () => {
    const { db, store, repo } = device();
    await holdOldShape(db);
    expect(await moveEventScopes(store, repo)).toBe(1);

    const [event] = await eventsOfSpace(store, X);
    expect(event).toMatchObject({ id: E, spaceId: SCOPE, name: 'Beach week', note: 'Ferry and camping', budgetCents: 120_000, pictureFocus: { x: 50, y: 40 } });
    expect(event).not.toHaveProperty('splitId');
    expect((await db.events.get(E))?.deleted).toBe(1);
    expect(await db.eventSplits.get(BOND)).toMatchObject({ eventId: E, splitId: 'split-0001', skips: ['tx-0002'], deleted: 0 });
    const queued = await db.outbox.toArray();
    expect(queued.map((op) => op.opId).sort()).toEqual(
      ['9ccd97ce-ba13-5b26-b119-dd5882a401c1', '9a76e685-23fd-58d1-9dca-f5cb6b3f313f', 'b64bf7f9-6fb4-5147-99f8-416ca8472b38', '842007bf-a665-5e97-9b7b-c7d785c6b7f9',
        'fc3a0a23-4e30-551a-90cc-8a48068c8070', '43c952b5-ffd7-58f7-9f9e-fb60a87fb3d4', '54af1ce7-100f-505e-9e49-46130bcac5d6', 'bb36db1d-71c0-5205-9ee1-d21036122097'].sort(),
    );
    expect(new Set(queued.map((op) => op.spaceId))).toEqual(new Set([SCOPE, X]));

    expect(await moveEventScopes(store, repo)).toBe(0);
    expect(await db.outbox.count()).toBe(queued.length);
  });

  it('a device that already pulled the server’s move of the scope changes nothing there; the old row goes by the server’s own change', async () => {
    const { db, store, repo } = device();
    await holdOldShape(db);
    const server = eventMoveWrites(sample(), 'Family');
    await repo.applyRemoteOps(server.scopeWrites.map((write) => ({ ...write, opId: write.opId ?? '', spaceId: SCOPE })));
    const before = await db.eventInfos.get(E);
    expect(await moveEventScopes(store, repo)).toBe(1);
    expect(await db.eventInfos.get(E)).toEqual(before);
    expect((await db.outbox.toArray()).map((op) => op.opId)).toEqual([server.gone.opId]);
    expect((await eventsOfSpace(store, X)).map((event) => event.name)).toEqual(['Beach week']);
  });

  it('a rename made offline on the old shape survives the server’s move arriving later', async () => {
    const { db, store, repo } = device();
    const renamed = { ...sample(), name: 'Beach fortnight', fieldVersions: { ...sample().fieldVersions, name: '0mj4k2b00-0000-devC' } };
    await holdOldShape(db, renamed);
    await moveEventScopes(store, repo);
    const server = eventMoveWrites(sample(), 'Family');
    await repo.applyRemoteOps(server.scopeWrites.map((write) => ({ ...write, opId: write.opId ?? '', spaceId: SCOPE })));
    expect((await store.get('eventInfo', E))?.name).toBe('Beach fortnight');
    expect((await store.get('eventInfo', E))?.icon).toBe('beach');
    // the rename travels as its own change, beside the ones the server already has
    expect((await db.outbox.toArray()).some((op) => op.entity === 'eventInfo' && op.fields.name === 'Beach fortnight' && op.hlc === '0mj4k2b00-0000-devC~')).toBe(true);
  });

  it('a space this identity only reads gets the move laid down here alone, nothing queued', async () => {
    const { db, store, repo } = device({ readOnly: [X] });
    await holdOldShape(db);
    expect(await moveEventScopes(store, repo)).toBe(1);
    expect(await db.outbox.count()).toBe(0);
    expect((await eventsOfSpace(store, X)).map((event) => event.name)).toEqual(['Beach week']);
    expect((await db.events.get(E))?.deleted).toBe(1);
    expect((await db.eventSpaces.get(LINK))?.fieldVersions.linkedSpaceId).toBe(`${S1}~`);
  });

  it('a reader’s own change that the server never took is not moved: the next round undoes it first', async () => {
    const { db, store, repo } = device({ readOnly: [X] });
    const mine = { ...sample(), name: 'Beach fortnight', fieldVersions: { ...sample().fieldVersions, name: '0mj4k2b00-0000-devC' } };
    await holdOldShape(db, mine);
    await db.meta.put({ key: `parkedOps_${X}`, value: [{ opId: 'refused', spaceId: X, entity: 'event', entityId: E, fields: { name: 'Beach fortnight' }, hlc: '0mj4k2b00-0000-devC' }] });
    expect(await moveEventScopes(store, repo)).toBe(0);
    expect(await db.eventInfos.count()).toBe(0);
    expect((await db.events.get(E))?.deleted).toBe(0);
  });

  it('an identity that never syncs moves the same rows and keeps no queue', async () => {
    const { db, store, repo } = device({ trackOutbox: false });
    await holdOldShape(db);
    await moveEventScopes(store, repo);
    expect(await db.outbox.count()).toBe(0);
    expect((await eventsOfSpace(store, X)).map((event) => event.id)).toEqual([E]);
  });

  it('a removed old event stays removed and moves nowhere', async () => {
    const { db, store, repo } = device();
    await holdOldShape(db, { ...sample(), deleted: 1, fieldVersions: { ...sample().fieldVersions, $deleted: '0mj4k2c00-0000-devA' } });
    expect(await moveEventScopes(store, repo)).toBe(0);
    expect(await db.eventInfos.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});
