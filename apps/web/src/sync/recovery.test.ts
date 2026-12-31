import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { useEvicted } from '@/app/evicted';
import { HELD_CONNECTIONS_KEY } from '@/application/heldConnections';
import { cursorKey } from './drain';
import { SyncEngine } from './engine';
import { DELETED_HERE_KEY, GENERATION_KEY, NO_GENERATION, modeFor, readAwaiting, readRecovery, readRestoredNotice } from './generation';
import { encodeHlc } from './hlc';
import { DELETED_FIELD } from './merge';
import type { SnapshotRow, SyncEnvelope } from './merge';
import { resentOpId, settleRow } from './recovery';
import { Server, TRIP, device, forgetDevices, household } from '@/test/putBackServer';
import type { Device } from '@/test/putBackServer';

vi.mock('@/lib/report', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('@/lib/perf', () => ({
  measure: (_name: string, fn: (span: unknown) => unknown) => fn({ setAttribute: () => undefined, setAttributes: () => undefined }),
}));

const fieldsOf = async (d: Device, entity: 'account' | 'category', id: string) => (await d.store.get(entity, id)) as (Record<string, unknown> & SyncEnvelope) | undefined;

describe('#829: a server put back from a backup', () => {
  let server: Server;
  beforeEach(() => {
    server = new Server();
    useEvicted.getState().clear();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 })));
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await forgetDevices();
  });

  it('a device sends back what the server took from it after the backup, and goes on from the put-back server’s place', async () => {
    const { a, b } = await household(server);
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Renamed' });
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    expect(await a.db.outbox.count()).toBe(0);

    server.putBack(night);
    expect(server.row('s1', 'account', 'acc1')?.name).toBe('Current');
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();

    await a.engine.syncAll();

    expect(server.row('s1', 'account', 'acc1')).toMatchObject({ name: 'Renamed', balanceCents: 100 });
    expect(server.row('s1', 'category', 'c1')?.name).toBe('Food');
    expect(await a.db.outbox.count()).toBe(0);
    expect((await a.store.metaGet(GENERATION_KEY))?.value).toBe(server.generation());
    expect(await readRecovery(a.store)).toBeNull();
    expect(await readRestoredNotice(a.store)).toMatchObject({ mode: 'recover', sent: 2, kept: [], removed: [] });
    expect(a.engine.lastRoundOk()).toBe(true);

    // its place is the put-back server's: what another device writes there afterwards arrives
    await b.engine.syncAll();
    await b.repo.upsert('account', 's1', 'acc1', { color: '#0a0' });
    await b.engine.syncAll();
    await a.engine.syncAll();
    expect(await fieldsOf(a, 'account', 'acc1')).toMatchObject({ name: 'Renamed', color: '#0a0' });
  });

  it('several devices that hold the same lost change bring it back once, and every device ends alike', async () => {
    const { a, b } = await household(server);
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Renamed' });
    await a.engine.syncAll();
    await b.engine.syncAll();
    await b.repo.upsert('category', 's1', 'c2', { name: 'Travel' });
    await b.engine.syncAll();
    await a.engine.syncAll();
    const renamedAt = (await fieldsOf(a, 'account', 'acc1'))?.fieldVersions.name as string;

    server.putBack(night);
    await Promise.all([a.engine.syncAll(), b.engine.syncAll()]);
    await a.engine.syncAll();
    await b.engine.syncAll();

    expect(server.row('s1', 'account', 'acc1')?.name).toBe('Renamed');
    expect(server.row('s1', 'category', 'c2')?.name).toBe('Travel');
    // both held the rename: it is one change on the server, under the id both worked out for it
    const renames = server.opsOf('acc1').filter((op) => op.hlc === renamedAt);
    expect(renames.map((op) => op.opId)).toEqual([resentOpId('s1', 'account', 'acc1', renamedAt, ['name'])]);
    expect(server.opsOf('c2')).toHaveLength(1);

    const fresh = device('annLaptop', 'ann', server);
    await fresh.engine.syncAll();
    for (const [entity, id] of [['account', 'acc1'], ['category', 'c2']] as const) {
      const held = await fieldsOf(fresh, entity, id);
      expect(await fieldsOf(a, entity, id)).toEqual(held);
      expect(await fieldsOf(b, entity, id)).toEqual(held);
    }
    expect(await readRestoredNotice(fresh.store)).toBeNull();
  });

  it('a change that still waited in the queue is sent once, by the queue, and nobody is told anything', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { color: '#123' });
    await a.repo.upsert('category', 's1', 'c9', { name: 'Offline' });
    const queued = (await a.db.outbox.toArray()).map((op) => op.opId).sort();

    server.putBack(night);
    await a.engine.syncAll();

    expect(server.row('s1', 'account', 'acc1')?.color).toBe('#123');
    expect(server.db.ops.filter((op) => queued.includes(op.opId)).map((op) => op.opId).sort()).toEqual(queued);
    expect(server.opsOf('c9')).toHaveLength(1);
    expect(await a.db.outbox.count()).toBe(0);
    expect(await readRestoredNotice(a.store)).toBeNull();
  });

  it.each([['the device that deleted it first', true], ['a device that never saw the delete first', false]])(
    'what was deleted after the backup stays deleted: %s',
    async (_order, deleterFirst) => {
      const { a, b } = await household(server);
      const night = server.backup();
      await a.repo.remove('account', 's1', 'acc1');
      await a.engine.syncAll();
      // Ben's phone was last in step before the delete: it holds the account as the backup does
      expect((await fieldsOf(b, 'account', 'acc1'))?.deleted).toBe(0);

      server.putBack(night);
      expect(server.row('s1', 'account', 'acc1')?.deleted).toBe(0);
      for (const d of deleterFirst ? [a, b] : [b, a]) await d.engine.syncAll();
      await b.engine.syncAll();

      expect(server.row('s1', 'account', 'acc1')?.deleted).toBe(1);
      expect((await fieldsOf(a, 'account', 'acc1'))?.deleted).toBe(1);
      expect((await fieldsOf(b, 'account', 'acc1'))?.deleted).toBe(1);
      const fresh = device('annLaptop', 'ann', server);
      await fresh.engine.syncAll();
      expect((await fieldsOf(fresh, 'account', 'acc1'))?.deleted).toBe(1);
    },
  );

  it.each([['the older edit comes back first', true], ['the newer edit comes back first', false]])(
    'two devices that changed the same field are settled by the newest change, as before the restore: %s',
    async (_order, olderFirst) => {
      const { a, b } = await household(server);
      const night = server.backup();
      await a.repo.upsert('account', 's1', 'acc1', { name: 'Ann’s name', balanceCents: 250 });
      await a.engine.syncAll();
      await b.engine.syncAll();
      await b.repo.upsert('account', 's1', 'acc1', { name: 'Ben’s name' });
      await b.engine.syncAll();
      // Ann's phone never heard of Ben's change
      expect((await fieldsOf(a, 'account', 'acc1'))?.name).toBe('Ann’s name');

      server.putBack(night);
      for (const d of olderFirst ? [a, b] : [b, a]) await d.engine.syncAll();
      await a.engine.syncAll();
      await b.engine.syncAll();

      expect(server.row('s1', 'account', 'acc1')).toMatchObject({ name: 'Ben’s name', balanceCents: 250 });
      expect(await fieldsOf(a, 'account', 'acc1')).toMatchObject({ name: 'Ben’s name', balanceCents: 250 });
      expect(await fieldsOf(a, 'account', 'acc1')).toEqual(await fieldsOf(b, 'account', 'acc1'));
    },
  );

  it('a recovery cut short goes on where it can and queues nothing twice; done, another round sends nothing more', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Renamed' });
    for (const n of [1, 2, 3, 4, 5]) await a.repo.upsert('category', 's1', `c${n}`, { name: `Category ${n}` });
    await a.engine.syncAll();

    server.putBack(night);
    // the account is on the first page and its rename is queued before the second page fails
    server.snapshotPage = 1;
    server.snapshotCalls = 0;
    server.snapshotFailsAt = 2;
    await a.engine.syncAll();

    expect(a.engine.lastRoundOk()).toBe(false);
    expect(await readRecovery(a.store)).toMatchObject({ pending: ['s1'], mode: 'recover' });
    expect(await a.db.outbox.count()).toBe(1);
    expect(await a.store.countBySpace('category', 's1')).toBe(5);
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();

    await a.engine.syncAll();

    expect(a.engine.lastRoundOk()).toBe(true);
    expect(await readRecovery(a.store)).toBeNull();
    expect(server.row('s1', 'account', 'acc1')?.name).toBe('Renamed');
    for (const n of [1, 2, 3, 4, 5]) expect(server.opsOf(`c${n}`)).toHaveLength(1);
    expect(await a.db.outbox.count()).toBe(0);

    const held = server.db.ops.length;
    await a.engine.syncAll();
    expect(server.db.ops).toHaveLength(held);

    // the same night put back once more: the device brings the same back, and the server ends where it was
    server.putBack(night);
    await a.engine.syncAll();
    expect(server.row('s1', 'account', 'acc1')?.name).toBe('Renamed');
    expect(server.db.ops).toHaveLength(held);
    expect((await a.store.metaGet(GENERATION_KEY))?.value).toBe(server.generation());
  });

  it('a device that was away since before the backup comes back: its waiting changes arrive, it takes what is newer, and it sends nothing old', async () => {
    const { a } = await household(server);
    const c = device('annTablet', 'ann', server);
    await c.engine.syncAll();
    // the tablet goes offline here, with a change of its own waiting
    await c.repo.upsert('account', 's1', 'acc1', { color: '#abc' });
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Renamed', balanceCents: 900 });
    await a.engine.syncAll();

    server.putBack(night);
    await a.engine.syncAll();
    const afterPhone = server.db.ops.length;
    await c.engine.syncAll();

    expect(server.db.ops).toHaveLength(afterPhone + 1);
    expect(server.row('s1', 'account', 'acc1')).toMatchObject({ name: 'Renamed', balanceCents: 900, color: '#abc' });
    expect(await fieldsOf(c, 'account', 'acc1')).toMatchObject({ name: 'Renamed', balanceCents: 900, color: '#abc' });
    expect(await c.db.outbox.count()).toBe(0);
    expect(await readRestoredNotice(c.store)).toBeNull();
    await a.engine.syncAll();
    expect(await fieldsOf(a, 'account', 'acc1')).toEqual(await fieldsOf(c, 'account', 'acc1'));
  });

  it('the server is put back in the middle of a round: the request that meets it is not acted on, and the same round settles', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c2', { name: 'Travel' });
    await a.repo.upsert('space', 's3', 's3', TRIP);
    // the heads were answered by the old database; the push that follows meets the night's
    const arrived: string[] = [];
    let moved = false;
    server.arriving = (request) => {
      if (moved) arrived.push(request);
      if (moved || request !== 'ann push s1') return;
      moved = true;
      server.putBack(night);
    };

    await a.engine.syncAll();

    // nothing more of that round was asked: the next request is the first of the round that starts over
    expect(arrived[0]).toBe('ann heads');
    expect(server.row('s3', 'space', 's3')?.name).toBe('Trip');
    expect(a.engine.lastRoundOk()).toBe(true);
    expect(server.row('s1', 'category', 'c1')?.name).toBe('Food');
    expect(server.row('s1', 'category', 'c2')?.name).toBe('Travel');
    expect(server.opsOf('c2')).toHaveLength(1);
    expect(await a.db.outbox.count()).toBe(0);
    expect(await readRecovery(a.store)).toBeNull();
  });

  it('where the server offers no snapshot the space is taken from the start of its history: a place in the old database skips what the new one holds', async () => {
    const { a, b } = await household(server);
    const night = server.backup();
    for (const n of [1, 2, 3]) await a.repo.upsert('category', 's1', `c${n}`, { name: `Category ${n}` });
    await a.engine.syncAll();
    const place = (await a.store.metaGet(cursorKey('s1')))?.value as number;

    server.putBack(night);
    server.snapshots = false;
    // written on the put-back server at a place the phone had long passed in the old one
    await b.engine.syncAll();
    await b.repo.upsert('account', 's1', 'acc1', { color: '#0a0' });
    await b.engine.syncAll();
    expect(server.head('s1')).toBeLessThan(place);

    await a.engine.syncAll();

    expect((await fieldsOf(a, 'account', 'acc1'))?.color).toBe('#0a0');
    expect((await a.store.metaGet(cursorKey('s1')))?.value).toBe(server.head('s1'));
    expect(await readRecovery(a.store)).toBeNull();
    // nothing to hold its rows against: they stay, and nothing is sent
    expect(await a.store.countBySpace('category', 's1')).toBe(3);
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();
  });

  it('a device in step with a server from before its answers named a database recovers too; a new device just takes the name', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    // as an app that synced before this build: cursors, and no name kept
    await a.store.metaDelete(GENERATION_KEY);

    server.putBack(night);
    await a.engine.syncAll();
    expect(server.row('s1', 'category', 'c1')?.name).toBe('Food');

    const fresh = device('annLaptop', 'ann', server);
    await fresh.engine.syncAll();
    expect((await fresh.store.metaGet(GENERATION_KEY))?.value).toBe(server.generation());
    expect(await readRecovery(fresh.store)).toBeNull();
    expect(await readRestoredNotice(fresh.store)).toBeNull();
    expect((await fieldsOf(fresh, 'category', 'c1'))?.name).toBe('Food');
  });

  it('what the server wrote itself is the server’s to write again: a bank’s payments are not sent up, and none stands twice', async () => {
    const { a } = await household(server);
    const night = server.backup();
    const payment = { accountId: 'acc1', amountCents: -500, date: '2026-12-20', merchant: 'Made-up Shop' };
    server.write('s1', 'transaction', 'tx-booked', payment);
    server.write('s1', 'transaction', 'tx-pending', { ...payment, amountCents: -700 });
    server.write('s1', 'account', 'acc1', { sources: ['a bank'] });
    await a.engine.syncAll();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Renamed' });
    await a.engine.syncAll();
    expect(await a.store.countBySpace('transaction', 's1')).toBe(2);

    server.putBack(night);
    await a.engine.syncAll();

    expect(await a.store.countBySpace('transaction', 's1')).toBe(0);
    expect(server.db.rows.get('s1')?.has('transaction:tx-booked')).toBe(false);
    // on the row the device made, the server's field goes back to the server's and the device's own comes back
    expect(server.row('s1', 'account', 'acc1')).toMatchObject({ name: 'Renamed' });
    expect(server.row('s1', 'account', 'acc1')?.sources).toBeUndefined();
    expect((await fieldsOf(a, 'account', 'acc1'))?.sources).toBeUndefined();
    expect((await fieldsOf(a, 'account', 'acc1'))?.fieldVersions.sources).toBeUndefined();

    // the bank is read again: one payment under the id it had, the other booked meanwhile under another
    server.write('s1', 'transaction', 'tx-booked', payment);
    server.write('s1', 'transaction', 'tx-now-booked', { ...payment, amountCents: -700 });
    await a.engine.syncAll();
    expect((await a.store.idsBySpace('transaction', 's1')).sort()).toEqual(['tx-booked', 'tx-now-booked']);
  });

  it('a space the put-back server never saw is made again by its owner; a member keeps it untouched until the server lists it', async () => {
    const { a, b } = await household(server);
    const night = server.backup();
    await a.repo.upsert('space', 's2', 's2', TRIP);
    await a.repo.upsert('account', 's2', 'acc2', { name: 'Trip cash', balanceCents: 40 });
    await a.engine.syncAll();
    server.grant('s2', 'ben', 'contributor');
    await b.engine.syncAll();
    expect((await b.store.get('space', 's2'))?.name).toBe('Trip');

    server.putBack(night);
    expect(server.db.members.has('s2')).toBe(false);
    server.requests = [];
    await b.engine.syncAll();

    // Ben's phone: nothing sent for it (a push would have made the space his), nothing erased, and he is told
    expect(server.requests.filter((r) => r === 'ben push s2')).toEqual([]);
    expect((await b.store.get('account', 'acc2'))?.name).toBe('Trip cash');
    expect(await readAwaiting(b.store)).toEqual([{ spaceId: 's2', name: 'Trip' }]);
    expect(await readRestoredNotice(b.store)).toMatchObject({ mode: 'recover', kept: ['Trip'] });
    expect(await readRecovery(b.store)).toBeNull();
    await b.repo.upsert('account', 's2', 'acc2', { name: 'Ben’s edit' });
    await b.engine.syncAll();
    await b.engine.syncAll();
    expect(await b.db.outbox.count()).toBe(1);
    expect(server.db.members.has('s2')).toBe(false);
    expect((await b.store.get('space', 's2'))?.name).toBe('Trip');

    // Ann's phone owned it: her push makes it again, whole, and hers
    await a.engine.syncAll();
    expect(server.db.members.get('s2')).toEqual(new Map([['ann', 'owner']]));
    expect(server.row('s2', 'space', 's2')).toMatchObject(TRIP);
    expect(server.row('s2', 'account', 'acc2')).toMatchObject({ name: 'Trip cash', balanceCents: 40 });

    // invited again, Ben's phone settles the space like any other and his waiting change arrives
    server.grant('s2', 'ben', 'contributor');
    await b.engine.syncAll();
    expect(server.row('s2', 'account', 'acc2')?.name).toBe('Ben’s edit');
    expect(await readAwaiting(b.store)).toEqual([]);
    expect(await b.db.outbox.count()).toBe(0);
  });

  it('an account’s own rows the put-back server no longer lists stay on the device round after round, and go up once it lists them again', async () => {
    const { a } = await household(server);
    const night = server.backup();
    // an account's rows live in a space of their own that only the server can make
    server.grant('feed-savings', 'ann', 'owner');
    await a.repo.upsert('account', 'feed-savings', 'facc', { name: 'Savings', balanceCents: 5 });
    await a.engine.syncAll();
    await a.engine.syncAll();
    expect(server.row('feed-savings', 'account', 'facc')?.name).toBe('Savings');

    server.putBack(night);
    await a.engine.syncAll();
    server.requests = [];
    for (let round = 0; round < 3; round++) await a.engine.syncAll();

    expect((await a.store.get('account', 'facc'))?.name).toBe('Savings');
    expect(await readAwaiting(a.store)).toEqual([{ spaceId: 'feed-savings', name: 'Savings' }]);
    expect(server.requests.filter((r) => r.endsWith('feed-savings'))).toEqual([]);
    expect(await readRestoredNotice(a.store)).toMatchObject({ kept: ['Savings'] });
    expect(a.engine.lastRoundOk()).toBe(true);

    server.grant('feed-savings', 'ann', 'owner');
    await a.engine.syncAll();
    expect(server.row('feed-savings', 'account', 'facc')).toMatchObject({ name: 'Savings', balanceCents: 5 });
    expect(await readAwaiting(a.store)).toEqual([]);
  });

  it('a space kept for the server to list again goes when the person deletes it here: nobody else has it', async () => {
    const { a, b } = await household(server);
    const night = server.backup();
    await a.repo.upsert('space', 's2', 's2', TRIP);
    await a.repo.upsert('account', 's2', 'acc2', { name: 'Trip cash' });
    await a.engine.syncAll();
    server.grant('s2', 'ben', 'contributor');
    await b.engine.syncAll();
    server.putBack(night);
    await b.engine.syncAll();
    expect(await readAwaiting(b.store)).toEqual([{ spaceId: 's2', name: 'Trip' }]);

    await b.repo.remove('space', 's2', 's2');
    server.requests = [];
    await b.engine.syncAll();

    expect(await b.store.get('space', 's2')).toBeUndefined();
    expect(await b.store.get('account', 'acc2')).toBeUndefined();
    expect(await b.db.outbox.count()).toBe(0);
    expect(await readAwaiting(b.store)).toEqual([]);
    expect(server.requests.filter((r) => r.endsWith('s2'))).toEqual([]);
  });

  it('two tabs: the one that does not hold the turn settles nothing and erases nothing, and settles in a later round', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    server.putBack(night);

    let free = false;
    const request = vi.fn(async (_name: string, _options: unknown, run: (lock: object | null) => unknown) => run(free ? {} : null));
    vi.stubGlobal('navigator', { locks: { request } });
    await a.engine.syncAll();

    expect(request).toHaveBeenCalledWith('munni-restore', { ifAvailable: true }, expect.any(Function));
    expect(await readRecovery(a.store)).toMatchObject({ pending: ['s1'] });
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();
    expect((await fieldsOf(a, 'category', 'c1'))?.name).toBe('Food');
    expect(await a.db.outbox.count()).toBe(0);

    free = true;
    await a.engine.syncAll();
    expect(await readRecovery(a.store)).toBeNull();
    expect(server.row('s1', 'category', 'c1')?.name).toBe('Food');
  });

  it('two tabs on one store that meet the put-back server in the same moment make one recovery of it', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Renamed' });
    for (const n of [1, 2, 3]) await a.repo.upsert('category', 's1', `c${n}`, { name: `Category ${n}` });
    await a.engine.syncAll();
    // the same store behind a second engine, as a second tab has it
    const tab = new SyncEngine(a.store, a.repo, server.for('ann'), 'annPhone-tab2');
    await tab.syncAll();
    server.putBack(night);
    let taken = false;
    const request = async (_name: string, _options: unknown, run: (lock: object | null) => unknown) => {
      if (taken) return run(null);
      taken = true;
      try {
        return await run({});
      } finally {
        taken = false;
      }
    };
    vi.stubGlobal('navigator', { locks: { request } });

    await Promise.all([a.engine.syncAll(), tab.syncAll()]);
    await a.engine.syncAll();
    await tab.syncAll();

    expect(a.engine.lastRoundOk()).toBe(true);
    expect(tab.lastRoundOk()).toBe(true);
    expect(await readRecovery(a.store)).toBeNull();
    expect(server.row('s1', 'account', 'acc1')?.name).toBe('Renamed');
    for (const n of [1, 2, 3]) expect(server.opsOf(`c${n}`)).toHaveLength(1);
    expect(await a.db.outbox.count()).toBe(0);
    expect(await readRestoredNotice(a.store)).toMatchObject({ sent: 4 });
  });

  it('a member who only reads sends nothing: what others wrote stays for them to bring back, what the server wrote goes back', async () => {
    const { a, b } = await household(server, 'reader');
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    server.write('s1', 'transaction', 'tx1', { accountId: 'acc1', amountCents: -500, date: '2026-12-20' });
    await b.engine.syncAll();
    expect(await b.store.countBySpace('transaction', 's1')).toBe(1);

    server.putBack(night);
    server.requests = [];
    await b.engine.syncAll();

    expect(server.requests.filter((r) => r.startsWith('ben push'))).toEqual([]);
    expect(await b.db.outbox.count()).toBe(0);
    expect((await fieldsOf(b, 'category', 'c1'))?.name).toBe('Food');
    expect(await b.store.countBySpace('transaction', 's1')).toBe(0);
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();

    await a.engine.syncAll();
    expect(server.row('s1', 'category', 'c1')?.name).toBe('Food');
  });

  it('a rollback is followed, not undone: nothing synced before comes back, the device goes back with the server, and what had not been sent waits for the person', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Renamed' });
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.repo.remove('category', 's1', 'c1');
    await a.repo.upsert('space', 's2', 's2', TRIP);
    await a.repo.upsert('account', 's2', 'acc2', { name: 'Trip cash' });
    await a.engine.syncAll();
    // made after the last sync: the server never had these
    await a.repo.upsert('account', 's1', 'acc1', { color: '#123' });
    await a.repo.upsert('category', 's1', 'c9', { name: 'Offline' });

    server.putBack(night, 'rollback');
    await a.engine.syncAll();

    expect(server.row('s1', 'account', 'acc1')).toMatchObject({ name: 'Current' });
    expect(server.row('s1', 'account', 'acc1')?.color).toBeUndefined();
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();
    expect(server.row('s1', 'category', 'c9')).toBeUndefined();
    expect(server.db.members.has('s2')).toBe(false);
    expect(await fieldsOf(a, 'account', 'acc1')).toMatchObject({ name: 'Current', color: '#123' });
    expect(await a.store.get('category', 'c1')).toBeUndefined();
    expect(await a.store.get('space', 's2')).toBeUndefined();
    expect(await a.store.get('account', 'acc2')).toBeUndefined();
    expect(await a.db.outbox.count()).toBe(0);
    expect(await readRecovery(a.store)).toBeNull();
    expect(await readRestoredNotice(a.store)).toMatchObject({ mode: 'rollback', sent: 0, taken: 2, removed: ['Trip'] });
  });

  it('a space its owner deleted after the backup is deleted again when the backup brings it back — unless the server was rolled back on purpose', async () => {
    const { a } = await household(server);
    await a.repo.upsert('space', 's2', 's2', TRIP);
    await a.repo.upsert('account', 's2', 'acc2', { name: 'Trip cash' });
    await a.engine.syncAll();
    const night = server.backup();
    await a.repo.remove('space', 's2', 's2');
    await a.engine.syncAll();
    await a.engine.syncAll();
    expect(server.db.erased.has('s2')).toBe(true);
    expect(await a.store.get('space', 's2')).toBeUndefined();
    expect(Object.keys(((await a.store.metaGet(DELETED_HERE_KEY))?.value as object) ?? {})).toEqual(['s2']);

    server.putBack(night);
    expect(server.db.members.get('s2')?.get('ann')).toBe('owner');
    await a.engine.syncAll();
    await a.engine.syncAll();

    expect(server.db.erased.has('s2')).toBe(true);
    expect(await a.store.get('space', 's2')).toBeUndefined();
    expect(await a.store.get('account', 'acc2')).toBeUndefined();
    expect(useEvicted.getState().evicted).toBeNull();

    // the same night once more: deleted once more
    server.putBack(night);
    await a.engine.syncAll();
    await a.engine.syncAll();
    expect(server.db.erased.has('s2')).toBe(true);
    expect(await a.store.get('space', 's2')).toBeUndefined();

    server.putBack(night, 'rollback');
    await a.engine.syncAll();
    await a.engine.syncAll();
    expect((await a.store.get('space', 's2'))?.name).toBe('Trip');
    expect(server.db.erased.has('s2')).toBe(false);
  });

  it('while a space still waits to be settled nothing is erased for being unlisted, and its place is given up with the old database', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('space', 's2', 's2', TRIP);
    await a.repo.upsert('account', 's2', 'acc2', { name: 'Trip cash' });
    await a.engine.syncAll();
    expect((await a.store.metaGet(cursorKey('s2')))?.value).toBeGreaterThan(0);

    server.putBack(night);
    server.snapshotCalls = 0;
    server.snapshotFailsAt = 1;
    await a.engine.syncAll();

    // Home could not be settled in this round; Trip, which the server no longer lists, is still whole
    expect(await readRecovery(a.store)).toMatchObject({ pending: ['s1'] });
    expect((await a.store.get('account', 'acc2'))?.name).toBe('Trip cash');
    expect((await a.store.get('account', 'acc1'))?.name).toBe('Current');
  });

  it('where the server stands with the access of the backup, the owner of a shared space is asked to look at it, and nobody else', async () => {
    const { a, b } = await household(server);
    const night = server.backup();
    server.putBack(night, 'recover', 'carried');
    await a.engine.syncAll();
    expect(await readRestoredNotice(a.store)).toBeNull();
    server.putBack(night, 'recover', 'as-of-backup');
    await a.engine.syncAll();
    await b.engine.syncAll();
    expect(await readRestoredNotice(a.store)).toMatchObject({ mode: 'recover', sent: 0, checkAccess: true });
    expect(await readRestoredNotice(b.store)).toBeNull();
  });

  it('#890: a restore that changed nothing here still leaves its notice for the person whose connection waits, and for nobody else', async () => {
    const { a, b } = await household(server);
    server.putBack(server.backup());
    server.held.set('ann', ['conn-bank']);
    await a.engine.syncAll();
    await b.engine.syncAll();
    expect(await readRestoredNotice(a.store)).toMatchObject({ mode: 'recover', sent: 0, kept: [], removed: [] });
    expect((await a.store.metaGet(HELD_CONNECTIONS_KEY))?.value).toEqual(['conn-bank']);
    expect(await readRestoredNotice(b.store)).toBeNull();
    expect(await b.store.metaGet(HELD_CONNECTIONS_KEY)).toBeUndefined();

    // kept on another device: the next round is how this one hears of it
    server.held.delete('ann');
    await a.engine.syncAll();
    expect(await a.store.metaGet(HELD_CONNECTIONS_KEY)).toBeUndefined();
  });

  describe('what was deleted stays deleted', () => {
    it('a device that only received the delete brings it back when the one that deleted never returns, and the record never stands on its screen in between', async () => {
      const { a, b } = await household(server);
      const night = server.backup();
      await a.repo.remove('account', 's1', 'acc1');
      await a.engine.syncAll();
      await b.engine.syncAll();
      expect((await fieldsOf(b, 'account', 'acc1'))?.deleted).toBe(1);

      server.putBack(night);
      const seen = new Set<number>();
      const putMany = b.store.putMany.bind(b.store);
      vi.spyOn(b.store, 'putMany').mockImplementation(async (entity, rows) => {
        for (const row of rows) if (row.id === 'acc1') seen.add(row.deleted as number);
        await putMany(entity, rows);
      });
      server.arriving = () => void fieldsOf(b, 'account', 'acc1').then((row) => seen.add(row?.deleted ?? -1));
      await b.engine.syncAll();
      await b.engine.syncAll();
      server.arriving = null;

      expect([...seen]).toEqual([1]);
      expect(server.row('s1', 'account', 'acc1')?.deleted).toBe(1);
      const fresh = device('benLaptop', 'ben', server);
      await fresh.engine.syncAll();
      expect((await fieldsOf(fresh, 'account', 'acc1'))?.deleted).toBe(1);
    });

    it('a device that came after the delete knows of it from the server’s rows, and is enough to bring it back', async () => {
      const { a } = await household(server);
      const night = server.backup();
      await a.repo.remove('account', 's1', 'acc1');
      await a.engine.syncAll();
      const later = device('annLaptop', 'ann', server);
      await later.engine.syncAll();

      server.putBack(night);
      await later.engine.syncAll();

      expect(server.row('s1', 'account', 'acc1')?.deleted).toBe(1);
    });

    it('set back on purpose, the record is back on every device, and none deletes it again by itself', async () => {
      const { a, b } = await household(server);
      const night = server.backup();
      await a.repo.remove('account', 's1', 'acc1');
      await a.engine.syncAll();
      await b.engine.syncAll();

      server.putBack(night, 'rollback');
      server.requests = [];
      for (let round = 0; round < 3; round++) for (const d of [a, b]) await d.engine.syncAll();

      for (const d of [a, b]) expect(await fieldsOf(d, 'account', 'acc1')).toMatchObject({ name: 'Current', deleted: 0 });
      expect(server.row('s1', 'account', 'acc1')?.deleted).toBe(0);
      expect(server.requests.filter((request) => request.includes(' push '))).toEqual([]);
    });

    it('a space brought back on purpose is not deleted by a later restore either: the note of its delete is gone', async () => {
      const { a } = await household(server);
      await a.repo.upsert('space', 's2', 's2', TRIP);
      await a.engine.syncAll();
      const night = server.backup();
      await a.repo.remove('space', 's2', 's2');
      await a.engine.syncAll();
      await a.engine.syncAll();
      expect(await a.store.metaGet(DELETED_HERE_KEY)).toBeDefined();

      server.putBack(night, 'rollback');
      await a.engine.syncAll();
      expect(await a.store.metaGet(DELETED_HERE_KEY)).toBeUndefined();
      server.putBack(night);
      await a.engine.syncAll();
      await a.engine.syncAll();
      expect(server.db.erased.has('s2')).toBe(false);
      expect((await a.store.get('space', 's2'))?.name).toBe('Trip');
    });

    it.each([
      ['recover', 'its owner’s', 'ann'],
      ['recover', 'a member’s', 'ben'],
      ['rollback', 'its owner’s', 'ann'],
      ['rollback', 'a member’s', 'ben'],
    ] as const)('a space deleted before the backup is not made again by a device that was away since, and leaves it: %s, %s device', async (mode, _whose, user) => {
      const { a } = await household(server);
      await a.repo.upsert('space', 's2', 's2', TRIP);
      await a.repo.upsert('account', 's2', 'acc2', { name: 'Trip cash' });
      await a.engine.syncAll();
      server.grant('s2', 'ben', 'contributor');
      const away = device('away', user, server);
      await away.engine.syncAll();
      await away.repo.upsert('account', 's2', 'acc2', { color: '#123' });
      await a.repo.remove('space', 's2', 's2');
      await a.engine.syncAll();
      expect(server.db.erased.has('s2')).toBe(true);
      server.putBack(server.backup(), mode);

      await away.engine.syncAll();
      await away.engine.syncAll();

      expect(server.db.members.has('s2')).toBe(false);
      expect(server.opsOf('acc2').some((op) => op.fields.color !== undefined)).toBe(false);
      expect(await away.store.get('space', 's2')).toBeUndefined();
      expect(await away.store.get('account', 'acc2')).toBeUndefined();
      expect(await readAwaiting(away.store)).toEqual([]);
      expect(await away.db.outbox.count()).toBe(0);
      expect(useEvicted.getState().evicted).toMatchObject({ spaceName: 'Trip', deleted: true });
    });
  });

  describe('a member who was taken out after the backup', () => {
    async function removed(): Promise<{ a: Device; b: Device; night: ReturnType<Server['backup']> }> {
      const { a, b } = await household(server);
      const night = server.backup();
      await b.repo.upsert('category', 's1', 'c1', { name: 'Ben’s' });
      await b.engine.syncAll();
      await a.engine.syncAll();
      server.revoke('s1', 'ben');
      await b.repo.upsert('category', 's1', 'c2', { name: 'Ben offline' });
      return { a, b, night };
    }

    it('stays out where the server carried that over: nothing their device still holds is sent, and the others’ devices are untouched', async () => {
      const { a, b, night } = await removed();
      server.putBack(night);
      server.revoke('s1', 'ben');
      server.requests = [];
      const before = await fieldsOf(a, 'account', 'acc1');
      for (let round = 0; round < 2; round++) await b.engine.syncAll();

      expect(server.requests.filter((request) => request.startsWith('ben push'))).toEqual([]);
      expect(server.opsOf('c2')).toEqual([]);
      expect(server.opsOf('c1')).toEqual([]);
      expect(await readAwaiting(b.store)).toEqual([{ spaceId: 's1', name: 'Home' }]);
      expect(await readRestoredNotice(b.store)).toMatchObject({ kept: ['Home'] });
      await a.engine.syncAll();
      expect(await fieldsOf(a, 'account', 'acc1')).toEqual(before);
      expect(await fieldsOf(a, 'category', 'c2')).toBeUndefined();
    });

    it('is refused, told and let go where the server says so only as their device sends', async () => {
      const { a, b, night } = await removed();
      server.putBack(night);
      // the server listed the space for them still, and has taken them out by the time the changes arrive
      server.arriving = (request) => {
        if (request === 'ben push s1') server.revoke('s1', 'ben');
      };
      await b.engine.syncAll();
      server.arriving = null;
      await b.engine.syncAll();

      expect(server.opsOf('c1')).toEqual([]);
      expect(server.opsOf('c2')).toEqual([]);
      expect(await b.store.get('space', 's1')).toBeUndefined();
      expect(await b.db.outbox.count()).toBe(0);
      expect(useEvicted.getState().evicted).toMatchObject({ spaceName: 'Home' });
      await a.engine.syncAll();
      expect((await fieldsOf(a, 'account', 'acc1'))?.name).toBe('Current');
      // Ann holds what Ben wrote while he was a member: that is hers to bring back
      expect(server.row('s1', 'category', 'c1')?.name).toBe('Ben’s');
    });
  });
});

describe('#829: what becomes of one row', () => {
  const stamp = (wallMs: number, deviceId: string) => encodeHlc({ wallMs, counter: 0, deviceId });
  const OLD = stamp(100, 'phone');
  const NEW = stamp(200, 'phone');
  const BANK = stamp(300, 'server');
  const local = (fields: Record<string, unknown>, fieldVersions: Record<string, string>) => ({ id: 'r1', spaceId: 's1', ...fields, fieldVersions, deleted: 0 as const });
  const held = (data: Record<string, unknown>, fieldVersions: Record<string, string>): SnapshotRow => ({ entity: 'account', entityId: 'r1', data, fieldVersions });
  const recover = { spaceId: 's1', mode: 'recover' as const, writable: true };

  it('a row in step with the server is left alone', () => {
    expect(settleRow('account', local({ name: 'A' }, { name: OLD }), held({ name: 'A' }, { name: OLD }), recover)).toEqual({ ops: [] });
  });

  it('fields of one write go back as one change, a field of another write as another, and a delete as a delete', () => {
    const row = local({ name: 'A', color: 'red', note: 'n' }, { name: NEW, color: NEW, note: OLD, [DELETED_FIELD]: stamp(400, 'phone') });
    const { ops, put, remove } = settleRow('account', row, held({ note: 'older' }, { note: stamp(50, 'phone') }), recover);
    expect(put).toBeUndefined();
    expect(remove).toBeUndefined();
    expect(ops.map((op) => [op.hlc, op.fields, op.deleted ?? false])).toEqual([
      [NEW, { name: 'A', color: 'red' }, false],
      [OLD, { note: 'n' }, false],
      [stamp(400, 'phone'), {}, true],
    ]);
    expect(new Set(ops.map((op) => op.opId)).size).toBe(3);
  });

  it('a change that still waits is the queue’s, and a field cleared here is sent as cleared', () => {
    const row = local({ name: 'A', note: undefined }, { name: NEW, note: OLD });
    const { ops } = settleRow('account', row, null, { ...recover, waiting: new Set([NEW]) });
    expect(ops.map((op) => op.fields)).toEqual([{ note: null }]);
  });

  it('a row only the server wrote leaves when the server has none of it; one a device wrote too is sent whole', () => {
    expect(settleRow('transaction', local({ amountCents: 5 }, { amountCents: BANK }), null, recover)).toEqual({ remove: true, ops: [] });
    const mixed = settleRow('transaction', local({ amountCents: 5, note: 'n' }, { amountCents: BANK, note: NEW }), null, recover);
    expect(mixed.remove).toBeUndefined();
    expect(mixed.ops.map((op) => op.fields)).toEqual([{ amountCents: 5 }, { note: 'n' }]);
  });

  it('what a device worked out right behind a write of the server follows the server as well', () => {
    const derived = `${BANK}~1a`;
    const { put, ops } = settleRow('transaction', local({ amountCents: 5, cents: 500 }, { amountCents: OLD, cents: derived }), held({ amountCents: 5 }, { amountCents: OLD }), recover);
    expect(ops).toEqual([]);
    expect(put).toMatchObject({ amountCents: 5, fieldVersions: { amountCents: OLD } });
    expect(put && 'cents' in put).toBe(false);
  });

  it('a delete the server made itself is taken back with the server’s row', () => {
    const { put } = settleRow('transaction', local({ amountCents: 5 }, { amountCents: OLD, [DELETED_FIELD]: BANK }), held({ amountCents: 5 }, { amountCents: OLD }), recover);
    expect(put).toMatchObject({ deleted: 0, fieldVersions: { amountCents: OLD } });
  });

  it('after a rollback a row goes back field by field, and a row the server no longer has leaves unless something of it still waits', () => {
    const back = { spaceId: 's1', mode: 'rollback' as const, writable: true };
    const row = local({ name: 'A', color: 'red' }, { name: NEW, color: stamp(500, 'phone') });
    expect(settleRow('account', row, held({ name: 'Before' }, { name: OLD }), { ...back, waiting: new Set([stamp(500, 'phone')]) }).put).toMatchObject({
      name: 'Before',
      color: 'red',
      fieldVersions: { name: OLD, color: stamp(500, 'phone') },
    });
    expect(settleRow('account', row, null, { ...back, waiting: new Set([stamp(500, 'phone')]) })).toEqual({ hold: true, ops: [] });
    expect(settleRow('account', row, null, back)).toEqual({ remove: true, ops: [] });
    // taken back by one restore and standing here for its held changes, it is not sent by the next
    expect(settleRow('account', row, null, { ...back, mode: 'recover', lacking: true })).toEqual({ ops: [] });
    expect(settleRow('account', row, null, { ...back, waiting: new Set([NEW, stamp(500, 'phone')]) })).toEqual({ ops: [] });
  });

  it('a rollback anywhere after the database a device knew decides, whatever came after it', () => {
    const restores = [
      { id: '20261201T000000Z-a', mode: 'recover' },
      { id: '20261210T000000Z-b', mode: 'rollback' },
      { id: '20261220T000000Z-c', mode: 'recover' },
    ];
    expect(modeFor(NO_GENERATION, restores)).toBe('rollback');
    expect(modeFor('20261201T000000Z-a', restores)).toBe('rollback');
    expect(modeFor('20261210T000000Z-b', restores)).toBe('recover');
    expect(modeFor('20261220T000000Z-c', [])).toBe('recover');
  });
});
