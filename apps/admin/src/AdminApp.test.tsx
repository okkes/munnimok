// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from './AdminApp';
import type { AdminConfig } from './config';

const CONFIG: AdminConfig = { apiUrl: 'http://api.test', logtoEndpoint: '', logtoAppId: '', logtoResource: '', labUrl: 'https://lab.test' };

const USERS = [
  { id: 'u1', sub: 'sub-alice', displayName: 'Alice', email: 'alice@x.nl', createdAt: '2026-01-01T00:00:00Z', spaceCount: 2 },
  { id: 'u2', sub: 'sub-bob', displayName: null, email: null, createdAt: '2026-02-01T00:00:00Z', spaceCount: 1 },
  { id: 'u3', sub: 'sub-carol', displayName: 'Carol', email: null, createdAt: '2026-03-01T00:00:00Z', spaceCount: 3 },
];
const HEALTH = { status: 'ok', build: '640', capabilities: { fcm: true, push: false } };

type Handler = (init?: RequestInit, url?: URL) => { status?: number; body?: unknown };

function scriptFetch(routes: Record<string, Handler>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = `${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}`;
      calls.push(key);
      const out = routes[key]?.(init, url) ?? { status: 404 };
      return new Response(JSON.stringify(out.body ?? {}), {
        status: out.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  return calls;
}

const CATALOG = {
  version: 2,
  categories: [
    { id: 'groceries', names: { en: 'Food shops', nl: 'Eten', tr: 'Gida' }, icon: 'cart' },
  ],
  keywords: [{ catId: 'hobby', keywords: ['padel'] }],
};

const INVITATIONS = {
  inviteOnly: true,
  invitations: [
    { id: 'inv-1', email: 'dana@x.nl', status: 'pending', createdAt: '2026-10-01T10:00:00Z', expiresAt: '2026-10-08T10:00:00Z', link: 'https://app.test/invite/one' },
    { id: 'inv-2', email: 'erik@x.nl', status: 'pending', createdAt: '2026-10-02T10:00:00Z', expiresAt: '2026-10-09T10:00:00Z', link: 'https://app.test/invite/two' },
  ],
};

/** one connector session as the API details it: a GoCardless consent the bank ended */
const SESSION = {
  sessionId: 'ses_1',
  provider: 'gocardless',
  connectionId: 'conn-1234567890abcdef',
  state: 'needs_reauth',
  label: 'ING',
  createdAt: '2026-09-01T06:00:00Z',
  lastSeenAt: '2026-09-30T06:00:00Z',
  keptBundle: false,
  lastScheduledSyncAt: '2026-09-29T03:00:00Z',
  lastScheduleError: 'session_expired',
  scheduleNotBefore: null,
  accounts: 2,
  stale: true,
};
const outcomeOf = (sessionId: string, party: string, provider = 'gocardless') => ({
  sessionId,
  provider,
  connectionId: 'conn-1234567890abcdef',
  party,
  partyError: null,
  accountsForgotten: 2,
});

const HAPPY_ROUTES = (): Record<string, Handler> => ({
  'GET /catalog': () => ({ body: CATALOG }),
  'GET /admin/ping': () => ({}),
  'GET /admin/users': () => ({ body: USERS }),
  'GET /health': () => ({ body: HEALTH }),
  'GET /admin/invitations': () => ({ body: INVITATIONS }),
});

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
}

function renderAdmin() {
  localStorage.setItem('munni_admin_sub', 'sub-alice');
  render(<AdminApp config={CONFIG} getToken={null} />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AdminApp (test-auth mode)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear(); // the persisted screen must not leak between tests
  });

  it('a sign-in without the admin scope sees the denied note and no data', async () => {
    scriptFetch({ 'GET /admin/ping': () => ({ status: 403 }) });
    render(<AdminApp config={CONFIG} getToken={null} />);
    fireEvent.change(screen.getByTestId('admin-sub'), { target: { value: 'nobody' } });
    await waitFor(() => expect(screen.getByText(/no admin access/)).toBeTruthy());
    expect(screen.queryByTestId('overview-tiles')).toBeNull();
    expect(screen.queryByText(/did not answer/)).toBeNull();
  });

  it('a Logto session offers Sign out — a freshly granted admin role rides on the next token', async () => {
    scriptFetch({ 'GET /admin/ping': () => ({ status: 403 }) });
    const signOut = vi.fn();
    render(<AdminApp config={CONFIG} getToken={async () => 'tok'} signOut={signOut} />);
    await screen.findByText(/no admin access/);
    fireEvent.click(screen.getByTestId('admin-signout'));
    expect(signOut).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('admin-denied-signout'));
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  it('a dead refresh grant (prod Logto logs 2026-10-08): the note offers Sign in, and no call goes out without a bearer', async () => {
    const calls = scriptFetch(HAPPY_ROUTES());
    const signIn = vi.fn();
    render(<AdminApp config={CONFIG} getToken={async () => undefined} signOut={vi.fn()} session={{ expired: true, signIn }} />);
    fireEvent.click(screen.getByTestId('admin-session-signin'));
    expect(signIn).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual([]);
    expect(screen.queryByText(/did not answer/)).toBeNull();
    expect(screen.queryByTestId('overview-tiles')).toBeNull();
  });

  it('an unanswered ping (network/CORS/5xx) shows the reachability note, NOT the denied one', async () => {
    scriptFetch({ 'GET /admin/ping': () => ({ status: 500 }) });
    render(<AdminApp config={CONFIG} getToken={null} />);
    fireEvent.change(screen.getByTestId('admin-sub'), { target: { value: 'anybody' } });
    await screen.findByText(/did not answer/);
    expect(screen.queryByText(/no admin access/)).toBeNull();
    expect(screen.queryByTestId('overview-tiles')).toBeNull();
  });

  it('#776: a browser signed in again after it was disconnected registers as a new device, without a reload', async () => {
    localStorage.setItem('munni_admin_device', 'dev-revoked');
    let pings = 0;
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /admin/ping': () => (++pings === 1 ? { status: 410, body: { error: 'device-revoked' } } : {}) });
    renderAdmin();
    await screen.findByTestId('overview-tiles');
    expect(screen.queryByTestId('admin-disconnected')).toBeNull();
    expect(localStorage.getItem('munni_admin_device')).not.toBe('dev-revoked');
  });

  it('a sign-in that was ended (410 as a new device too) says so and offers Sign out', async () => {
    localStorage.setItem('munni_admin_device', 'dev-revoked');
    scriptFetch({ 'GET /admin/ping': () => ({ status: 410, body: { error: 'device-revoked' } }) });
    const signOut = vi.fn();
    render(<AdminApp config={CONFIG} getToken={async () => 'tok'} signOut={signOut} />);
    fireEvent.click(await screen.findByTestId('admin-disconnected-signout'));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/did not answer/)).toBeNull();
    expect(screen.queryByTestId('overview-tiles')).toBeNull();
  });

  it('overview shows tiles and capability chips — the parties live under Connectors (#414)', async () => {
    scriptFetch(HAPPY_ROUTES());
    renderAdmin();
    const tiles = await screen.findByTestId('overview-tiles');
    expect(tiles.textContent).toContain('Users');
    expect(tiles.textContent).toContain('3');
    expect(tiles.textContent).toContain('6'); // 2+1+3 space memberships
    expect(tiles.textContent).toContain('Bank feeds');
    expect(tiles.textContent).not.toContain('Linked banks');
    expect(screen.queryByTestId('overview-quota')).toBeNull();
    expect(screen.queryByTestId('nav-connections')).toBeNull();

    const caps = screen.getByTestId('overview-capabilities');
    expect(caps.textContent).toContain('build 640');
    expect(caps.textContent).toContain('fcm');
  });

  it('users screen filters by search', async () => {
    scriptFetch(HAPPY_ROUTES());
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-users'));

    const table = await screen.findByTestId('admin-users');
    expect(table.textContent).toContain('Alice');
    expect(table.textContent).toContain('sub-bob'); // nameless users fall back to sub

    fireEvent.change(screen.getByTestId('users-search'), { target: { value: 'carol' } });
    expect(screen.getByTestId('admin-users').textContent).not.toContain('Alice');
    expect(screen.getByTestId('admin-users').textContent).toContain('Carol');

    fireEvent.change(screen.getByTestId('users-search'), { target: { value: 'nobody-matches' } });
    const columns = screen.getByTestId('admin-users').querySelectorAll('thead th').length;
    const empty = screen.getByTestId('admin-users').querySelector('tbody td');
    expect(empty?.textContent).toBe('—');
    expect(empty?.getAttribute('colspan')).toBe(String(columns));
  });

  it('suspends somebody after a second press, says so on their row, and gives the access back the same way', async () => {
    let suspendedAt: string | null = null;
    const change = (at: string | null) => () => {
      suspendedAt = at;
      return { body: { suspended: at !== null } };
    };
    const calls = scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/users': () => ({ body: USERS.map((u) => (u.sub === 'sub-bob' ? { ...u, suspendedAt, suspendedBy: suspendedAt && 'munni' } : u)) }),
      'POST /admin/users/sub-bob/suspend': change('2026-12-31T10:00:00Z'),
      'POST /admin/users/sub-bob/lift': change(null),
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-users'));

    fireEvent.click(await screen.findByTestId('access-sub-bob'));
    expect(calls).not.toContain('POST /admin/users/sub-bob/suspend');
    fireEvent.click(screen.getByTestId('access-sub-bob-yes'));
    expect((await screen.findByTestId('suspended-sub-bob')).textContent).toBe('suspended');
    await waitFor(() => expect(screen.getByTestId('admin-notice').textContent).toContain('refuses all their devices'));
    expect(screen.queryByTestId('suspended-sub-alice')).toBeNull();

    await waitFor(() => expect((screen.getByTestId('access-sub-bob') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('access-sub-bob'));
    fireEvent.click(screen.getByTestId('access-sub-bob-yes'));
    await waitFor(() => expect(screen.queryByTestId('suspended-sub-bob')).toBeNull());
    expect(calls.filter((c) => c.startsWith('POST'))).toEqual(['POST /admin/users/sub-bob/suspend', 'POST /admin/users/sub-bob/lift']);
  });

  it('a suspension the server turned down is said and changes no row', async () => {
    scriptFetch({ ...HAPPY_ROUTES(), 'POST /admin/users/sub-alice/suspend': () => ({ status: 400, body: { error: 'cannot suspend yourself here' } }) });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-users'));
    fireEvent.click(await screen.findByTestId('access-sub-alice'));
    fireEvent.click(screen.getByTestId('access-sub-alice-yes'));
    expect((await screen.findByTestId('admin-error')).textContent).toBe('cannot suspend yourself here');
    expect(screen.queryByTestId('suspended-sub-alice')).toBeNull();
    expect(screen.queryByTestId('admin-notice')).toBeNull();
  });

  it.each([
    ['access-suspended', 'access of this account is suspended'],
    ['restore-settling', 'put back from a backup'],
    ['database-unreachable', 'did not answer'],
  ])('a server that says "not now" (%s) is named by its reason', async (error, line) => {
    scriptFetch({ 'GET /admin/ping': () => ({ status: 503, body: { error } }) });
    renderAdmin();
    await waitFor(() => expect(screen.getByTestId('admin-unreachable').textContent).toContain(line));
  });

  it('diagnose shows the sync chain; failures show a message; the screen survives a reload', async () => {
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/users/sub-bob/diagnosis': () => ({
        body: {
          userId: 'u2',
          memberSpaces: ['space-main'],
          ownedFeeds: [{ feedSpaceId: 'feed12345678', maxSeq: 42 }],
          attachments: [],
        },
      }),
      'GET /admin/users/sub-carol/diagnosis': () => ({ status: 500 }),
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-users'));
    await screen.findByTestId('admin-users');

    fireEvent.click(screen.getByTestId('diagnose-sub-bob'));
    const panel = await screen.findByTestId('user-diagnosis');
    // an older API without names: the ids stand in
    await waitFor(() => expect(panel.textContent).toContain('space-main'));
    expect(screen.getByTestId('user-diagnosis-feeds').textContent).toContain('42');
    expect(screen.getByTestId('user-diagnosis-feeds').textContent).toContain('not attached to a space');
    expect(screen.getByTestId('user-diagnosis-attachments').textContent).toContain('No attachments');

    fireEvent.click(screen.getByTestId('diagnose-sub-carol'));
    await waitFor(() => expect(screen.getByTestId('user-diagnosis').textContent).toContain('HTTP 500'));

    expect(sessionStorage.getItem('munni_admin_screen')).toBe('users');
    cleanup();
    renderAdmin();
    await screen.findByTestId('admin-users');
  });

  it('an action whose reload loses the connection says the API did not answer, and the console is not left busy', async () => {
    let down = false;
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/users': () => {
        if (down) throw new TypeError('Failed to fetch');
        return { body: USERS };
      },
      'PUT /admin/catalog': () => {
        down = true;
        return {};
      },
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-catalog'));
    await screen.findByTestId('catalog-cat-groceries');
    fireEvent.change(screen.getByTestId('catalog-store-ah'), { target: { value: 'albert heijn' } });
    fireEvent.click(screen.getByTestId('catalog-publish'));
    await screen.findByText(/did not answer/);

    // back again: the next look loads, and nothing is still held by the action that ran into it
    down = false;
    fireEvent.change(screen.getByTestId('admin-sub'), { target: { value: 'sub-bob' } });
    await waitFor(() => expect(screen.queryByText(/did not answer/)).toBeNull());
    fireEvent.click(screen.getByTestId('nav-catalog'));
    expect(((await screen.findByTestId('catalog-add-main')) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a refused catalog publish shows the server reason next to Publish and keeps the edit', async () => {
    let sent: { expectedVersion?: number } | null = null;
    scriptFetch({
      ...HAPPY_ROUTES(),
      'PUT /admin/catalog': (init) => {
        sent = JSON.parse(String(init?.body)) as { expectedVersion?: number };
        return { status: 400, body: { error: 'store "ah" has a pattern that is not a valid regular expression: albert (heijn' } };
      },
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-catalog'));
    await screen.findByTestId('catalog-cat-groceries');
    fireEvent.change(screen.getByTestId('catalog-store-ah'), { target: { value: 'albert (heijn' } });
    fireEvent.click(screen.getByTestId('catalog-publish'));
    await waitFor(() => expect(screen.getByTestId('catalog-refusal').textContent).toContain('not a valid regular expression'));
    expect(sent!.expectedVersion).toBe(CATALOG.version);
    expect((screen.getByTestId('catalog-store-ah') as HTMLInputElement).value).toBe('albert (heijn');
  });

  it('a catalog publish that lost to a newer one asks for a reload, which loads the newer version', async () => {
    let served = CATALOG;
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /catalog': () => ({ body: served }),
      'PUT /admin/catalog': () => ({ status: 409, body: { error: 'catalog-version-conflict', version: 3 } }),
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-catalog'));
    await screen.findByTestId('catalog-cat-groceries');
    fireEvent.change(screen.getByTestId('catalog-store-ah'), { target: { value: 'albert heijn' } });
    served = { ...CATALOG, version: 3 };
    fireEvent.click(screen.getByTestId('catalog-publish'));

    expect((await screen.findByTestId('catalog-refusal')).textContent).toBe(
      'Someone published a newer version of the catalog while you were editing. Reload the latest version before publishing your changes.',
    );
    expect(screen.queryByTestId('catalog-publish')).toBeNull();
    fireEvent.click(screen.getByTestId('catalog-reload'));

    await waitFor(() => expect(screen.getByTestId('catalog-publish').textContent).toBe('Publish version 4'));
    expect(screen.queryByTestId('catalog-refusal')).toBeNull();
  });

  it('#441: the Connectors tab hands over to the lab with its link', async () => {
    scriptFetch(HAPPY_ROUTES());
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-connectors'));
    expect((await screen.findByTestId('connectors-handover')).textContent).toContain('moved to the lab');
    expect(screen.getByTestId('connectors-open-lab').getAttribute('href')).toBe('https://lab.test');
  });

  it('a user diagnosis names the spaces, feeds and attachments and lists the connector sessions as a table; a row disconnects from there (#367 M6 · user 2026-10-09)', async () => {
    let deleted = 0;
    let diagnosed = 0;
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/users/sub-alice/diagnosis': () => {
        diagnosed += 1;
        return {
          body: {
            userId: 'u1',
            memberSpaces: ['space-1', 'feed-1'],
            spaces: [
              { id: 'space-1', name: 'Household', role: 'owner', feed: false },
              { id: 'feed-1', name: null, role: 'owner', feed: true },
            ],
            ownedFeeds: [{ feedSpaceId: 'feed-1', maxSeq: 7, lastOpAt: '2026-10-08T06:00:00Z', attachedTo: [{ id: 'space-1', name: 'Household' }] }],
            attachments: [{ spaceId: 'space-1', feedSpaceId: 'feed-1', accountId: 'acct-1', spaceName: 'Household', accountName: 'ING Betaal', ibanTail: '…1234', attachedByName: 'Alice' }],
            connectorSessions: deleted === 0 ? [SESSION] : [],
          },
        };
      },
      'DELETE /admin/bank-connections/ses_1': () => {
        deleted += 1;
        return { body: outcomeOf('ses_1', 'ended') };
      },
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-users'));
    fireEvent.click(await screen.findByTestId('diagnose-sub-alice'));
    const spaces = await screen.findByTestId('user-diagnosis-spaces');
    expect(spaces.textContent).toContain('Household');
    expect(spaces.textContent).toContain('owner');
    expect(spaces.textContent).not.toContain('feed-1');
    expect(screen.getByTestId('user-diagnosis-feeds').textContent).toContain('Household');
    const attachments = screen.getByTestId('user-diagnosis-attachments');
    expect(attachments.textContent).toContain('ING Betaal');
    expect(attachments.textContent).toContain('…1234');
    expect(attachments.textContent).toContain('Alice');

    const sessions = screen.getByTestId('user-diagnosis-connectors');
    expect(sessions.textContent).toContain('GoCardless');
    expect(sessions.textContent).toContain('needs_reauth');
    expect(sessions.textContent).toContain('session_expired');
    expect(screen.getByTestId('session-stale-ses_1')).toBeTruthy();
    expect(sessions.textContent).toContain('conn-12345…');
    expect(screen.getByTestId('session-connection-ses_1').getAttribute('title')).toContain('conn-1234567890abcdef');

    fireEvent.click(screen.getByTestId('session-disconnect-ses_1'));
    fireEvent.click(await screen.findByTestId('session-disconnect-ses_1-yes'));
    await waitFor(() => expect(deleted).toBe(1));
    expect((await screen.findByTestId('admin-notice')).textContent).toContain('ended at the party');
    await waitFor(() => expect(screen.queryByTestId('session-ses_1')).toBeNull());
    expect(diagnosed).toBeGreaterThanOrEqual(2);
  });

  it('typing a sub persists it and sends it as X-User-Sub, with a stable device id', async () => {
    const seenHeaders: (string | null)[] = [];
    const seenDevices: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/admin/')) {
          seenHeaders.push(new Headers(init?.headers).get('X-User-Sub'));
          seenDevices.push(new Headers(init?.headers).get('X-Munni-Device'));
        }
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );
    render(<AdminApp config={CONFIG} getToken={null} />);
    fireEvent.change(screen.getByTestId('admin-sub'), { target: { value: 'sub-admin' } });
    await waitFor(() => expect(seenHeaders.length).toBeGreaterThan(1));
    expect(seenHeaders.every((h) => h === 'sub-admin')).toBe(true);
    expect(localStorage.getItem('munni_admin_sub')).toBe('sub-admin');
    // the API refuses requests that name no device: one id, minted once, on every call
    expect(seenDevices[0]).toBeTruthy();
    expect(seenDevices.every((d) => d === seenDevices[0])).toBe(true);
    expect(localStorage.getItem('munni_admin_device')).toBe(seenDevices[0]);
  });
});

describe('AdminApp (OIDC token mode)', () => {
  beforeEach(() => sessionStorage.clear()); // persisted screen must not leak in

  it('uses the bearer token and hides the sub box', async () => {
    const seenAuth: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/admin/')) seenAuth.push(new Headers(init?.headers).get('Authorization'));
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );
    render(<AdminApp config={CONFIG} getToken={async () => 'tok-abc'} />);
    expect(screen.queryByTestId('admin-sub')).toBeNull();
    await waitFor(() => expect(seenAuth.length).toBeGreaterThan(0));
    expect(seenAuth.every((h) => h === 'Bearer tok-abc')).toBe(true);
  });

  it('catalog: shows the published document and retires with a typed-id gate', async () => {
    scriptFetch(HAPPY_ROUTES());
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-catalog'));
    await screen.findByTestId('catalog-cat-groceries');
    expect(screen.getByTestId('catalog-categories').textContent).toContain('Food shops');

    fireEvent.click(screen.getByTestId('catalog-delete-groceries'));
    const confirmBtn = screen.getByTestId('catalog-delete-confirm') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('catalog-delete-typed'), { target: { value: 'grocery' } });
    expect((screen.getByTestId('catalog-delete-confirm') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('catalog-delete-typed'), { target: { value: 'groceries' } });
    fireEvent.click(screen.getByTestId('catalog-delete-confirm'));
    expect(screen.getByTestId('catalog-restore-groceries')).toBeTruthy();
  });

  it('catalog tree: search filters, bundled rows retire via synthetic tombstones, restore removes them again', async () => {
    scriptFetch(HAPPY_ROUTES());
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-catalog'));
    await screen.findByTestId('catalog-cat-groceries');

    // #777: the app's own names, never the id a category was born with
    expect(screen.getByTestId('catalog-row-consumption').textContent).toContain('Eating out');
    expect(screen.getByTestId('catalog-row-transportCar').textContent).toContain('Car Payment');
    expect(screen.getByTestId('catalog-row-expense').textContent).toContain('not offered in the app');
    fireEvent.change(screen.getByTestId('catalog-search'), { target: { value: 'transport' } });
    expect(screen.queryByTestId('catalog-row-housing')).toBeNull();
    expect(screen.getByTestId('catalog-row-transport')).toBeTruthy();
    fireEvent.change(screen.getByTestId('catalog-search'), { target: { value: '' } });

    fireEvent.click(screen.getByTestId('catalog-delete-transport'));
    fireEvent.change(screen.getByTestId('catalog-delete-typed'), { target: { value: 'transport' } });
    fireEvent.click(screen.getByTestId('catalog-delete-confirm'));
    expect(screen.getByTestId('catalog-cat-transport')).toBeTruthy();
    expect(screen.getByTestId('catalog-restore-transport')).toBeTruthy();

    fireEvent.click(screen.getByTestId('catalog-restore-transport'));
    expect(screen.queryByTestId('catalog-cat-transport')).toBeNull();
    expect(screen.getByTestId('catalog-row-transport')).toBeTruthy();

    fireEvent.click(screen.getByTestId('catalog-addsub-transport'));
    expect((screen.getByTestId('catalog-new-parent') as HTMLInputElement).value).toBe('transport');
    fireEvent.click(screen.getByTestId('catalog-editor-cancel'));
    fireEvent.click(screen.getByTestId('catalog-prefill-transport'));
    expect((screen.getByTestId('catalog-new-id') as HTMLInputElement).value).toBe('transport');
    expect((screen.getByTestId('catalog-new-en') as HTMLInputElement).value).toBe('Transportation');
  });

  it('catalog: adding entries and publishing PUTs the document', async () => {
    let published: unknown = null;
    scriptFetch({
      ...HAPPY_ROUTES(),
      'PUT /admin/catalog': (init) => {
        published = JSON.parse(String(init?.body));
        return { body: { version: 3 } };
      },
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-catalog'));
    await screen.findByTestId('catalog-cat-groceries');

    fireEvent.click(screen.getByTestId('catalog-add-main'));
    fireEvent.change(screen.getByTestId('catalog-new-id'), { target: { value: 'padelClub' } });
    fireEvent.change(screen.getByTestId('catalog-new-parent'), { target: { value: 'hobby' } });
    fireEvent.change(screen.getByTestId('catalog-new-en'), { target: { value: 'Padel' } });
    fireEvent.change(screen.getByTestId('catalog-new-nl'), { target: { value: 'Padel' } });
    fireEvent.change(screen.getByTestId('catalog-new-tr'), { target: { value: 'Padel' } });
    fireEvent.change(screen.getByTestId('catalog-new-icon'), { target: { value: 'tennis' } });
    fireEvent.click(screen.getByTestId('catalog-add-category'));
    await screen.findByTestId('catalog-cat-padelClub');

    fireEvent.change(screen.getByTestId('catalog-kw-cat'), { target: { value: 'padelClub' } });
    fireEvent.change(screen.getByTestId('catalog-kw-words'), { target: { value: 'Padelbaan, PADEL CLUB' } });
    fireEvent.click(screen.getByTestId('catalog-add-keyword'));

    fireEvent.change(screen.getByTestId('catalog-store-ah'), { target: { value: 'albert heijn, AH to go' } });

    fireEvent.click(screen.getByTestId('catalog-publish'));
    await waitFor(() => expect(published).not.toBeNull());
    const doc = published as {
      categories: { id: string }[];
      keywords: { catId: string; keywords: string[] }[];
      stores: { id: string; patterns: string[] }[];
    };
    expect(doc.categories.map((c) => c.id)).toEqual(['groceries', 'padelClub']);
    expect(doc.keywords.at(-1)).toEqual({ catId: 'padelClub', keywords: ['padelbaan', 'padel club'] });
    expect(doc.stores).toEqual([{ id: 'ah', patterns: ['albert heijn', 'AH to go'] }]);
  });
});

describe('AdminApp (invitations)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  const openInvitations = async () => {
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-invitations'));
    return screen.findByTestId('invitations-screen');
  };

  it('lists the active invitations and says whether sign-up is by invitation', async () => {
    scriptFetch(HAPPY_ROUTES());
    await openInvitations();
    const row = await screen.findByTestId('invite-row-inv-1');
    expect(row.textContent).toContain('dana@x.nl');
    expect(screen.getByTestId('invite-row-inv-2').textContent).toContain('erik@x.nl');
    expect((screen.getByTestId('invite-link-inv-1') as HTMLInputElement).value).toBe('https://app.test/invite/one');
    expect(screen.getByTestId('invite-mode').textContent).toContain('by invitation');

    cleanup();
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /admin/invitations': () => ({ body: { ...INVITATIONS, inviteOnly: false } }) });
    await openInvitations();
    await screen.findByTestId('invite-row-inv-1');
    expect(screen.getByTestId('invite-mode').textContent).toContain('Registration is open');
  });

  it('inviting posts the lower-cased e-mail, shows the link to hand over and copies it', async () => {
    let posted: unknown = null;
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);
    const calls = scriptFetch({
      ...HAPPY_ROUTES(),
      'POST /admin/invitations': (init) => {
        posted = JSON.parse(String(init?.body));
        return { status: 201, body: { id: 'inv-3', email: 'fay@x.nl', expiresAt: '2026-10-14T10:00:00Z', link: 'https://app.test/invite/three' } };
      },
    });
    await openInvitations();
    await screen.findByTestId('invite-row-inv-1');

    fireEvent.change(screen.getByTestId('invite-email'), { target: { value: 'fay' } });
    expect((screen.getByTestId('invite-send') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('invite-email'), { target: { value: 'Fay@X.nl' } });
    fireEvent.click(screen.getByTestId('invite-send'));

    const link = (await screen.findByTestId('invite-link')) as HTMLInputElement;
    expect(posted).toEqual({ email: 'fay@x.nl' });
    expect(link.value).toBe('https://app.test/invite/three');
    expect(screen.getByText(/Send this link to the person yourself/)).toBeTruthy();
    expect((screen.getByTestId('invite-email') as HTMLInputElement).value).toBe('');
    const post = calls.indexOf('POST /admin/invitations');
    expect(calls.indexOf('GET /admin/invitations', post)).toBeGreaterThan(post);

    fireEvent.click(screen.getByTestId('invite-copy'));
    await waitFor(() => expect(screen.getByTestId('invite-copy').textContent).toBe('Copied'));
    expect(writeText).toHaveBeenCalledWith('https://app.test/invite/three');
  });

  it('copy link falls back to selecting the text when the clipboard is unavailable', async () => {
    stubClipboard(async () => {
      throw new Error('clipboard denied');
    });
    scriptFetch(HAPPY_ROUTES());
    await openInvitations();
    await screen.findByTestId('invite-row-inv-2');
    fireEvent.click(screen.getByTestId('invite-copy-inv-2'));
    await waitFor(() => expect(screen.getByTestId('invite-copy-inv-2').textContent).toContain('Ctrl+C'));
    expect((screen.getByTestId('invite-link-inv-2') as HTMLInputElement).selectionEnd).toBe('https://app.test/invite/two'.length);
  });

  it('revoke calls DELETE and reloads the list', async () => {
    let revoked = false;
    const calls = scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/invitations': () => ({
        body: { ...INVITATIONS, invitations: INVITATIONS.invitations.filter((i) => !revoked || i.id !== 'inv-1') },
      }),
      'DELETE /admin/invitations/inv-1': () => {
        revoked = true;
        return {};
      },
    });
    await openInvitations();
    await screen.findByTestId('invite-row-inv-1');
    fireEvent.click(screen.getByTestId('invite-revoke-inv-1'));
    await waitFor(() => expect(screen.queryByTestId('invite-row-inv-1')).toBeNull());
    expect(screen.getByTestId('invite-row-inv-2')).toBeTruthy();
    const del = calls.indexOf('DELETE /admin/invitations/inv-1');
    expect(del).toBeGreaterThan(-1);
    expect(calls.indexOf('GET /admin/invitations', del)).toBeGreaterThan(del);
  });

  it('a refused invite (503 logto-refused) surfaces the error text and keeps the address for a retry', async () => {
    scriptFetch({ ...HAPPY_ROUTES(), 'POST /admin/invitations': () => ({ status: 503, body: { error: 'logto-refused' } }) });
    await openInvitations();
    await screen.findByTestId('invite-row-inv-1');
    fireEvent.change(screen.getByTestId('invite-email'), { target: { value: 'gus@x.nl' } });
    fireEvent.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(screen.getByTestId('admin-error').textContent).toContain('logto-refused'));
    expect(screen.queryByTestId('invite-link')).toBeNull();
    expect((screen.getByTestId('invite-email') as HTMLInputElement).value).toBe('gus@x.nl');
  });

  it('a list the API cannot give says why instead of posing as empty; the mode line falls back to /health', async () => {
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /health': () => ({ body: { ...HEALTH, capabilities: { ...HEALTH.capabilities, inviteOnly: true } } }),
      'GET /admin/invitations': () => ({ status: 503, body: { error: 'logto-unavailable' } }),
    });
    await openInvitations();
    const note = await screen.findByTestId('invitations-unavailable');
    expect(note.textContent).toContain('logto-unavailable');
    expect(screen.queryByTestId('invitations-table')).toBeNull();
    expect(screen.getByTestId('invite-mode').textContent).toContain('by invitation');
  });
});

describe('AdminApp (bank connections)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  const ROWS = [
    { ...SESSION, sessionId: 'ses_a1', userSub: 'sub-alice', userName: 'Alice', connectionId: 'conn-alive-1', state: 'active', keptBundle: true, stale: false, lastScheduleError: null },
    { ...SESSION, sessionId: 'ses_a2', userSub: 'sub-alice', userName: 'Alice', connectionId: 'conn-dead-1' },
    { ...SESSION, sessionId: 'ses_a3', userSub: 'sub-alice', userName: 'Alice', connectionId: 'conn-dead-2', state: 'failed' },
    { ...SESSION, sessionId: 'ses_b1', userSub: 'sub-bob', userName: 'sub-bob', provider: 'enablebanking', state: 'active', keptBundle: true, stale: false, lastScheduleError: null, accounts: undefined },
  ];

  it('lists every open-banking session per user with the stale ones marked; the toggle asks for every party; the filter narrows', async () => {
    const asked: (string | null)[] = [];
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/bank-connections': (_init, url) => {
        const all = url?.searchParams.get('all') ?? null;
        asked.push(all);
        return { body: { all: all === 'true', total: ROWS.length, capped: false, connections: ROWS } };
      },
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-bank-connections'));
    const alice = await screen.findByTestId('bank-connections-user-sub-alice');
    expect(alice.textContent).toContain('Alice');
    expect(alice.textContent).toContain('3 connections');
    expect(alice.textContent).toContain('2 stale');
    expect(screen.getByTestId('session-stale-ses_a2')).toBeTruthy();
    expect(screen.getByTestId('session-stale-ses_a3')).toBeTruthy();
    expect(screen.queryByTestId('session-stale-ses_a1')).toBeNull();
    expect(screen.getByTestId('bank-connections-user-sub-bob').textContent).toContain('Enable Banking');
    expect(screen.getByTestId('bank-connections-tiles').textContent).toContain('Stale');
    expect(screen.getByTestId('session-accounts-ses_a1').textContent).toBe('2');
    expect(screen.getByTestId('session-accounts-ses_b1').textContent).toBe('—');

    fireEvent.click(screen.getByTestId('bank-connections-all'));
    await waitFor(() => expect(asked).toContain('true'));

    fireEvent.change(await screen.findByTestId('bank-connections-search'), { target: { value: 'enable' } });
    await waitFor(() => expect(screen.queryByTestId('bank-connections-user-sub-alice')).toBeNull());
    expect(screen.getByTestId('bank-connections-user-sub-bob')).toBeTruthy();
  });

  it('counts the connections a restore put on hold, and says nothing of it where there are none', async () => {
    let held = 0;
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /admin/bank-connections': () => ({ body: { all: false, total: 0, capped: false, held, connections: [] } }) });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-bank-connections'));
    await screen.findByTestId('bank-connections-empty');
    expect(screen.getByTestId('bank-connections-tiles').textContent).not.toContain('On hold');

    cleanup();
    held = 4;
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-bank-connections'));
    await waitFor(() => expect(screen.getByTestId('bank-connections-tiles').textContent).toContain('4On hold after a restore'));
  });

  it('shows per shop how the runs over older receipts ended, and nothing where there were none', async () => {
    const figures = { provider: 'shop-one', started: 12, completed: 7, stoppedMunni: 2, stoppedShop: 1, stoppedSignIn: 1, stoppedLimit: 0, stoppedRemoved: 0, waiting: 3, deviceAway: 1 };
    let shopHistory: (typeof figures)[] = [];
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /admin/bank-connections': () => ({ body: { all: false, total: 0, capped: false, connections: [], shopHistory } }) });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-bank-connections'));
    await screen.findByTestId('bank-connections-empty');
    expect(screen.queryByTestId('shop-history')).toBeNull();

    cleanup();
    shopHistory = [figures];
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-bank-connections'));
    const cells = [...(await screen.findByTestId('shop-history-shop-one')).querySelectorAll('td')].map((cell) => cell.textContent);
    expect(cells.slice(1)).toEqual(['12', '7', '2', '1', '1', '0', '0', '3', '1']);
  });

  it('Disconnect asks once and DELETEs; Clean up stale ends every stale row of that person after one confirm', async () => {
    const deleted: string[] = [];
    let rows = ROWS;
    const gone = (id: string, party: string, provider = 'gocardless') => () => {
      deleted.push(id);
      rows = rows.filter((row) => row.sessionId !== id);
      return { body: outcomeOf(id, party, provider) };
    };
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/bank-connections': () => ({ body: { all: false, total: rows.length, capped: false, connections: rows } }),
      'DELETE /admin/bank-connections/ses_a2': gone('ses_a2', 'gone'),
      'DELETE /admin/bank-connections/ses_a3': gone('ses_a3', 'ended'),
      'DELETE /admin/bank-connections/ses_b1': gone('ses_b1', 'ended', 'enablebanking'),
    });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-bank-connections'));
    await screen.findByTestId('bank-connections-user-sub-bob');

    fireEvent.click(screen.getByTestId('session-disconnect-ses_b1'));
    expect(screen.getByTestId('session-disconnect-ses_b1-confirm').textContent).toContain('End it at the party');
    fireEvent.click(screen.getByTestId('session-disconnect-ses_b1-no'));
    expect(screen.queryByTestId('session-disconnect-ses_b1-confirm')).toBeNull();
    expect(deleted).toEqual([]);
    fireEvent.click(screen.getByTestId('session-disconnect-ses_b1'));
    fireEvent.click(screen.getByTestId('session-disconnect-ses_b1-yes'));
    await waitFor(() => expect(deleted).toEqual(['ses_b1']));
    expect((await screen.findByTestId('admin-notice')).textContent).toContain('Enable Banking');
    await waitFor(() => expect(screen.queryByTestId('bank-connections-user-sub-bob')).toBeNull());

    fireEvent.click(screen.getByTestId('bank-connections-cleanup-sub-alice'));
    fireEvent.click(await screen.findByTestId('bank-connections-cleanup-sub-alice-yes'));
    await waitFor(() => expect(deleted).toEqual(['ses_b1', 'ses_a2', 'ses_a3']));
    await waitFor(() => expect(screen.getByTestId('admin-notice').textContent).toContain('2 stale connections disconnected'));
    await waitFor(() => expect(screen.queryByTestId('session-ses_a2')).toBeNull());
    expect(screen.getByTestId('session-ses_a1')).toBeTruthy();
    expect(screen.queryByTestId('bank-connections-cleanup-sub-alice')).toBeNull();
  });

  it('a list the API cannot give says why instead of posing as empty; the Connectors page points here', async () => {
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /admin/bank-connections': () => ({ status: 404 }) });
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-connectors'));
    fireEvent.click(await screen.findByTestId('connectors-open-bank-connections'));
    expect((await screen.findByTestId('bank-connections-unavailable')).textContent).toContain('HTTP 404');
    expect(sessionStorage.getItem('munni_admin_screen')).toBe('bank-connections');
  });
});

describe('AdminApp (picture search, #521)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  const openPictureSearch = async () => {
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-image-search'));
    return screen.findByTestId('image-search-screen');
  };

  it('shows how the month stands and saves how many searches a person gets a day — empty is no limit', async () => {
    let stored: number | null = null;
    const bodies: string[] = [];
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/image-search': () => ({ body: { enabled: true, dailyPerUser: stored, remainingThisMonth: 1873, pausedUntil: null } }),
      'PUT /admin/image-search': (init) => {
        bodies.push(String(init?.body));
        stored = (JSON.parse(String(init?.body)) as { dailyPerUser: number | null }).dailyPerUser;
        return { body: { dailyPerUser: stored } };
      },
    });
    await openPictureSearch();
    expect(screen.getByTestId('image-search-month').textContent).toContain('1,873 searches left this month');
    expect(screen.getByTestId('image-search-current').textContent).toContain('no limit');
    expect(screen.queryByTestId('image-search-off')).toBeNull();
    const save = screen.getByTestId('image-search-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true); // nothing changed yet

    fireEvent.change(screen.getByTestId('image-search-limit'), { target: { value: '0' } });
    expect(screen.getByTestId('image-search-invalid')).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('image-search-limit'), { target: { value: '20' } });
    expect(screen.queryByTestId('image-search-invalid')).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId('image-search-current').textContent).toContain('20 a day'));
    expect(bodies).toEqual(['{"dailyPerUser":20}']);

    fireEvent.change(screen.getByTestId('image-search-limit'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('image-search-save'));
    await waitFor(() => expect(screen.getByTestId('image-search-current').textContent).toContain('no limit'));
    expect(bodies.at(-1)).toBe('{"dailyPerUser":null}');
  });

  it('says when the month is used up, when the environment has no key, and when the API does not know the screen', async () => {
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/image-search': () => ({ body: { enabled: true, dailyPerUser: 5, remainingThisMonth: 0, pausedUntil: '2026-12-01T00:00:00Z' } }),
    });
    await openPictureSearch();
    expect(screen.getByTestId('image-search-month').textContent).toMatch(/^Paused until .*used up/);
    expect((screen.getByTestId('image-search-limit') as HTMLInputElement).value).toBe('5');

    // #778: a plan paid from credit has no month to use up
    for (const [creditRefused, line] of [[false, /^Working\. .*paid from credit/], [true, /^Brave refused the last search/]] as const) {
      cleanup();
      scriptFetch({
        ...HAPPY_ROUTES(),
        'GET /admin/image-search': () => ({ body: { enabled: true, dailyPerUser: null, remainingThisMonth: null, pausedUntil: null, noMonthlyCount: true, creditRefused } }),
      });
      await openPictureSearch();
      expect(screen.getByTestId('image-search-month').textContent).toMatch(line);
    }

    cleanup();
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/image-search': () => ({ body: { enabled: false, dailyPerUser: null, remainingThisMonth: null, pausedUntil: null, noMonthlyCount: false, creditRefused: false } }),
    });
    await openPictureSearch();
    expect(screen.getByTestId('image-search-off').textContent).toContain('no Brave Search key');
    expect(screen.queryByTestId('image-search-month')).toBeNull();

    cleanup();
    scriptFetch(HAPPY_ROUTES());
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-image-search'));
    expect((await screen.findByTestId('image-search-unreadable')).textContent).toContain('HTTP 404');
  });
});

describe('AdminApp (receipt reading, #567)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  const openReceiptReading = async () => {
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-receipt-reading'));
    return screen.findByTestId('receipt-reading-screen');
  };

  it('shows how the month stands and saves the model and the two limits — empty is no limit', async () => {
    let stored = { dailyPerUser: 20 as number | null, monthlyCap: 1000 as number | null, model: null as string | null };
    const bodies: string[] = [];
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/receipt-reading': () => ({ body: { enabled: true, provider: 'anthropic', defaultModel: 'claude-opus-5-5', readThisMonth: 42, ...stored } }),
      'PUT /admin/receipt-reading': (init) => {
        bodies.push(String(init?.body));
        stored = JSON.parse(String(init?.body)) as typeof stored;
        return { body: stored };
      },
    });
    await openReceiptReading();
    expect(screen.getByTestId('receipt-reading-month').textContent).toContain('42 receipts read this month of 1,000');
    expect(screen.getByTestId('receipt-reading-month').textContent).toContain('anthropic');
    expect((screen.getByTestId('receipt-reading-daily') as HTMLInputElement).value).toBe('20');
    const save = screen.getByTestId('receipt-reading-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // prices change at the provider: the screen points there instead of naming figures
    const offered = [...(screen.getByTestId('receipt-reading-model') as HTMLSelectElement).options].map((o) => o.textContent ?? '');
    expect(offered.filter((t) => /cent/.test(t))).toEqual([]);
    expect(screen.getByTestId('receipt-reading-prices').getAttribute('href')).toBe('https://www.anthropic.com/pricing');

    fireEvent.change(screen.getByTestId('receipt-reading-model'), { target: { value: 'claude-haiku-5-5' } });
    fireEvent.change(screen.getByTestId('receipt-reading-daily'), { target: { value: 'many' } });
    expect(screen.getByTestId('receipt-reading-invalid')).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('receipt-reading-daily'), { target: { value: '5' } });
    fireEvent.change(screen.getByTestId('receipt-reading-cap'), { target: { value: '' } });
    fireEvent.click(save);
    await waitFor(() => expect(bodies).toEqual(['{"dailyPerUser":5,"monthlyCap":null,"model":"claude-haiku-5-5","priceIn":null,"priceOut":null}']));
    await waitFor(() => expect(screen.getByTestId('receipt-reading-month').textContent).toBe('42 receipts read this month · provider: anthropic.'));
    expect((screen.getByTestId('receipt-reading-model') as HTMLSelectElement).value).toBe('claude-haiku-5-5');
  });

  it('takes the price of the model in use — the known one stands behind empty fields, a half price is refused — and says what a read costs', async () => {
    const prices: Record<string, { input: number; output: number; set: boolean }> = {
      'claude-opus-5-6': { input: 4, output: 20, set: false },
      'claude-sonnet-5-6': { input: 3, output: 12.5, set: true },
    };
    const bodies: unknown[] = [];
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/receipt-reading': () => ({
        body: { enabled: true, provider: 'anthropic', defaultModel: 'claude-opus-5-6', model: null, dailyPerUser: 20, monthlyCap: 1000, priceCurrency: 'USD', prices, perRead: 0.0312 },
      }),
      'PUT /admin/receipt-reading': (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { body: {} };
      },
    });
    await openReceiptReading();
    const field = (which: 'in' | 'out') => screen.getByTestId(`receipt-reading-price-${which}`) as HTMLInputElement;
    const save = screen.getByTestId('receipt-reading-save') as HTMLButtonElement;
    expect([field('in').value, field('in').placeholder, field('out').placeholder]).toEqual(['', '4', '20']);
    expect(screen.getByTestId('receipt-reading-per-read').textContent).toContain('at most about 0.0312 USD');

    // each model has its own price
    fireEvent.change(screen.getByTestId('receipt-reading-model'), { target: { value: 'claude-sonnet-5-6' } });
    expect([field('in').value, field('out').value]).toEqual(['3', '12.5']);
    fireEvent.change(screen.getByTestId('receipt-reading-model'), { target: { value: 'claude-haiku-5-5' } });
    expect([field('in').value, field('in').placeholder]).toEqual(['', 'none']);

    fireEvent.change(field('in'), { target: { value: '0,5' } });
    expect(screen.getByTestId('receipt-reading-price-invalid')).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.change(field('out'), { target: { value: '2.5' } });
    expect(screen.queryByTestId('receipt-reading-price-invalid')).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(bodies).toEqual([{ dailyPerUser: 20, monthlyCap: 1000, model: 'claude-haiku-5-5', priceIn: 0.5, priceOut: 2.5 }]));
  });

  it('says when the environment has no key, keeps a model this list does not know, and says when the API does not know the screen', async () => {
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/receipt-reading': () => ({ body: { enabled: false, provider: null, defaultModel: null, model: 'some-other-model', dailyPerUser: null, monthlyCap: null, readThisMonth: 0 } }),
    });
    await openReceiptReading();
    expect(screen.getByTestId('receipt-reading-off').textContent).toContain('no key for the receipt reader');
    expect(screen.queryByTestId('receipt-reading-month')).toBeNull();
    expect((screen.getByTestId('receipt-reading-model') as HTMLSelectElement).value).toBe('some-other-model');

    cleanup();
    scriptFetch({
      ...HAPPY_ROUTES(),
      'GET /admin/receipt-reading': () => ({ body: { enabled: true, provider: 'anthropic', defaultModel: null, model: null, dailyPerUser: null, monthlyCap: null } }),
    });
    await openReceiptReading();
    expect(screen.getByTestId('receipt-reading-month').textContent).toBe('— receipts read this month · provider: anthropic.');

    cleanup();
    scriptFetch(HAPPY_ROUTES());
    renderAdmin();
    fireEvent.click(await screen.findByTestId('nav-receipt-reading'));
    expect((await screen.findByTestId('receipt-reading-unreadable')).textContent).toContain('HTTP 404');
  });
});
