import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { useEvicted } from '@/app/evicted';
import { GenerationMovedError, SPACE_DELETED, SyncHttpError } from './backend';
import type { PullResult, PushResult, ServerRestore, SnapshotPage, SpaceHead, SyncBackend } from './backend';
import { cursorKey } from './drain';
import { SyncEngine } from './engine';
import { DELETED_HERE_KEY, GENERATION_KEY, NO_GENERATION, modeFor, readAwaiting, readRecovery, readRestoredNotice } from './generation';
import { HlcClock, encodeHlc } from './hlc';
import { DELETED_FIELD, applyOp } from './merge';
import type { Op, SnapshotRow, SyncEnvelope } from './merge';
import { resentOpId, settleRow } from './recovery';
import { SpaceAccess } from './spaceAccess';
import type { SpaceRole } from './spaceAccess';

vi.mock('@/lib/report', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('@/lib/perf', () => ({
  measure: (_name: string, fn: (span: unknown) => unknown) => fn({ setAttribute: () => undefined, setAttributes: () => undefined }),
}));

type ServerRow = Record<string, unknown> & SyncEnvelope;

/** everything a backup holds: the rows, the log, who may do what, and the restores it has been through */
interface Database {
  ops: (Op & { seq: number })[];
  rows: Map<string, Map<string, ServerRow>>;
  seen: Set<string>;
  seq: number;
  members: Map<string, Map<string, SpaceRole>>;
  erased: Set<string>;
  restores: ServerRestore[];
}

const rowKey = (entity: string, entityId: string) => `${entity}:${entityId}`;

// a server that can be put back to a backup, as deploy/nas/restore.sh does it: the night's database with one more
// restore row in it. It keeps to the real one's rules: an unknown space is made by its first push and is the pusher's,
// a feed is never made by a push, and a request that names another database is refused before anything of it is kept
class Server {
  db: Database = { ops: [], rows: new Map(), seen: new Set(), seq: 0, members: new Map(), erased: new Set(), restores: [] };
  private restored = 0;
  snapshotPage = 100;
  /** the snapshot request with this number (from 1) fails once, like a connection that drops */
  snapshotFailsAt: number | null = null;
  snapshotCalls = 0;
  /** every request that was let in: "who verb space" */
  requests: string[] = [];
  /** false: no snapshot is offered, as to someone who reads a feed up to a point */
  snapshots = true;
  /** runs as a request arrives, before the server looks at it */
  arriving: ((request: string) => void) | null = null;

  generation(): string {
    return this.db.restores.at(-1)?.id ?? NO_GENERATION;
  }

  backup(): Database {
    return structuredClone(this.db);
  }

  putBack(night: Database, mode: 'recover' | 'rollback' = 'recover'): void {
    this.db = structuredClone(night);
    this.db.restores.push({ id: `20261226T0000${String(++this.restored).padStart(2, '0')}Z-night`, mode });
  }

  grant(spaceId: string, user: string, role: SpaceRole): void {
    this.db.members.set(spaceId, new Map(this.db.members.get(spaceId) ?? []).set(user, role));
  }

  row(spaceId: string, entity: string, entityId: string): ServerRow | undefined {
    return this.db.rows.get(spaceId)?.get(rowKey(entity, entityId));
  }

  opsOf(entityId: string): Op[] {
    return this.db.ops.filter((op) => op.entityId === entityId);
  }

  head(spaceId: string): number {
    return Math.max(0, ...this.db.ops.filter((op) => op.spaceId === spaceId).map((op) => op.seq));
  }

  apply(ops: readonly Op[]): void {
    for (const op of ops) {
      if (this.db.seen.has(op.opId)) continue;
      this.db.seen.add(op.opId);
      const rows = this.db.rows.get(op.spaceId) ?? new Map<string, ServerRow>();
      this.db.rows.set(op.spaceId, rows);
      rows.set(rowKey(op.entity, op.entityId), applyOp(rows.get(rowKey(op.entity, op.entityId)) ?? null, op).row);
      this.db.ops.push({ ...op, seq: ++this.db.seq });
    }
  }

  /** the server's own write, as a bank's payment arrives: stamped by the server, under an id of its own making */
  write(spaceId: string, entity: string, entityId: string, fields: Record<string, unknown>, deleted = false): void {
    const hlc = encodeHlc({ wallMs: tick(), counter: 0, deviceId: 'server' });
    this.apply([{ opId: `server-${hlc}-${entityId}`, spaceId, entity, entityId, fields, hlc, ...(deleted ? { deleted } : {}) }]);
  }

  for(user: string): Transport {
    return new Transport(this, user);
  }
}

class Transport implements SyncBackend {
  private expected: string | null = null;
  private named: string | null = null;

  constructor(
    private readonly server: Server,
    private readonly user: string,
  ) {}

  expect(generation: string | null): void {
    this.expected = generation;
  }

  generation(): string | null {
    return this.named;
  }

  async restores(): Promise<ServerRestore[]> {
    return structuredClone(this.server.db.restores);
  }

  private answer(verb: string, spaceId = ''): void {
    this.server.arriving?.(`${this.user} ${verb} ${spaceId}`.trim());
    const current = this.server.generation();
    this.named = current;
    if (this.expected !== null && this.expected !== current) throw new GenerationMovedError(current);
    this.server.requests.push(`${this.user} ${verb} ${spaceId}`.trim());
  }

  private role(spaceId: string): SpaceRole {
    if (this.server.db.erased.has(spaceId)) throw new SyncHttpError(403, undefined, SPACE_DELETED);
    const role = this.server.db.members.get(spaceId)?.get(this.user);
    if (!role) throw new SyncHttpError(403);
    return role;
  }

  async push(spaceId: string, _clientId: string, ops: Op[]): Promise<PushResult> {
    this.answer('push', spaceId);
    const { db } = this.server;
    if (!db.members.has(spaceId) && !db.erased.has(spaceId) && !spaceId.startsWith('feed-')) db.members.set(spaceId, new Map([[this.user, 'owner']]));
    const role = this.role(spaceId);
    if (role === 'reader') throw new SyncHttpError(403);
    this.server.apply(ops);
    if (role === 'owner' && ops.some((op) => op.entity === 'space' && op.deleted)) {
      db.erased.add(spaceId);
      db.members.delete(spaceId);
    }
    return { lastSeq: this.server.head(spaceId) };
  }

  async pull(spaceId: string, since: number): Promise<PullResult> {
    this.answer('pull', spaceId);
    this.role(spaceId);
    const ops = this.server.db.ops.filter((op) => op.spaceId === spaceId && op.seq > since);
    return { ops, latestSeq: this.server.head(spaceId), nextSince: ops.at(-1)?.seq ?? since };
  }

  async snapshot(spaceId: string, after?: string): Promise<SnapshotPage | null> {
    this.answer('snapshot', spaceId);
    this.role(spaceId);
    if (!this.server.snapshots) return null;
    if (++this.server.snapshotCalls === this.server.snapshotFailsAt) {
      this.server.snapshotFailsAt = null;
      throw new TypeError('connection lost');
    }
    const rows = this.server.db.rows.get(spaceId) ?? new Map<string, ServerRow>();
    const keys = [...rows.keys()].filter((key) => after === undefined || key > after).sort((a, b) => (a < b ? -1 : 1));
    const page = keys.slice(0, this.server.snapshotPage);
    return {
      rows: page.map((key) => {
        const { fieldVersions, deleted: _deleted, ...data } = rows.get(key) as ServerRow;
        const at = key.indexOf(':');
        return { entity: key.slice(0, at), entityId: key.slice(at + 1), data, fieldVersions };
      }),
      latestSeq: this.server.head(spaceId),
      next: page.length < keys.length ? (page.at(-1) as string) : null,
    };
  }

  async listSpaces(): Promise<string[]> {
    return (await this.heads()).map((head) => head.spaceId);
  }

  async heads(): Promise<SpaceHead[]> {
    this.answer('heads');
    return [...this.server.db.members]
      .filter(([, members]) => members.has(this.user))
      .map(([spaceId, members]) => ({ spaceId, latestSeq: this.server.head(spaceId), role: members.get(this.user) as string }));
  }
}

// one clock for every device and the server: a later write is later wherever it was made
let wall = 1_000_000;
const tick = () => ++wall;
let dbCounter = 0;
const dbs: MunniDB[] = [];

function device(name: string, user: string, server: Server) {
  const db = new MunniDB(`recovery_test_${name}_${dbCounter}`);
  dbs.push(db);
  const store = new DexieBackend(db);
  const access = new SpaceAccess(store);
  const repo = new Repo(store, new HlcClock(name, undefined, tick), { trackOutbox: true, readOnly: (spaceId: string) => access.isReadOnly(spaceId) });
  const engine = new SyncEngine(store, repo, server.for(user), name, { access });
  return { db, store, repo, engine };
}
type Device = ReturnType<typeof device>;

const HOME = { name: 'Home', kind: 'shared' as const, currency: 'EUR', periodType: 'month' as const, periodDay: 1 };
const TRIP = { ...HOME, name: 'Trip' };

/** Ann's space "Home" with one account, on her phone and on Ben's, who may write in it */
async function household(server: Server, ben: SpaceRole = 'contributor'): Promise<{ a: Device; b: Device }> {
  const a = device('annPhone', 'ann', server);
  await a.repo.upsert('space', 's1', 's1', HOME);
  await a.repo.upsert('account', 's1', 'acc1', { name: 'Current', balanceCents: 100 });
  await a.engine.syncAll();
  server.grant('s1', 'ben', ben);
  const b = device('benPhone', 'ben', server);
  await b.engine.syncAll();
  return { a, b };
}

const fieldsOf = async (d: Device, entity: 'account' | 'category', id: string) => (await d.store.get(entity, id)) as (Record<string, unknown> & SyncEnvelope) | undefined;

describe('#829: a server put back from a backup', () => {
  let server: Server;
  beforeEach(() => {
    dbCounter++;
    server = new Server();
    useEvicted.getState().clear();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 })));
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    while (dbs.length) await (dbs.pop() as MunniDB).delete();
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

    // Ben's phone: nothing asked about it (a push would have made the space his), nothing erased, and he is told
    expect(server.requests.filter((r) => r.startsWith('ben') && r.endsWith('s2'))).toEqual([]);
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

  it('a rollback is followed, not undone: nothing synced before comes back, the device goes back with the server, and only what still waited is sent', async () => {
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

    expect(server.row('s1', 'account', 'acc1')).toMatchObject({ name: 'Current', color: '#123' });
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();
    expect(server.row('s1', 'category', 'c9')?.name).toBe('Offline');
    expect(server.db.members.has('s2')).toBe(false);
    expect(await fieldsOf(a, 'account', 'acc1')).toMatchObject({ name: 'Current', color: '#123' });
    expect(await a.store.get('category', 'c1')).toBeUndefined();
    expect(await a.store.get('space', 's2')).toBeUndefined();
    expect(await a.store.get('account', 'acc2')).toBeUndefined();
    expect(await a.db.outbox.count()).toBe(0);
    expect(await readRecovery(a.store)).toBeNull();
    expect(await readRestoredNotice(a.store)).toMatchObject({ mode: 'rollback', sent: 0, taken: 2, removed: ['Trip'] });
  });

  it('a change that waited for a row the rollback took away goes with the row: it would arrive as a row of that one field', async () => {
    const { a } = await household(server);
    const night = server.backup();
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    await a.repo.upsert('category', 's1', 'c1', { color: '#f00' });

    server.putBack(night, 'rollback');
    await a.engine.syncAll();

    expect(await a.store.get('category', 'c1')).toBeUndefined();
    expect(await a.db.outbox.count()).toBe(0);
    expect(server.row('s1', 'category', 'c1')).toBeUndefined();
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

  it('after a rollback a row goes back field by field, and a row the server no longer has leaves unless all of it still waits', () => {
    const back = { spaceId: 's1', mode: 'rollback' as const, writable: true };
    const row = local({ name: 'A', color: 'red' }, { name: NEW, color: stamp(500, 'phone') });
    expect(settleRow('account', row, held({ name: 'Before' }, { name: OLD }), { ...back, waiting: new Set([stamp(500, 'phone')]) }).put).toMatchObject({
      name: 'Before',
      color: 'red',
      fieldVersions: { name: OLD, color: stamp(500, 'phone') },
    });
    expect(settleRow('account', row, null, { ...back, waiting: new Set([stamp(500, 'phone')]) })).toEqual({ remove: true, ops: [], dropQueued: true });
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
