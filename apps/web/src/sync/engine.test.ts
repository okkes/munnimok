import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { HlcClock, encodeHlc } from './hlc';
import { SCOPES_RETAKEN_KEY, SKIPPED_KINDS_KEY } from './skippedKinds';
import { applyOp } from './merge';
import type { Op, SyncEnvelope } from './merge';
import type { PullResult, PushResult, SnapshotPage, SpaceHead, SyncBackend } from './backend';
import { SPACE_DELETED, SPACE_UNBORN, SyncHttpError } from './backend';
import { reportError } from '@/lib/report';

vi.mock('@/lib/report', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
// pass-through measure that keeps every span's attributes by name, so a test reads what a round reported
const perfSpans = vi.hoisted(() => ({ attrs: new Map<string, Record<string, unknown>>() }));
vi.mock('@/lib/perf', () => ({
  measure: (name: string, fn: (span: unknown) => unknown) => {
    const attrs: Record<string, unknown> = {};
    perfSpans.attrs.set(name, attrs);
    return fn({
      setAttribute: (key: string, value: unknown) => {
        attrs[key] = value;
      },
      setAttributes: (values: Record<string, unknown>) => Object.assign(attrs, values),
    });
  },
}));
import { DEFAULT_PAUSE_MS, SyncEngine } from './engine';
import { PUSH_CHARS } from './push';
import { cursorKey, drainPull } from './drain';
import { openKey, scopeSettled } from './marks';
import { READABLE_FROM_KEY } from './readableFrom';
import { FEED_ATTENTION_KEY } from './feedAttention';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { useEvicted } from '@/app/evicted';
import type { AccountRow } from '@/db/types';
import { eventSpaceId } from '@/domain/eventIds';
import { SPACE_SCOPED } from './purge';
import { scopesLast } from './scopes';
import { SpaceAccess, SpaceReadOnlyError, readUnsavedUndone } from './spaceAccess';

class InMemoryServer implements SyncBackend {
  private ops: (Op & { seq: number })[] = [];
  private state = new Map<string, Record<string, unknown> & SyncEnvelope>();
  private seenOpIds = new Set<string>();
  private lastSeq = 0;
  forbiddenSpaces = new Set<string>();
  /** #615: erased by their owner's delete — every door answers 403 with the reason, and no list names them */
  erasedSpaces = new Set<string>();
  private denied(spaceId: string): void {
    if (this.erasedSpaces.has(spaceId)) throw new SyncHttpError(403, undefined, SPACE_DELETED);
    if (this.forbiddenSpaces.has(spaceId)) throw new SyncHttpError(403);
  }
  /** #306: reader role — push 403s while pull/list stay granted */
  readerSpaces = new Set<string>();
  rejectedSpaces = new Set<string>(); // 400s (a poisoned op) — never 403
  /** the pull (and the heads) answer with this status instead (429: the server's pause, 500: a fault) */
  pullStatus: number | null = null;
  /** a push answers with this status instead */
  pushStatus: number | null = null;
  retryAfterMs: number | undefined = undefined;
  headsCalls = 0;
  pulledSpaces: string[] = [];
  pushCalls: number[] = [];
  /** a push of more ops than this answers 413 — the stand-in for a body-size cap */
  maxOpsPerPush: number | null = null;
  /** every push REQUEST that arrived, denied ones included */
  pushAttempts: string[] = [];
  /** a limit of the server a push to this space (or to any, '*') runs into */
  limits = new Map<string, SyncHttpError>();

  async push(spaceId: string, _clientId: string, ops: Op[]): Promise<PushResult> {
    this.pushAttempts.push(spaceId);
    this.denied(spaceId);
    if (this.pushStatus !== null) throw new SyncHttpError(this.pushStatus, this.retryAfterMs);
    const refusal = this.limits.get(spaceId) ?? this.limits.get('*');
    if (refusal) throw refusal;
    if (this.readerSpaces.has(spaceId)) throw new SyncHttpError(403);
    if (this.rejectedSpaces.has(spaceId)) throw new SyncHttpError(400);
    if (this.maxOpsPerPush !== null && ops.length > this.maxOpsPerPush) throw new SyncHttpError(413);
    // an event's scope takes no link to a space this server has not seen: nothing of the push is kept
    const known = new Set(this.ops.map((o) => o.spaceId));
    if (spaceId.startsWith('ev-') && ops.some((op) => op.entity === 'eventSpace' && typeof op.fields.linkedSpaceId === 'string' && !known.has(op.fields.linkedSpaceId))) {
      throw new SyncHttpError(409, undefined, SPACE_UNBORN);
    }
    this.pushCalls.push(ops.length);
    for (const op of ops) {
      if (this.seenOpIds.has(op.opId)) continue;
      this.seenOpIds.add(op.opId);
      const key = `${op.entity}:${op.entityId}`;
      const { row } = applyOp(this.state.get(key) ?? null, op);
      this.state.set(key, row);
      this.rowSpace.set(key, spaceId);
      this.ops.push({ ...op, seq: ++this.lastSeq });
    }
    return { lastSeq: this.lastSeq };
  }

  pageSize = Number.POSITIVE_INFINITY;
  /** old servers predate the nextSince cursor — the client must survive */
  omitNextSince = false;
  pullCalls = 0;
  /** a feed the device's identity obtains only from a date: no transaction row dated before it is sent, nor any op of one */
  readableFrom = new Map<string, string>();
  /** a feed the identity also reads another way, up to this point in its log: nothing up to it is held back */
  readsWholeUpTo = new Map<string, number>();
  private hidden(spaceId: string, entity: string, entityId: string): boolean {
    const from = this.readableFrom.get(spaceId);
    const date = this.state.get(`${entity}:${entityId}`)?.date;
    return entity === 'transaction' && !!from && typeof date === 'string' && date < from;
  }

  async pull(spaceId: string, since: number): Promise<PullResult> {
    this.denied(spaceId);
    if (this.pullStatus !== null) throw new SyncHttpError(this.pullStatus, this.retryAfterMs);
    this.pullCalls++;
    this.pulledSpaces.push(spaceId);
    const all = this.ops.filter((o) => o.seq > since && o.spaceId === spaceId);
    const read = all.slice(0, this.pageSize);
    const page = read.filter((o) => o.seq <= (this.readsWholeUpTo.get(spaceId) ?? 0) || !this.hidden(spaceId, o.entity, o.entityId));
    this.opsServed += page.length;
    const nextSince = read.length > 0 ? read.at(-1)!.seq : since;
    return {
      ops: page,
      latestSeq: this.lastSeq,
      ...(this.omitNextSince ? {} : { nextSince }),
    };
  }

  /** #606: rows to a snapshot page; null = this server hands out none, as for a feed read up to an archive point */
  snapshotPage: number | null = null;
  snapshotCalls: (string | undefined)[] = [];
  /** the snapshot request with this number (from 1) fails once, like a connection that drops */
  snapshotFailsAt: number | null = null;
  opsServed = 0;
  private readonly rowSpace = new Map<string, string>();

  async snapshot(spaceId: string, after?: string): Promise<SnapshotPage | null> {
    this.denied(spaceId);
    if (this.snapshotPage === null) return null;
    this.snapshotCalls.push(after);
    if (this.snapshotCalls.length === this.snapshotFailsAt) {
      this.snapshotFailsAt = null;
      throw new TypeError('connection lost');
    }
    const keys = [...this.state.keys()].filter((key) => this.rowSpace.get(key) === spaceId && (after === undefined || key > after)).sort((a, b) => (a < b ? -1 : 1));
    const page = keys.slice(0, this.snapshotPage);
    return {
      rows: page.filter((key) => !this.hidden(spaceId, key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1))).map((key) => {
        const { fieldVersions, deleted: _deleted, ...data } = this.state.get(key)!;
        const at = key.indexOf(':');
        return { entity: key.slice(0, at), entityId: key.slice(at + 1), data, fieldVersions };
      }),
      latestSeq: Math.max(0, ...this.ops.filter((o) => o.spaceId === spaceId).map((o) => o.seq)),
      next: page.length < keys.length ? page.at(-1)! : null,
    };
  }

  async listSpaces(): Promise<string[]> {
    return [...new Set(this.ops.map((o) => o.spaceId))].filter((id) => !this.forbiddenSpaces.has(id) && !this.erasedSpaces.has(id));
  }

  /** #569: every granted space with its head — the seq of its newest op; #505: and the caller's role */
  async heads(): Promise<SpaceHead[]> {
    this.headsCalls++;
    if (this.pullStatus !== null) throw new SyncHttpError(this.pullStatus, this.retryAfterMs);
    return (await this.listSpaces()).map((spaceId) => ({
      spaceId,
      latestSeq: Math.max(0, ...this.ops.filter((o) => o.spaceId === spaceId).map((o) => o.seq)),
      role: this.readerSpaces.has(spaceId) ? 'reader' : 'owner',
      ...(this.readableFrom.has(spaceId) ? { readableFrom: this.readableFrom.get(spaceId) } : {}),
      ...(this.readsWholeUpTo.has(spaceId) ? { readsOlder: true } : {}),
      ...(this.attention.has(spaceId) ? { attention: this.attention.get(spaceId) } : {}),
    }));
  }

  /** q8: a feed's accounts no connection fetches any more, as the server words it on the feed's head */
  attention = new Map<string, { accountId: string; since: string | null }[]>();
}

let dbCounter = 0;

/** `guarded`: the app's wiring (#505) — the engine records roles and the repo refuses a reader's writes */
function device(name: string, wall: () => number, server: InMemoryServer, now?: () => number, guarded = false, frozen?: () => boolean) {
  const db = new MunniDB(`engine_test_${name}_${dbCounter}`);
  const storeBackend = new DexieBackend(db);
  const access = new SpaceAccess(storeBackend);
  const repo = new Repo(storeBackend, new HlcClock(name, undefined, wall), {
    trackOutbox: true,
    ...(guarded ? { readOnly: (spaceId: string) => access.isReadOnly(spaceId) } : {}),
  });
  const engine = new SyncEngine(storeBackend, repo, server, name, { ...(now ? { now } : {}), ...(guarded ? { access } : {}), ...(frozen ? { frozen } : {}) });
  return { db, repo, engine, storeBackend, access };
}

describe('SyncEngine', () => {
  let server: InMemoryServer;
  beforeEach(() => {
    dbCounter++;
    server = new InMemoryServer();
    useEvicted.getState().clear();
    // hermetic: the /health handshake must never reach a real server (a local stack's older protocol once blocked every cycle)
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  const dbs: MunniDB[] = [];
  afterEach(async () => {
    while (dbs.length) await dbs.pop()!.delete();
  });

  it('a request that ran into its time limit is the network\'s business: offline, nothing reported, and the next round goes out (#594)', async () => {
    let w = 2_000_000;
    const a = device('devStall', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Stalled', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    const statuses: string[] = [];
    a.engine.onStatus((s) => statuses.push(s));
    vi.mocked(reportError).mockClear();

    const heads = server.heads.bind(server);
    server.heads = async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    };
    await a.engine.syncAll();
    expect(statuses.at(-1)).toBe('offline');
    expect(a.engine.lastRoundOk()).toBe(false);
    expect(reportError).not.toHaveBeenCalled();

    server.heads = heads;
    await a.engine.syncAll();
    expect(a.engine.lastRoundOk()).toBe(true);
  });

  it('a tab that slept through a request goes on: the limit fires at the wake, the change stays queued and the poll sends it', async () => {
    let w = 2_100_000;
    const a = device('devSlept', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Slept', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    vi.mocked(reportError).mockClear();
    const page = { addEventListener: () => undefined, removeEventListener: () => undefined, visibilityState: 'visible' };
    vi.stubGlobal('window', page);
    vi.stubGlobal('document', page);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const push = server.push.bind(server);
      let cutOff!: (err: unknown) => void;
      const sent = new Promise<void>((arrived) => {
        server.push = () => {
          arrived();
          return new Promise((_, reject) => (cutOff = reject));
        };
      });
      a.engine.start();
      await sent;

      // the wake ends the request, not the loop
      server.push = push;
      const over = new Promise<void>((resolve) => {
        const off = a.engine.onStatus((status) => {
          if (status !== 'offline') return;
          off();
          resolve();
        });
      });
      const settled = new Promise<void>((resolve) => a.engine.onStatus((status) => status === 'idle' && resolve()));
      cutOff(new DOMException('signal timed out', 'TimeoutError'));
      await over;
      expect(await a.db.outbox.count()).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(10_000);
      await settled;
      expect(await a.db.outbox.count()).toBe(0);
      expect(reportError).not.toHaveBeenCalled();
    } finally {
      a.engine.stop();
      vi.useRealTimers();
    }
  });

  it('#752: a round whose version question got no answer does not sync — it waits like a round without a connection, and the next one goes out', async () => {
    let w = 2_500_000;
    const a = device('devNoAnswer', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Waiting', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const statuses: string[] = [];
    a.engine.onStatus((s) => statuses.push(s));
    vi.mocked(reportError).mockClear();

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await a.engine.syncAll();
    expect(statuses.at(-1)).toBe('offline');
    expect(a.engine.lastRoundOk()).toBe(false);
    expect(a.engine.failedOnDevice()).toBe(false);
    expect(server.headsCalls).toBe(0);
    expect(server.pushAttempts).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();

    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 })));
    await a.engine.syncAll();
    expect(a.engine.lastRoundOk()).toBe(true);
    expect(server.pushAttempts).toEqual(['s1']);
  });

  it('#752: a build the server refuses as too old ends its round without a report — the update screen says it', async () => {
    let w = 2_600_000;
    const a = device('devRefused', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Refused', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const statuses: string[] = [];
    a.engine.onStatus((s) => statuses.push(s));
    vi.mocked(reportError).mockClear();

    server.pullStatus = 426;
    await a.engine.syncAll();
    expect(statuses.at(-1)).toBe('error');
    expect(a.engine.lastRoundOk()).toBe(false);
    expect(a.engine.failedOnDevice()).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('#752: rows of a kind this build does not know are skipped and remembered, and the build that knows the kind takes the space from its start', async () => {
    let w = 2_700_000;
    const writer = device('devNewer', () => ++w, server);
    const a = device('devOlder', () => ++w, server);
    dbs.push(writer.db, a.db);
    await writer.repo.upsert('space', 's1', 's1', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await writer.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await writer.engine.syncAll();
    // what a newer build writes: a kind of row this one has no table for
    await server.push('s1', 'devNewer', [{ opId: 'future-1', spaceId: 's1', entity: 'futureKind', entityId: 'f1', fields: { name: 'Later' }, hlc: encodeHlc({ wallMs: ++w, counter: 0, deviceId: 'devNewer' }) }]);

    await a.engine.syncAll();
    expect(a.engine.lastRoundOk()).toBe(true);
    expect((await a.storeBackend.metaGet(SKIPPED_KINDS_KEY))?.value).toEqual({ s1: ['futureKind'] });
    const head = (await a.storeBackend.metaGet(cursorKey('s1')))?.value;
    const pulls = server.pullCalls;
    await a.engine.syncAll();
    // a kind still unknown asks for nothing again
    expect(server.pullCalls).toBe(pulls);

    // the same device as a build that knew no categories left it: the row never arrived, the cursor is past it
    await a.storeBackend.deleteRow('category', 'c1');
    await a.storeBackend.metaPut(SKIPPED_KINDS_KEY, { s1: ['futureKind', 'category'], gone: ['category'] });
    await a.engine.syncAll();
    expect((await a.db.categories.get('c1'))?.name).toBe('Food');
    expect((await a.storeBackend.metaGet(SKIPPED_KINDS_KEY))?.value).toEqual({ s1: ['futureKind'] });
    expect((await a.storeBackend.metaGet(cursorKey('s1')))?.value).toBe(head);
    const again = server.pullCalls;
    await a.engine.syncAll();
    expect(server.pullCalls).toBe(again);
  });

  it('a round tells where it stands: asking the server, then each space as it is done (#594: the first start shows it)', async () => {
    let w = 3_000_000;
    const a = device('devSteps', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'One', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('space', 's2', 's2', { name: 'Two', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const seen: string[] = [];
    const off = a.engine.onProgress((p) => seen.push(p.phase === 'server' ? 'server' : `${p.done}/${p.total}`));
    await a.engine.syncAll();
    off();
    expect([...new Set(seen)]).toEqual(['server', '0/2', '1/2', '2/2']);
    const told = seen.length;
    await a.engine.syncAll();
    expect(seen).toHaveLength(told);
  });

  it('a round that brought rows says so once at its end; a round that brought nothing stays silent', async () => {
    let w = 3_200_000;
    const a = device('devPulledA', () => ++w, server);
    const b = device('devPulledB', () => ++w, server);
    dbs.push(a.db, b.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'One', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('category', 's1', 'c1', { name: 'Food' });
    await a.engine.syncAll();
    const brought: number[] = [];
    const off = b.engine.onPulled((rows) => brought.push(rows));
    await b.engine.syncAll();
    expect(brought).toHaveLength(1);
    expect(brought[0]).toBeGreaterThan(0);
    await b.engine.syncAll();
    off();
    expect(brought).toHaveLength(1);
  });

  it('a long first pull says how far it is, page by page — one large space no longer reads as a standstill (#594)', async () => {
    let w = 3_500_000;
    const writer = device('devWriter', () => ++w, server);
    dbs.push(writer.db);
    await writer.repo.upsert('space', 'big', 'big', { name: 'Big', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (let i = 0; i < 9; i++) await writer.repo.upsert('category', 'big', `c${i}`, { name: `Category ${i}` });
    await writer.engine.syncAll();

    server.pageSize = 4;
    const fresh = device('devFresh', () => ++w, server);
    dbs.push(fresh.db);
    const seen: string[] = [];
    const off = fresh.engine.onProgress((p) => {
      if (p.phase === 'spaces') seen.push(`${p.done}/${p.total} ${p.changes}`);
    });
    await fresh.engine.syncAll();
    off();

    expect(seen).toEqual(['0/1 0', '0/1 4', '0/1 8', '0/1 10', '1/1 10']);
    expect(await fresh.db.categories.count()).toBe(9);
  });

  async function writtenSpace(wall: () => number) {
    const writer = device('devWriter606', wall, server);
    dbs.push(writer.db);
    await writer.repo.upsert('space', 'big', 'big', { name: 'Big', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (let i = 0; i < 9; i++) await writer.repo.upsert('category', 'big', `c${i}`, { name: `Category ${i}`, color: 'green' });
    for (let i = 0; i < 3; i++) {
      await writer.repo.upsert('category', 'big', `c${i}`, { name: `Renamed ${i}` });
      await writer.repo.upsert('category', 'big', `c${i}`, { name: `Renamed again ${i}` });
    }
    await writer.repo.remove('category', 'big', 'c8');
    await writer.engine.syncAll();
    return writer;
  }

  it('a device that holds nothing of a space takes its rows as they stand, not its history (#606)', async () => {
    let w = 3_600_000;
    const writer = await writtenSpace(() => ++w);

    server.snapshotPage = 4;
    // the writer's own round was handed its changes back: counted from here
    server.opsServed = 0;
    const fresh = device('devFresh606', () => ++w, server);
    dbs.push(fresh.db);
    const seen: string[] = [];
    const off = fresh.engine.onProgress((p) => {
      if (p.phase === 'spaces') seen.push(`${p.done}/${p.total} ${p.changes}`);
    });
    await fresh.engine.syncAll();
    off();

    expect(server.snapshotCalls).toEqual([undefined, 'category:c3', 'category:c7']);
    expect(server.opsServed).toBe(0);
    expect(seen).toEqual(['0/1 0', '0/1 4', '0/1 8', '0/1 10', '1/1 10']);
    // the same rows, stamp for stamp: a later change from either device merges as if the history had been replayed
    const strip = (rows: { id: string }[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
    expect(strip(await fresh.db.categories.toArray())).toEqual(strip(await writer.db.categories.toArray()));
    expect((await fresh.db.categories.get('c8'))?.deleted).toBe(1);
    expect((await fresh.db.spaces.get('big'))?.name).toBe('Big');

    await writer.repo.upsert('category', 'big', 'c4', { name: 'After the snapshot' });
    await writer.engine.syncAll();
    await fresh.engine.syncAll();
    expect((await fresh.db.categories.get('c4'))?.name).toBe('After the snapshot');
    expect(server.opsServed).toBe(2); // one to each device: the writer's own comes back to it
    expect(server.snapshotCalls).toHaveLength(3);
  });

  it('a snapshot cut short goes on at the page it stopped, and what changed meanwhile still arrives (#606)', async () => {
    let w = 3_700_000;
    const writer = await writtenSpace(() => ++w);

    server.snapshotPage = 4;
    server.snapshotFailsAt = 2;
    const fresh = device('devCut606', () => ++w, server);
    dbs.push(fresh.db);
    await fresh.engine.syncAll();
    expect(fresh.engine.getStatus()).toBe('offline');
    expect(await fresh.db.categories.count()).toBe(4);
    expect(await fresh.storeBackend.metaGet(cursorKey('big'))).toBeUndefined();

    await writer.repo.upsert('category', 'big', 'c1', { name: 'Changed in between' });
    await writer.engine.syncAll();

    await fresh.engine.syncAll();
    expect(server.snapshotCalls).toEqual([undefined, 'category:c3', 'category:c3', 'category:c7']);
    expect(await fresh.db.categories.count()).toBe(9);
    expect((await fresh.db.categories.get('c1'))?.name).toBe('Changed in between');
    expect((await fresh.db.spaces.get('big'))?.name).toBe('Big');
  });

  it('a worker\'s short wake takes the pages its time allows and the next wake takes the rest (#606)', async () => {
    let w = 3_800_000;
    await writtenSpace(() => ++w);
    server.snapshotPage = 4;
    const fresh = device('devWake606', () => ++w, server);
    dbs.push(fresh.db);

    let clock = 0;
    const now = () => clock;
    const first = await drainPull(fresh.storeBackend, fresh.repo, {
      push: (...args) => server.push(...args),
      pull: (...args) => server.pull(...args),
      listSpaces: () => server.listSpaces(),
      heads: () => server.heads(),
      snapshot: async (spaceId, after) => {
        clock += 10;
        return server.snapshot(spaceId, after);
      },
    }, 'big', { deadline: 5, now });
    expect(first).toBe(4);
    expect(await fresh.storeBackend.metaGet(cursorKey('big'))).toBeUndefined();

    const second = await drainPull(fresh.storeBackend, fresh.repo, server, 'big');
    expect(second).toBe(6);
    expect(server.snapshotCalls).toEqual([undefined, 'category:c3', 'category:c7']);
    expect(await fresh.db.categories.count()).toBe(9);
  });

  it('a refused token (401) leaves the engine idle — the session\'s business, never an outage (user ss 2026-10-07: "Offline" right after a sign-in)', async () => {
    let w = 2_000_000;
    const a = device('devAuth', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Paced', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    const statuses: string[] = [];
    const off = a.engine.onStatus((s) => statuses.push(s));
    vi.mocked(reportError).mockClear();

    server.pullStatus = 401;
    await a.engine.syncAll();
    expect(statuses.at(-1)).toBe('idle');
    expect(a.engine.lastRoundOk()).toBe(false); // idle to look at, but the round did not reach its end
    expect(reportError).not.toHaveBeenCalled();

    server.pullStatus = null;
    await a.engine.syncAll();
    expect(statuses.at(-1)).toBe('idle');
    expect(a.engine.lastRoundOk()).toBe(true);
    off();
  });

  it('a device that was disconnected elsewhere (410) is no fault: its erasing has its own path and nothing is reported', async () => {
    let w = 2_500_000;
    const a = device('devGone', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Paced', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    const statuses: string[] = [];
    const off = a.engine.onStatus((s) => statuses.push(s));
    vi.mocked(reportError).mockClear();

    server.pullStatus = 410;
    await a.engine.syncAll();

    expect(statuses.at(-1)).toBe('idle');
    expect(a.engine.lastRoundOk()).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
    off();
  });

  it('a pause the server asked for (429) or a gateway answer (502/503/504) is waited out — no report, status offline; a 500 is a fault and reports (user rule 2026-10-05)', async () => {
    let w = 1_000_000;
    let now = 0;
    const a = device('devA', () => ++w, server, () => now);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Paced', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    const statuses: string[] = [];
    const off = a.engine.onStatus((s) => statuses.push(s));
    vi.mocked(reportError).mockClear();

    for (const status of [429, 502, 503, 504]) {
      server.pullStatus = status;
      await a.engine.syncAll();
      expect(statuses.at(-1)).toBe('offline');
      now += DEFAULT_PAUSE_MS;
    }
    expect(reportError).not.toHaveBeenCalled();

    server.pullStatus = 500;
    await a.engine.syncAll();
    expect(statuses.at(-1)).toBe('error');
    expect(reportError).toHaveBeenCalledTimes(1);

    server.pullStatus = null;
    await a.engine.syncAll();
    expect(statuses.at(-1)).toBe('idle');
    off();
  });

  it('a round that fails in the device’s own store is told apart from a server that failed', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Home', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    expect(a.engine.failedOnDevice()).toBe(false);
    vi.mocked(reportError).mockClear();

    vi.spyOn(a.storeBackend, 'spaceIdsOf').mockRejectedValueOnce(new DOMException('Unable to open cursor', 'UnknownError'));
    await a.engine.syncAll();
    expect(a.engine.getStatus()).toBe('error');
    expect(a.engine.failedOnDevice()).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(1);

    server.pullStatus = 500;
    await a.engine.syncAll();
    expect(a.engine.getStatus()).toBe('error');
    expect(a.engine.failedOnDevice()).toBe(false);

    server.pullStatus = null;
    await a.engine.syncAll();
    expect(a.engine.getStatus()).toBe('idle');
    expect(a.engine.failedOnDevice()).toBe(false);
  });

  it('#569: a round asks every space’s head at once and pulls only the spaces that moved', async () => {
    let wa = 1_000_000;
    let wb = 2_000_000;
    const a = device('devA', () => ++wa, server);
    const b = device('devB', () => ++wb, server);
    dbs.push(a.db, b.db);
    for (const id of ['s1', 's2', 's3']) {
      await a.repo.upsert('space', id, id, { name: id, kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    }
    await a.engine.syncAll();
    await b.engine.syncAll();

    server.pulledSpaces = [];
    await a.engine.syncAll();
    expect(server.pulledSpaces).toEqual([]);

    await b.repo.upsert('account', 's2', 'acc-b', { name: 'From B' });
    await b.engine.syncAll();
    await a.repo.upsert('account', 's3', 'acc-a', { name: 'From A' });
    server.pulledSpaces = [];
    await a.engine.syncAll();
    expect([...new Set(server.pulledSpaces)].sort()).toEqual(['s2', 's3']);
    expect((await a.db.accounts.get('acc-b'))?.name).toBe('From B');
  });

  it('#569: a 429 ends the round at once and the engine waits out its Retry-After; a trigger meanwhile runs once it is over', async () => {
    let w = 1_000_000;
    let now = 0;
    const a = device('devA', () => ++w, server, () => now);
    dbs.push(a.db);
    for (const id of ['s1', 's2', 's3']) {
      await a.repo.upsert('space', id, id, { name: id, kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    }
    await a.engine.syncAll();
    for (const id of ['s1', 's2', 's3']) await a.repo.upsert('account', id, `acc-${id}`, { name: id });
    server.pullStatus = 429;
    server.retryAfterMs = 30_000;
    const pushesBefore = server.pushAttempts.length;
    await a.engine.syncAll();

    expect(server.pushAttempts.length - pushesBefore).toBeLessThanOrEqual(1);
    expect(a.engine.getStatus()).toBe('offline');

    const heads = server.headsCalls;
    now += 29_000;
    await a.engine.syncAll();
    expect(server.headsCalls).toBe(heads);

    server.pullStatus = null;
    now += 2_000;
    await a.engine.syncAll();
    expect(server.headsCalls).toBe(heads + 1);
    expect(await a.db.outbox.count()).toBe(0);
    expect(a.engine.getStatus()).toBe('idle');
  });

  it('a push the server asks to pause (429) keeps every queued write, signs nobody out, and the writes land once the pause is over', async () => {
    let w = 1_000_000;
    let now = 0;
    const a = device('devA', () => ++w, server, () => now);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Paced', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    for (const n of [1, 2, 3]) await a.repo.upsert('account', 's1', `acc-${n}`, { name: `Account ${n}` });
    const queued = await a.db.outbox.count();
    expect(queued).toBeGreaterThan(0);
    vi.mocked(reportError).mockClear();

    server.pushStatus = 429;
    server.retryAfterMs = 20_000;
    await a.engine.syncAll();
    expect(await a.db.outbox.count()).toBe(queued);
    expect(a.engine.getStatus()).toBe('offline');
    expect(reportError).not.toHaveBeenCalled();

    server.pushStatus = null;
    now += 21_000;
    await a.engine.syncAll();
    expect(await a.db.outbox.count()).toBe(0);
    expect(a.engine.getStatus()).toBe('idle');

    let wb = 2_000_000;
    const b = device('devB', () => ++wb, server);
    dbs.push(b.db);
    await b.engine.syncAll();
    expect((await b.db.accounts.toArray()).map((row) => row.name).sort()).toEqual(['Account 1', 'Account 2', 'Account 3']);
  });

  it('#569: a trigger that meets a running round is folded into one more round after it, never dropped', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Busy', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const first = a.engine.syncAll();
    await a.engine.syncAll();
    await a.engine.syncAll();
    await first;
    await vi.waitFor(() => expect(server.headsCalls).toBe(2));
    await vi.waitFor(() => expect(a.engine.getStatus()).toBe('idle'));
    expect(server.headsCalls).toBe(2);
  });

  it('two devices editing offline converge regardless of sync order', async () => {
    let wa = 1_000_000;
    let wb = 2_000_000;
    const a = device('devA', () => ++wa, server);
    const b = device('devB', () => ++wb, server);
    dbs.push(a.db, b.db);

    await a.repo.upsert('space', 's1', 's1', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('account', 's1', 'acc1', { name: 'From A', balanceCents: 100 });
    await b.repo.upsert('space', 's1', 's1', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await b.repo.upsert('account', 's1', 'acc1', { name: 'From B', color: '#abc' });

    await a.engine.syncSpace('s1');
    await b.engine.syncSpace('s1');
    await a.engine.syncSpace('s1');

    const rowA = (await a.db.accounts.get('acc1')) as AccountRow;
    const rowB = (await b.db.accounts.get('acc1')) as AccountRow;
    expect(rowA.fieldVersions).toEqual(rowB.fieldVersions);
    expect(rowA.name).toBe('From B'); // B's clock is ahead
    expect(rowA.balanceCents).toBe(100);
    expect(rowA.color).toBe('#abc');

    expect(await a.db.outbox.count()).toBe(0);
    expect(await b.db.outbox.count()).toBe(0);
  });

  it('a live stream the server ended after its lifetime is opened again at once; one that ended at once waits', async () => {
    // the engine listens for the page waking up; this file runs without a page
    const page = { addEventListener: () => undefined, removeEventListener: () => undefined, visibilityState: 'hidden' };
    vi.stubGlobal('window', page);
    vi.stubGlobal('document', page);
    let clock = 1_000_000;
    let opened = 0;
    let lived = 16 * 60_000;
    Object.assign(server, {
      events: async (signal: AbortSignal) => {
        opened++;
        if (opened === 1) {
          clock += lived;
          return;
        }
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      },
    });
    const long = device('devStream', () => clock, server, () => clock);
    const short = device('devStreamShort', () => clock, server, () => clock);
    try {
      long.engine.start();
      await vi.waitFor(() => expect(opened).toBe(2), { timeout: 600 });
      long.engine.stop();

      opened = 0;
      lived = 0;
      short.engine.start();
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(opened).toBe(1);
    } finally {
      long.engine.stop();
      short.engine.stop();
      vi.unstubAllGlobals();
    }
  });

  it('a nudge or a live event waiting when the engine stops starts no round afterwards', () => {
    const a = device('devStopped', () => 1_000_000, server);
    dbs.push(a.db);
    const page = { addEventListener: () => undefined, removeEventListener: () => undefined, visibilityState: 'hidden' };
    vi.stubGlobal('window', page);
    vi.stubGlobal('document', page);
    const rounds = vi.spyOn(a.engine as unknown as { syncAll: () => Promise<void> }, 'syncAll').mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      a.engine.nudge();
      a.engine.stop();
      vi.advanceTimersByTime(5_000);
      expect(rounds).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('pull cursor prevents re-fetch; own ops are no-ops on replay', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);

    await a.repo.upsert('space', 's1', 's1', { name: 'Solo', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncSpace('s1');
    const cursor1 = (await a.db.meta.get('syncCursor_s1'))?.value;
    await a.engine.syncSpace('s1');
    const cursor2 = (await a.db.meta.get('syncCursor_s1'))?.value;
    expect(cursor1).toBe(cursor2);
    const space = await a.db.spaces.get('s1');
    expect(space?.name).toBe('Solo');
  });

  it('403 purges the local copy of the space', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);

    await a.repo.upsert('space', 's1', 's1', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Mine', balanceCents: 5 });
    await a.engine.syncSpace('s1');
    expect(await a.db.spaces.get('s1')).toBeTruthy();

    server.forbiddenSpaces.add('s1');
    await a.repo.upsert('account', 's1', 'acc1', { name: 'More' });
    await a.engine.syncSpace('s1');

    expect(await a.db.spaces.get('s1')).toBeUndefined();
    expect(await a.db.accounts.get('acc1')).toBeUndefined();
    expect(await a.db.outbox.count()).toBe(0);
  });

  async function sharedSpace() {
    let wa = 1_000_000;
    const owner = device('owner', () => ++wa, server);
    dbs.push(owner.db);
    await owner.repo.upsert('space', 's1', 's1', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await owner.repo.upsert('account', 's1', 'acc1', { name: 'Theirs', balanceCents: 7 });
    await owner.engine.syncAll();
    return owner;
  }

  it('#306/#505: a read-only member (push 403, pull OK) is no eviction — the refused change is undone and said once', async () => {
    await sharedSpace();
    let wb = 2_000_000;
    const reader = device('reader', () => ++wb, server);
    dbs.push(reader.db);
    server.readerSpaces.add('s1');
    await reader.engine.syncAll();
    expect((await reader.db.spaces.get('s1'))?.name).toBe('Shared');

    // …then writes locally — an unguarded write (an older build) whose push is denied
    await reader.repo.upsert('account', 's1', 'acc1', { name: 'Mine now', color: '#abc' });
    await reader.repo.upsert('event', 's1', 'ev1', { name: 'Trip', from: '2026-07-01', to: '2026-07-03' });
    await reader.engine.syncAll();

    expect(useEvicted.getState().evicted).toBeNull();
    expect((await reader.db.spaces.get('s1'))?.name).toBe('Shared');
    const account = await reader.db.accounts.get('acc1');
    expect(account?.name).toBe('Theirs');
    expect(account?.color).toBeUndefined();
    expect(await reader.db.events.get('ev1')).toBeUndefined();
    expect(await reader.db.outbox.count()).toBe(0);
    expect(await reader.db.meta.get('parkedOps_s1')).toBeUndefined();
    expect(await readUnsavedUndone(reader.storeBackend)).toEqual([{ spaceId: 's1', spaceName: 'Shared', count: 2 }]);
    const attempts = server.pushAttempts.filter((s) => s === 's1').length;
    await reader.engine.syncAll();
    expect(server.pushAttempts.filter((s) => s === 's1')).toHaveLength(attempts);
  });

  it('#505: the heads name the role — a reader’s device refuses its own writes and asks the server nothing', async () => {
    await sharedSpace();
    const ownersPushes = server.pushAttempts.length;
    server.readerSpaces.add('s1');
    let wb = 2_000_000;
    const reader = device('reader', () => ++wb, server, undefined, true);
    dbs.push(reader.db);
    await reader.engine.syncAll();

    expect(reader.access.roleOf('s1')).toBe('reader');
    expect((await reader.db.meta.get('spaceRoles'))?.value).toEqual({ s1: 'reader' });
    await expect(reader.repo.upsert('account', 's1', 'acc1', { color: '#abc' })).rejects.toBeInstanceOf(SpaceReadOnlyError);
    await reader.repo.upkeep().upsert('account', 's1', 'acc1', { color: '#abc' });
    expect((await reader.db.accounts.get('acc1'))?.color).toBeUndefined();
    expect(await reader.db.outbox.count()).toBe(0);
    await reader.engine.syncAll();
    expect(server.pushAttempts.slice(ownersPushes)).not.toContain('s1');
  });

  it('#505: changes parked before the role was known are undone on the first round that knows it, once', async () => {
    await sharedSpace();
    const ownersPushes = server.pushAttempts.length;
    let wb = 2_000_000;
    const reader = device('reader', () => ++wb, server, undefined, true);
    dbs.push(reader.db);
    await reader.engine.syncAll();
    await reader.repo.upsert('account', 's1', 'acc1', { name: 'Edited offline' });
    server.readerSpaces.add('s1');
    await reader.engine.syncAll();

    expect((await reader.db.accounts.get('acc1'))?.name).toBe('Theirs');
    expect(await reader.db.outbox.count()).toBe(0);
    expect(await readUnsavedUndone(reader.storeBackend)).toEqual([{ spaceId: 's1', spaceName: 'Shared', count: 1 }]);
    expect(await reader.db.meta.get('undoPending_s1')).toBeUndefined();
    expect(server.pushAttempts.slice(ownersPushes)).not.toContain('s1');
  });

  it('#505: changes undone in another member’s account are told by the account’s name, one per row', async () => {
    let wa = 1_000_000;
    const owner = device('feedOwner', () => ++wa, server);
    dbs.push(owner.db);
    // a feed carries no space row: its account is all there is to name
    await owner.repo.upsert('account', 'feed-x', 'loan', { name: 'DUO', type: 'loan', source: 'connector', currency: 'EUR', balanceCents: -500_000 });
    await owner.engine.syncAll();
    server.readerSpaces.add('feed-x');
    let wb = 2_000_000;
    const member = device('feedReader', () => ++wb, server, undefined, true);
    dbs.push(member.db);
    await member.engine.syncAll();
    // what an older build left parked: two edits of that one account, refused by the server
    const parked = (field: string, value: number, n: number) => ({ opId: `old-${n}`, spaceId: 'feed-x', entity: 'account', entityId: 'loan', fields: { [field]: value }, hlc: `00300000${n}-0000-feedReader` });
    await member.db.meta.put({ key: 'parkedOps_feed-x', value: [parked('debtStress', 3, 1), parked('paymentCents', 10_000, 2)] });

    await member.engine.syncAll();

    expect(await readUnsavedUndone(member.storeBackend)).toEqual([{ spaceId: 'feed-x', spaceName: '', accountName: 'DUO', count: 1 }]);
  });

  it('#505: a cursor another tab or the worker stamps between the undo and the pull does not cost the server’s values', async () => {
    await sharedSpace();
    let wb = 2_000_000;
    const member = device('racer', () => ++wb, server, undefined, true);
    dbs.push(member.db);
    await member.engine.syncAll();
    await member.repo.upsert('account', 's1', 'acc1', { name: 'Edited offline' });
    server.readerSpaces.add('s1');
    // the other context is mid-pull of the same space: its drain stamps the head right after this one's undo dropped the cursor
    const head = (await server.pull('s1', 0)).latestSeq;
    const store = member.storeBackend;
    const transact = store.transact.bind(store);
    let stamped = false;
    store.transact = async (tables, fn) => {
      await transact(tables, fn);
      if (!stamped && (await store.metaGet('undoPending_s1'))) {
        stamped = true;
        await store.metaPut('syncCursor_s1', head);
      }
    };

    await member.engine.syncAll();

    expect(stamped).toBe(true);
    expect((await member.db.accounts.get('acc1'))?.name).toBe('Theirs');
    expect(await member.db.meta.get('undoPending_s1')).toBeUndefined();
  });

  it('#505: promoted again, the device writes and pushes as before', async () => {
    await sharedSpace();
    server.readerSpaces.add('s1');
    let wb = 2_000_000;
    const member = device('member', () => ++wb, server, undefined, true);
    dbs.push(member.db);
    await member.engine.syncAll();
    expect(member.repo.canWrite('s1')).toBe(false);

    server.readerSpaces.delete('s1');
    await member.engine.syncAll();
    await member.repo.upsert('account', 's1', 'acc1', { color: '#0a0' });
    await member.engine.syncAll();

    expect(member.repo.canWrite('s1')).toBe(true);
    expect((await server.pull('s1', 0)).ops.some((op) => op.fields.color === '#0a0')).toBe(true);
  });

  it('halted, the engine starts no round whoever asks; resumed, it sends what waited', async () => {
    let w = 1_000_000;
    const a = device('devHalt', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Leaving', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();

    await a.engine.halt();
    const heads = server.headsCalls;
    await a.repo.upsert('account', 's1', 'acc', { name: 'Typed after' });
    await a.engine.syncAll();
    expect(server.headsCalls).toBe(heads);
    expect(await a.db.outbox.count()).toBe(1);

    a.engine.resume();
    await vi.waitFor(async () => expect(await a.db.outbox.count()).toBe(0));
    expect(server.headsCalls).toBeGreaterThan(heads);
  });

  it('stopped, the engine starts no round on a nudge that comes after', async () => {
    let w = 1_500_000;
    const a = device('devStop', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Signing out', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();

    // the engine lets go of the page's wake events; this file runs without a page
    const page = { addEventListener: () => undefined, removeEventListener: () => undefined, visibilityState: 'hidden' };
    vi.stubGlobal('window', page);
    vi.stubGlobal('document', page);
    a.engine.stop();
    const heads = server.headsCalls;
    await a.repo.upsert('account', 's1', 'acc', { name: 'Typed at the door' });
    await a.engine.syncAll();
    expect(server.headsCalls).toBe(heads);
    expect(await a.db.outbox.count()).toBe(1);
  });

  it('halt waits out the round in flight, and a membership that ends under that round purges nothing', async () => {
    const owner = await sharedSpace();
    let wb = 2_000_000;
    const leaver = device('leaver', () => ++wb, server);
    dbs.push(leaver.db);
    await leaver.engine.syncAll();
    await owner.repo.upsert('account', 's1', 'acc2', { name: 'New' });
    await owner.engine.syncAll();
    let reached: () => void = () => undefined;
    let release: () => void = () => undefined;
    const pulling = new Promise<void>((resolve) => (reached = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    const pull = server.pull.bind(server);
    server.pull = async (spaceId, since) => {
      reached();
      await held;
      return pull(spaceId, since);
    };
    const round = leaver.engine.syncAll();
    await pulling;

    let halted = false;
    const halting = leaver.engine.halt().then(() => (halted = true));
    server.forbiddenSpaces.add('s1');
    expect(halted).toBe(false);
    release();
    await halting;
    await round;

    expect((await leaver.db.spaces.get('s1'))?.name).toBe('Shared');
    expect((await leaver.db.accounts.get('acc1'))?.name).toBe('Theirs');
    expect(useEvicted.getState().evicted).toBeNull();
  });

  it('a store another identity took over is frozen: no round runs on it and a refused space is never purged from it', async () => {
    const owner = await sharedSpace();
    let wb = 2_000_000;
    let frozen = false;
    const tab = device('otherTab', () => ++wb, server, undefined, false, () => frozen);
    dbs.push(tab.db);
    await tab.engine.syncAll();
    await owner.repo.upsert('account', 's1', 'acc2', { name: 'New' });
    await owner.engine.syncAll();

    // the account went offline in another tab: its server side is gone, and this tab's store is the profile's now
    frozen = true;
    server.forbiddenSpaces.add('s1');
    const heads = server.headsCalls;
    await tab.engine.syncAll();
    // a space whose sync was already under way when the store froze: refused, and left alone
    await tab.engine.syncSpace('s1').catch(() => undefined);

    expect(server.headsCalls).toBe(heads);
    expect((await tab.db.spaces.get('s1'))?.name).toBe('Shared');
    expect((await tab.db.accounts.get('acc1'))?.name).toBe('Theirs');
    expect(useEvicted.getState().evicted).toBeNull();
  });

  it('catchUp is one whole round that begins now: a round already under way does not count, and one that cannot finish says no (#499)', async () => {
    const owner = await sharedSpace();
    let wb = 2_000_000;
    const behind = device('behind', () => ++wb, server);
    dbs.push(behind.db);
    await behind.engine.syncAll();

    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const heads = server.heads.bind(server);
    let held = false;
    server.heads = async () => {
      const answer = await heads();
      if (!held) {
        held = true;
        await gate;
      }
      return answer;
    };
    const early = behind.engine.syncAll();
    await vi.waitFor(() => expect(held).toBe(true));
    await owner.repo.upsert('account', 's1', 'acc2', { name: 'Written meanwhile' });
    await owner.engine.syncAll();

    const caughtUp = behind.engine.catchUp();
    open();
    expect(await caughtUp).toBe(true);
    await early;
    expect((await behind.db.accounts.get('acc2'))?.name).toBe('Written meanwhile');

    server.pullStatus = 500;
    expect(await behind.engine.catchUp()).toBe(false);
    server.pullStatus = null;
    await behind.engine.halt();
    expect(await behind.engine.catchUp()).toBe(false);
  });

  it('#306: eviction (push AND pull 403) reports ONCE — stragglers never re-raise or re-push', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();

    server.forbiddenSpaces.add('s1');
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Late edit' });
    await a.engine.syncAll();

    expect(useEvicted.getState().evicted?.spaceId).toBe('s1');
    expect(await a.db.spaces.get('s1')).toBeUndefined();
    expect(await a.db.outbox.count()).toBe(0);

    useEvicted.getState().clear();
    await a.repo.upsert('account', 's1', 'acc2', { name: 'Straggler' });
    const attempts = server.pushAttempts.filter((s) => s === 's1').length;
    await a.engine.syncAll();

    expect(useEvicted.getState().evicted).toBeNull();
    expect(server.pushAttempts.filter((s) => s === 's1')).toHaveLength(attempts);
    expect(await a.db.outbox.count()).toBe(0);
    expect(await a.db.accounts.get('acc2')).toBeUndefined();
  });

  it('#615: a space its owner deleted leaves every device — the others are told it was deleted, the one that deleted it is told nothing', async () => {
    const owner = await sharedSpace();
    let wb = 2_000_000;
    const member = device('member', () => ++wb, server);
    dbs.push(member.db);
    await member.engine.syncAll();
    expect((await member.db.spaces.get('s1'))?.name).toBe('Shared');
    expect(await member.db.accounts.get('acc1')).toBeTruthy();

    await owner.repo.remove('space', 's1', 's1');
    expect((await owner.db.spaces.get('s1'))?.deleted).toBe(1);
    await owner.engine.syncAll();
    expect(await owner.db.outbox.count()).toBe(0);
    server.erasedSpaces.add('s1');

    await owner.engine.syncAll();
    expect(await owner.db.spaces.get('s1')).toBeUndefined();
    expect(await owner.db.accounts.get('acc1')).toBeUndefined();
    expect(useEvicted.getState().evicted).toBeNull();

    await member.repo.upsert('account', 's1', 'acc1', { name: 'Late edit' });
    await member.engine.syncAll();
    expect(useEvicted.getState().evicted).toMatchObject({ spaceId: 's1', spaceName: 'Shared', deleted: true });
    expect(await member.db.spaces.get('s1')).toBeUndefined();
    expect(await member.db.accounts.get('acc1')).toBeUndefined();
    expect(await member.db.outbox.count()).toBe(0);
  });

  it('#306: a re-grant clears the tombstone — sync resumes and a LATER eviction reports again', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    server.forbiddenSpaces.add('s1');
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Late' });
    await a.engine.syncAll();
    expect(useEvicted.getState().evicted?.spaceId).toBe('s1');
    useEvicted.getState().clear();

    server.forbiddenSpaces.delete('s1');
    await a.engine.syncAll();
    expect(await a.db.meta.get('evictedSpace_s1')).toBeUndefined();
    expect((await a.db.spaces.get('s1'))?.name).toBe('Shared');

    server.forbiddenSpaces.add('s1');
    await a.engine.syncAll();
    expect(useEvicted.getState().evicted?.spaceId).toBe('s1');
  });

  it('#306: eviction clears parked ops with the space', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    server.rejectedSpaces.add('s1');
    await a.repo.upsert('receipt', 's1', 'r1', { merchant: 'AH', totalCents: 100 });
    await a.engine.syncAll();
    expect(((await a.db.meta.get('parkedOps_s1'))?.value as unknown[]).length).toBeGreaterThan(0);

    server.rejectedSpaces.delete('s1');
    server.forbiddenSpaces.add('s1');
    await a.engine.syncAll();
    expect(await a.db.meta.get('parkedOps_s1')).toBeUndefined();
    expect(await a.db.spaces.get('s1')).toBeUndefined();
  });

  it('a reader’s device follows the date the server reads a feed from: a later one drops the older rows it holds, an earlier one fetches the feed again from its start', async () => {
    let wa = 1_000_000;
    let wb = 2_000_000;
    const a = device('devA', () => ++wa, server);
    const b = device('devB', () => ++wb, server);
    dbs.push(a.db, b.db);
    await a.repo.upsert('account', 'feed-1', 'acc-1', { name: 'Shared ING' });
    await a.repo.upsert('transaction', 'feed-1', 'tx-old', { accountId: 'acc-1', date: '2025-03-01', amountCents: -1200 });
    await a.repo.upsert('transaction', 'feed-1', 'tx-new', { accountId: 'acc-1', date: '2026-11-20', amountCents: -3400 });
    await a.engine.syncAll();
    // fetched whole before the server named a date
    await b.engine.syncAll();
    expect(await b.db.transactions.get('tx-old')).toBeDefined();

    server.readableFrom.set('feed-1', '2026-11-01');
    await b.engine.syncAll();
    expect(await b.db.transactions.get('tx-old')).toBeUndefined();
    expect(await b.db.transactions.get('tx-new')).toBeDefined();
    expect(await b.db.accounts.get('acc-1')).toBeDefined();

    // the feed's head did not move; the earlier date alone fetches it again
    server.readableFrom.set('feed-1', '2025-01-01');
    await b.engine.syncAll();
    expect((await b.db.transactions.get('tx-old'))?.amountCents).toBe(-1200);

    server.readableFrom.set('feed-1', '2026-11-01');
    await b.engine.syncAll();
    expect(await b.db.transactions.get('tx-old')).toBeUndefined();
    // made a contributor: the server names no date, and the whole feed comes again
    server.readableFrom.delete('feed-1');
    await b.engine.syncAll();
    expect(await b.db.transactions.get('tx-old')).toBeDefined();
  });

  it('a device keeps what the server last said of the accounts nobody fetches any more, and follows every change of it (q8)', async () => {
    let wa = 1_000_000;
    const a = device('devA', () => ++wa, server);
    dbs.push(a.db);
    await a.repo.upsert('account', 'feed-1', 'acc-1', { name: 'Shared ING' });
    await a.repo.upsert('space', 's-1', 's-1', { name: 'Household' });
    await a.engine.syncAll();
    // an older server names no word: nothing is known of any feed
    expect((await a.db.meta.get(FEED_ATTENTION_KEY))?.value).toEqual({});

    server.attention.set('feed-1', [{ accountId: 'acc-1', since: '2026-11-01T08:00:00Z' }]);
    await a.engine.syncAll();
    expect((await a.db.meta.get(FEED_ATTENTION_KEY))?.value).toEqual({ 'feed-1': { 'acc-1': '2026-11-01T08:00:00Z' } });

    server.attention.set('feed-1', []);
    await a.engine.syncAll();
    expect((await a.db.meta.get(FEED_ATTENTION_KEY))?.value).toEqual({ 'feed-1': {} });

    server.attention.set('feed-1', [{ accountId: 'acc-1', since: null }]);
    await a.engine.syncAll();
    expect((await a.db.meta.get(FEED_ATTENTION_KEY))?.value).toEqual({ 'feed-1': { 'acc-1': '' } });
  });

  it('a device that reads a feed’s older rows another way keeps those when a date arrives, and gets nothing older past them', async () => {
    let wa = 1_000_000;
    let wb = 2_000_000;
    const a = device('devA', () => ++wa, server);
    const b = device('devB', () => ++wb, server);
    dbs.push(a.db, b.db);
    await a.repo.upsert('account', 'feed-1', 'acc-1', { name: 'Shared ING' });
    await a.repo.upsert('transaction', 'feed-1', 'tx-held', { accountId: 'acc-1', date: '2025-03-01', amountCents: -1200 });
    await a.engine.syncAll();
    await b.engine.syncAll();
    const heldUpTo = (await server.heads()).find((h) => h.spaceId === 'feed-1')?.latestSeq ?? 0;
    await a.repo.upsert('transaction', 'feed-1', 'tx-old-later', { accountId: 'acc-1', date: '2025-04-01', amountCents: -800 });
    await a.repo.upsert('transaction', 'feed-1', 'tx-new', { accountId: 'acc-1', date: '2026-11-20', amountCents: -3400 });
    await a.engine.syncAll();

    server.readableFrom.set('feed-1', '2026-11-01');
    server.readsWholeUpTo.set('feed-1', heldUpTo);
    await b.engine.syncAll();

    expect((await b.db.transactions.get('tx-held'))?.amountCents).toBe(-1200);
    expect(await b.db.transactions.get('tx-new')).toBeDefined();
    expect(await b.db.transactions.get('tx-old-later')).toBeUndefined();
  });

  it('the first date a device hears for a feed fetches it again once: an older app never followed a date that moved earlier', async () => {
    let wa = 1_000_000;
    let wb = 2_000_000;
    const a = device('devA', () => ++wa, server);
    const b = device('devB', () => ++wb, server);
    dbs.push(a.db, b.db);
    await a.repo.upsert('account', 'feed-1', 'acc-1', { name: 'Shared ING' });
    await a.repo.upsert('transaction', 'feed-1', 'tx-old', { accountId: 'acc-1', date: '2025-03-01', amountCents: -1200 });
    await a.repo.upsert('transaction', 'feed-1', 'tx-mid', { accountId: 'acc-1', date: '2026-06-01', amountCents: -2300 });
    await a.engine.syncAll();
    await b.engine.syncAll();
    // an older app's store: no date ever written, and a row it never got while the date stood later, its cursor at the head
    await b.db.meta.delete(READABLE_FROM_KEY);
    await b.db.transactions.delete('tx-mid');

    server.readableFrom.set('feed-1', '2026-01-01');
    await b.engine.syncAll();
    expect((await b.db.transactions.get('tx-mid'))?.amountCents).toBe(-2300);
    expect(await b.db.transactions.get('tx-old')).toBeUndefined();

    server.pulledSpaces = [];
    await b.engine.syncAll();
    expect(server.pulledSpaces).not.toContain('feed-1');
  });

  it('feed data of a space the server no longer grants is purged (left-space ghost accounts)', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);

    await a.repo.upsert('space', 's1', 's1', { name: 'Mine', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    // a shared feed pulled earlier: account row WITHOUT a local space row
    await a.db.accounts.put({ id: 'feed-acc', spaceId: 'feed-1', name: 'Their ING', deleted: 0, fieldVersions: {} } as unknown as AccountRow);
    await a.db.meta.put({ key: 'syncCursor_feed-1', value: 7 });

    await a.engine.syncAll();

    expect(await a.db.accounts.get('feed-acc')).toBeUndefined();
    expect(await a.db.meta.get('syncCursor_feed-1')).toBeUndefined();
    expect((await a.db.spaces.get('s1'))?.name).toBe('Mine');
  });

  it('an import finishing mid-cycle is never swept away (data-loss regression)', async () => {
    // the orphan-feed sweep once judged an import that completed mid-cycle an orphan (start-of-cycle snapshots)
    // and purged its rows and un-pushed outbox ops
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Mine', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();

    // the import lands right after the cycle fetched the server's list
    const origHeads = server.heads.bind(server);
    server.heads = async () => {
      const res = await origHeads();
      await a.repo.upsert('account', 'feed-1', 'facc', { name: 'ING import', balanceCents: 0 });
      await a.repo.upsert('transaction', 'feed-1', 'ftx', { accountId: 'facc', date: '2026-07-01', amountCents: -100, currency: 'EUR', merchant: 'X', needsReview: 1 });
      await a.repo.upsert('accountLink', 's1', 'link1', { feedSpaceId: 'feed-1', accountId: 'facc' });
      return res;
    };
    await a.engine.syncAll();
    server.heads = origHeads;

    expect(await a.db.accounts.get('facc')).toBeTruthy();
    expect(await a.db.transactions.get('ftx')).toBeTruthy();
    await a.engine.syncAll();
    expect(await a.db.outbox.count()).toBe(0);
    expect((await server.pull('feed-1', 0)).ops.some((op) => op.entity === 'transaction')).toBe(true);
  });

  describe('event scopes', () => {
    const SCOPE = 'ev-trip';
    const space = (repo: Repo, id: string) => repo.upsert('space', id, id, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    async function eventIn(repo: Repo, spaceId: string) {
      await repo.upsert('eventSpace', SCOPE, eventSpaceId('trip', spaceId), { eventId: 'trip', linkedSpaceId: spaceId, spaceName: 'Home' });
      await repo.upsert('eventInfo', SCOPE, 'trip', { name: 'Trip' });
    }

    it('a scope is sent after every space of the round: its link names a space the server must know first', async () => {
      let w = 1_000_000;
      const a = device('devScope', () => ++w, server);
      dbs.push(a.db);
      await eventIn(a.repo, 's1');
      await space(a.repo, 's1');
      await a.engine.syncAll();
      expect(server.pushAttempts).toEqual(['s1', SCOPE]);
      expect(a.engine.lastRoundOk()).toBe(true);
      expect(await a.db.outbox.count()).toBe(0);
      expect((await server.pull(SCOPE, 0)).ops.map((op) => op.entity).sort()).toEqual(['eventInfo', 'eventSpace']);
      // whatever order the ids arrive in; an older space whose id carries the prefix has a row and stays a space
      expect(scopesLast(['ev-a', 'feed-1', 'ev-old', 's1'], new Set(['s1', 'ev-old']))).toEqual(['feed-1', 'ev-old', 's1', 'ev-a']);
    });

    it('a scope whose link names a space the server has not seen keeps its queue, is not pulled and reports nothing; it lands once the space does', async () => {
      let w = 1_000_000;
      const a = device('devUnborn', () => ++w, server);
      dbs.push(a.db);
      await space(a.repo, 's1');
      await eventIn(a.repo, 's1');
      vi.mocked(reportError).mockClear();
      await a.engine.syncSpace(SCOPE);
      expect((await a.db.outbox.toArray()).filter((op) => op.spaceId === SCOPE)).toHaveLength(2);
      expect(server.pulledSpaces).not.toContain(SCOPE);
      expect(reportError).not.toHaveBeenCalled();
      await a.engine.syncAll();
      expect(await a.db.outbox.count()).toBe(0);
      expect((await a.db.eventInfos.get('trip'))?.name).toBe('Trip');
    });

    it('a scope with queued changes outlives a round whose heads do not name it', async () => {
      let w = 1_000_000;
      const a = device('devQueued', () => ++w, server);
      dbs.push(a.db);
      await space(a.repo, 's1');
      // a space this server never sees: the scope's push is refused round after round
      await eventIn(a.repo, 's-elsewhere');
      await a.engine.syncAll();
      expect(a.engine.lastRoundOk()).toBe(true);
      expect(await a.db.eventInfos.get('trip')).toBeTruthy();
      expect((await a.db.outbox.toArray()).some((op) => op.spaceId === SCOPE)).toBe(true);
    });

    it('a scope born by this round’s own push is kept: absence is asked of the heads a second time', async () => {
      let w = 1_000_000;
      const a = device('devBorn', () => ++w, server);
      dbs.push(a.db);
      await space(a.repo, 's1');
      await a.engine.syncAll();
      await eventIn(a.repo, 's1');
      const before = server.headsCalls;
      await a.engine.syncAll();
      expect(server.headsCalls - before).toBe(2);
      expect((await a.db.eventInfos.get('trip'))?.name).toBe('Trip');
      expect(await a.db.eventSpaces.get(eventSpaceId('trip', 's1'))).toBeTruthy();
    });

    it('#883: rows laid into a scope are followed by one more look at the heads, and a pull only of a space that moved since', async () => {
      let wa = 1_000_000;
      const owner = device('settleOwner', () => ++wa, server);
      dbs.push(owner.db);
      await space(owner.repo, 's1');
      await eventIn(owner.repo, 's1');
      await owner.engine.syncAll();
      let wb = 2_000_000;
      const b = device('settleMember', () => ++wb, server);
      dbs.push(b.db);
      await b.engine.syncAll();
      expect(await scopeSettled(b.storeBackend, SCOPE)).toBe(true);

      // nothing moved: no second look, no pull
      let heads = server.headsCalls;
      const pulls = server.pullCalls;
      await b.engine.syncAll();
      expect(server.headsCalls - heads).toBe(1);
      expect(server.pullCalls - pulls).toBe(0);

      // the event moved, its space did not: one more look, and the space is not pulled
      await owner.repo.upsert('eventInfo', SCOPE, 'trip', { name: 'Trip to the lake' });
      await owner.engine.syncAll();
      heads = server.headsCalls;
      server.pulledSpaces.length = 0;
      await b.engine.syncAll();
      expect(server.headsCalls - heads).toBe(2);
      expect(server.pulledSpaces).toEqual([SCOPE]);
      expect(await scopeSettled(b.storeBackend, SCOPE)).toBe(true);

      // the space moves while the device reads the event: the second look finds it, and its rows are here before the scope counts as read
      await owner.repo.upsert('eventInfo', SCOPE, 'trip', { name: 'Trip' });
      await owner.engine.syncAll();
      const pull = server.pull.bind(server);
      let moved = false;
      const spy = vi.spyOn(server, 'pull').mockImplementation(async (spaceId, since) => {
        if (spaceId === SCOPE && !moved) {
          moved = true;
          await owner.repo.upsert('category', 's1', 'cat-late', { name: 'Late' });
          await owner.engine.syncSpace('s1');
        }
        return pull(spaceId, since);
      });
      heads = server.headsCalls;
      await b.engine.syncAll();
      spy.mockRestore();
      expect(moved).toBe(true);
      expect(server.headsCalls - heads).toBe(2);
      expect((await b.db.categories.get('cat-late'))?.name).toBe('Late');
      expect(await scopeSettled(b.storeBackend, SCOPE)).toBe(true);
    });

    it('#883: a scope’s changes wait while a space it links still has changes to send, and go with the round that sends those', async () => {
      let w = 1_000_000;
      let now = 0;
      const a = device('devWords', () => ++w, server, () => now);
      dbs.push(a.db);
      await space(a.repo, 's1');
      await eventIn(a.repo, 's1');
      await a.engine.syncAll();
      await a.repo.upsert('category', 's1', 'cat-word', { name: 'Word' });
      await a.repo.upsert('eventInfo', SCOPE, 'trip', { name: 'Trip, renamed' });
      // the space is told to come back later: its change stays queued, and the scope's with it
      server.limits.set('s1', new SyncHttpError(429, 60_000, undefined, { code: 'spaces-per-day', max: 20, used: 20 }));
      server.pushAttempts.length = 0;
      await a.engine.syncAll();
      expect(server.pushAttempts).toEqual(['s1']);
      expect((await a.db.outbox.toArray()).map((op) => op.spaceId).sort()).toEqual([SCOPE, 's1']);

      server.limits.clear();
      now = 60_001;
      await a.engine.syncAll();
      expect(await a.db.outbox.count()).toBe(0);
      expect((await server.pull(SCOPE, 0)).ops.some((op) => op.fields.name === 'Trip, renamed')).toBe(true);
    });

    it('#883: a pull from a space’s start marks it as a part until it reaches the end, and a space with nothing in it still gets a place', async () => {
      let w = 1_000_000;
      const a = device('devOpen', () => ++w, server);
      dbs.push(a.db);
      await drainPull(a.storeBackend, a.repo, server, 's-empty');
      expect((await a.storeBackend.metaGet(cursorKey('s-empty')))?.value).toBe(0);
      expect(await a.storeBackend.metaGet(openKey('s-empty'))).toBeUndefined();

      // three rows, two to a page, and the wake's time is up after the first page
      const owner = device('devOpenOwner', () => ++w, server);
      dbs.push(owner.db);
      await space(owner.repo, 's1');
      await owner.repo.upsert('category', 's1', 'c1', { name: 'One' });
      await owner.repo.upsert('category', 's1', 'c2', { name: 'Two' });
      await owner.engine.syncAll();
      server.pageSize = 2;
      await drainPull(a.storeBackend, a.repo, server, 's1', { deadline: 0, now: () => 1 });
      expect(await a.storeBackend.metaGet(openKey('s1'))).toBeTruthy();
      expect(await a.db.categories.get('c2')).toBeUndefined();
      await drainPull(a.storeBackend, a.repo, server, 's1');
      expect(await a.storeBackend.metaGet(openKey('s1'))).toBeUndefined();
      expect((await a.db.categories.get('c2'))?.name).toBe('Two');
    });

    it('a scope the heads stop naming leaves the device whole, with no notice: its event left every space this person reads', async () => {
      let wa = 1_000_000;
      const owner = device('scopeOwner', () => ++wa, server);
      dbs.push(owner.db);
      await space(owner.repo, 's1');
      await eventIn(owner.repo, 's1');
      await owner.engine.syncAll();
      let wb = 2_000_000;
      const b = device('scopeMember', () => ++wb, server);
      dbs.push(b.db);
      await b.engine.syncAll();
      expect((await b.db.eventInfos.get('trip'))?.name).toBe('Trip');

      server.forbiddenSpaces.add(SCOPE);
      await b.engine.syncAll();
      expect(await b.db.eventInfos.get('trip')).toBeUndefined();
      expect(await b.db.eventSpaces.count()).toBe(0);
      expect(useEvicted.getState().evicted).toBeNull();
      expect((await b.db.spaces.get('s1'))?.name).toBe('Home');
    });

    it('a device whose older build skipped part of a scope takes its events from their start, once', async () => {
      let wa = 1_000_000;
      const owner = device('retakeOwner', () => ++wa, server);
      dbs.push(owner.db);
      await space(owner.repo, 's1');
      await eventIn(owner.repo, 's1');
      await owner.engine.syncAll();
      let wb = 2_000_000;
      const b = device('retakeLate', () => ++wb, server);
      dbs.push(b.db);
      await b.engine.syncAll();
      const linkId = eventSpaceId('trip', 's1');
      // as that build left it: the link never laid down, the cursor past it, and no mark of this pass
      await b.storeBackend.deleteRow('eventSpace', linkId);
      await b.storeBackend.metaDelete(SCOPES_RETAKEN_KEY);
      const head = (await b.storeBackend.metaGet(cursorKey(SCOPE)))?.value;

      await b.engine.syncAll();
      expect((await b.db.eventSpaces.get(linkId))?.linkedSpaceId).toBe('s1');
      expect((await b.storeBackend.metaGet(cursorKey(SCOPE)))?.value).toBe(head);
      expect((await b.storeBackend.metaGet(SCOPES_RETAKEN_KEY))?.value).toBe(1);

      // once: a scope is not read whole again on every round
      const pulls = server.pullCalls;
      await b.engine.syncAll();
      expect(server.pullCalls).toBe(pulls);
    });

    it('purging a scope clears all five of its tables and its history', async () => {
      let w = 1_000_000;
      const a = device('devPurge', () => ++w, server);
      dbs.push(a.db);
      await eventIn(a.repo, 's1');
      await a.repo.upsert('eventSplit', SCOPE, 'bond', { eventId: 'trip', splitId: 'split-1' });
      await a.repo.upsert('eventTx', SCOPE, 'claim', { eventId: 'trip', txId: 't1', key: '100#0', claimSpaceId: 's1', home: 's1', txAbsCents: 100, absCents: 100, at: '2026-07-01T10:00:00Z', title: 'Taxi', date: '2026-07-01', amountCents: -100, currency: 'EUR', txType: 'expense', spentCents: 100, receivedCents: 0 });
      await a.repo.upsert('eventFile', SCOPE, 'pic', { eventId: 'trip', claimId: 'claim', dataUrl: 'data:image/jpeg;base64,AAAA' });
      await a.repo.upsert('activity', SCOPE, 'line', { kind: 'eventAdd', detail: 'Trip', at: '2026-07-01T10:00:00Z' });
      await a.engine.purgeSpace(SCOPE);
      for (const table of [a.db.eventInfos, a.db.eventSpaces, a.db.eventSplits, a.db.eventTxs, a.db.eventFiles, a.db.activities]) {
        expect(await table.count()).toBe(0);
      }
      expect(await a.db.outbox.count()).toBe(0);
      expect(SPACE_SCOPED).toEqual(expect.arrayContaining(['eventInfo', 'eventSpace', 'eventTx', 'eventFile', 'eventSplit', 'activity']));
    });
  });

  it('big outboxes push in chunks; a poisoned space never starves the others', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);

    // 650 queued ops → three chunked pushes (300/300/50), all drained
    await a.repo.upsert('space', 's1', 's1', { name: 'Big', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (let i = 0; i < 649; i++) await a.repo.upsert('receipt', 's1', `r${i}`, { merchant: 'AH', totalCents: i });
    await a.engine.syncAll();
    expect(server.pushCalls).toEqual([300, 300, 50]);
    expect(await a.db.outbox.count()).toBe(0);

    await a.repo.upsert('space', 's-poison', 's-poison', { name: 'Bad', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('space', 's2', 's2', { name: 'Good', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    server.rejectedSpaces.add('s-poison');
    await a.engine.syncAll();
    const s2Outbox = (await a.db.outbox.toArray()).filter((o) => o.spaceId === 's2');
    expect(s2Outbox).toHaveLength(0);
    // rejected ops leave the OUTBOX (no eternal 400 wedge) but are QUARANTINED in meta, never lost
    const poisonOutbox = (await a.db.outbox.toArray()).filter((o) => o.spaceId === 's-poison');
    expect(poisonOutbox).toHaveLength(0);
    const parked = (await a.db.meta.get('parkedOps_s-poison'))?.value as unknown[];
    expect(parked.length).toBeGreaterThan(0);
    // the report names the kind of change and the answer, never which row or space
    const reported = vi.mocked(reportError).mock.calls.map(([, error]) => String((error as Error).message));
    expect(reported).toContain('server rejected op (400), parked: entity=space');
    expect(reported.some((message) => message.includes('s-poison'))).toBe(false);
  });

  it('a push is cut by what its changes carry, not only by their number (#630): photos go a few at a time, a huge one alone', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Photos', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    server.pushCalls.length = 0;

    const photo = 'p'.repeat(PUSH_CHARS / 4);
    for (let i = 0; i < 7; i++) await a.repo.upsert('receiptFile', 's1', `photo${i}`, { ownerId: `link${i}`, dataUrl: photo });
    await a.repo.upsert('receiptFile', 's1', 'scan', { ownerId: 'link-scan', dataUrl: 'p'.repeat(PUSH_CHARS + 1) });
    await a.repo.upsert('receiptFile', 's1', 'last', { ownerId: 'link-last', dataUrl: 'small' });
    await a.engine.syncAll();

    // three quarter-size photos fit a push (the fourth would pass it); the scan, larger than a push, travels alone
    expect(server.pushCalls).toEqual([3, 3, 1, 1, 1]);
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('a push too large for the server (413) is split until it fits: everything arrives and nothing is parked', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Photos', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (let i = 0; i < 9; i++) await a.repo.upsert('receipt', 's1', `photo${i}`, { source: 'photo', totalCents: i });
    server.maxOpsPerPush = 3;
    await a.engine.syncAll();
    expect(await a.db.outbox.count()).toBe(0);
    expect(server.pushCalls).toEqual([3, 2, 3, 2]);
    expect(await a.db.meta.get('parkedOps_s1')).toBeUndefined();
    expect((await server.pull('s1', 0)).ops.filter((op) => op.entity === 'receipt')).toHaveLength(9);
  });

  it('a day\'s share of the server that is spent holds every push until the time asked, keeps the queue, still pulls and says nothing', async () => {
    let w = 1_000_000;
    let now = 0;
    const a = device('devA', () => ++w, server, () => now);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Busy', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    for (const n of [1, 2]) await a.repo.upsert('account', 's1', `acc-${n}`, { name: `Account ${n}` });
    const queued = await a.db.outbox.count();
    vi.mocked(reportError).mockClear();

    server.limits.set('*', new SyncHttpError(429, 3_600_000, undefined, { code: 'push-rows-per-day', max: 10, used: 10 }));
    await a.engine.syncAll();
    expect(await a.db.outbox.count()).toBe(queued);
    expect(a.engine.getStatus()).toBe('idle');
    expect(a.engine.pushHold()).toEqual({ until: 3_600_000, code: 'push-rows-per-day' });
    expect(reportError).not.toHaveBeenCalled();

    // what others write still arrives, and no push leaves while the hold lasts
    let wb = 2_000_000;
    const b = device('devB', () => ++wb, server);
    dbs.push(b.db);
    server.limits.clear();
    await b.engine.syncAll();
    await b.repo.upsert('account', 's1', 'acc-b', { name: 'From B' });
    await b.engine.syncAll();
    const attempts = server.pushAttempts.length;
    now += 60_000;
    await a.engine.syncAll();
    expect(server.pushAttempts).toHaveLength(attempts);
    expect((await a.db.accounts.toArray()).map((row) => row.name)).toContain('From B');

    now = 3_600_001;
    await a.engine.syncAll();
    expect(await a.db.outbox.count()).toBe(0);
    expect(a.engine.pushHold()).toBeNull();
  });

  it('a new space past the day\'s count waits for the time asked with its queue, while every other space goes on', async () => {
    let w = 1_000_000;
    let now = 0;
    const a = device('devA', () => ++w, server, () => now);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    await a.repo.upsert('space', 's-new', 's-new', { name: 'Tomorrow', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('account', 's1', 'acc-1', { name: 'Today' });
    server.limits.set('s-new', new SyncHttpError(429, 7_200_000, undefined, { code: 'spaces-per-day', max: 20, used: 20 }));
    const pull = server.pull.bind(server);
    vi.spyOn(server, 'pull').mockImplementation(async (spaceId, since) => {
      if (spaceId === 's-new' && server.limits.has('s-new')) throw new SyncHttpError(403);
      return pull(spaceId, since);
    });

    await a.engine.syncAll();
    now += 60_000;
    await a.engine.syncAll();
    expect(await a.db.spaces.get('s-new')).toBeDefined();
    expect((await a.db.outbox.toArray()).every((op) => op.spaceId === 's-new')).toBe(true);
    expect(await a.db.outbox.count()).toBeGreaterThan(0);
    expect((await server.pull('s1', 0)).ops.some((op) => op.entityId === 'acc-1')).toBe(true);
    expect(a.engine.pushHold()).toEqual({ until: 7_200_000, code: 'spaces-per-day' });

    server.limits.clear();
    now = 7_200_001;
    await a.engine.syncAll();
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('a new space past the server\'s count is kept aside whole at once with the reason, and every other space goes on', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('space', 's-many', 's-many', { name: 'One more', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (const n of [1, 2, 3]) await a.repo.upsert('account', 's-many', `acc-${n}`, { name: `Account ${n}` });
    const queued = (await a.db.outbox.toArray()).filter((o) => o.spaceId === 's-many').length;
    server.limits.set('s-many', new SyncHttpError(413, undefined, undefined, { code: 'spaces-total', max: 50, used: 50 }));
    // a space the server never created is no space of this person's there: its pull is refused
    const pull = server.pull.bind(server);
    const pulls = vi.spyOn(server, 'pull').mockImplementation(async (spaceId, since) => {
      if (spaceId === 's-many' && server.limits.has('s-many')) throw new SyncHttpError(403);
      return pull(spaceId, since);
    });
    vi.mocked(reportError).mockClear();

    await a.engine.syncAll();
    await a.engine.syncAll();
    // never read as being taken out of it: the space and what was kept aside stay on this device
    expect(await a.db.spaces.get('s-many')).toBeDefined();
    expect(pulls.mock.calls.some(([spaceId]) => spaceId === 's-many')).toBe(false);
    expect(await a.db.outbox.count()).toBe(0);
    expect(server.pushAttempts.filter((space) => space === 's-many')).toHaveLength(1);
    const parked = (await a.db.meta.get('parkedOps_s-many'))?.value as { refusedFor?: string }[];
    expect(parked).toHaveLength(queued);
    expect(parked.every((op) => op.refusedFor === 'spaces-total')).toBe(true);
    expect((await server.pull('s1', 0)).ops.length).toBeGreaterThan(0);
    expect(reportError).not.toHaveBeenCalled();
    expect(a.engine.getStatus()).toBe('idle');

    // offered again while the count still stands: one answer stands for the whole space
    const attempts = server.pushAttempts.length;
    await a.engine.retryRefused();
    expect(server.pushAttempts.slice(attempts).filter((space) => space === 's-many')).toHaveLength(1);
    expect(await a.db.spaces.get('s-many')).toBeDefined();

    // offered again once the person made room: the reason is never sent along
    server.limits.clear();
    await a.engine.retryRefused();
    expect(await a.db.meta.get('parkedOps_s-many')).toEqual(expect.objectContaining({ value: [] }));
    expect((await server.pull('s-many', 0)).ops.every((op) => !('refusedFor' in op))).toBe(true);
  });

  it('a change too large for the server is kept aside with the reason, without a report, and the rest goes on', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Scans', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.engine.syncAll();
    await a.repo.upsert('receiptFile', 's1', 'huge', { ownerId: 'link-huge', dataUrl: 'p'.repeat(100) });
    await a.repo.upsert('account', 's1', 'acc-1', { name: 'After it' });
    const tooLarge = new SyncHttpError(413, undefined, undefined, { code: 'change-bytes', max: 16, used: 17 });
    const push = server.push.bind(server);
    vi.spyOn(server, 'push').mockImplementation(async (spaceId, clientId, ops) => {
      if (ops.some((op) => op.entityId === 'huge')) throw tooLarge;
      return push(spaceId, clientId, ops);
    });
    vi.mocked(reportError).mockClear();

    await a.engine.syncAll();
    const parked = (await a.db.meta.get('parkedOps_s1'))?.value as { entityId: string; refusedFor?: string }[];
    expect(parked.map((op) => [op.entityId, op.refusedFor])).toEqual([['huge', 'change-bytes']]);
    expect(await a.db.outbox.count()).toBe(0);
    expect((await server.pull('s1', 0)).ops.some((op) => op.entityId === 'acc-1')).toBe(true);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('parked (400-rejected) ops are re-offered and catch up once the server accepts them', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's-heal', 's-heal', { name: 'Heals', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    server.rejectedSpaces.add('s-heal');
    await a.engine.syncAll();
    expect(((await a.db.meta.get('parkedOps_s-heal'))?.value as unknown[]).length).toBeGreaterThan(0);

    server.rejectedSpaces.delete('s-heal');
    const revived = new SyncEngine(a.storeBackend, a.repo, server, 'devA');
    await revived.syncAll();
    expect((await a.db.meta.get('parkedOps_s-heal'))?.value as unknown[]).toHaveLength(0);
    expect((await server.pull('s-heal', 0)).ops.some((op) => op.entity === 'space')).toBe(true);
  });

  it('a refused change is kept however many refused changes already wait', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    const earlier = Array.from({ length: 500 }, (_, i) => ({ opId: `old${i}`, spaceId: 's-full', entity: 'receipt', entityId: `r${i}`, fields: {}, hlc: '0mj4k2b00-0000-devA' }));
    await a.db.meta.put({ key: 'parkedOps_s-full', value: earlier });
    await a.repo.upsert('space', 's-full', 's-full', { name: 'Full', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    server.rejectedSpaces.add('s-full');
    await a.engine.syncAll();
    const parked = (await a.db.meta.get('parkedOps_s-full'))?.value as { opId: string }[];
    expect(parked).toHaveLength(501);
    expect(parked[0].opId).toBe('old0');
  });

  it('refused changes are offered again on request, without waiting for the next start', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's-again', 's-again', { name: 'Again', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    server.rejectedSpaces.add('s-again');
    await a.engine.syncAll();
    expect(((await a.db.meta.get('parkedOps_s-again'))?.value as unknown[]).length).toBeGreaterThan(0);

    server.rejectedSpaces.delete('s-again');
    await a.engine.syncAll();
    expect(((await a.db.meta.get('parkedOps_s-again'))?.value as unknown[]).length).toBeGreaterThan(0);
    // a round already under way is waited for: the answer is about the round that offered them
    void a.engine.syncAll();
    expect(await a.engine.retryRefused()).toBe(true);
    expect((await a.db.meta.get('parkedOps_s-again'))?.value as unknown[]).toHaveLength(0);
  });

  it('fresh device discovers and pulls spaces it has never seen', async () => {
    let wa = 1_000_000;
    const a = device('devA', () => ++wa, server);
    dbs.push(a.db);
    await a.repo.upsert('space', 's1', 's1', { name: 'Existing', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Mine', balanceCents: 42 });
    await a.engine.syncAll();

    let wb = 2_000_000;
    const b = device('devB', () => ++wb, server);
    dbs.push(b.db);
    await b.engine.syncAll();

    expect((await b.db.spaces.get('s1'))?.name).toBe('Existing');
    expect((await b.db.accounts.get('acc1'))?.balanceCents).toBe(42);
  });

  it('interrupted push retries safely (idempotent op ids)', async () => {
    let w = 1_000_000;
    const a = device('devA', () => ++w, server);
    dbs.push(a.db);

    await a.repo.upsert('space', 's1', 's1', { name: 'Solo', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });

    const outbox = await a.db.outbox.toArray();
    await server.push('s1', 'devA', outbox);
    await a.engine.syncSpace('s1');

    const pull = await server.pull('s1', 0);
    expect(pull.ops).toHaveLength(outbox.length);
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('#305 bug 4: a paged server drains fully — the head cursor never eats the tail', async () => {
    let wa = 1_000_000;
    const a = device('devA', () => ++wa, server);
    dbs.push(a.db);
    for (let i = 0; i < 25; i++) {
      await a.repo.upsert('category', 's-page', `c${i}`, { name: `Cat ${i}` });
    }
    await a.engine.syncAll();

    server.pageSize = 10; // the real server pages at 1000
    let wb = 2_000_000;
    const b = device('devB', () => ++wb, server);
    dbs.push(b.db);
    await b.engine.syncAll();
    expect((await b.db.categories.toArray()).filter((row) => row.deleted === 0)).toHaveLength(25);
    expect(server.pullCalls).toBeGreaterThan(2);

    // an OLD server without nextSince: the dense-seq fallback still drains
    server.omitNextSince = true;
    let wc = 3_000_000;
    const c = device('devC', () => ++wc, server);
    dbs.push(c.db);
    await c.engine.syncAll();
    expect((await c.db.categories.toArray()).filter((row) => row.deleted === 0)).toHaveLength(25);
  });
});

describe('the sync round span (user 2026-10-09)', () => {
  beforeEach(() => {
    dbCounter++;
    perfSpans.attrs.clear();
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('carries what moved as counts — spaces, ops pushed, rows pulled — never contents', async () => {
    const server = new InMemoryServer();
    let w = 4_000_000;
    const a = device('spanA', () => ++w, server);
    const b = device('spanB', () => ++w, server);
    await a.repo.upsert('space', 's1', 's1', { name: 'Spanned', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await a.repo.upsert('account', 's1', 'acc1', { name: 'Main', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });

    await a.engine.syncAll();
    // two ops out; the pull after it reads them back (own ops merge as no-ops, they still count as rows pulled)
    expect(perfSpans.attrs.get('sync.round')).toEqual({ 'sync.spaces': 1, 'sync.ops_pushed': 2, 'sync.rows_pulled': 2, 'sync.ok': true });
    expect(perfSpans.attrs.get('sync.push')).toEqual({ 'sync.ops': 2 });
    expect(perfSpans.attrs.get('sync.pull')).toEqual({ 'sync.rows': 2 });
    expect(perfSpans.attrs.has('sync.handshake')).toBe(true);
    expect(perfSpans.attrs.has('sync.spaces')).toBe(true);

    await b.engine.syncAll();
    expect(perfSpans.attrs.get('sync.round')).toEqual({ 'sync.spaces': 1, 'sync.ops_pushed': 0, 'sync.rows_pulled': 2, 'sync.ok': true });

    server.pullStatus = 500;
    await b.engine.syncAll();
    expect(perfSpans.attrs.get('sync.round')).toMatchObject({ 'sync.ok': false });
    await a.db.delete();
    await b.db.delete();
  });
});
