// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlApp } from './ControlApp';
import type { ControlConfig } from './config';

const CONFIG: ControlConfig = { apiUrl: 'http://api.test', logtoEndpoint: '', logtoAppId: '', logtoResource: '' };

const PLATFORM = {
  checkedAt: '2026-12-17T10:00:00Z',
  environments: [
    {
      env: 'prod',
      label: 'prod · nas',
      home: true,
      services: [
        { key: 'web', name: 'munni app', url: 'https://munni-prod-nas.example.com', state: 'up', reason: null, status: 200, ms: 41, version: null },
        { key: 'api', name: 'API', url: 'https://munni-prod-nas-api.example.com', state: 'up', reason: null, status: 200, ms: 12, version: '4801' },
        { key: 'lab', name: 'Lab', url: 'https://munni-prod-nas-lab.example.com', state: 'up', reason: null, status: 200, ms: 20, version: null },
      ],
    },
    {
      env: 'dev',
      label: 'dev · nas',
      home: false,
      services: [
        { key: 'web', name: 'munni app', url: 'https://munni-dev-nas.example.com', state: 'up', reason: null, status: 200, ms: 39, version: null },
        { key: 'api', name: 'API', url: 'https://munni-dev-nas-api.example.com', state: 'down', reason: 'status', status: 502, ms: 8, version: null },
        { key: 'lab', name: 'Lab', url: 'https://munni-dev-nas-lab.example.com', state: 'up', reason: null, status: 200, ms: 22, version: null },
        { key: 'connector', name: 'Connector control plane', url: 'https://munni-dev-nas-connector.example.com', state: 'degraded', reason: 'agents-offline', status: 200, ms: 15, version: '4810' },
      ],
    },
    { env: null, label: 'shared', home: false, services: [{ key: 'vault', name: 'Vault', url: 'https://localhost:8384', state: 'unchecked', reason: null, status: null, ms: null, version: null }] },
  ],
};

type Handler = (init?: RequestInit) => { status?: number; body?: unknown };

function scriptFetch(routes: Record<string, Handler>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = `${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}`;
      calls.push(key);
      const out = routes[key]?.(init) ?? { status: 404 };
      return new Response(JSON.stringify(out.body ?? {}), {
        status: out.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  return calls;
}

const HAPPY_ROUTES = (): Record<string, Handler> => ({
  'GET /control/ping': () => ({}),
  'GET /control/connectors/status': () => ({
    body: {
      service: { kinds: ['bank'], version: '1.0.0', manifestDigest: 'sha256-abcdef1234567890' },
      providers: [{ providerId: 'gocardless', state: 'healthy', since: '2026-09-30T03:00:00Z', reasonKey: null, acceptsWork: true, quota: null }],
      agents: { total: 1, online: 1, revoked: 0 },
      queue: { queued: 0, running: 0, awaitingInput: 0 },
      relay: { openStreams: 0 },
    },
  }),
  'GET /control/health': () => ({ body: PLATFORM }),
});

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const CONSENT_ROUTES = (): Record<string, Handler> => ({
  ...HAPPY_ROUTES(),
  'GET /control/connectors/status': () => ({
    body: {
      service: { kinds: ['bank', 'store'], version: '1.0.0', manifestDigest: 'sha256-abcdef1234567890' },
      providers: [
        { providerId: 'gocardless', state: 'healthy', since: '2026-09-30T03:00:00Z', reasonKey: null, acceptsWork: true, inventory: true, quota: { limit: 10, remaining: 2, resetAt: '2026-10-01T00:00:00Z', seenAt: '2026-09-30T03:05:00Z' } },
        { providerId: 'ah', state: 'paused', since: '2026-09-29T10:00:00Z', reasonKey: 'connect.paused.maintenance', acceptsWork: false },
      ],
      agents: { total: 2, online: 1, revoked: 0 },
      queue: { queued: 0, running: 1, awaitingInput: 0 },
      relay: { openStreams: 0 },
    },
  }),
  'GET /control/connectors/providers/gocardless/remote-consents': () => ({
    body: {
      consents: [
        { id: 'req-prod-00001', status: 'LN', createdAt: daysAgo(40), institutionId: 'ING_NL', origin: 'https://munni-prod-nas.example.com', accountCount: 2 },
        { id: 'req-old-00004', status: 'EX', createdAt: daysAgo(200), institutionId: 'ING_NL', origin: 'https://munni-prod-nas.example.com', accountCount: 0 },
        { id: 'req-here-00002', status: 'LN', createdAt: daysAgo(10), institutionId: 'RABO_NL', origin: 'http://localhost:8480', accountCount: 1 },
        { id: 'req-devv-00005', status: 'LN', createdAt: daysAgo(5), institutionId: 'RABO_NL', origin: 'https://munni-dev-nas.example.com', accountCount: 1 },
        { id: 'req-lost-00003', status: 'CR', createdAt: daysAgo(3), institutionId: 'ASN_NL', origin: null, accountCount: 0 },
      ],
    },
  }),
});

function renderControl() {
  localStorage.setItem('munni_control_sub', 'sub-alice');
  render(<ControlApp config={CONFIG} getToken={null} />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ControlApp (test-auth mode)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear(); // the persisted screen must not leak between tests
  });

  it('a sign-in without the admin scope sees the denied note and no data', async () => {
    scriptFetch({ 'GET /control/ping': () => ({ status: 403 }) });
    render(<ControlApp config={CONFIG} getToken={null} />);
    fireEvent.change(screen.getByTestId('control-sub'), { target: { value: 'nobody' } });
    await screen.findByText(/no admin access/);
    expect(screen.queryByTestId('health-refresh')).toBeNull();
    expect(screen.queryByText(/did not answer/)).toBeNull();
  });

  it('a Logto session offers Sign out — a freshly granted admin role rides on the next token', async () => {
    scriptFetch({ 'GET /control/ping': () => ({ status: 403 }) });
    const signOut = vi.fn();
    render(<ControlApp config={CONFIG} getToken={async () => 'tok'} signOut={signOut} />);
    await screen.findByText(/no admin access/);
    fireEvent.click(screen.getByTestId('control-signout'));
    expect(signOut).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('control-denied-signout'));
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  it('an unanswered ping (network/CORS/5xx) shows the reachability note, NOT the denied one', async () => {
    scriptFetch({ 'GET /control/ping': () => ({ status: 500 }) });
    render(<ControlApp config={CONFIG} getToken={null} />);
    fireEvent.change(screen.getByTestId('control-sub'), { target: { value: 'anybody' } });
    await screen.findByText(/did not answer/);
    expect(screen.queryByText(/no admin access/)).toBeNull();
    expect(screen.queryByTestId('health-refresh')).toBeNull();
  });

  it('an environment whose database is gone says that, not "is it running?"', async () => {
    scriptFetch({ 'GET /control/ping': () => ({ status: 500 }), 'GET /health/ready': () => ({ status: 503, body: { status: 'unready', database: false } }) });
    renderControl();
    expect((await screen.findByText(/its database did not answer/)).textContent).toContain('runs');
  });

  it('#776: a browser signed in again after it was disconnected registers as a new device, without a reload', async () => {
    localStorage.setItem('munni_control_device', 'dev-revoked');
    let pings = 0;
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /control/ping': () => (++pings === 1 ? { status: 410, body: { error: 'device-revoked' } } : {}) });
    renderControl();
    await screen.findByTestId('env-prod');
    expect(screen.queryByTestId('control-disconnected')).toBeNull();
    expect(localStorage.getItem('munni_control_device')).not.toBe('dev-revoked');
  });

  it('a sign-in that was ended (410 as a new device too) says so and offers Sign out', async () => {
    localStorage.setItem('munni_control_device', 'dev-revoked');
    scriptFetch({ 'GET /control/ping': () => ({ status: 410, body: { error: 'device-revoked' } }) });
    const signOut = vi.fn();
    render(<ControlApp config={CONFIG} getToken={async () => 'tok'} signOut={signOut} />);
    fireEvent.click(await screen.findByTestId('control-disconnected-signout'));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/did not answer/)).toBeNull();
    expect(screen.queryByTestId('health-refresh')).toBeNull();
  });

  it('opens on the health of every environment, each with its own services, what does not work first (#571)', async () => {
    const calls = scriptFetch(HAPPY_ROUTES());
    renderControl();

    const prod = await screen.findByTestId('env-prod');
    expect(prod.textContent).toContain('prod · nas');
    expect(prod.textContent).toContain('signed in to this cockpit through this environment');
    expect(screen.getByTestId('env-verdict-prod').textContent).toBe('all working');
    expect(screen.getByTestId('service-prod-api').textContent).toContain('version 4801');

    expect(screen.getByTestId('env-verdict-dev').textContent).toBe('1 of 4 down');
    expect(screen.getByTestId('service-dev-api').textContent).toContain('answers with an error (502)');
    expect(screen.getByTestId('service-dev-connector').textContent).toContain('no browser agent is online');
    expect(screen.getByTestId('service-dev-lab').querySelector('a')!.getAttribute('href')).toBe('https://munni-dev-nas-lab.example.com');
    expect(screen.getByTestId('env-shared').textContent).toContain('Shared by every environment');
    expect(screen.getByTestId('service-shared-vault').textContent).toContain('not checked from here');

    const summary = screen.getByTestId('health-summary').textContent;
    expect(summary).toContain('dev · nas — API: answers with an error (502)');
    expect(summary).toContain('dev · nas — Connector control plane');
    expect(summary).not.toContain('prod');

    // the cockpit talks to /control/* only — never the per-env admin surface
    expect(calls.every((c) => c.includes('/control/'))).toBe(true);
  });

  it('checks again on request; a check that gets no answer keeps the last one and says so', async () => {
    let answers = true;
    const fixed = { ...PLATFORM, environments: PLATFORM.environments.slice(0, 1) };
    let body: unknown = PLATFORM;
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /control/health': () => (answers ? { body } : { status: 502 }) });
    renderControl();
    await screen.findByTestId('env-dev');

    body = fixed;
    fireEvent.click(screen.getByTestId('health-refresh'));
    await waitFor(() => expect(screen.queryByTestId('env-dev')).toBeNull());
    expect(screen.getByTestId('health-summary').textContent).toContain('Every service that can be checked works');

    answers = false;
    fireEvent.click(screen.getByTestId('health-refresh'));
    expect((await screen.findByTestId('health-failed')).textContent).toContain('from the time above');
    expect(screen.getByTestId('env-prod')).toBeTruthy();
  });

  it('an API deployed without the list of environments says what to do', async () => {
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /control/health': () => ({ body: { checkedAt: '2026-12-17T10:00:00Z', environments: [] } }) });
    renderControl();
    expect((await screen.findByTestId('health-none')).textContent).toContain('Deploy its environment once more');
    expect(screen.queryByTestId('health-summary')).toBeNull();
  });

  it('connectors: says which environment it reads and links every environment’s own lab (#571)', async () => {
    scriptFetch(HAPPY_ROUTES());
    renderControl();
    fireEvent.click(await screen.findByTestId('nav-connectors'));
    await screen.findByText('Connectors — prod · nas');
    const links = [...screen.getByTestId('control-connectors-where').querySelectorAll('a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['prod · nas ↗', 'https://munni-prod-nas-lab.example.com'],
      ['dev · nas ↗', 'https://munni-dev-nas-lab.example.com'],
    ]);
  });

  it('connectors: the designated environment’s parties with their budget and the fleet, read-only; only an aggregator’s row opens its consents (#367 M6, #414, #561)', async () => {
    const calls = scriptFetch(CONSENT_ROUTES());
    renderControl();
    fireEvent.click(await screen.findByTestId('nav-connectors'));
    const tiles = await screen.findByTestId('control-connectors-tiles');
    expect(tiles.textContent).toContain('1 / 2');
    const table = screen.getByTestId('control-connectors');
    expect(table.textContent).toContain('ah');
    expect(table.textContent).toContain('paused');
    expect(table.textContent).toContain('connect.paused.maintenance');
    const quota = screen.getByTestId('control-quota-gocardless');
    expect(quota.textContent).toContain('2 / 10');
    expect(quota.className).toContain('warn');
    // read-only: no kill switch here, and a party that keeps no inventory offers none (asking it was the 400 of #561)
    expect([...table.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['consents']);
    expect(screen.queryByTestId('control-consents-ah')).toBeNull();

    fireEvent.click(screen.getByTestId('control-consents-gocardless'));
    expect(await screen.findByTestId('consents-group-https://munni-prod-nas.example.com')).toBeTruthy();
    expect(calls.filter((c) => c.endsWith('/remote-consents'))).toEqual(['GET /control/connectors/providers/gocardless/remote-consents']);
    expect(calls.some((c) => c.includes('/admin/'))).toBe(false);

    expect(sessionStorage.getItem('munni_control_screen')).toBe('consents');
    cleanup();
    renderControl();
    await screen.findByTestId('consents-party-gocardless');
  });

  it('bank consents: every environment’s consents at the aggregator in one list, by environment, leftovers marked — and where to remove one (#571)', async () => {
    scriptFetch(CONSENT_ROUTES());
    renderControl();
    fireEvent.click(await screen.findByTestId('nav-consents'));
    const prod = await screen.findByTestId('consents-group-https://munni-prod-nas.example.com');
    expect(prod.textContent).toContain('prod · nas');
    expect(prod.textContent).toContain('ING_NL');
    expect(prod.textContent).toContain('2 consents · 2 accounts · 1 leftover');
    expect(screen.getByTestId('consent-req-prod-00001').textContent).toContain('linked — in force');
    expect(screen.getByTestId('consent-req-prod-00001').textContent).not.toContain('leftover');
    expect(screen.getByTestId('consent-req-old-00004').textContent).toContain('expired');
    expect(screen.getByTestId('consent-req-old-00004').textContent).toContain('leftover');
    expect(screen.getByTestId('consents-group-http://localhost:8480').textContent).toContain('this computer');
    const lost = screen.getByTestId('consents-group-unattributed');
    expect(lost.textContent).toContain('never finished');
    expect(lost.textContent).toContain('No return address');
    const tiles = screen.getByTestId('consents-tiles');
    expect(tiles.textContent).toContain('5Consents');
    expect(tiles.textContent).toContain('3In force');
    expect(tiles.textContent).toContain('2Leftovers');
    expect(tiles.textContent).toContain('3Environments');
    expect(screen.queryAllByRole('button', { name: /revoke/i })).toHaveLength(0);
    // each group goes to the lab of the environment it was started from; one of no environment of ours to the cockpit's own
    const dev = await screen.findByTestId('consents-lab-https://munni-dev-nas.example.com');
    expect(dev.getAttribute('href')).toBe('https://munni-dev-nas-lab.example.com/#/providers/gocardless');
    expect(dev.textContent).toContain('dev · nas');
    const prodLab = 'https://munni-prod-nas-lab.example.com/#/providers/gocardless';
    expect(screen.getByTestId('consents-lab-https://munni-prod-nas.example.com').getAttribute('href')).toBe(prodLab);
    expect(screen.getByTestId('consents-lab-unattributed').getAttribute('href')).toBe(prodLab);
    expect(screen.getByTestId('consents-enablebanking').textContent).toContain('admin portal');
  });

  it('bank consents: an inventory that does not answer, one without consents, and an environment without an aggregator each say so', async () => {
    scriptFetch({
      ...CONSENT_ROUTES(),
      'GET /control/connectors/providers/gocardless/remote-consents': () => ({ status: 502 }),
    });
    renderControl();
    fireEvent.click(await screen.findByTestId('nav-consents'));
    expect(await screen.findByTestId('consents-unreachable')).toBeTruthy();
    cleanup();

    scriptFetch({ ...CONSENT_ROUTES(), 'GET /control/connectors/providers/gocardless/remote-consents': () => ({ body: { consents: [] } }) });
    renderControl();
    expect(await screen.findByTestId('consents-empty')).toBeTruthy();
    cleanup();

    scriptFetch(HAPPY_ROUTES()); // gocardless here keeps no inventory
    renderControl();
    expect(await screen.findByTestId('consents-none')).toBeTruthy();
    cleanup();

    scriptFetch({ ...HAPPY_ROUTES(), 'GET /control/connectors/status': () => ({ status: 503 }) });
    renderControl();
    expect((await screen.findByTestId('control-connectors-note')).textContent).toContain('did not answer');
  });
  it('connectors: an environment without connectors says so', async () => {
    scriptFetch({ ...HAPPY_ROUTES(), 'GET /control/connectors/status': () => ({ status: 404 }) });
    renderControl();
    fireEvent.click(await screen.findByTestId('nav-connectors'));
    expect((await screen.findByTestId('control-connectors-note')).textContent).toContain('runs no connectors');
  });

  it('typing a sub persists it and sends it as X-User-Sub, with a stable device id', async () => {
    const seenHeaders: (string | null)[] = [];
    const seenDevices: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/control/')) {
          seenHeaders.push(new Headers(init?.headers).get('X-User-Sub'));
          seenDevices.push(new Headers(init?.headers).get('X-Munni-Device'));
        }
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );
    render(<ControlApp config={CONFIG} getToken={null} />);
    fireEvent.change(screen.getByTestId('control-sub'), { target: { value: 'sub-admin' } });
    await waitFor(() => expect(seenHeaders.length).toBeGreaterThan(1));
    expect(seenHeaders.every((h) => h === 'sub-admin')).toBe(true);
    expect(localStorage.getItem('munni_control_sub')).toBe('sub-admin');
    // the API refuses requests that name no device: one id, minted once, on every call
    expect(seenDevices[0]).toBeTruthy();
    expect(seenDevices.every((d) => d === seenDevices[0])).toBe(true);
    expect(localStorage.getItem('munni_control_device')).toBe(seenDevices[0]);
  });
});

describe('ControlApp (OIDC token mode)', () => {
  beforeEach(() => sessionStorage.clear()); // persisted screen must not leak in

  it('uses the bearer token and hides the sub box', async () => {
    const seenAuth: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/control/')) seenAuth.push(new Headers(init?.headers).get('Authorization'));
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );
    render(<ControlApp config={CONFIG} getToken={async () => 'tok-abc'} />);
    expect(screen.queryByTestId('control-sub')).toBeNull();
    await waitFor(() => expect(seenAuth.length).toBeGreaterThan(0));
    expect(seenAuth.every((h) => h === 'Bearer tok-abc')).toBe(true);
  });
});
