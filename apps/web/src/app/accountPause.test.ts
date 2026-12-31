// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { apiFetch } from '@/lib/api';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { ApiSyncBackend } from '@/sync/backend';
import { SyncEngine } from '@/sync/engine';
import { HlcClock } from '@/sync/hlc';
import type { Op } from '@/sync/merge';
import { flushOutbox } from '@/sync/swSync';
import { useEvicted } from './evicted';
import { isAccountPaused, setAccountPaused } from './accountPause';
import { useSession } from './session';
import { isSessionExpired, resetSessionExpiryForTests } from './sessionExpiry';

vi.mock('@/lib/report', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));

const API = 'http://api.test';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/** the sync routes of a server that can suspend this account */
class Server {
  suspended = false;
  readonly taken: Op[] = [];
  readonly asked: string[] = [];

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(String(input), API);
    if (pathname === '/health') return json({ protocol: CLIENT_PROTOCOL, minClientProtocol: 1, capabilities: {} });
    this.asked.push(`${init?.method ?? 'GET'} ${pathname}`);
    if (this.suspended) return json({ error: 'access-suspended' }, 503, { 'Retry-After': '60' });
    if (pathname.endsWith('/push')) {
      this.taken.push(...(JSON.parse(String(init?.body)) as { ops: Op[] }).ops);
      return json({ lastSeq: this.taken.length });
    }
    if (pathname === '/sync/heads') {
      const spaces = [...new Set(this.taken.map((op) => op.spaceId))];
      return json(spaces.map((spaceId) => ({ spaceId, latestSeq: this.taken.length, role: 'owner' })));
    }
    return json({ ops: this.taken.map((op, i) => ({ ...op, seq: i + 1 })), latestSeq: this.taken.length, nextSince: this.taken.length });
  };
}

/** #878: a suspended account loses the server and nothing on the device */
describe('an account whose access is suspended', () => {
  const NAME = 'munni_account-pause';
  let server: Server;
  let db: MunniDB;
  let repo: Repo;
  let engine: SyncEngine;
  let now: number;
  const erased = vi.fn();

  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    resetSessionExpiryForTests();
    setAccountPaused(false);
    erased.mockClear();
    globalThis.addEventListener('munni:device-revoked', erased);
    server = new Server();
    vi.stubGlobal('fetch', server.fetch);
    db = new MunniDB(NAME);
    const store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('dev'), { trackOutbox: true });
    now = 0;
    const backend = new ApiSyncBackend({ baseUrl: API, getAuth: async () => ({ bearer: 'made-up-token' }) });
    engine = new SyncEngine(store, repo, backend, 'dev', { now: () => now });
    await repo.upsert('space', 's1', 's1', { name: 'Trip', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await engine.syncAll();
    expect(await db.outbox.count()).toBe(0);
  });

  afterEach(async () => {
    globalThis.removeEventListener('munni:device-revoked', erased);
    vi.unstubAllGlobals();
    setAccountPaused(false);
    await db.delete();
  });

  it('keeps every row and every change, asks no more than the server allows, and sends what waited once access is back', async () => {
    server.suspended = true;
    await repo.upsert('category', 's1', 'c1', { name: 'Written while suspended' });
    const waiting = await db.outbox.count();
    expect(waiting).toBeGreaterThan(0);
    server.asked.length = 0;
    await engine.syncAll();

    expect(isAccountPaused()).toBe(true);
    // the round stopped at its first question: no change left the device
    expect(server.asked).toEqual(['GET /sync/heads']);
    expect(await db.outbox.count()).toBe(waiting);
    expect((await db.spaces.get('s1'))?.name).toBe('Trip');
    expect(erased).not.toHaveBeenCalled();
    expect(useEvicted.getState().evicted).toBeNull();
    expect(isSessionExpired()).toBe(false);
    await engine.syncAll();
    expect(server.asked).toHaveLength(1);

    server.suspended = false;
    now += 61_000;
    await engine.syncAll();
    expect(isAccountPaused()).toBe(false);
    expect(await db.outbox.count()).toBe(0);
    expect(server.taken.some((op) => op.entityId === 'c1' && op.fields.name === 'Written while suspended')).toBe(true);
  });

  it('a screen that asks the server learns it too, and a public answer does not take it back', async () => {
    useSession.setState({ identity: { kind: 'user', sub: 'made-up-sub', testAuth: true } });
    localStorage.setItem('munni_session', JSON.stringify({ kind: 'user', sub: 'made-up-sub', testAuth: true }));
    server.suspended = true;
    expect((await apiFetch('/friends')).status).toBe(503);
    expect(isAccountPaused()).toBe(true);
    server.suspended = false;
    expect((await apiFetch('/catalog')).ok).toBe(true);
    expect(isAccountPaused()).toBe(true);
  });

  it('a server that is away for another reason is no suspended account', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
      String(input).endsWith('/health') ? server.fetch(input) : json({ error: 'restore-settling' }, 503, { 'Retry-After': '30' }),
    );
    await repo.upsert('category', 's1', 'c2', { name: 'Kept' });
    await engine.syncAll();
    expect(isAccountPaused()).toBe(false);
    expect(engine.getStatus()).toBe('offline');
    expect(await db.outbox.count()).toBeGreaterThan(0);
    expect((await db.spaces.get('s1'))?.name).toBe('Trip');
  });

  it('the worker that sends in the background keeps what was refused', async () => {
    const worker = new MunniDB('munni_user_sw-paused');
    try {
      const swRepo = new Repo(new DexieBackend(worker), new HlcClock('dev'), { trackOutbox: true });
      await swRepo.upsert('category', 's1', 'c3', { name: 'Waits' });
      server.suspended = true;
      const session = { apiUrl: API, identityKey: 'user_sw-paused', bearer: 't', expiresAt: Date.now() + 60_000 };
      await expect(flushOutbox({ session })).rejects.toMatchObject({ status: 503 });
      expect(await worker.outbox.count()).toBeGreaterThan(0);
      server.suspended = false;
      await flushOutbox({ session });
      expect(await worker.outbox.count()).toBe(0);
    } finally {
      await worker.delete();
    }
  });
});
