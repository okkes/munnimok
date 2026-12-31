// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { NO_INGEST } from '@/test/connectorFixtures';
import { ConnectorError, connectorApi } from '@/features/connectors/api';
import { readBundle } from '@/features/connectors/bundles';
import { syncConnection } from '@/features/connectors/connectorSync';
import { sayAllStored } from '@/features/connectors/signInStored';
import {
  adoptWrapIfApproved,
  approveDevice,
  disableConnectionSync,
  enableConnectionSync,
  listSyncDevices,
  pullConnections,
  pushConnection,
  requestEnrollment,
  syncEnabled,
} from './connectionSync';

/** the server as SC1 defines it: dumb storage it cannot read */
function fakeServer() {
  const devices = new Map<string, { publicJwk: string; name: string; wrappedCsk: string | null }>();
  const ciphers = new Map<string, string>();
  const written = new Map<string, string>();
  let writes = 0;
  /** what another device writes between this one's look and its own write */
  const link: { down: boolean; busy: boolean; between?: () => void } = { down: false, busy: false };
  const write = (connectionId: string, cipher: string) => {
    ciphers.set(connectionId, cipher);
    written.set(connectionId, `write-${++writes}`);
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (link.down) throw new TypeError('Failed to fetch');
      if (link.busy) return new Response('{"error":"database-unreachable"}', { status: 503 });
      const url = new URL(String(input), 'http://api');
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
      const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });
      const wrapMatch = /\/me\/connection-sync\/devices\/([^/]+)\/wrap$/.exec(url.pathname);
      const connMatch = /\/me\/connection-sync\/connections\/([^/]+)$/.exec(url.pathname);

      if (url.pathname === '/me/connection-sync/devices' && method === 'POST') {
        const existing = devices.get(body.deviceId);
        devices.set(body.deviceId, {
          publicJwk: body.publicJwk,
          name: body.name,
          wrappedCsk: existing && existing.publicJwk === body.publicJwk ? existing.wrappedCsk : null,
        });
        return json({});
      }
      if (url.pathname === '/me/connection-sync/devices' && method === 'GET') {
        return json([...devices.entries()].map(([deviceId, d]) => ({ deviceId, publicJwk: d.publicJwk, name: d.name, hasWrap: !!d.wrappedCsk, createdAt: '2026-07-17' })));
      }
      if (wrapMatch && method === 'POST') {
        const device = devices.get(decodeURIComponent(wrapMatch[1]));
        if (!device) return json({}, 404);
        device.wrappedCsk = body.wrappedCsk;
        return json({});
      }
      if (wrapMatch && method === 'GET') {
        const device = devices.get(decodeURIComponent(wrapMatch[1]));
        return device?.wrappedCsk ? json({ wrappedCsk: device.wrappedCsk }) : new Response(null, { status: 204 });
      }
      if (connMatch && method === 'PUT') {
        link.between?.();
        link.between = undefined;
        const id = decodeURIComponent(connMatch[1]);
        if ((written.get(id) ?? null) !== body.seen) return json({}, 409);
        write(id, body.cipher);
        return json({});
      }
      if (url.pathname === '/me/connection-sync/connections' && method === 'GET') {
        return json([...ciphers.entries()].map(([connectionId, cipher]) => ({ connectionId, cipher, updatedAt: written.get(connectionId) })));
      }
      if (url.pathname === '/me/connection-sync' && method === 'DELETE') {
        devices.clear();
        ciphers.clear();
        written.clear();
        return json({});
      }
      return json({}, 404);
    }),
  );
  return { devices, ciphers, link, write };
}

describe('E2EE connection sync (two devices, real crypto)', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    sessionStorage.clear();
    for (const s of stores.splice(0)) await s.destroy();
  });

  const backend = () => {
    const b = new DexieBackend(new MunniDB(`munni_cs_${Math.random().toString(36).slice(2)}`));
    stores.push(b);
    return b;
  };

  it('a server that says "later" is no server without a key: nothing is turned on, and a later try works', async () => {
    const server = fakeServer();
    const phone = backend();
    server.link.busy = true;
    await expect(enableConnectionSync(phone)).rejects.toThrow('503');
    expect(await syncEnabled(phone)).toBe(false);
    server.link.busy = false;
    await enableConnectionSync(phone);
    expect(await syncEnabled(phone)).toBe(true);
  });

  it('phone enables, desktop enrolls, approval hands the bundle over — all ciphertext', async () => {
    const server = fakeServer();
    const phone = backend();
    const desktop = backend();

    await phone.connectorConnPut({ id: 'c-ah', provider: 'ah', bundle: 'sb_v1.secret-bundle', state: 'active', refreshedAt: '2026-07-17T10:00:00Z' });
    await enableConnectionSync(phone);
    await pushConnection(phone, 'c-ah');
    expect([...server.ciphers.values()].join()).not.toContain('secret-bundle');
    expect([...server.ciphers.keys()]).toEqual(['c-ah']);

    await requestEnrollment(desktop);
    expect(await adoptWrapIfApproved(desktop)).toBe(false);

    const pending = (await listSyncDevices()).find((d) => !d.hasWrap)!;
    await approveDevice(phone, pending);

    expect(await adoptWrapIfApproved(desktop)).toBe(true);
    expect((await desktop.connectorConnGet('c-ah'))?.state).toBe('active');
    expect(await readBundle(desktop, 'c-ah')).toBe('sb_v1.secret-bundle');
  });

  it('pull adopts only a fresher bundle; global off wipes the server', async () => {
    fakeServer();
    const phone = backend();
    await phone.connectorConnPut({ id: 'c-ah', provider: 'ah', bundle: 'sb_v1.old', state: 'active', refreshedAt: '2026-07-17T10:00:00Z' });
    await enableConnectionSync(phone);
    await pushConnection(phone, 'c-ah');

    // local copy rotated meanwhile — the pull must not clobber it
    await phone.connectorConnPut({ id: 'c-ah', provider: 'ah', bundle: 'sb_v1.newer', state: 'active', refreshedAt: '2026-07-17T12:00:00Z' });
    expect(await pullConnections(phone)).toBe(0);
    expect(await readBundle(phone, 'c-ah')).toBe('sb_v1.newer');

    await disableConnectionSync(phone);
    expect(await listSyncDevices()).toEqual([]);
  });

  it('turned off without a connection, it is off here at once and the server copy is erased on the next app open', async () => {
    const server = fakeServer();
    const phone = backend();
    await phone.connectorConnPut({ id: 'c-ah', provider: 'ah', bundle: 'sb_v1.old', state: 'active', refreshedAt: '2026-07-17T10:00:00Z' });
    await enableConnectionSync(phone);
    await pushConnection(phone, 'c-ah');

    server.link.down = true;
    await disableConnectionSync(phone);
    expect(await syncEnabled(phone)).toBe(false);
    expect(server.ciphers.size).toBe(1);

    server.link.down = false;
    await pullConnections(phone);
    expect(server.ciphers.size).toBe(0);
    expect(server.devices.size).toBe(0);
    // erased once: a later sign-up on this device is not erased again
    await enableConnectionSync(phone);
    await pullConnections(phone);
    expect(server.devices.size).toBe(1);
  });

  it('a sibling’s fresher sign-in is adopted without losing this device’s last sync or the older history it still owes', async () => {
    fakeServer();
    const phone = backend();
    const desktop = backend();
    await phone.connectorConnPut({
      id: 'c-bank',
      provider: 'mock-bank',
      bundle: 'sb_v1.phone',
      state: 'active',
      refreshedAt: '2026-11-01T10:00:00Z',
      lastSyncAt: '2026-11-20T08:00:00Z',
      backfill: { until: '2026-03-10' },
    });
    await enableConnectionSync(phone);
    await requestEnrollment(desktop);
    await approveDevice(phone, (await listSyncDevices()).find((d) => !d.hasWrap)!);
    await adoptWrapIfApproved(desktop);

    // the computer signed in again: a newer row that never synced and knows nothing of the older history
    await desktop.connectorConnPut({ id: 'c-bank', provider: 'mock-bank', bundle: 'sb_v1.desktop', state: 'active', refreshedAt: '2026-11-21T09:00:00Z' });
    await pushConnection(desktop, 'c-bank');
    expect(await pullConnections(phone)).toBe(1);

    const adopted = await phone.connectorConnGet('c-bank');
    expect(adopted?.lastSyncAt).toBe('2026-11-20T08:00:00Z');
    expect(adopted?.backfill).toEqual({ until: '2026-03-10' });

    // both owe older history: the two windows joined, down to the party's floor this device still owed
    await desktop.connectorConnPut({ ...(await desktop.connectorConnGet('c-bank'))!, refreshedAt: '2099-01-01T00:00:00Z', backfill: { since: '2025-09-01', until: '2026-05-01' } });
    await pushConnection(desktop, 'c-bank');
    await pullConnections(phone);
    expect((await phone.connectorConnGet('c-bank'))?.backfill).toEqual({ until: '2026-05-01' });
  });

  const two = async () => {
    const phone = backend();
    const laptop = backend();
    await enableConnectionSync(phone);
    await requestEnrollment(laptop);
    await approveDevice(phone, (await listSyncDevices()).find((d) => !d.hasWrap)!);
    await adoptWrapIfApproved(laptop);
    return { phone, laptop };
  };
  const held = (bundleNumber: number, refreshedAt: string) =>
    ({ id: 'c-ah', provider: 'ah', sessionId: 'ses_1', bundle: `sb_v1.${bundleNumber}`, bundleNumber, state: 'active', refreshedAt }) as const;

  it('of two sign-ins of one session the higher number is the newer, whatever a device’s clock says', async () => {
    fakeServer();
    const { phone, laptop } = await two();
    // the laptop's clock runs a year ahead, and what it holds is the older one
    await phone.connectorConnPut(held(7, '2026-12-31T10:00:00Z'));
    await laptop.connectorConnPut(held(5, '2027-12-31T10:00:00Z'));

    expect(await pushConnection(phone, 'c-ah')).toBe(true);
    // the laptop would write over it: it takes the newer one instead
    expect(await pushConnection(laptop, 'c-ah')).toBe(true);
    expect(await readBundle(laptop, 'c-ah')).toBe('sb_v1.7');
    expect(await pullConnections(phone)).toBe(0);
    expect(await readBundle(phone, 'c-ah')).toBe('sb_v1.7');
  });

  it('a copy another device writes in between is looked at before it is replaced', async () => {
    const server = fakeServer();
    const { phone, laptop } = await two();
    await phone.connectorConnPut(held(8, '2026-12-31T10:00:00Z'));
    await laptop.connectorConnPut(held(6, '2026-12-31T11:00:00Z'));
    await pushConnection(phone, 'c-ah');
    const newest = server.ciphers.get('c-ah')!;
    server.ciphers.clear();
    server.link.between = () => server.write('c-ah', newest);

    expect(await pushConnection(laptop, 'c-ah')).toBe(true);
    expect(await readBundle(laptop, 'c-ah')).toBe('sb_v1.8');
    expect(server.ciphers.get('c-ah')).toBe(newest);
  });

  it('a device refused with an older sign-in goes on with the newest one its sibling shared, and nobody signs in', async () => {
    fakeServer();
    const { phone, laptop } = await two();
    await phone.connectorConnPut(held(7, '2026-12-31T10:00:00Z'));
    await laptop.connectorConnPut(held(5, '2026-12-31T09:00:00Z'));
    await pushConnection(phone, 'c-ah');
    const refusal = new ConnectorError(401, { code: 'session_expired', retriable: false, userAction: 'reauth', messageKey: 'connect.error.session_expired' });
    const sync = vi.spyOn(connectorApi, 'sync').mockImplementation(async (_provider, body) => {
      if (body.bundle !== 'sb_v1.7') throw refusal;
      return { accepted: false, outcome: { sessionId: 'ses_1', state: 'active', ingested: NO_INGEST, session: { bundle: 'sb_v1.8', number: 8, rotated: true } } };
    });
    const stored = vi.spyOn(connectorApi, 'stored').mockResolvedValue();
    const repo = new Repo(laptop, new HlcClock('laptop'), { trackOutbox: false });

    expect(await syncConnection(laptop, repo, 'c-ah')).toMatchObject({ status: 'ok' });

    expect(sync.mock.calls.map(([, body]) => body.bundle)).toEqual(['sb_v1.5', 'sb_v1.7']);
    expect(await laptop.connectorConnGet('c-ah')).toMatchObject({ state: 'active', bundleNumber: 8 });
    // shared before it is said: the phone finds the newest without asking anybody
    expect(stored.mock.calls).toEqual([['ah', 'ses_1', 8]]);
    expect(await pullConnections(phone)).toBe(1);
    expect(await readBundle(phone, 'c-ah')).toBe('sb_v1.8');
  });

  it('a renewed sign-in the other devices cannot find yet is not said to be stored, and is once they can', async () => {
    const server = fakeServer();
    const { phone } = await two();
    await phone.connectorConnPut({ ...held(3, '2026-12-31T10:00:00Z'), bundleUnsaid: true });
    const stored = vi.spyOn(connectorApi, 'stored').mockResolvedValue();
    server.link.down = true;
    await sayAllStored(phone);
    expect(stored).not.toHaveBeenCalled();

    server.link.down = false;
    await sayAllStored(phone);
    await sayAllStored(phone);
    expect(stored.mock.calls).toEqual([['ah', 'ses_1', 3]]);
  });

  it('a sign-in that reached no shared place says so', async () => {
    const server = fakeServer();
    const { phone } = await two();
    await phone.connectorConnPut(held(2, '2026-12-31T10:00:00Z'));
    server.link.down = true;
    expect(await pushConnection(phone, 'c-ah')).toBe(false);
    server.link.down = false;
    expect(await pushConnection(phone, 'c-ah')).toBe(true);
    // nothing is shared where the person never turned it on: there is no other device to wait for
    expect(await pushConnection(backend(), 'c-ah')).toBe(true);
  });

  it('a device without a bundle for a connection pushes nothing for it', async () => {
    const server = fakeServer();
    const web = backend();
    await web.connectorConnPut({ id: 'c-ah', provider: 'ah', state: 'active', refreshedAt: '2026-07-17T10:00:00Z' });
    await enableConnectionSync(web);
    await pushConnection(web, 'c-ah');
    expect(server.ciphers.size).toBe(0);
  });
});
