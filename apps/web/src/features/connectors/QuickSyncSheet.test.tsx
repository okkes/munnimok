// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';
import { DexieBackend } from '@/db/backend';
import { identityDbName, MunniDB } from '@/db/schema';
import { HELD_CONNECTIONS_KEY } from '@/application/heldConnections';
import { NO_INGEST, catalogueOf, manifestOf } from '@/test/connectorFixtures';
import { usePendingLogins } from './pendingLogins';
import { useSyncActivity } from './syncActivity';
import type { ProviderManifest } from './types';

/** ING as the relay lists it: a sign-in with app approval on every sync, a fifteen-minute session, the login kept sealed on the device (#543) */
const ING = manifestOf({
  id: 'ing-nl',
  name: 'ING',
  kind: 'bank',
  unattendedFetch: false,
  offersCredentialStore: true,
  auth: { ...manifestOf().auth, flow: 'mobile_approval', session: { ttlSeconds: 900, refreshable: false, rotatesOnUse: false } },
});
/** Albert Heijn: its refresh token syncs it by itself */
const AH = manifestOf({ id: 'ah', name: 'Albert Heijn', kind: 'store', unattendedFetch: true });
/** a shop whose kept sign-in lasts a month: a sign-in first, then it syncs by itself until the party ends it */
const SHOP = manifestOf({
  id: 'mock-shop-month',
  name: 'Webshop',
  unattendedFetch: false,
  auth: { ...manifestOf().auth, session: { ttlSeconds: 2_592_000, refreshable: false, rotatesOnUse: true } },
});
/** an aggregator: the server alone fetches it */
const EB = manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank', secretCustody: 'server', unattendedFetch: true });

const catalogue = (...providers: ProviderManifest[]) => ({ 'GET /connectors/providers': () => catalogueOf(...providers) });
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const expired = () =>
  new Response(JSON.stringify({ error: { code: 'session_expired', retriable: false, userAction: 'reauth', messageKey: 'connect.error.session_expired', detailId: null, retryAfterSeconds: null } }), {
    status: 401,
    headers: { 'Content-Type': 'application/json' },
  });

async function seed(rows: { id: string; manifest: ProviderManifest; device: Record<string, unknown> | null }[]) {
  const { MunniDB } = await import('@/db/schema');
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const { storeFeedId } = await import('@/domain/feedIds');
  const { USER_TEST_SUB } = await import('@/test/harness');
  const db = new MunniDB(USER_TEST_DB);
  const backend = new DexieBackend(db);
  const repo = new Repo(backend, new HlcClock('qs'), { trackOutbox: false });
  for (const { id, manifest, device } of rows) {
    await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), id, { store: manifest.id, kind: manifest.kind, displayName: `${manifest.name} thuis`, connectedAt: '2026-09-01', status: 'ok' });
    // synced minutes ago: neither the app-open keep-alive nor the after-sync pass touches it, so every sync below is the sheet's own
    const minutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    // null: made on another device, so this one holds no row for it
    if (device) await backend.connectorConnPut({ id, provider: manifest.id, bundle: 'sb_v1.seeded', sessionId: `ses-${id}`, state: 'active', refreshedAt: new Date().toISOString(), lastSyncAt: minutesAgo, ...device });
  }
  await backend.metaPut('connectorCatalogue', { etag: null, catalogue: catalogueOf(...rows.map((r) => r.manifest)), at: new Date().toISOString() });
  db.close();
}

/** the sync a sign-in leads to has ended: asked for where a test would otherwise end while it runs */
const synced = (connectionId: string) => waitFor(() => expect(useSyncActivity.getState().activity[connectionId]?.phase).toBe('done'), { timeout: 8000 });

describe('the quick sync on Home (#548)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });
  // the activity outlives the app a test rendered: a sync still running at a test's end reports into the next test and holds its row busy
  afterEach(() => waitFor(() => expect(Object.values(useSyncActivity.getState().activity).every((sync) => sync.phase === 'done')).toBe(true), { timeout: 8000 }));

  it('lists only what needs the person, with what it needs — a kept sign-in that still works, a refresh token and an aggregator sync by themselves', async () => {
    await seed([
      { id: 'c-ing', manifest: ING, device: {} },
      { id: 'c-ah', manifest: AH, device: {} },
      { id: 'c-shop', manifest: SHOP, device: {} },
      // past the month its manifest estimates, yet every sync kept it alive: it is tried, not ended
      { id: 'c-shop-long', manifest: SHOP, device: { refreshedAt: daysAgo(60) } },
      { id: 'c-shop-ended', manifest: SHOP, device: { state: 'needs_reauth' } },
      { id: 'c-eb', manifest: EB, device: null },
    ]);
    renderAppAsUser('/', { api: catalogue(ING, AH, SHOP, EB) });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    const row = await screen.findByTestId('quick-sync-c-ing', {}, { timeout: 5000 });
    expect(row.textContent).toContain('ING thuis');
    expect(screen.getByTestId('quick-sync-state-c-ing').textContent).toBe('ING asks for you at every sync');
    expect(screen.getByTestId('quick-sync-last-c-ing').textContent).toBe('Synced 5 minutes ago');
    expect(screen.getByTestId('quick-sync-state-c-shop-ended').textContent).toBe('The sign-in at Webshop has ended — sign in again to sync');
    expect(screen.getByTestId('quick-sync-go-c-shop-ended').textContent).toBe('Sign in');
    for (const id of ['c-ah', 'c-shop', 'c-shop-long', 'c-eb']) expect(screen.queryByTestId(`quick-sync-${id}`)).toBeNull();
    expect(screen.getByTestId('quick-sync-others').textContent).toContain('Your other connections sync by themselves');
  }, 15_000);

  it('a connection on hold after a restore is listed as that and leads to where it is kept or removed', async () => {
    await seed([{ id: 'c-ing', manifest: ING, device: {} }, { id: 'c-shop', manifest: SHOP, device: {} }]);
    const binding = { sessionId: 'ses-c-shop', provider: SHOP.id, connectionId: 'c-shop', state: 'active', createdAt: '2026-09-01T00:00:00Z', lastSeenAt: '2026-09-01T00:00:00Z', scheduled: false, held: true };
    renderAppAsUser('/', { api: { ...catalogue(ING, SHOP), 'GET /connectors/sessions': () => [binding] } });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    const go = await screen.findByTestId('quick-sync-held-c-shop', {}, { timeout: 5000 });
    expect(screen.getByTestId('quick-sync-state-c-shop').textContent).toBe('On hold after a restore — keep it or remove it');
    expect(screen.queryByTestId('quick-sync-go-c-shop')).toBeNull();
    fireEvent.click(go);
    expect(await screen.findByTestId('conn-held-check-c-shop', {}, { timeout: 5000 })).toBeTruthy();
  }, 15_000);

  it('Sync on a kept month-long session past its estimated lifetime tries it — and only the shop saying it ended brings the sign-in', async () => {
    await seed([
      { id: 'c-ing', manifest: ING, device: {} },
      { id: 'c-shop', manifest: SHOP, device: { refreshedAt: daysAgo(60) } },
    ]);
    // a question waiting is what lists a session that still works
    const binding = { sessionId: 'ses-c-shop', provider: SHOP.id, connectionId: 'c-shop', state: 'awaiting_input', createdAt: '2026-09-01T00:00:00Z', lastSeenAt: '2026-09-01T00:00:00Z', scheduled: false };
    let synced = 0;
    renderAppAsUser('/', {
      api: {
        ...catalogue(ING, SHOP),
        'GET /connectors/sessions': () => [binding],
        [`POST /connectors/${SHOP.id}/sync`]: () => {
          synced += 1;
          return synced === 1 ? { sessionId: 'ses-c-shop', state: 'active', ingested: { ...NO_INGEST, records: 2, receipts: 2 } } : expired();
        },
      },
    });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('quick-sync-go-c-shop', {}, { timeout: 5000 }));
    await waitFor(() => expect(synced).toBe(1), { timeout: 5000 });
    expect(screen.queryByTestId('connect-form')).toBeNull();
    // the shop's own word that the session ended: the sign-in follows at once
    await waitFor(() => expect((screen.getByTestId('quick-sync-go-c-shop') as HTMLButtonElement).disabled).toBe(false), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('quick-sync-go-c-shop'));
    await waitFor(() => expect(synced).toBe(2), { timeout: 5000 });
    expect(await screen.findByTestId('connect-form', {}, { timeout: 5000 })).toBeTruthy();
  }, 20_000);

  it('#730: a running sync tells no last-synced time, adds its runs up, and a tap on the row shows the steps', async () => {
    await seed([{ id: 'c-ing', manifest: ING, device: {} }]);
    const log = [{ kind: 'opening' }, { kind: 'fetching', account: '6789', from: '2026-09-01', to: '2026-12-17' }, { kind: 'fetched', account: '6789', count: 45 }];
    const run = (id: string, state: string, found: number, lines: unknown[]) => ({ jobId: id, sessionId: 'ses-c-ing', state, resource: 'transactions', complete: true, progress: { step: 'downloading', stepsDone: [], found, log: lines } });
    let finish = false;
    // #783: a savings pot without a number is named by what it is, not as "all accounts"
    const pot = { type: 'savings', from: '2026-09-01', to: '2026-12-17' };
    const more = [{ kind: 'opening' }, { kind: 'fetching', ...pot }, { kind: 'fetched', type: 'savings', count: 0 }, { kind: 'fetching', account: '0042', from: '2026-09-01', to: '2026-12-17' }];
    const second = () => (finish ? run('job_b', 'succeeded', 41, [...more, { kind: 'fetched', account: '0042', count: 41 }]) : run('job_b', 'running', 41, more));
    const answer = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    renderAppAsUser('/', {
      api: {
        ...catalogue(ING),
        [`POST /connectors/${ING.id}/sync`]: () => answer({ ...run('job_a', 'succeeded', 45, log), ingested: NO_INGEST }, 202),
        [`POST /connectors/${ING.id}/jobs/job_a/collect`]: () => answer(second(), 202),
        [`GET /connectors/${ING.id}/jobs/job_b`]: () => second(),
        [`POST /connectors/${ING.id}/jobs/job_b/collect`]: () => ({ ...second(), ingested: { ...NO_INGEST, transactions: 86 } }),
      },
    });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    expect((await screen.findByTestId('quick-sync-last-c-ing', {}, { timeout: 5000 })).textContent).toBe('Synced 5 minutes ago');
    fireEvent.click(screen.getByTestId('quick-sync-go-c-ing'));
    await waitFor(() => expect(screen.getByTestId('quick-sync-state-c-ing').textContent).toBe('Fetching… 86 transactions found so far'), { timeout: 5000 });
    expect(screen.queryByTestId('quick-sync-last-c-ing')).toBeNull();

    fireEvent.click(screen.getByTestId('quick-sync-steps-c-ing'));
    const steps = () => [...screen.getByTestId('sync-log-c-ing').querySelectorAll('li')].map((li) => li.textContent);
    expect(steps()).toEqual([
      'Connecting to ING thuis',
      'Fetching …6789, from 1 Sept 2026 to 17 Dec 2026',
      '…6789: 45 transactions found',
      'Fetching a savings account, from 1 Sept 2026 to 17 Dec 2026',
      'A savings account: 0 transactions found',
      'Fetching …0042, from 1 Sept 2026 to 17 Dec 2026',
    ]);
    finish = true;
    await waitFor(() => expect(screen.getByTestId('quick-sync-state-c-ing').textContent).toContain('86 new transactions'), { timeout: 8000 });
    await waitFor(() => expect(screen.getByTestId('quick-sync-last-c-ing').textContent).toBe('Synced this minute'));
    expect(steps().at(-1)).toContain('86 new transactions');

    // #783: the list keeps its newest line in view, until the person scrolls up to read; back at the end it follows again
    const list = screen.getByTestId('sync-log-c-ing');
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 400 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 150 });
    const said: unknown[] = [{ kind: 'opening' }];
    const tell = (line: unknown) => {
      said.push(line);
      act(() => useSyncActivity.getState().seen('c-ing', run('job_c', 'running', 1, [...said]) as never));
    };
    act(() => useSyncActivity.getState().begin('c-ing'));
    tell({ kind: 'finding_accounts' });
    expect(list.scrollTop).toBe(400);
    list.scrollTop = 40;
    fireEvent.scroll(list);
    tell({ kind: 'fetching', account: '6789', from: '2026-09-01', to: '2026-12-17' });
    expect(steps()).toHaveLength(3);
    expect(list.scrollTop).toBe(40);
    list.scrollTop = 245;
    fireEvent.scroll(list);
    tell({ kind: 'fetched', account: '6789', count: 2 });
    expect(list.scrollTop).toBe(400);
    act(() => useSyncActivity.getState().end('c-ing', { status: 'ok', added: 0, accounts: 2, transactions: 0, linked: 0, proposed: 0 }));
    expect(steps().at(-1)).toBe('No new transactions · 2 accounts updated');
    fireEvent.click(screen.getByTestId('sync-log-toggle-c-ing'));
    expect(screen.queryByTestId('sync-log-c-ing')).toBeNull();
  }, 20_000);

  it('the last sync is the newest the app knows — the server’s stamp on the accounts a connection made on another device fetched', async () => {
    await seed([{ id: 'c-ing', manifest: ING, device: null }]);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    await new Repo(new DexieBackend(db), new HlcClock('qs3'), { trackOutbox: false }).upsert('account', 's-user', 'acc-ing', {
      name: 'Betaalrekening', type: 'checking', source: 'connector', provider: 'ing-nl', connectionId: 'c-ing', currency: 'EUR', balanceCents: 0, lastSyncedAt: daysAgo(3),
    });
    db.close();
    renderAppAsUser('/', { api: catalogue(ING) });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId('quick-sync-last-c-ing').textContent).toBe('Synced 3 days ago'), { timeout: 5000 });
  }, 15_000);

  it('a connection that runs by itself is listed while its party waits on a question, saying so', async () => {
    await seed([
      { id: 'c-ing', manifest: ING, device: {} },
      { id: 'c-ah', manifest: AH, device: {} },
    ]);
    const binding = { sessionId: 'ses-c-ah', provider: 'ah', connectionId: 'c-ah', state: 'awaiting_input', createdAt: '2026-09-01T00:00:00Z', lastSeenAt: '2026-09-01T00:00:00Z', scheduled: false };
    renderAppAsUser('/', { api: { ...catalogue(ING, AH), 'GET /connectors/sessions': () => [binding] } });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    expect((await screen.findByTestId('quick-sync-state-c-ah', {}, { timeout: 5000 })).textContent).toBe('Albert Heijn has a question — sync to answer it');
  }, 15_000);

  it('once nothing needs the person the sheet says so, never an empty box', async () => {
    await seed([{ id: 'c-shop', manifest: SHOP, device: { state: 'needs_reauth' } }]);
    renderAppAsUser('/', { api: catalogue(SHOP) });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    await screen.findByTestId('quick-sync-c-shop', {}, { timeout: 5000 });
    // signed in again elsewhere in the app: the kept sign-in works once more
    const { MunniDB } = await import('@/db/schema');
    const { DexieBackend } = await import('@/db/backend');
    const db = new MunniDB(USER_TEST_DB);
    const backend = new DexieBackend(db);
    const row = await backend.connectorConnGet('c-shop');
    await backend.connectorConnPut({ ...row!, state: 'active', refreshedAt: new Date().toISOString() });
    db.close();
    // Home's button and the sheet each read the change on their own: whichever answers first, the open sheet stays
    expect((await screen.findByTestId('quick-sync-none', {}, { timeout: 12_000 })).textContent).toContain('Nothing needs you right now');
    expect(screen.queryByTestId('quick-sync-c-shop')).toBeNull();
    // closed, the sheet is gone and so is the button that nothing asks for any more
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('home-quick-sync')).toBeNull(), { timeout: 5000 });
    expect(screen.queryByTestId('quick-sync-none')).toBeNull();
  }, 25_000);

  it('Home offers no quick sync to someone whose connections all sync by themselves — the cache that knows every party answers without a call', async () => {
    await seed([
      { id: 'c-ing', manifest: ING, device: {} },
      { id: 'c-ah', manifest: AH, device: {} },
    ]);
    let asked = 0;
    renderAppAsUser('/', {
      api: {
        'GET /connectors/providers': () => {
          asked += 1;
          return catalogueOf(ING, AH);
        },
      },
    });
    await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 });
    // the button's query is live now: it must leave with the last connection synced by hand
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { storeFeedId } = await import('@/domain/feedIds');
    const { USER_TEST_SUB } = await import('@/test/harness');
    const db = new MunniDB(USER_TEST_DB);
    await new Repo(new DexieBackend(db), new HlcClock('qs2'), { trackOutbox: false }).remove('storeConn', storeFeedId(USER_TEST_SUB), 'c-ing');
    await waitFor(() => expect(screen.queryByTestId('home-quick-sync')).toBeNull(), { timeout: 5000 });
    db.close();
    expect(asked).toBe(0);
  }, 15_000);

  it('a device whose cached catalogue does not hold the party asks the relay once, and the button follows', async () => {
    await seed([{ id: 'c-ing', manifest: ING, device: {} }]);
    // as on a second device: the connection synced over, the catalogue was cached before ING existed
    const { MunniDB } = await import('@/db/schema');
    const { DexieBackend } = await import('@/db/backend');
    const db = new MunniDB(USER_TEST_DB);
    await new DexieBackend(db).metaPut('connectorCatalogue', { etag: 'old', catalogue: catalogueOf(AH), at: '2026-09-01T00:00:00Z' });
    db.close();
    let asked = 0;
    renderAppAsUser('/', {
      api: {
        'GET /connectors/providers': () => {
          asked += 1;
          return catalogueOf(ING, AH);
        },
      },
    });
    expect(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 })).toBeTruthy();
    expect(asked).toBe(1);
  }, 15_000);

  it('Sync on a session still alive runs the sync right there', async () => {
    await seed([{ id: 'c-ing', manifest: ING, device: {} }]);
    let synced = 0;
    renderAppAsUser('/', {
      api: {
        ...catalogue(ING),
        'POST /connectors/ing-nl/sync': () => {
          synced += 1;
          return { sessionId: 'ses-c-ing', state: 'active', ingested: { ...NO_INGEST, records: 3, transactions: 3 } };
        },
      },
    });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('quick-sync-go-c-ing', {}, { timeout: 5000 }));
    await waitFor(() => expect(synced).toBe(1), { timeout: 5000 });
    expect(screen.queryByTestId('connect-form')).toBeNull();
  }, 15_000);

  it('#543: a session past the party’s own clock signs in again first — with the login this device keeps, nothing to type', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await seed([{ id: 'c-ing', manifest: ING, device: { refreshedAt: twoHoursAgo, credentialBundle: 'cb_v1.kept' } }]);
    let login: { connectionId?: string; inputs?: unknown; credentialBundle?: string } = {};
    const stored: unknown[] = [];
    renderAppAsUser('/', {
      api: {
        ...catalogue(ING),
        'POST /connectors/ing-nl/login': (body) => {
          login = body as typeof login;
          return { sessionId: 'ses-new', state: 'active', bundle: 'sb_v1.fresh', bundleNumber: 1, credentialBundle: 'cb_v1.rotated', notes: [] };
        },
        'POST /connectors/ing-nl/sessions/ses-new/stored': (body) => {
          stored.push(body);
          return {};
        },
        'POST /connectors/ing-nl/sync': () => ({ sessionId: 'ses-new', state: 'active', ingested: NO_INGEST }),
      },
    });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('quick-sync-go-c-ing', {}, { timeout: 5000 }));
    expect((await screen.findByTestId('connect-saved-login', {}, { timeout: 5000 })).textContent).toContain('saved login');
    expect(screen.queryByTestId('connect-field-username')).toBeNull();
    fireEvent.click(screen.getByTestId('connect-next'));
    await waitFor(() => expect(login.connectionId).toBe('c-ing'), { timeout: 5000 });
    expect(login.inputs).toBeUndefined();
    expect(login.credentialBundle).toBe('cb_v1.kept');
    await waitFor(async () => {
      const { MunniDB } = await import('@/db/schema');
      const db = new MunniDB(USER_TEST_DB);
      const row = await db.connectorConns.get('c-ing');
      db.close();
      expect(row?.credentialBundle).toBe('cb_v1.rotated');
      expect(row?.bundleNumber).toBe(1);
    });
    await waitFor(() => expect(stored).toContainEqual({ number: 1 }));
    await synced('c-ing');
  }, 20_000);

  it('#460: older history still to fetch survives the sign-in a sync needs first — the sync after it goes on with it', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await seed([{ id: 'c-ing', manifest: ING, device: { refreshedAt: twoHoursAgo, credentialBundle: 'cb_v1.kept', backfill: { until: '2026-03-10' } } }]);
    const windows: { since?: string; until?: string }[] = [];
    renderAppAsUser('/', {
      api: {
        ...catalogue(ING),
        'POST /connectors/ing-nl/login': () => ({ sessionId: 'ses-new', state: 'active', bundle: 'sb_v1.fresh', notes: [] }),
        'POST /connectors/ing-nl/sync': (body) => {
          windows.push(body as { since?: string; until?: string });
          return { sessionId: 'ses-new', state: 'active', ingested: NO_INGEST, complete: true };
        },
      },
    });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('quick-sync-go-c-ing', {}, { timeout: 5000 }));
    await screen.findByTestId('connect-saved-login', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('connect-next'));
    await waitFor(() => expect(windows.map((w) => w.until)).toEqual([undefined, '2026-03-10']), { timeout: 5000 });
    await synced('c-ing');
  }, 20_000);

  it('#543: "Use another login" brings the fields back', async () => {
    await seed([{ id: 'c-ing', manifest: ING, device: { state: 'needs_reauth', credentialBundle: 'cb_v1.kept' } }]);
    renderAppAsUser('/', { api: catalogue(ING) });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('quick-sync-go-c-ing', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('connect-saved-login-other', {}, { timeout: 5000 }));
    expect(await screen.findByTestId('connect-field-username', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByTestId('connect-saved-login')).toBeNull();
  }, 15_000);
});

describe('Home points at a connection on hold after a restore (#890)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });
  afterEach(() => waitFor(() => expect(Object.values(useSyncActivity.getState().activity).every((sync) => sync.phase === 'done')).toBe(true), { timeout: 8000 }));

  const bound = (held: boolean) => ({ sessionId: 'ses-c-shop', provider: SHOP.id, connectionId: 'c-shop', state: 'active', createdAt: '2026-09-01T00:00:00Z', lastSeenAt: '2026-09-01T00:00:00Z', scheduled: false, held });

  async function remember(ids: string[], database = USER_TEST_DB) {
    const db = new MunniDB(database);
    await new DexieBackend(db).metaPut(HELD_CONNECTIONS_KEY, ids);
    db.close();
  }

  it('a hold the list of connections told shows the button without a request of Home’s own, and it goes once the owner keeps the connection', async () => {
    await seed([{ id: 'c-shop', manifest: SHOP, device: {} }]);
    let held = true;
    const { router, fetchMock } = renderAppAsUser('/connections', {
      api: {
        ...catalogue(SHOP),
        'GET /connectors/sessions': () => [bound(held)],
        [`POST /connectors/${SHOP.id}/sessions/ses-c-shop/confirm`]: () => {
          held = false;
          return new Response(null, { status: 204 });
        },
      },
    });
    await screen.findByTestId('conn-held-check-c-shop', {}, { timeout: 5000 });
    const relayCalls = () => fetchMock.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).includes('/connectors')).length;
    const before = relayCalls();
    await act(() => router.navigate({ to: '/' }));
    const button = await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 });
    expect(relayCalls()).toBe(before);

    fireEvent.click(button);
    fireEvent.click(await screen.findByTestId('quick-sync-held-c-shop', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('conn-held-check-c-shop', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('conn-held-keep', {}, { timeout: 5000 }));
    await screen.findByTestId('conn-sync-c-shop', {}, { timeout: 5000 });
    await act(() => router.navigate({ to: '/' }));
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('home-quick-sync')).toBeNull(), { timeout: 5000 });
  }, 30_000);

  it('a sync refused for the hold tells the device too', async () => {
    await seed([{ id: 'c-shop', manifest: SHOP, device: { lastSyncAt: daysAgo(2) } }]);
    let listed = 0;
    renderAppAsUser('/', {
      api: {
        ...catalogue(SHOP),
        'GET /connectors/sessions': () => {
          listed += 1;
          return [bound(true)];
        },
        [`POST /connectors/${SHOP.id}/sync`]: () =>
          new Response(JSON.stringify({ error: { code: 'connection_held', retriable: false, userAction: 'none', messageKey: 'connect.error.connection_held' } }), { status: 409, headers: { 'Content-Type': 'application/json' } }),
      },
    });
    await screen.findByTestId('home-quick-sync', {}, { timeout: 8000 });
    expect(listed).toBe(0);
  }, 20_000);

  it('a hold lifted on another device goes with the next answer that says so', async () => {
    await seed([{ id: 'c-shop', manifest: SHOP, device: {} }]);
    await remember(['c-shop']);
    renderAppAsUser('/', { api: { ...catalogue(SHOP), 'GET /connectors/sessions': () => [bound(false)] } });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    await screen.findByTestId('quick-sync-none', {}, { timeout: 5000 });
    expect(screen.queryByTestId('quick-sync-c-shop')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('home-quick-sync')).toBeNull(), { timeout: 5000 });
  }, 20_000);

  it('the row stands without a connection to the server, and says what the wait is for', async () => {
    await seed([{ id: 'c-shop', manifest: SHOP, device: {} }]);
    await remember(['c-shop']);
    renderAppAsUser('/', { api: { ...catalogue(SHOP), 'GET /connectors/sessions': () => Promise.reject(new TypeError('Failed to fetch')) } });
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 5000 }));
    await screen.findByTestId('quick-sync-held-c-shop', {}, { timeout: 5000 });
    expect(screen.getByTestId('quick-sync').textContent).toContain('Nothing is fetched from these connections until you say they are still wanted.');
  }, 20_000);

  it('nobody is told of a connection that is not theirs: a member’s shared account, or another person’s on this device', async () => {
    await seed([{ id: 'c-shop', manifest: SHOP, device: {} }]);
    const others = new MunniDB(identityDbName('user_someone-else'));
    await new DexieBackend(others).metaPut(HELD_CONNECTIONS_KEY, ['c-shop']);
    others.close();
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('qs4'), { trackOutbox: false });
    await repo.upsert('account', 's-user', 'acc-theirs', { name: 'Gedeeld', type: 'checking', source: 'connector', provider: EB.id, connectionId: 'c-theirs', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('storeConnLink', 's-user', 'link-theirs', { instanceId: 'c-theirs', store: SHOP.id, displayName: 'Van een ander', feedSpaceId: 'feed-theirs' });
    db.close();
    await remember(['c-theirs']);
    renderAppAsUser('/', { api: catalogue(SHOP, EB) });
    await screen.findByTestId('screen-home', {}, { timeout: 8000 });
    expect(screen.queryByTestId('home-quick-sync')).toBeNull();
    // the button does follow what is remembered: the person's own connection brings it
    await remember(['c-shop', 'c-theirs']);
    fireEvent.click(await screen.findByTestId('home-quick-sync', {}, { timeout: 12_000 }));
    await screen.findByTestId('quick-sync-c-shop', {}, { timeout: 5000 });
    expect(screen.queryByTestId('quick-sync-c-theirs')).toBeNull();
  }, 30_000);
});
