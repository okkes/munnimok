import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { useEvicted } from '@/app/evicted';
import { Repo } from '@/db/repo';
import { identityDbName } from '@/db/schema';
import { SqlStorageBackend } from '@/db/sqlBackend';
import { initSqlSchema } from '@/db/sqlSchema';
import { sqlJs, sqlJsExecutor } from '@/test/sqlJsExecutor';
import { Server, TRIP, device, forgetDevices, household } from '@/test/putBackServer';
import type { Device } from '@/test/putBackServer';
import { SyncHttpError } from './backend';
import { SyncEngine } from './engine';
import { beginRecovery, readAwaiting, readRecovery, readRestoredNotice, spaceSettled } from './generation';
import { countHeld, discardHeld, readHeldSpaces, sendHeld } from './heldChoice';
import { HlcClock } from './hlc';
import { heldKey, parkedKey, undoKey } from './purge';
import { flushOutbox } from './swSync';
import { readUnsavedUndone } from './spaceAccess';

vi.mock('@/lib/report', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('@/lib/perf', () => ({
  measure: (_name: string, fn: (span: unknown) => unknown) => fn({ setAttribute: () => undefined, setAttributes: () => undefined }),
}));

const heldOps = async (d: Device, spaceId = 's1'): Promise<{ entityId: string }[]> =>
  ((await d.store.metaGet(heldKey(spaceId)))?.value as { ops: { entityId: string }[] } | undefined)?.ops ?? [];
const pushesOf = (server: Server, user: string) => server.requests.filter((request) => request.startsWith(`${user} push`));

// on a phone a write that does not go through the set's own view waits for the set to end, and so for ever
describe('the same in a phone’s encrypted store', () => {
  it.each(['send', 'discard'] as const)('hold and %s end, each in one set', async (act) => {
    const SQL = await sqlJs();
    const executor = sqlJsExecutor(new SQL.Database());
    await initSqlSchema(executor);
    const store = new SqlStorageBackend(executor);
    const repo = new Repo(store, new HlcClock('phone'), { trackOutbox: true });
    await repo.upsert('space', 's1', 's1', TRIP);
    await repo.upsert('category', 's1', 'c1', { name: 'Offline' });
    await beginRecovery(store, { generation: 'g1', mode: 'rollback', roles: {}, checkAccess: false });
    expect(await store.outboxAll()).toEqual([]);
    expect(await countHeld(store)).toBe(0); // not before the space is settled
    await spaceSettled(store, 's1');
    expect(await countHeld(store)).toBe(2);
    if (act === 'send') {
      expect(await sendHeld(store, 's1')).toBe(true);
      expect(await store.outboxAll()).toHaveLength(2);
    } else {
      await discardHeld(store, 's1');
      expect(await store.outboxAll()).toEqual([]);
      expect((await store.metaGet(undoKey('s1')))?.value).toEqual(['space:s1', 'category:c1']);
    }
    expect(await countHeld(store)).toBe(0);
  });
});

describe('changes that were never sent, on a server that was set back on purpose', () => {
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

  /** Ann's phone after the server was set back: a colour, a new category and a change the server once refused, none of them ever sent */
  async function setBack(): Promise<{ a: Device; b: Device }> {
    const { a, b } = await household(server);
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Renamed' });
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c8', { name: 'Refused once' });
    const [refused] = await a.store.outboxBySpace('s1');
    await a.store.outboxDelete([refused.opId]);
    await a.store.metaPut(parkedKey('s1'), [{ ...refused, refusedFor: 'change-bytes' }]);
    await a.repo.upsert('account', 's1', 'acc1', { color: '#123' });
    await a.repo.upsert('category', 's1', 'c9', { name: 'Offline' });
    server.putBack(night, 'rollback');
    server.requests = [];
    return { a, b };
  }

  it('are kept on the device and on its screen, and nothing sends them: not a round, not "send again", not a later start, not another tab, not the worker', async () => {
    const { a } = await setBack();
    const before = server.db.ops.length;

    await a.engine.syncAll();
    await a.engine.syncAll();
    await a.engine.retryRefused();
    // the app started again, and a second tab on the same store
    for (const name of ['annPhone', 'annPhone-tab2']) {
      const again = new SyncEngine(a.store, a.repo, server.for('ann'), name, { access: a.access });
      await again.syncAll();
      await again.retryRefused();
      expect(again.lastRoundOk()).toBe(true);
    }

    expect(server.db.ops).toHaveLength(before);
    expect(pushesOf(server, 'ann')).toEqual([]);
    expect(await a.db.outbox.count()).toBe(0);
    expect(await a.store.metaGet(parkedKey('s1'))).toBeUndefined();
    expect((await heldOps(a)).map((op) => op.entityId).sort()).toEqual(['acc1', 'c8', 'c9']);
    // what the person left stands on the screen; what had been synced follows the server
    expect(await a.store.get('account', 'acc1')).toMatchObject({ name: 'Current', color: '#123' });
    expect((await a.store.get('category', 'c9'))?.name).toBe('Offline');
    expect((await a.store.get('category', 'c8'))?.name).toBe('Refused once');
    expect(await readRecovery(a.store)).toBeNull();
    expect(await readRestoredNotice(a.store)).toMatchObject({ mode: 'rollback' });
  });

  it('a device whose first round after it is cut off holds them already: the queue is empty before the first space is settled', async () => {
    const { a } = await setBack();
    server.snapshotCalls = 0;
    server.snapshotFailsAt = 1;
    await a.engine.syncAll();
    expect(await readRecovery(a.store)).toMatchObject({ pending: ['s1'], mode: 'rollback' });
    expect(await a.db.outbox.count()).toBe(0);
    expect(await heldOps(a)).toHaveLength(3);

    await a.engine.syncAll();
    expect(await readRecovery(a.store)).toBeNull();
    expect(await heldOps(a)).toHaveLength(3);
    expect(pushesOf(server, 'ann')).toEqual([]);
  });

  it('a change waiting for a row the server no longer has keeps the whole row here', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.repo.upsert('category', 's1', 'c2', { name: 'Travel' });
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c1', { color: '#f00' });

    server.putBack(night, 'rollback');
    await a.engine.syncAll();

    expect(await a.store.get('category', 'c1')).toMatchObject({ name: 'Food', color: '#f00' });
    expect(await a.store.get('category', 'c2')).toBeUndefined();
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();
    expect(await heldOps(a)).toHaveLength(1);
  });

  it('a change made after the server was set back is sent as ever, also on a row with held changes: only its own fields go', async () => {
    const { a, b } = await setBack();
    await a.engine.syncAll();
    await a.repo.upsert('account', 's1', 'acc1', { balanceCents: 777 });
    await a.engine.syncAll();

    expect(server.row('s1', 'account', 'acc1')).toMatchObject({ name: 'Current', balanceCents: 777 });
    expect(server.row('s1', 'account', 'acc1')?.color).toBeUndefined();
    expect(await heldOps(a)).toHaveLength(3);
    await b.engine.syncAll();
    expect((await b.store.get('account', 'acc1'))?.color).toBeUndefined();
  });

  describe('a later change to a row the server does not have', () => {
    /** c9 was made offline and never sent; c1 had been synced, was taken back by the server and has a held colour */
    async function held(): Promise<{ a: Device; b: Device }> {
      const { a, b } = await household(server);
      const night = server.backup();
      await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
      await a.engine.syncAll();
      await a.repo.upsert('category', 's1', 'c1', { color: '#f00' });
      await a.repo.upsert('category', 's1', 'c9', { name: 'Offline' });
      server.putBack(night, 'rollback');
      await a.engine.syncAll();
      await b.engine.syncAll();
      return { a, b };
    }
    const rowsListed = async (d: Device) => (await readHeldSpaces(d.store)).flatMap((space) => space.changes.map((change) => change.key)).sort();

    it.each(['c9', 'c1'])('is held with it (%s): no part of a row reaches the server, and the person still sees one row', async (id) => {
      const { a, b } = await held();
      const listed = await readHeldSpaces(a.store);
      await a.repo.upsert('category', 's1', id, { icon: 'cart' });
      // a row the server has goes up as ever, in the same round
      await a.repo.upsert('account', 's1', 'acc1', { color: '#0a0' });
      await a.engine.syncAll();
      await b.engine.syncAll();

      expect(server.row('s1', 'category', id)).toBeUndefined();
      expect(await b.store.get('category', id)).toBeUndefined();
      expect((await b.store.get('account', 'acc1'))?.color).toBe('#0a0');
      expect(await a.db.outbox.count()).toBe(0);
      // the list is of changes from before: its times stay
      expect(await readHeldSpaces(a.store)).toEqual(listed);
      expect(await a.store.get('category', id)).toMatchObject({ icon: 'cart' });

      await sendHeld(a.store, 's1');
      await a.engine.syncAll();
      await b.engine.syncAll();
      expect(server.row('s1', 'category', 'c9')?.name).toBe('Offline');
      expect(server.row('s1', 'category', 'c1')).toMatchObject({ name: 'Food', color: '#f00' });
      expect(server.row('s1', 'category', id)?.icon).toBe('cart');
      expect(await b.store.get('category', id)).toEqual(await a.store.get('category', id));
    });

    it.each([['send', true], ['discard', false]] as const)('made just before the person decides goes the way of the row: %s', async (_name, sends) => {
      const { a } = await held();
      await a.repo.upsert('category', 's1', 'c9', { icon: 'cart' });
      await (sends ? sendHeld : discardHeld)(a.store, 's1');
      if (!sends) {
        // gone at once: an edit of a row that only looked to be there would go up as part of one
        expect(await a.store.get('category', 'c9')).toBeUndefined();
        expect(await a.db.outbox.count()).toBe(0);
      }
      await a.engine.syncAll();
      if (sends) expect(server.row('s1', 'category', 'c9')).toMatchObject({ name: 'Offline', icon: 'cart' });
      else expect(server.opsOf('c9')).toEqual([]);
      expect((await a.store.get('category', 'c9'))?.icon).toBe(sends ? 'cart' : undefined);
    });

    it('made before the space was settled is held as well', async () => {
      const { a } = await household(server);
      const night = server.backup();
      await a.repo.upsert('category', 's1', 'c9', { name: 'Offline' });
      server.putBack(night, 'rollback');
      server.snapshotCalls = 0;
      server.snapshotFailsAt = 1;
      await a.engine.syncAll();
      expect(await readRecovery(a.store)).not.toBeNull();
      await a.repo.upsert('category', 's1', 'c9', { icon: 'cart' });
      await a.engine.syncAll();
      expect(server.opsOf('c9')).toEqual([]);
      expect(await rowsListed(a)).toEqual(['category:c9']);
    });

    it('is sent by no second tab and by no worker either', async () => {
      const a = device('annPhone', 'ann', server, identityDbName('user:held-later'));
      await a.repo.upsert('space', 's1', 's1', TRIP);
      await a.engine.syncAll();
      const night = server.backup();
      await a.repo.upsert('category', 's1', 'c9', { name: 'Offline' });
      server.putBack(night, 'rollback');
      await a.engine.syncAll();
      const session = { apiUrl: 'https://munni.test', identityKey: 'user:held-later', testSub: 'ann' };
      await a.repo.upsert('category', 's1', 'c9', { icon: 'cart' });
      expect(await flushOutbox({ session, backend: server.for('ann') })).toBe(0);
      await a.repo.upsert('category', 's1', 'c9', { color: '#0a0' });
      const tab = new SyncEngine(a.store, a.repo, server.for('ann'), 'annPhone-tab2', { access: a.access });
      await Promise.all([a.engine.syncAll(), tab.syncAll()]);
      expect(server.opsOf('c9')).toEqual([]);
      expect(await a.db.outbox.count()).toBe(0);
      expect(await heldOps(a)).toHaveLength(3);
    });

    it('a delete of it leaves nothing to send and nothing to ask', async () => {
      const { a } = await held();
      await a.repo.remove('category', 's1', 'c9');
      await a.engine.syncAll();
      expect(await rowsListed(a)).toEqual(['category:c1']);
      expect(await a.store.get('category', 'c9')).toBeUndefined();
      await a.repo.remove('category', 's1', 'c1');
      await a.engine.syncAll();
      expect(await readHeldSpaces(a.store)).toEqual([]);
      expect(await a.store.metaGet(heldKey('s1'))).toBeUndefined();
      expect(await a.db.outbox.count()).toBe(0);
      expect([...server.opsOf('c9'), ...server.opsOf('c1')]).toEqual([]);
    });
  });

  it('send: they go up with the next round under their own stamps, the whole row where the server has it no longer, and other members see them only then', async () => {
    const { a, b } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c1', { color: '#f00' });
    await a.repo.upsert('account', 's1', 'acc1', { color: '#123', name: 'Ann’s name' });
    const madeAt = (await a.store.get('account', 'acc1'))?.fieldVersions.color;
    server.putBack(night, 'rollback');
    await a.engine.syncAll();
    await b.engine.syncAll();
    // Ben names it after her: his is the newer word
    await b.repo.upsert('account', 's1', 'acc1', { name: 'Ben’s name' });
    await b.engine.syncAll();
    expect((await b.store.get('account', 'acc1'))?.color).toBeUndefined();
    expect(await b.store.get('category', 'c1')).toBeUndefined();
    expect(await b.store.metaGet(heldKey('s1'))).toBeUndefined();

    expect(await readHeldSpaces(a.store)).toMatchObject([{ spaceId: 's1', name: 'Home', sendable: true, leaves: false, changes: [{ entity: 'account' }, { entity: 'category' }] }]);
    expect(await sendHeld(a.store, 's1')).toBe(true);
    expect(await a.store.metaGet(heldKey('s1'))).toBeUndefined();
    await a.engine.syncAll();
    await b.engine.syncAll();
    await a.engine.syncAll();

    expect(server.row('s1', 'category', 'c1')).toMatchObject({ name: 'Food', color: '#f00' });
    expect(server.row('s1', 'account', 'acc1')).toMatchObject({ name: 'Ben’s name', color: '#123' });
    expect(server.row('s1', 'account', 'acc1')?.fieldVersions.color).toBe(madeAt);
    for (const [entity, id] of [['account', 'acc1'], ['category', 'c1']] as const) expect(await a.store.get(entity, id)).toEqual(await b.store.get(entity, id));
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('discard: the rows follow the server, field by field or gone with it, and stand as on every other device', async () => {
    const { a, b } = await setBack();
    await a.engine.syncAll();
    await b.engine.syncAll();
    // an ordinary change since, still waiting, is no part of what is let go
    await a.repo.upsert('account', 's1', 'acc1', { balanceCents: 777 });

    await discardHeld(a.store, 's1');
    expect(await a.store.metaGet(heldKey('s1'))).toBeUndefined();
    await a.engine.syncAll();
    await b.engine.syncAll();

    expect(await a.store.get('category', 'c9')).toBeUndefined();
    expect(await a.store.get('category', 'c8')).toBeUndefined();
    expect(await a.store.get('account', 'acc1')).toMatchObject({ name: 'Current', balanceCents: 777 });
    expect(await a.store.get('account', 'acc1')).toEqual(await b.store.get('account', 'acc1'));
    expect(await a.store.metaGet(undoKey('s1'))).toBeUndefined();
    expect(server.opsOf('c9')).toEqual([]);
  });

  it('discard takes a row off that the server had no longer, the fields it once had synced included; a held delete is let go like any change', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c1', { color: '#f00' });
    await a.repo.remove('account', 's1', 'acc1');
    server.putBack(night, 'rollback');
    await a.engine.syncAll();
    expect((await a.store.get('account', 'acc1'))?.deleted).toBe(1);
    expect(server.row('s1', 'account', 'acc1')?.deleted).toBe(0);

    await discardHeld(a.store, 's1');
    await a.engine.syncAll();
    expect(await a.store.get('category', 'c1')).toBeUndefined();
    expect(await a.store.get('account', 'acc1')).toMatchObject({ name: 'Current', deleted: 0 });
  });

  it.each([['send', sendHeld], ['discard', discardHeld]] as const)('%s cut in the middle leaves everything held', async (_name, act) => {
    const { a } = await setBack();
    await a.engine.syncAll();
    const held = await a.store.metaGet(heldKey('s1'));
    const rows = [await a.store.get('account', 'acc1'), await a.store.get('category', 'c9')];
    const cut = vi.spyOn(a.store, 'metaDelete').mockRejectedValue(new Error('the app was closed'));
    await expect(act(a.store, 's1')).rejects.toThrow('the app was closed');
    cut.mockRestore();
    expect(await a.store.metaGet(heldKey('s1'))).toEqual(held);
    expect([await a.store.get('account', 'acc1'), await a.store.get('category', 'c9')]).toEqual(rows);
    expect(await a.db.outbox.count()).toBe(0);
    expect(await a.store.metaGet(undoKey('s1'))).toBeUndefined();
  });

  it('a second time adds to what is held; a server put back after a fault leaves it held and sends nothing the first took back', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c1', { color: '#f00' });
    server.putBack(night, 'rollback');
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c9', { name: 'Offline' });
    server.putBack(night, 'rollback');
    await a.engine.syncAll();
    expect((await heldOps(a)).map((op) => op.entityId).sort()).toEqual(['c1', 'c9']);

    server.putBack(night, 'recover');
    server.requests = [];
    await a.engine.syncAll();
    await a.engine.syncAll();
    expect(pushesOf(server, 'ann')).toEqual([]);
    expect(await heldOps(a)).toHaveLength(2);
    expect(await a.store.get('category', 'c1')).toMatchObject({ name: 'Food', color: '#f00' });

    expect(await sendHeld(a.store, 's1')).toBe(true);
    await a.engine.syncAll();
    expect(server.row('s1', 'category', 'c1')).toMatchObject({ name: 'Food', color: '#f00' });
    expect(server.row('s1', 'category', 'c9')?.name).toBe('Offline');
  });

  it('a change made before the space was settled, on a row the server no longer has, is held too', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    server.putBack(night, 'rollback');
    server.snapshotCalls = 0;
    server.snapshotFailsAt = 1;
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c1', { color: '#f00' });
    await a.repo.upsert('category', 's1', 'c7', { name: 'New since' });
    await a.engine.syncAll();

    expect((await heldOps(a)).map((op) => op.entityId)).toEqual(['c1']);
    expect(await a.store.get('category', 'c1')).toMatchObject({ name: 'Food', color: '#f00' });
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();
    // a new row since then is an ordinary one
    expect(server.row('s1', 'category', 'c7')?.name).toBe('New since');
  });

  it('the worker, which sends the queue with the app closed, finds nothing to send either', async () => {
    const a = device('annPhone', 'ann', server, identityDbName('user:held-worker'));
    await a.repo.upsert('space', 's1', 's1', TRIP);
    await a.engine.syncAll();
    const night = server.backup();
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Offline' });
    await a.repo.upsert('space', 's5', 's5', { ...TRIP, name: 'Made offline' });
    server.putBack(night, 'rollback');
    await a.engine.syncAll();
    // an ordinary change in a space the server does not have waits with the rest of it
    await a.repo.upsert('account', 's5', 'acc5', { name: 'Later' });
    server.requests = [];

    const session = { apiUrl: 'https://munni.test', identityKey: 'user:held-worker', testSub: 'ann' };
    expect(await flushOutbox({ session, backend: server.for('ann') })).toBe(0);
    expect(pushesOf(server, 'ann')).toEqual([]);
    expect(await a.db.outbox.count()).toBe(1);
  });

  describe('a space the set-back server does not have', () => {
    async function trip(): Promise<{ a: Device; b: Device }> {
      const { a, b } = await household(server);
      const night = server.backup();
      await a.repo.upsert('space', 's2', 's2', TRIP);
      await a.repo.upsert('account', 's2', 'acc2', { name: 'Trip cash' });
      await a.engine.syncAll();
      server.grant('s2', 'ben', 'contributor');
      await b.engine.syncAll();
      await a.repo.upsert('category', 's2', 'c2', { name: 'Ann offline' });
      await b.repo.upsert('category', 's2', 'c3', { name: 'Ben offline' });
      server.putBack(night, 'rollback');
      server.requests = [];
      return { a, b };
    }

    it('stays for the changes held in it, round after round, with nothing asked about it; sent, its owner’s device makes it again', async () => {
      const { a } = await trip();
      await a.engine.syncAll();
      server.requests = [];
      for (let round = 0; round < 3; round++) await a.engine.syncAll();
      expect(server.requests.filter((request) => request.endsWith('s2'))).toEqual([]);
      expect((await a.store.get('space', 's2'))?.name).toBe('Trip');
      expect((await a.store.get('category', 'c2'))?.name).toBe('Ann offline');
      // everything else of it went with the server
      expect(await a.store.get('account', 'acc2')).toBeUndefined();
      expect(await readHeldSpaces(a.store)).toMatchObject([{ spaceId: 's2', name: 'Trip', sendable: true, leaves: true }]);
      expect(useEvicted.getState().evicted).toBeNull();

      expect(await sendHeld(a.store, 's2')).toBe(true);
      await a.engine.syncAll();
      expect(server.db.members.get('s2')).toEqual(new Map([['ann', 'owner']]));
      expect(server.row('s2', 'space', 's2')).toMatchObject(TRIP);
      expect(server.row('s2', 'category', 'c2')?.name).toBe('Ann offline');
      expect(server.row('s2', 'account', 'acc2')).toBeUndefined();
    });

    it('discarded, it leaves the device', async () => {
      const { a } = await trip();
      await a.engine.syncAll();
      await discardHeld(a.store, 's2');
      expect(await a.store.get('space', 's2')).toBeUndefined();
      expect(await a.store.get('category', 'c2')).toBeUndefined();
      await a.engine.syncAll();
      expect(server.db.members.has('s2')).toBe(false);
      expect(await readHeldSpaces(a.store)).toEqual([]);
    });

    it('a change made in it before it was settled is held as well: the space is not taken from under it', async () => {
      const { a } = await household(server);
      const night = server.backup();
      await a.repo.upsert('space', 's2', 's2', TRIP);
      await a.engine.syncAll();
      server.putBack(night, 'rollback');
      // the device has taken the new server's word, and loses the connection before any space is settled
      let cut = false;
      server.arriving = (request) => {
        if (request !== 'ann heads') return;
        if (cut) {
          server.arriving = null;
          throw new TypeError('connection lost');
        }
        cut = true;
      };
      await a.engine.syncAll();
      expect(await readRecovery(a.store)).toMatchObject({ pending: ['s1', 's2'] });
      await a.repo.upsert('category', 's2', 'c2', { name: 'In between' });
      await a.engine.syncAll();

      expect((await a.store.get('category', 'c2'))?.name).toBe('In between');
      expect(await readHeldSpaces(a.store)).toMatchObject([{ spaceId: 's2', sendable: true, leaves: true, changes: [{ entity: 'category' }] }]);
      expect(await a.db.outbox.count()).toBe(0);
      expect(server.db.members.has('s2')).toBe(false);
    });

    it('another person’s is not made anybody else’s: a member’s changes wait until the server has the space for them', async () => {
      const { a, b } = await trip();
      await b.engine.syncAll();
      expect(await readHeldSpaces(b.store)).toMatchObject([{ spaceId: 's2', sendable: false, leaves: true }]);
      expect(await sendHeld(b.store, 's2')).toBe(false);
      await b.engine.syncAll();
      expect(server.db.members.has('s2')).toBe(false);
      expect((await b.store.get('category', 'c3'))?.name).toBe('Ben offline');

      await a.engine.syncAll();
      await sendHeld(a.store, 's2');
      await a.engine.syncAll();
      server.grant('s2', 'ben', 'contributor');
      await b.engine.syncAll();
      expect(server.row('s2', 'category', 'c3')).toBeUndefined();
      expect(await readHeldSpaces(b.store)).toMatchObject([{ spaceId: 's2', sendable: true, leaves: false }]);
      // the server has the space itself again: a change to it is an ordinary one
      await b.repo.upsert('space', 's2', 's2', { name: 'Trip 2' });
      await b.engine.syncAll();
      expect(server.row('s2', 'space', 's2')?.name).toBe('Trip 2');
      expect(await sendHeld(b.store, 's2')).toBe(true);
      await b.engine.syncAll();
      expect(server.row('s2', 'category', 'c3')?.name).toBe('Ben offline');
    });

    it('a space made here that the server never had is kept whole, and is made there once the person sends it', async () => {
      const { a } = await household(server);
      const night = server.backup();
      await a.repo.upsert('space', 's7', 's7', { ...TRIP, name: 'Made offline' });
      await a.repo.upsert('account', 's7', 'acc7', { name: 'Cash' });
      server.putBack(night, 'rollback');
      await a.engine.syncAll();
      await a.engine.syncAll();
      expect(server.db.members.has('s7')).toBe(false);
      expect((await a.store.get('account', 'acc7'))?.name).toBe('Cash');

      await sendHeld(a.store, 's7');
      await a.engine.syncAll();
      expect(server.row('s7', 'space', 's7')?.name).toBe('Made offline');
      expect(server.row('s7', 'account', 'acc7')?.name).toBe('Cash');
    });

    it('deleted here by the person, it goes with what was held in it', async () => {
      const { a } = await trip();
      await a.engine.syncAll();
      await a.repo.remove('space', 's2', 's2');
      await a.engine.syncAll();
      expect(await a.store.get('space', 's2')).toBeUndefined();
      expect(await a.store.metaGet(heldKey('s2'))).toBeUndefined();
      expect(await a.db.outbox.count()).toBe(0);
    });
  });

  it('in a space an earlier restore lost, only the held changes are let go: the rest of it is the one copy there is', async () => {
    const { a, b } = await household(server);
    const night = server.backup();
    await a.repo.upsert('space', 's2', 's2', TRIP);
    await a.repo.upsert('account', 's2', 'acc2', { name: 'Trip cash' });
    await a.engine.syncAll();
    server.grant('s2', 'ben', 'contributor');
    await b.engine.syncAll();
    server.putBack(night);
    await b.engine.syncAll();
    expect(await readAwaiting(b.store)).toHaveLength(1);
    await b.repo.upsert('account', 's2', 'acc2', { name: 'Ben offline' });
    server.putBack(night, 'rollback');
    await b.engine.syncAll();
    expect(await b.db.outbox.count()).toBe(0);
    expect(await readHeldSpaces(b.store)).toMatchObject([{ spaceId: 's2', sendable: false, leaves: false }]);
    expect(await readRestoredNotice(b.store)).toMatchObject({ mode: 'rollback' });

    await discardHeld(b.store, 's2');
    await b.engine.syncAll();
    expect((await b.store.get('space', 's2'))?.name).toBe('Trip');
    expect(await b.store.get('account', 'acc2')).toBeDefined();

    server.grant('s2', 'ben', 'contributor');
    server.write('s2', 'account', 'acc2', { name: 'As the server has it' });
    await b.engine.syncAll();
    expect((await b.store.get('account', 'acc2'))?.name).toBe('As the server has it');
    expect(server.opsOf('acc2').filter((op) => op.fields.name === 'Ben offline')).toEqual([]);
  });

  it('a person who only reads the space has nothing to decide: what was queued is undone and said, and nothing is sent', async () => {
    const { b } = await household(server, 'reader');
    const night = server.backup();
    server.grant('s1', 'ben', 'contributor');
    await b.engine.syncAll();
    await b.repo.upsert('account', 's1', 'acc1', { color: '#123' });
    server.putBack(night, 'rollback');
    server.requests = [];
    await b.engine.syncAll();

    expect(pushesOf(server, 'ben')).toEqual([]);
    expect(await b.store.metaGet(heldKey('s1'))).toBeUndefined();
    expect((await b.store.get('account', 'acc1'))?.color).toBeUndefined();
    expect(await readUnsavedUndone(b.store)).toMatchObject([{ spaceId: 's1', count: 1 }]);
  });

  it('a person who may no longer write when they send: the server takes nothing, and they are told as for any such change', async () => {
    const { b } = await household(server);
    const night = server.backup();
    await b.repo.upsert('account', 's1', 'acc1', { color: '#123' });
    server.putBack(night, 'rollback');
    await b.engine.syncAll();
    expect(await heldOps(b)).toHaveLength(1);
    server.grant('s1', 'ben', 'reader');
    await b.engine.syncAll();
    // the role alone ends no hold
    expect(await heldOps(b)).toHaveLength(1);

    await sendHeld(b.store, 's1');
    await b.engine.syncAll();
    expect(server.row('s1', 'account', 'acc1')?.color).toBeUndefined();
    expect(await readUnsavedUndone(b.store)).toMatchObject([{ spaceId: 's1', count: 1 }]);
    expect(await b.db.outbox.count()).toBe(0);
  });

  it('a held change the server turns down once sent lands with the refused ones', async () => {
    const { a } = await setBack();
    await a.engine.syncAll();
    const transport = server.for('ann');
    const push = transport.push.bind(transport);
    transport.push = async (spaceId, clientId, ops) => {
      if (ops.some((op) => op.entityId === 'c9')) throw new SyncHttpError(400);
      return push(spaceId, clientId, ops);
    };
    const engine = new SyncEngine(a.store, a.repo, transport, 'annPhone', { access: a.access });
    await sendHeld(a.store, 's1');
    await engine.syncAll();
    expect(((await a.store.metaGet(parkedKey('s1')))?.value as { entityId: string }[]).map((op) => op.entityId)).toEqual(['c9']);
    expect(server.row('s1', 'account', 'acc1')?.color).toBe('#123');
  });

  it('a person taken out of the space, or a space erased, takes what was held in it along', async () => {
    const { b } = await household(server);
    const night = server.backup();
    await b.repo.upsert('account', 's1', 'acc1', { color: '#123' });
    server.putBack(night, 'rollback');
    await b.engine.syncAll();
    expect(await heldOps(b)).toHaveLength(1);
    server.revoke('s1', 'ben');
    await b.engine.syncAll();
    expect(await b.store.get('account', 'acc1')).toBeUndefined();
    expect(await b.store.metaGet(heldKey('s1'))).toBeUndefined();
  });

  it.each([['before', true], ['after', false]])('a tab that was still offering refused changes when the other took the server’s word puts nothing back in the list: %s its last answer', async (_when, first) => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c8', { name: 'One' });
    await a.repo.upsert('category', 's1', 'c9', { name: 'Two' });
    const ops = await a.store.outboxBySpace('s1');
    await a.store.outboxDelete(ops.map((op) => op.opId));
    await a.store.metaPut(parkedKey('s1'), ops);
    const slow = server.for('ann');
    const push = slow.push.bind(slow);
    let offered = 0;
    slow.push = async (spaceId, clientId, sent) => {
      offered += 1;
      // the other tab meets the set-back server first and holds everything
      const other = async () => {
        server.putBack(night, 'rollback');
        await a.engine.syncAll();
      };
      if (offered === 2 && first) await other();
      const answer = await push(spaceId, clientId, sent);
      if (offered === 2 && !first) await other();
      return answer;
    };
    const tab = new SyncEngine(a.store, a.repo, slow, 'annPhone-tab2', { access: a.access });
    await tab.syncAll();
    await tab.syncAll();

    expect(offered).toBe(2);
    expect(await a.store.metaGet(parkedKey('s1'))).toBeUndefined();
    expect(await heldOps(a)).toHaveLength(2);
    expect(server.opsOf('c8')).toEqual([]);
    expect(server.opsOf('c9')).toEqual([]);
  });
});
