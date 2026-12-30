// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TEST_DB, USER_TEST_SUB, renderAppAsUser } from '@/test/harness';
import { NO_INGEST, catalogueOf, manifestOf } from '@/test/connectorFixtures';
import { receiptFeedId, receiptLinkId, storeConnLinkId } from '@/domain/feedIds';
import { publishConnectorFrame } from './events';
import { usePendingLogins } from './pendingLogins';
import { useSyncActivity } from './syncActivity';
import { bindingsTuning } from './useCatalogue';

const PROVIDER = 'mock-store-simple';
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
const envelope = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json({ error: { code, retriable: status >= 500, userAction: 'none', messageKey: `connect.error.${code}`, detailId: null, retryAfterSeconds: null, ...extra } }, status);

const catalogue = { 'GET /connectors/providers': () => catalogueOf(manifestOf()) };
const feeds = { 'POST /feeds': () => ({ feedSpaceId: 'feed', owned: true }) };
const quietSync = { [`POST /connectors/${PROVIDER}/sync`]: () => ({ sessionId: 'ses_1', state: 'active', ingested: NO_INGEST }) };
/** the server grants the person's own receipt feeds: a device purges a feed the server does not list */
const granting = (...feeds: string[]) => ({ 'GET /me/spaces': () => ['s-user', ...feeds] });

/** an environment with a reader, its list at version c1 */
const READER = { receiptAi: true, receiptAiCatalog: 'c1' };
/** the reader answers every asked line with `key`, and notes each ask; a lookup without the reader (the automatic
 *  pass) knows nothing of these products */
const readerSays = (key: string, asked: unknown[]) => (body: unknown) => {
  const { lines, ai } = body as { lines: number[]; ai: boolean };
  if (!ai) return { state: 'ok', catalog: 'c1', lines: [], more: false, until: null };
  asked.push(body);
  return { state: 'ok', catalog: 'c1', lines: lines.map((line) => ({ line, result: 'cat', key, offLines: null, offReceipt: false, cached: false })), more: false, until: null };
};

async function userDb() {
  const { MunniDB } = await import('@/db/schema');
  return new MunniDB(USER_TEST_DB);
}

async function seedConnection(id: string, extra: Record<string, unknown> = {}) {
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const { receiptFeedId, storeFeedId } = await import('@/domain/feedIds');
  const { USER_TEST_SUB } = await import('@/test/harness');
  const db = await userDb();
  const backend = new DexieBackend(db);
  const repo = new Repo(backend, new HlcClock('t'), { trackOutbox: false });
  const feed = storeFeedId(USER_TEST_SUB);
  await repo.upsert('storeConn', feed, id, { store: PROVIDER, displayName: 'Mock thuis', connectedAt: '2026-09-01', status: 'ok' });
  await repo.upsert('storeConnLink', 's-user', storeConnLinkId('s-user', id), { instanceId: id, store: PROVIDER, displayName: 'Mock thuis', feedSpaceId: receiptFeedId(id, USER_TEST_SUB) });
  await backend.connectorConnPut({ id, provider: PROVIDER, bundle: 'sb_v1.seeded', sessionId: 'ses_1', state: 'active', refreshedAt: '2026-09-01T00:00:00Z', ...extra });
  db.close();
}

async function seedReceipts(connectionId: string) {
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const { receiptFeedId } = await import('@/domain/feedIds');
  const { USER_TEST_SUB } = await import('@/test/harness');
  const db = await userDb();
  const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
  // a connection's receipts live in a feed of their own
  const feed = receiptFeedId(connectionId, USER_TEST_SUB);
  await repo.upsert('receipt', feed, `rcp2:mock:${connectionId}:1`, { source: PROVIDER, date: '2026-09-01', totalCents: 1250, merchant: 'Mock Store', instanceId: connectionId, items: [{ name: 'Melk', totalCents: 125 }] });
  await repo.upsert('receipt', feed, `rcp2:mock:${connectionId}:2`, { source: PROVIDER, date: '2026-09-20', totalCents: 4999, merchant: 'Mock Store', instanceId: connectionId, documents: [{ kind: 'invoice', mime: 'application/pdf', filename: 'factuur-2.pdf', fileId: 'rfile-factuur-2' }] });
  db.close();
  return feed;
}

describe('Connections hub — the failure report (#441 L1)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });

  it('a failed run\'s picture is offered for reporting under the card; yes relays the share and closes the question', async () => {
    await seedConnection('c-asked', { lastError: { code: 'provider_changed', messageKey: 'connect.error.provider_changed', userAction: 'none', artifactsJobId: 'job_9' } });
    let shared = 0;
    const { fetchMock } = renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        [`POST /connectors/${PROVIDER}/jobs/job_9/artifacts/share`]: () => {
          shared += 1;
          return { jobId: 'job_9', expiresAt: '2026-11-05T00:00:00Z' };
        },
      },
    });
    await screen.findByTestId('conn-report-c-asked');
    expect(screen.getByTestId('conn-report-c-asked').textContent).toContain('Report this failure?');
    fireEvent.click(screen.getByTestId('conn-report-c-asked-yes'));
    await screen.findByTestId('conn-report-c-asked-done');
    await waitFor(() => expect(shared).toBe(1));
    await waitFor(async () => {
      const db = await userDb();
      const row = await db.connectorConns.get('c-asked');
      db.close();
      expect(row?.lastError?.artifactsJobId).toBeUndefined();
    });
    expect(fetchMock).toBeTruthy();
  }, 20_000);

  it('no deletes it; the relay\'s own open question (a scheduled run) is asked the same way', async () => {
    await seedConnection('c-sched');
    let declined = 0;
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        'GET /connectors/sessions': () => [
          { sessionId: 'ses_1', provider: PROVIDER, connectionId: 'c-sched', state: 'active', createdAt: '2026-09-01T00:00:00Z', lastSeenAt: '2026-10-06T00:00:00Z', scheduled: true, lastScheduleError: 'provider_changed', artifactsJobId: 'job_s' },
        ],
        [`DELETE /connectors/${PROVIDER}/jobs/job_s/artifacts`]: () => {
          declined += 1;
          return new Response(null, { status: 204 });
        },
      },
    });
    fireEvent.click(await screen.findByTestId('conn-report-c-sched-no'));
    await screen.findByTestId('conn-report-c-sched-done');
    await waitFor(() => expect(declined).toBe(1));
    expect(screen.getByTestId('conn-report-c-sched-done').textContent).toContain('Not reported');
  }, 20_000);

  it('the manage sheet keeps a standing answer: always report this connection\'s failures', async () => {
    await seedConnection('c-always');
    renderAppAsUser('/connections', { api: { ...catalogue } });
    fireEvent.click(await screen.findByTestId('conn-manage-c-always'));
    const toggle = await screen.findByTestId('conn-report-always');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByTestId('conn-report-always').getAttribute('aria-checked')).toBe('true'));
    await waitFor(async () => {
      const db = await userDb();
      const row = await db.connectorConns.get('c-always');
      db.close();
      expect(row?.reportFailures).toBe(true);
    });
  }, 20_000);

  it('a standing "always report" is never asked: a question under the card is shared at once, and so is a failed sign-in\'s (user 2026-10-07)', async () => {
    await seedConnection('c-auto', {
      reportFailures: true,
      state: 'needs_reauth',
      bundle: undefined,
      lastError: { code: 'provider_changed', messageKey: 'connect.error.provider_changed', userAction: 'none', artifactsJobId: 'job_a' },
    });
    const shared: string[] = [];
    const share = (jobId: string) => () => {
      shared.push(jobId);
      return { jobId, expiresAt: '2026-11-05T00:00:00Z' };
    };
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        [`POST /connectors/${PROVIDER}/jobs/job_a/artifacts/share`]: share('job_a'),
        [`POST /connectors/${PROVIDER}/jobs/job_b/artifacts/share`]: share('job_b'),
        [`POST /connectors/${PROVIDER}/login`]: () => ({
          sessionId: 'ses_b',
          state: 'failed',
          error: { code: 'provider_changed', retriable: false, userAction: 'none', messageKey: 'connect.error.provider_changed' },
          artifactsJobId: 'job_b',
          notes: [],
        }),
      },
    });
    await screen.findByTestId('conn-card-c-auto');
    await waitFor(() => expect(shared).toEqual(['job_a']));
    expect(screen.queryByTestId('conn-report-c-auto')).toBeNull();
    await waitFor(async () => {
      const db = await userDb();
      const row = await db.connectorConns.get('c-auto');
      db.close();
      expect(row?.lastError?.artifactsJobId).toBeUndefined();
    });

    fireEvent.click(await screen.findByTestId('conn-signin-c-auto', {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('connect-report-done', {}, { timeout: 5000 });
    expect(screen.queryByTestId('connect-report')).toBeNull();
    expect(shared).toEqual(['job_a', 'job_b']);
    const db = await userDb();
    const row = await db.connectorConns.get('c-auto');
    db.close();
    expect(row?.lastError?.code).toBe('provider_changed');
    expect(row?.lastError?.artifactsJobId).toBeUndefined();
  }, 20_000);

  it('a failed sign-in\'s question survives the sheet: closed unanswered, it waits under the card and is answered there (user 2026-10-07)', async () => {
    await seedConnection('c-fail', { state: 'needs_reauth', bundle: undefined });
    let shared = 0;
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        [`POST /connectors/${PROVIDER}/login`]: () => ({
          sessionId: 'ses_f',
          state: 'failed',
          error: { code: 'provider_changed', retriable: false, userAction: 'none', messageKey: 'connect.error.provider_changed' },
          artifactsJobId: 'job_f',
          notes: [],
        }),
        [`POST /connectors/${PROVIDER}/jobs/job_f/artifacts/share`]: () => {
          shared += 1;
          return { jobId: 'job_f', expiresAt: '2026-11-05T00:00:00Z' };
        },
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-signin-c-fail', {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('connect-report', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('connect-cancel'));
    await waitFor(() => expect(screen.queryByTestId('connect-report')).toBeNull());
    fireEvent.click(await screen.findByTestId('conn-report-c-fail-yes', {}, { timeout: 5000 }));
    await waitFor(() => expect(shared).toBe(1));
    await waitFor(async () => {
      const db = await userDb();
      const row = await db.connectorConns.get('c-fail');
      db.close();
      expect(row?.lastError?.artifactsJobId).toBeUndefined();
    });
  }, 20_000);
});

describe('Connections hub — what the manage sheet saves by itself (#842)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });

  const openSheet = async () => {
    await seedConnection('c-name');
    renderAppAsUser('/connections', { api: { ...catalogue } });
    fireEvent.click(await screen.findByTestId('conn-manage-c-name'));
    const field = (await screen.findByTestId('conn-manage-name')) as HTMLInputElement;
    const names = async () => {
      const db = await userDb();
      const stored = [(await db.storeConns.get('c-name'))?.displayName, (await db.storeConnLinks.get(storeConnLinkId('s-user', 'c-name')))?.displayName];
      db.close();
      return stored;
    };
    return { field, names, type: (text: string) => fireEvent.change(field, { target: { value: text } }) };
  };

  it('a name typed and left at once is stored, on the connection and on each space\'s row of it, and the sheet goes', async () => {
    const sheet = await openSheet();
    sheet.type('Shop at home');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('conn-manage-name')).toBeNull());
    expect(await sheet.names()).toEqual(['Shop at home', 'Shop at home']);
  }, 20_000);

  it('a name the device cannot store brings the sheet back with it and keeps none of it; the next try stores it and closes', async () => {
    const sheet = await openSheet();
    const { refuseWrites } = await import('@/test/refusedWrites');
    // the space's row is refused after the connection's own went in: the set falls as a whole
    const mend = refuseWrites('storeConnLink');
    sheet.type('Shop at home');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect((await screen.findByTestId('conn-manage-name-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(sheet.field.value).toBe('Shop at home');
    expect(await sheet.names()).toEqual(['Mock thuis', 'Mock thuis']);
    await mend();
    fireEvent.click(screen.getByTestId('conn-manage-name-failed-retry'));
    await waitFor(() => expect(screen.queryByTestId('conn-manage-name')).toBeNull());
    expect(await sheet.names()).toEqual(['Shop at home', 'Shop at home']);
  }, 20_000);

  it('a name the device cannot store can be let go: the sheet closes and the stored name stands', async () => {
    const sheet = await openSheet();
    const { refuseWrites } = await import('@/test/refusedWrites');
    refuseWrites('storeConn');
    sheet.type('Shop at home');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('conn-manage-name-failed-discard'));
    await waitFor(() => expect(screen.queryByTestId('conn-manage-name')).toBeNull());
    expect(await sheet.names()).toEqual(['Mock thuis', 'Mock thuis']);
  }, 20_000);

  it('a standing answer the device cannot keep says so, and the switch shows what is stored', async () => {
    await openSheet();
    const { DexieBackend } = await import('@/db/backend');
    const full = vi.spyOn(DexieBackend.prototype, 'connectorConnPut').mockRejectedValueOnce(new DOMException('the device is full', 'QuotaExceededError'));
    fireEvent.click(screen.getByTestId('conn-report-always'));
    expect((await screen.findByTestId('conn-manage-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(screen.getByTestId('conn-report-always').getAttribute('aria-checked')).toBe('false');
    full.mockRestore();
    fireEvent.click(screen.getByTestId('conn-report-always'));
    await waitFor(() => expect(screen.getByTestId('conn-report-always').getAttribute('aria-checked')).toBe('true'));
    expect(screen.queryByTestId('conn-manage-failed')).toBeNull();
  }, 20_000);
});

describe('Connections hub (signed-in user)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    // sign-ins in flight are a module store: one test's leftover must not be the next test's row
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });

  it('#445: the hub arrives with a party named in the URL and opens the flow for it at once', async () => {
    renderAppAsUser(`/connections?connect=${PROVIDER}`, { api: { ...catalogue } });
    await screen.findByTestId('screen-connections');
    expect((await screen.findByTestId('connect-notes', {}, { timeout: 5000 })).textContent).toContain('stand-in');
  }, 15_000);

  it('the reconnect door names the connection: the sign-in runs as that connection while it exists here, so the server replaces its session (prod 2026-10-08)', async () => {
    await seedConnection('c-door', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    let request: { connectionId?: string } = {};
    renderAppAsUser(`/connections?connect=${PROVIDER}&reconnect=c-door`, {
      api: {
        ...catalogue,
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: (body) => {
          request = body as typeof request;
          return { sessionId: 'ses_door', state: 'active', bundle: 'sb_v1.door', providerAccount: { displayName: 'Tester', externalId: '777' }, custody: 'ephemeral', notes: [] };
        },
      },
    });
    await screen.findByTestId('screen-connections');
    expect((await screen.findByTestId('connect-notes', {}, { timeout: 5000 })).textContent).toContain('stand-in');
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await waitFor(() => expect(screen.queryByTestId('connect-form')).toBeNull(), { timeout: 5000 });
    expect(request).toMatchObject({ connectionId: 'c-door' });
    expect(screen.queryByTestId('conn-name-input')).toBeNull();
    await waitFor(async () => {
      const db = await userDb();
      const rows = (await db.storeConns.toArray()).filter((c) => c.deleted === 0);
      const device = await db.connectorConns.get('c-door');
      db.close();
      expect(rows).toHaveLength(1);
      expect(device?.sessionId).toBe('ses_door');
    });
  }, 20_000);

  it('a reconnect naming a connection this device no longer has is a fresh connect', async () => {
    let request: { connectionId?: string } = {};
    renderAppAsUser(`/connections?connect=${PROVIDER}&reconnect=c-forgotten`, {
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: (body) => {
          request = body as typeof request;
          return { sessionId: 'ses_fresh', state: 'active', bundle: 'sb_v1.fresh', providerAccount: { displayName: 'Tester', externalId: '778' }, custody: 'ephemeral', notes: [] };
        },
      },
    });
    await screen.findByTestId('screen-connections');
    expect((await screen.findByTestId('connect-notes', {}, { timeout: 5000 })).textContent).toContain('stand-in');
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('conn-name-input', {}, { timeout: 5000 });
    expect(request.connectionId).toBeTruthy();
    expect(request.connectionId).not.toBe('c-forgotten');
  }, 20_000);

  it('#445: an account whose connection is gone is listed as not fetched any more, with the way back', async () => {
    // the feed set says whose the account is: this one sits in my own space
    renderAppAsUser('/connections', { api: { ...catalogue, 'GET /me/feeds': () => [{ feedSpaceId: 's-user' }] } });
    await screen.findByTestId('screen-connections');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('uncovered-hub'), { trackOutbox: false });
    await repo.upsert('account', 's-user', 'gone-acc', {
      name: 'Current account',
      type: 'checking',
      source: 'connector',
      provider: PROVIDER,
      connectionId: 'conn-gone',
      lastSyncedAt: '2026-09-30T08:00:00Z',
      currency: 'EUR',
      balanceCents: 0,
      iban: 'NL18MOCK0123456789',
    });
    db.close();

    const row = await screen.findByTestId('conn-uncovered-gone-acc', {}, { timeout: 5000 });
    expect(row.textContent).toContain('Not fetched any more');
    fireEvent.click(await screen.findByTestId('conn-uncovered-reconnect-gone-acc', {}, { timeout: 5000 }));
    expect((await screen.findByTestId('connect-notes')).textContent).toContain('stand-in');
  }, 20_000);

  it('connects a shop through the catalogue, names it, picks its spaces afterwards — the server shares its receipts there first; the bundle stays in the tab', async () => {
    const shared: [string, string][] = [];
    renderAppAsUser('/connections', {
      spaces: [
        { id: 's-user', name: 'Personal' },
        { id: 's-two', name: 'Second', kind: 'shared' },
      ],
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        'POST /spaces/s-two/stores': (body) => {
          shared.push(['s-two', (body as { feedSpaceId: string }).feedSpaceId]);
          return {};
        },
        'POST /spaces/s-user/stores': (body) => {
          shared.push(['s-user', (body as { feedSpaceId: string }).feedSpaceId]);
          return {};
        },
        [`POST /connectors/${PROVIDER}/login`]: (body) => {
          const request = body as { connectionId: string; inputs: Record<string, string>; idempotencyKey: string };
          expect(request.inputs).toEqual({ username: 'a@b.nl', password: 'pw' });
          expect(request.idempotencyKey.startsWith(request.connectionId)).toBe(true);
          return { sessionId: 'ses_1', state: 'active', bundle: 'sb_v1.abc', providerAccount: { displayName: 'Tester', externalId: '777' }, custody: 'ephemeral', notes: [] };
        },
      },
    });
    await screen.findByTestId('screen-connections');
    expect(screen.queryByTestId('conn-signin-note')).toBeNull();

    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    expect((await screen.findByTestId('connect-notes')).textContent).toContain('stand-in');
    expect(screen.getByTestId('connect-web-note')).toBeTruthy();
    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('connect-field-username-blocker');
    fireEvent.change(screen.getByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));

    const nameInput = (await screen.findByTestId('conn-name-input', {}, { timeout: 5000 })) as HTMLInputElement;
    expect(nameInput.value).toBe('Mock Store');
    fireEvent.change(nameInput, { target: { value: 'Mock thuis' } });
    fireEvent.click(screen.getByTestId('conn-name-save'));

    // the step after naming: no space has the connection until picked
    await screen.findByTestId('conn-spaces-step', {}, { timeout: 5000 });
    const db = await userDb();
    expect((await db.storeConnLinks.toArray()).filter((l) => l.deleted === 0)).toHaveLength(0);
    fireEvent.click(screen.getByTestId('conn-space-s-two'));
    fireEvent.click(screen.getByTestId('conn-spaces-save'));
    await waitFor(() => expect(screen.queryByTestId('conn-spaces-step')).toBeNull());

    const card = await waitFor(() => {
      const el = document.querySelector('[data-testid^="conn-card-"]');
      expect(el?.textContent).toContain('Mock thuis');
      return el!;
    });
    const id = card.getAttribute('data-testid')!.slice('conn-card-'.length);
    await waitFor(() => expect(screen.getByTestId(`conn-result-${id}`).textContent).toMatch(/Up to date/), { timeout: 5000 });
    expect(screen.getByTestId(`conn-range-${id}`).textContent).toMatch(/Nothing fetched yet/);
    await waitFor(() => expect(screen.getByTestId(`conn-usedin-${id}`).textContent).toContain('Second'));

    fireEvent.click(screen.getByTestId(`conn-manage-${id}`));
    const rows = [await screen.findByTestId('conn-space-s-user'), await screen.findByTestId('conn-space-s-two')];
    await waitFor(() => expect(rows.filter((row) => row.querySelector('[data-mark="several"][data-tick="checked"]'))).toHaveLength(1));
    fireEvent.click(rows.find((row) => !row.querySelector('[data-mark="several"][data-tick="checked"]'))!);
    await waitFor(() => expect(rows.filter((row) => row.querySelector('[data-mark="several"][data-tick="checked"]'))).toHaveLength(2));

    await waitFor(async () => {
      const links = (await db.storeConnLinks.toArray()).filter((l) => l.deleted === 0);
      expect(links.map((l) => l.spaceId).sort((a, b) => a.localeCompare(b))).toEqual(['s-two', 's-user']);
      // each space reads the connection's own feed, and the server was asked to let it
      expect(links.map((l) => l.feedSpaceId)).toEqual([receiptFeedId(id, USER_TEST_SUB), receiptFeedId(id, USER_TEST_SUB)]);
      expect(shared).toEqual([['s-two', receiptFeedId(id, USER_TEST_SUB)], ['s-user', receiptFeedId(id, USER_TEST_SUB)]]);
      const meta = (await db.storeConns.toArray()).find((c) => c.deleted === 0);
      expect(meta?.displayName).toBe('Mock thuis');
      expect(meta?.providerAccountHash).toBeTruthy();
      // web custody: the row carries no bundle, the tab does
      const device = await db.connectorConns.get(id);
      expect(device?.state).toBe('active');
      expect(device?.bundle).toBeUndefined();
      expect(sessionStorage.getItem(`munni_connector_bundle:${id}`)).toBe('sb_v1.abc');
    });
    db.close();
  }, 20_000);

  it('the run says where it stands — the queue with the jobs ahead and the seconds passing — and the party’s page then takes the whole sheet (user request 2026-10-01)', async () => {
    let polls = 0;
    const waiting = { sessionId: 'ses_q', state: 'queued', progress: { step: 'queued', stepsDone: [], ahead: 2 }, notes: [] };
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: () => waiting,
        [`GET /connectors/${PROVIDER}/login/ses_q`]: () => {
          polls += 1;
          if (polls < 2) return waiting;
          return {
            sessionId: 'ses_q',
            state: 'awaiting_input',
            challenge: { id: 'ch_live', type: 'live_view', answerKind: 'text', expiresAt: new Date(Date.now() + 900_000).toISOString() },
            progress: { step: 'awaiting_human', stepsDone: [] },
            notes: [],
          };
        },
        [`GET /connectors/${PROVIDER}/login/ses_q/challenges/ch_live/live/frame`]: () => new Response(null, { status: 204 }),
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    await screen.findByTestId('connect-field-username');
    fireEvent.change(screen.getByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));

    await screen.findByTestId('connect-progress', {}, { timeout: 5000 });
    expect(screen.getByTestId('connect-progress-step').textContent).toContain('turn');
    expect(screen.getByTestId('connect-progress-ahead').textContent).toContain('2');
    expect(screen.getByTestId('connect-progress-elapsed').textContent).toMatch(/\d+ s/);

    await screen.findByTestId('connect-live', {}, { timeout: 8000 });
    expect(screen.getByTestId('connect-live-waiting')).toBeTruthy();
    expect(screen.getByTestId('connect-live-close')).toBeTruthy();
    expect(screen.queryByTestId('connect-live-prompt')).toBeNull();
    // the sheet that holds the page (the catalogue sheet stays mounted in tests and is the first body)
    const body = screen.getByTestId('connect-live').closest('[data-sheet-body]') as HTMLElement;
    expect(body.hasAttribute('data-full')).toBe(true);
  }, 20_000);

  it('a streamed page the platform ends moves the sheet on by itself (the DUO sign-in that went nowhere, user ss 2026-10-01)', async () => {
    let polls = 0;
    const live = {
      sessionId: 'ses_l',
      state: 'awaiting_input',
      challenge: { id: 'ch_live', type: 'live_view', answerKind: 'text', expiresAt: new Date(Date.now() + 900_000).toISOString() },
      progress: { step: 'awaiting_human', stepsDone: [] },
      notes: [],
    };
    const settled = { sessionId: 'ses_l', state: 'active', bundle: 'sb_v1.live', providerAccount: { displayName: 'Mock' } };
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: () => live,
        [`GET /connectors/${PROVIDER}/login/ses_l`]: () => {
          polls += 1;
          // a phone that slept through a look, and a server that stalls: neither ends the sign-in
          if (polls === 1) throw new DOMException('signal timed out', 'TimeoutError');
          if (polls === 2) return new Response('{"error":"database-unreachable"}', { status: 503 });
          return settled;
        },
        // the platform refuses further pixels: the sign-in landed
        [`GET /connectors/${PROVIDER}/login/ses_l/challenges/ch_live/live/frame`]: () => envelope(410, 'challenge_expired'),
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    await screen.findByTestId('connect-field-username');
    fireEvent.change(screen.getByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('connect-live', {}, { timeout: 5000 });
    expect(await screen.findByTestId('conn-name-input', {}, { timeout: 14_000 })).toBeTruthy();
    expect(screen.queryByTestId('connect-live')).toBeNull();
  }, 30_000);

  it('closing the sheet mid-sign-in keeps it going: the hub lists it, continues it, and adopts it when it settles', async () => {
    let polls = 0;
    const waiting = { sessionId: 'ses_w', state: 'queued', progress: { step: 'queued', stepsDone: [], ahead: 1 }, notes: [] };
    const settled = { sessionId: 'ses_w', state: 'active', bundle: 'sb_v1.w', providerAccount: { displayName: 'Mock' } };
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: () => waiting,
        [`GET /connectors/${PROVIDER}/login/ses_w`]: () => {
          polls += 1;
          return polls < 3 ? waiting : settled;
        },
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    await screen.findByTestId('connect-field-username');
    fireEvent.change(screen.getByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('connect-progress', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('connect-running-close'));
    const row = await screen.findByTestId(/^conn-pending-(?!state|continue|cancel)/);
    expect(row.textContent).toMatch(/Signing in/);
    expect(screen.getByTestId(/^conn-pending-continue-/)).toBeTruthy();
    await screen.findByTestId('conn-name-input', {}, { timeout: 10000 });
  }, 25_000);

  it('#430: an answer that reaches a closed sheet leaves the sign-in with the hub: the sheet does not attach again and poll on unseen', async () => {
    const waiting = { sessionId: 'ses_z', state: 'queued', progress: { step: 'queued', stepsDone: [], ahead: 1 }, notes: [] };
    let reads = 0;
    let letThrough: (view: unknown) => void = () => undefined;
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: () => waiting,
        [`GET /connectors/${PROVIDER}/login/ses_z`]: () => {
          reads += 1;
          // the sheet's own poll is held on its way back
          if (reads === 1) {
            return new Promise((resolve) => {
              letThrough = resolve;
            });
          }
          return waiting;
        },
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    await screen.findByTestId('connect-field-username');
    fireEvent.change(screen.getByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('connect-progress', {}, { timeout: 5000 });
    await waitFor(() => expect(reads).toBe(1), { timeout: 6000 });

    fireEvent.click(screen.getByTestId('connect-running-close'));
    await screen.findByTestId(/^conn-pending-continue-/);
    letThrough(waiting);
    // the hub's follower is the one reader from here on
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3), { timeout: 10_000 });
    const [login] = Object.values(usePendingLogins.getState().logins);
    expect(login.sessionId).toBe('ses_z');
    expect(login.attached).toBeFalsy();
  }, 25_000);

  it('a party that asks a code mid-login gets it answered; the bundle is read once it settles', async () => {
    let answered = false;
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: () =>
          json(
            {
              sessionId: 'ses_2',
              state: 'awaiting_input',
              challenge: { id: 'ch_1', type: 'mfa_code', answerKind: 'text', delivery: 'sms', length: 6, expiresAt: new Date(Date.now() + 90_000).toISOString() },
              notes: [],
            },
            202,
          ),
        [`POST /connectors/${PROVIDER}/login/ses_2/answer`]: (body) => {
          expect(body).toEqual({ challengeId: 'ch_1', value: '123456' });
          answered = true;
          return { sessionId: 'ses_2', state: 'active', notes: [] };
        },
        [`GET /connectors/${PROVIDER}/login/ses_2`]: () => ({ sessionId: 'ses_2', state: 'active', bundle: 'sb_v1.two', notes: [] }),
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));

    await screen.findByTestId('connect-challenge-mfa_code', {}, { timeout: 5000 });
    expect(screen.getByTestId('connect-challenge-prompt').textContent).toContain('text message');
    expect(screen.getByTestId('connect-challenge-expires')).toBeTruthy();
    fireEvent.change(screen.getByTestId('connect-answer'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('connect-answer-submit'));

    await screen.findByTestId('conn-name-input', {}, { timeout: 5000 });
    expect(answered).toBe(true);
    await waitFor(() => expect(Object.keys(sessionStorage).some((k) => sessionStorage.getItem(k) === 'sb_v1.two')).toBe(true));
  }, 20_000);

  describe('an approval in the party’s own app (#720)', () => {
    const approval = { id: 'ch_a', type: 'app_approval', answerKind: 'text', expiresAt: new Date(Date.now() + 300_000).toISOString() };
    const waiting = { sessionId: 'ses_a', state: 'awaiting_input', challenge: approval, progress: { step: 'awaiting_human', stepsDone: [] }, notes: [] };
    let current: unknown = waiting;
    let cancelled = 0;
    const moveOn = (view: unknown) => {
      current = view;
      publishConnectorFrame({ kind: 'connector', provider: PROVIDER, sessionId: 'ses_a', state: 'running' });
    };

    async function signIn() {
      current = waiting;
      cancelled = 0;
      renderAppAsUser('/connections', {
        api: {
          ...catalogue,
          ...feeds,
          ...quietSync,
          [`POST /connectors/${PROVIDER}/login`]: () => json(waiting, 202),
          [`GET /connectors/${PROVIDER}/login/ses_a`]: () => current,
          [`POST /connectors/${PROVIDER}/login/ses_a/cancel`]: () => {
            cancelled += 1;
            return { sessionId: 'ses_a', state: 'failed', notes: [] };
          },
        },
      });
      await screen.findByTestId('screen-connections');
      fireEvent.click(await screen.findByTestId('conn-add-open'));
      fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
      fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
      fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
      fireEvent.click(screen.getByTestId('connect-next'));
      await screen.findByTestId('connect-challenge-app_approval', {}, { timeout: 5000 });
    }

    it('nothing to tap: the sheet names the party, waits, says when the run saw the approval, and lands', async () => {
      await signIn();
      expect(screen.getByTestId('connect-challenge-prompt').textContent).toBe('Approve the login in the Mock Store app');
      expect(screen.getByTestId('connect-waiting').textContent).toContain('Waiting for your approval in the Mock Store app — munni notices it by itself.');
      expect(screen.getByTestId('connect-approval-until').textContent).toMatch(/^munni waits until \d\d:\d\d at the latest\.$/);
      expect(screen.queryByTestId('connect-answer-submit')).toBeNull();

      moveOn({ ...waiting, progress: { step: 'finalizing', stepsDone: ['awaiting_human'] } });
      expect((await screen.findByTestId('connect-approval-noticed', {}, { timeout: 5000 })).textContent).toBe('Approval received — finishing the sign-in at Mock Store…');

      moveOn({ sessionId: 'ses_a', state: 'active', bundle: 'sb_v1.approved', notes: [] });
      await screen.findByTestId('conn-name-input', {}, { timeout: 5000 });
    }, 20_000);

    it('an approval that never came ends plainly: how long munni waited, what may have happened, and a retry', async () => {
      await signIn();
      moveOn({ sessionId: 'ses_a', state: 'failed', error: { code: 'invalid_credentials', retriable: false, userAction: 'reauth', messageKey: 'connect.error.invalid_credentials' }, notes: [] });
      expect((await screen.findByTestId('connect-error', {}, { timeout: 5000 })).textContent).toBe(
        'No approval from the Mock Store app reached munni in 1 min, so this sign-in stopped. Refused it, or did it take too long? Try again. Did no request appear in the Mock Store app? Then check your login details.',
      );
      expect(screen.getByTestId('connect-retry')).toBeTruthy();
    }, 20_000);

    it('refused in the app: Stop and try again ends the sign-in at once and brings the form back', async () => {
      await signIn();
      fireEvent.click(screen.getByTestId('connect-approval-restart'));
      await screen.findByTestId('connect-field-username', {}, { timeout: 5000 });
      expect(cancelled).toBe(1);
    }, 20_000);
  });

  it('a sign-in whose start got no answer says it was munni, and asked again it is the same sign-in', async () => {
    const keys: string[] = [];
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        [`POST /connectors/${PROVIDER}/login`]: (body) => {
          keys.push((body as { idempotencyKey: string }).idempotencyKey);
          if (keys.length === 1) throw new DOMException('signal timed out', 'TimeoutError');
          return envelope(401, 'invalid_credentials', { userAction: 'reauth' });
        },
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'typed' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    expect((await screen.findByTestId('connect-error', {}, { timeout: 5000 })).textContent).toBe('Munni could not do this right now. Nothing is wrong with your bank or shop. Try again in a moment.');

    fireEvent.click(screen.getByTestId('connect-retry'));
    fireEvent.click(await screen.findByTestId('connect-next'));
    await waitFor(() => expect(screen.getByTestId('connect-error').textContent).toContain('did not accept'));
    expect(keys[1]).toBe(keys[0]);
    // refused: the next one is a sign-in of its own
    fireEvent.click(screen.getByTestId('connect-retry'));
    fireEvent.click(await screen.findByTestId('connect-next'));
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[2]).not.toBe(keys[0]);
  }, 20_000);

  it('a refused login explains itself in munni words and always offers a retry — what was typed survives the retry, a close and a reopen (user 2026-10-07)', async () => {
    let attempts = 0;
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        [`POST /connectors/${PROVIDER}/login`]: () => {
          attempts += 1;
          return attempts === 1 ? envelope(503, 'provider_unavailable', { userAction: 'retry' }) : envelope(401, 'invalid_credentials', { userAction: 'reauth' });
        },
      },
    });
    const typed = (testId: string) => (screen.getByTestId(testId) as HTMLInputElement).value;
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('connect-next'));

    expect((await screen.findByTestId('connect-error', {}, { timeout: 5000 })).textContent).toContain('cannot be reached');
    fireEvent.click(screen.getByTestId('connect-retry'));
    await screen.findByTestId('connect-field-username');
    expect(typed('connect-field-username')).toBe('a@b.nl');
    expect(typed('connect-field-password')).toBe('wrong');
    fireEvent.click(screen.getByTestId('connect-next'));
    expect((await screen.findByTestId('connect-error', {}, { timeout: 5000 })).textContent).toContain('did not accept');
    fireEvent.click(screen.getByTestId('connect-retry'));
    await screen.findByTestId('connect-field-username');
    expect(typed('connect-field-username')).toBe('a@b.nl');

    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('connect-error', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('connect-cancel'));
    await waitFor(() => expect(screen.queryByTestId('connect-failed')).toBeNull());
    fireEvent.click(screen.getByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`));
    await screen.findByTestId('connect-field-username');
    expect(typed('connect-field-username')).toBe('a@b.nl');
    expect(typed('connect-field-password')).toBe('wrong');
    expect(attempts).toBe(3);
    const db = await userDb();
    expect(await db.connectorConns.toArray()).toHaveLength(0);
    expect((await db.storeConns.toArray()).filter((c) => c.deleted === 0)).toHaveLength(0);
    db.close();
  }, 20_000);

  it('the manage sheet\'s "Sign in again" opens the sign-in for that same connection, and the new sign-in keeps the standing report answer (user 2026-10-07)', async () => {
    await seedConnection('c-again', { reportFailures: true, lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    let request: { connectionId?: string; inputs?: Record<string, string> } = {};
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: (body) => {
          request = body as typeof request;
          return { sessionId: 'ses_again', state: 'active', bundle: 'sb_v1.again', providerAccount: { displayName: 'Tester', externalId: '777' }, custody: 'ephemeral', notes: [] };
        },
      },
    });
    await screen.findByTestId('screen-connections');
    // an active connection offers Sync now, not a sign-in: the door for a changed password is the manage sheet
    await screen.findByTestId('conn-sync-c-again', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('conn-manage-c-again'));
    fireEvent.click(await screen.findByTestId('conn-manage-relogin', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.queryByTestId('conn-manage-relogin')).toBeNull());
    expect((await screen.findByTestId('connect-notes')).textContent).toContain('stand-in');
    fireEvent.change(screen.getByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'new-pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await waitFor(() => expect(screen.queryByTestId('connect-form')).toBeNull(), { timeout: 5000 });
    expect(request).toMatchObject({ connectionId: 'c-again', inputs: { username: 'a@b.nl', password: 'new-pw' } });
    expect(screen.queryByTestId('conn-name-input')).toBeNull();
    await waitFor(async () => {
      const db = await userDb();
      const row = await db.connectorConns.get('c-again');
      db.close();
      expect(row?.sessionId).toBe('ses_again');
      expect(row?.reportFailures).toBe(true);
    });
  }, 20_000);

  it('Sync now speaks the party’s answer: new receipts, a pause, a sign-in', async () => {
    // synced a minute ago, so the app-open keep-alive leaves it alone
    await seedConnection('c-seeded', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    const bundles: string[] = [];
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        [`POST /connectors/${PROVIDER}/sync`]: (body) => {
          bundles.push((body as { bundle: string }).bundle);
          if (bundles.length === 1) return { sessionId: 'ses_1', state: 'active', ingested: { ...NO_INGEST, records: 3, receipts: 3 }, session: { bundle: 'sb_v1.rotated', rotated: true } };
          if (bundles.length === 2) return envelope(429, 'rate_limited', { userAction: 'wait', retryAfterSeconds: 600, retriable: true });
          return envelope(401, 'session_expired', { userAction: 'reauth' });
        },
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-sync-c-seeded', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId('conn-result-c-seeded').textContent).toContain('3 new receipts'), { timeout: 5000 });
    // the rotated bundle replaced the seeded one — in the tab, this being
    // the web — and rides the next call
    const db = await userDb();
    await waitFor(() => expect(sessionStorage.getItem('munni_connector_bundle:c-seeded')).toBe('sb_v1.rotated'));
    expect((await db.connectorConns.get('c-seeded'))?.bundle).toBeUndefined();

    fireEvent.click(screen.getByTestId('conn-sync-c-seeded'));
    await waitFor(() => expect(screen.getByTestId('conn-result-c-seeded').textContent).toContain('pause'), { timeout: 5000 });
    expect(bundles).toEqual(['sb_v1.seeded', 'sb_v1.rotated']);

    fireEvent.click(screen.getByTestId('conn-sync-c-seeded'));
    await waitFor(() => expect(screen.getByTestId('conn-result-c-seeded').textContent).toContain('Sign in'), { timeout: 5000 });
    await waitFor(async () => expect((await db.connectorConns.get('c-seeded'))?.state).toBe('needs_reauth'));
    expect(sessionStorage.getItem('munni_connector_bundle:c-seeded')).toBeNull();
    expect(await screen.findByTestId('conn-signin-c-seeded')).toBeTruthy();
    db.close();
  }, 20_000);

  it('a sync that became a job counts up on the row while it runs and ends with what it brought (user request 2026-10-02)', async () => {
    await seedConnection('c-count', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    let polls = 0;
    const running = (found: number) => ({ jobId: 'job_c', sessionId: 'ses_1', state: 'running', resource: 'receipts', progress: { step: 'downloading', stepsDone: [], found }, complete: false });
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        [`POST /connectors/${PROVIDER}/sync`]: () => json({ ...running(7), ingested: NO_INGEST }, 202),
        [`GET /connectors/${PROVIDER}/jobs/job_c`]: () => {
          polls += 1;
          return polls < 2 ? running(7) : { ...running(12), state: 'succeeded', complete: true };
        },
        [`POST /connectors/${PROVIDER}/jobs/job_c/collect`]: () => ({ ...running(12), state: 'succeeded', complete: true, ingested: { ...NO_INGEST, records: 12, receipts: 12 } }),
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-sync-c-count', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId('conn-syncing-c-count').textContent).toContain('7'), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('conn-result-c-count').textContent).toContain('12 new receipts'), { timeout: 10_000 });
  }, 20_000);

  it('#648: Global settings leads to the person’s own receipts — what each shop handed over, by day, opened without a space’s linking', async () => {
    await seedConnection('c-seeded', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    const feed = await seedReceipts('c-seeded');
    renderAppAsUser('/connections', { api: { ...catalogue, ...granting(feed) } });
    await screen.findByTestId('screen-connections');
    await waitFor(() => expect(screen.getByTestId('conn-range-c-seeded').textContent).toMatch(/Fetched .*· 2/), { timeout: 5000 });
    expect(screen.queryByTestId('conn-view-receipts')).toBeNull();
    cleanup();
    renderAppAsUser('/settings/global', { api: { ...catalogue, ...granting(feed) } });
    fireEvent.click(await screen.findByTestId('settings-own-receipts-row', {}, { timeout: 5000 }));
    const list = await screen.findByTestId('screen-connection-receipts');
    const row = await screen.findByTestId('receipt-row-rcp2:mock:c-seeded:2', {}, { timeout: 5000 });
    expect(row.textContent).toContain('Invoice');
    expect(list.querySelectorAll('[data-testid^="receipt-row-"]')).toHaveLength(2);
    expect(list.querySelector('[data-testid^="receipts-day-"]')).toBeTruthy();
    expect(list.querySelector('[data-testid^="receipt-unmatched-"]')).toBeNull();
    expect(screen.queryByTestId('receipts-filter-unlinked')).toBeNull();
    fireEvent.click(screen.getByTestId('receipt-row-rcp2:mock:c-seeded:2'));
    await screen.findByTestId('screen-receipt');
    expect((await screen.findByTestId('receipt-view-total')).textContent).toMatch(/€[1-9]/);
    expect(screen.getByTestId('receipt-connection').textContent).toContain('Mock thuis');
    expect(screen.getByTestId('receipt-documents')).toBeTruthy();
    expect(screen.queryByTestId('receipt-link-tx')).toBeNull();
    expect(screen.getByTestId('receipt-space-hint')).toBeTruthy();
    expect(screen.getByTestId('receipt-delete')).toBeTruthy();
  }, 20_000);

  it('#648: the person’s own receipts hold their scans too, with a chip of their own; the auto-read switch asks for the reader’s yes once', async () => {
    const api = await import('@/lib/api');
    const receiptAi = await import('@/features/shopping/receiptAi');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    await seedConnection('c-seeded', { lastSyncAt: new Date().toISOString() });
    const feed = await seedReceipts('c-seeded');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { scansFeedId } = await import('@/domain/feedIds');
    const { USER_TEST_SUB } = await import('@/test/harness');
    const db = await userDb();
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('receipt', scansFeedId(USER_TEST_SUB), 'own-scan', { source: 'photo', date: '2026-09-21', totalCents: 788, merchant: 'Corner Shop' });
    db.close();
    try {
      renderAppAsUser('/connections/receipts', { api: { ...catalogue, ...granting(feed, scansFeedId(USER_TEST_SUB)) } });
      await screen.findByTestId('screen-connection-receipts');
      const scan = await screen.findByTestId('receipt-row-own-scan', {}, { timeout: 5000 });
      expect(scan.textContent).toContain('Corner Shop');
      expect(scan.textContent).toContain('Scanned');
      fireEvent.click(screen.getByTestId('receipts-filter-scanned'));
      await waitFor(() => expect(screen.queryByTestId('receipt-row-rcp2:mock:c-seeded:1')).toBeNull());
      expect(screen.getByTestId('receipt-row-own-scan')).toBeTruthy();

      expect((await screen.findByTestId('receipts-autoread-state')).textContent).toBe('OFF');
      fireEvent.click(screen.getByTestId('receipts-autoread-toggle'));
      fireEvent.click(await screen.findByTestId('receipt-ai-no'));
      expect(screen.getByTestId('receipts-autoread-state').textContent).toBe('OFF');
      fireEvent.click(screen.getByTestId('receipts-autoread-toggle'));
      fireEvent.click(await screen.findByTestId('receipt-ai-yes'));
      await waitFor(() => expect(screen.getByTestId('receipts-autoread-state').textContent).toBe('ON'));
      expect(receiptAi.receiptAutoRead()).toBe(true);
      fireEvent.click(screen.getByTestId('receipts-autoread-toggle'));
      expect(screen.getByTestId('receipts-autoread-state').textContent).toBe('OFF');
      expect(receiptAi.receiptAutoRead()).toBe(false);
      // the yes stands: switching on again asks nothing
      fireEvent.click(screen.getByTestId('receipts-autoread-toggle'));
      expect(screen.getByTestId('receipts-autoread-state').textContent).toBe('ON');

      // an own scan keeps its facts and its reader when it is opened from here
      fireEvent.click(screen.getByTestId('receipt-row-own-scan'));
      await screen.findByTestId('screen-receipt');
      expect(await screen.findByTestId('receipt-waiting')).toBeTruthy();
      expect(screen.getByTestId('receipt-space-hint')).toBeTruthy();
    } finally {
      caps.mockRestore();
    }
  }, 20_000);

  it('#640: a connection whose last sync failed says so and why — it used to read as connected and fine', async () => {
    // synced a moment ago, so the hub does not start a sync of its own over the line
    await seedConnection('c-failed', {
      lastSyncAt: new Date().toISOString(),
      lastError: { code: 'provider_changed', messageKey: 'connect.error.provider_changed', userAction: 'none' },
    });
    renderAppAsUser('/connections', { api: catalogue });
    await screen.findByTestId('screen-connections', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('conn-state-c-failed').textContent).toMatch(/Last attempt failed · The party changed its site/), { timeout: 5000 });
  }, 15_000);

  describe('#838: the older receipts of a shop that just connected', () => {
    const bindingWith = (id: string, history: unknown, state = 'active') => ({
      sessionId: 'ses_1', provider: PROVIDER, connectionId: id, state, createdAt: '2026-09-01T00:00:00Z', lastSeenAt: '2026-10-06T00:00:00Z', scheduled: false, history,
    });
    const pace = bindingsTuning.fillingMs;
    afterEach(() => {
      bindingsTuning.fillingMs = pace;
    });

    it('the connection reads as made, a line of its own tells how far back the receipts are in, and it follows to the end', async () => {
      bindingsTuning.fillingMs = 20;
      await seedConnection('c-new', { lastSyncAt: new Date().toISOString() });
      let history: unknown = { state: 'filling', until: '2026-08-02' };
      renderAppAsUser('/connections', { api: { ...catalogue, 'GET /connectors/sessions': () => [bindingWith('c-new', history)] } });

      await waitFor(() => expect(screen.getByTestId('conn-history-c-new').textContent).toBe('Older receipts are still coming in · back to 2 Aug 2026 so far'), { timeout: 5000 });
      expect(screen.getByTestId('conn-state-c-new').textContent).toContain('Synced');
      expect(screen.getByTestId('conn-sync-c-new')).toBeTruthy();
      // this device has pulled none of them yet: the card does not say "nothing fetched" beside "still coming in"
      expect(screen.queryByTestId('conn-range-c-new')).toBeNull();

      history = { state: 'filling', until: '2026-02-03' };
      await waitFor(() => expect(screen.getByTestId('conn-history-c-new').textContent).toContain('back to 3 Feb 2026'));
      history = { state: 'done', until: null };
      await waitFor(() => expect(screen.getByTestId('conn-history-c-new').textContent).toBe('All older receipts are in'));
      expect(screen.getByTestId('conn-range-c-new').textContent).toMatch(/Nothing fetched yet/);
    }, 15_000);

    it('one that stopped says what follows, beside the sign-in the connection asks for', async () => {
      await seedConnection('c-stopped', { lastSyncAt: new Date().toISOString() });
      renderAppAsUser('/connections', { api: { ...catalogue, 'GET /connectors/sessions': () => [bindingWith('c-stopped', { state: 'waiting', until: '2026-08-02' }, 'needs_reauth')] } });

      await waitFor(() => expect(screen.getByTestId('conn-history-c-stopped').textContent).toBe('Older receipts from before 2 Aug 2026 follow on the next sync'), { timeout: 5000 });
      expect(screen.getByTestId('conn-state-c-stopped').textContent).toContain('Reconnect needed');
    }, 15_000);
  });

  it('#730: older history that waits says so under the card, and the person can spend the next sync on it — or take that back', async () => {
    // the party ended the session after the last sync: the card asks for the sign-in, the older history waits
    await seedConnection('c-waits', { state: 'needs_reauth', bundle: undefined, lastSyncAt: new Date().toISOString(), backfill: { until: '2026-03-10', misses: 2 } });
    const backfill = async () => {
      const db = await userDb();
      const row = await db.connectorConns.get('c-waits');
      db.close();
      return row?.backfill;
    };
    renderAppAsUser('/connections', { api: catalogue });
    const line = await screen.findByTestId('conn-older-c-waits', {}, { timeout: 5000 });
    expect(line.textContent).toContain('Older history before 10 Mar 2026 waits');

    fireEvent.click(screen.getByTestId('conn-older-next-c-waits'));
    await waitFor(async () => expect(await backfill()).toEqual({ until: '2026-03-10', misses: 2, first: true }));
    await waitFor(() => expect(screen.getByTestId('conn-older-c-waits').textContent).toContain('The next sync fetches the older history before 10 Mar 2026'));

    fireEvent.click(screen.getByTestId('conn-older-next-c-waits'));
    await waitFor(async () => expect(await backfill()).toEqual({ until: '2026-03-10', misses: 2 }));
  }, 15_000);

  it('#842: a choice for the older history that the device cannot keep says so under the card, and the line shows what is stored', async () => {
    await seedConnection('c-waits', { state: 'needs_reauth', bundle: undefined, lastSyncAt: new Date().toISOString(), backfill: { until: '2026-03-10', misses: 2 } });
    renderAppAsUser('/connections', { api: catalogue });
    await screen.findByTestId('conn-older-c-waits', {}, { timeout: 5000 });
    const { DexieBackend } = await import('@/db/backend');
    const full = vi.spyOn(DexieBackend.prototype, 'connectorConnPut').mockRejectedValueOnce(new DOMException('the device is full', 'QuotaExceededError'));
    fireEvent.click(screen.getByTestId('conn-older-next-c-waits'));
    expect((await screen.findByTestId('conn-older-failed-c-waits')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(screen.getByTestId('conn-older-c-waits').textContent).toContain('Older history before 10 Mar 2026 waits');
    full.mockRestore();
    fireEvent.click(screen.getByTestId('conn-older-next-c-waits'));
    await waitFor(() => expect(screen.getByTestId('conn-older-c-waits').textContent).toContain('The next sync fetches the older history'));
    expect(screen.queryByTestId('conn-older-failed-c-waits')).toBeNull();
  }, 15_000);

  it('a connection whose session died reads "reconnect"; removing it signs the party out and takes its receipts off every payment, feed and all (#648)', async () => {
    await seedConnection('c-dead', { state: 'needs_reauth', bundle: undefined });
    const feed = await seedReceipts('c-dead');
    {
      const { Repo } = await import('@/db/repo');
      const { DexieBackend } = await import('@/db/backend');
      const { HlcClock } = await import('@/sync/hlc');
      const seed = await userDb();
      const repo = new Repo(new DexieBackend(seed), new HlcClock('t'), { trackOutbox: false });
      await repo.upsert('receiptLink', 's-user', receiptLinkId('s-user', 'rcp2:mock:c-dead:1'), { receiptId: 'rcp2:mock:c-dead:1', feedSpaceId: feed, txId: 'tx-1', auto: 0 });
      seed.close();
    }
    let loggedOut = false;
    let named: unknown;
    const erased: string[] = [];
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...granting(feed),
        [`DELETE /connectors/${PROVIDER}/sessions/ses_1`]: (body) => {
          loggedOut = true;
          named = (body as { connectionId?: string }).connectionId;
          return { loggedOut: true };
        },
        [`DELETE /me/feeds/${feed}`]: () => {
          erased.push(feed);
          return {};
        },
      },
    });
    await screen.findByTestId('screen-connections');
    expect((await screen.findByTestId('conn-state-c-dead')).textContent).toMatch(/Reconnect needed/);
    expect(await screen.findByTestId('conn-signin-c-dead', {}, { timeout: 5000 })).toBeTruthy();

    fireEvent.click(screen.getByTestId('conn-manage-c-dead'));
    fireEvent.click(await screen.findByTestId('conn-remove'));
    fireEvent.click(await screen.findByTestId('conn-remove-delete'));
    await screen.findByTestId('conn-remove-body');
    fireEvent.click(screen.getByTestId('conn-remove-confirm'));
    await waitFor(() => expect(screen.queryByTestId('conn-card-c-dead')).toBeNull());
    expect(loggedOut).toBe(true);
    // #238: a sign-in that ended left no binding on the relay; the connection id is what finds its accounts there
    expect(named).toBe('c-dead');
    const db = await userDb();
    await waitFor(async () => {
      expect(await db.connectorConns.toArray()).toHaveLength(0);
      expect((await db.storeConns.toArray()).every((c) => c.deleted === 1)).toBe(true);
      expect((await db.storeConnLinks.toArray()).every((l) => l.deleted === 1)).toBe(true);
      expect((await db.receipts.toArray()).map((r) => r.deleted)).toEqual([1, 1]);
      expect((await db.receiptLinks.toArray()).map((l) => l.deleted)).toEqual([1]);
    });
    await waitFor(() => expect(erased).toEqual([feed]));
    db.close();
  }, 20_000);

  it('removing a connection made on another device tells the relay through its binding, so no session lingers (user 2026-10-09)', async () => {
    // the synced rows alone: no device row, no bundle — the way a second device sees a connection
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { storeFeedId } = await import('@/domain/feedIds');
    const { USER_TEST_SUB } = await import('@/test/harness');
    const seed = await userDb();
    const repo = new Repo(new DexieBackend(seed), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), 'c-elsewhere', { store: PROVIDER, displayName: 'Mock elders', connectedAt: '2026-09-01', status: 'ok' });
    await repo.upsert('storeConnLink', 's-user', storeConnLinkId('s-user', 'c-elsewhere'), { instanceId: 'c-elsewhere', store: PROVIDER, displayName: 'Mock elders' });
    seed.close();

    let ended = 0;
    let sent: unknown;
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        'GET /connectors/sessions': () => [
          { sessionId: 'ses_other', provider: PROVIDER, connectionId: 'c-elsewhere', state: 'active', createdAt: '2026-09-01T00:00:00Z', lastSeenAt: '2026-09-01T00:00:00Z', scheduled: false },
        ],
        [`DELETE /connectors/${PROVIDER}/sessions/ses_other`]: (body) => {
          ended += 1;
          sent = body;
          return { loggedOut: false };
        },
      },
    });
    await screen.findByTestId('screen-connections');
    expect((await screen.findByTestId('conn-state-c-elsewhere')).textContent).toMatch(/another device/i);

    fireEvent.click(screen.getByTestId('conn-manage-c-elsewhere'));
    fireEvent.click(await screen.findByTestId('conn-remove'));
    fireEvent.click(await screen.findByTestId('conn-remove-delete'));
    await screen.findByTestId('conn-remove-body');
    fireEvent.click(screen.getByTestId('conn-remove-confirm'));
    await waitFor(() => expect(screen.queryByTestId('conn-card-c-elsewhere')).toBeNull());
    await waitFor(() => expect(ended).toBe(1));
    // no bundle: that custody is not this device's to hand over
    expect(sent).toEqual({ connectionId: 'c-elsewhere' });
    const db = await userDb();
    await waitFor(async () => {
      expect((await db.storeConns.toArray()).every((c) => c.deleted === 1)).toBe(true);
    });
    db.close();
  }, 20_000);

  it('connects a bank on All accounts: listed under Bank connections, the sync counts its rows, the fetched account offers the attach step (M4, #527)', async () => {
    const bank = manifestOf({
      id: 'mock-bank-simple',
      name: 'Mock Bank',
      kind: 'bank',
      logoRef: 'mock-bank',
      notesKey: 'connect.mock_bank.notes',
      resources: [
        { id: 'accounts', returns: 'account', typicalDurationSeconds: 5, maxRecordsPerFetch: 50 },
        { id: 'transactions', returns: 'transaction', typicalDurationSeconds: 5, maxRecordsPerFetch: 500, notesKey: 'fetch.asn.notes.whole_export' },
      ],
    });
    // the connection id is the app's own, minted at sign-in: the relay's answers name it
    let connectionId = '';
    const feedAccountOp = () => ({
      opId: 'srv-acct-mock',
      spaceId: 'feed-mock',
      entity: 'account',
      entityId: 'acct-mock-1',
      fields: { name: 'Betaalrekening', type: 'checking', source: 'connector', provider: 'mock-bank-simple', connectionId, currency: 'EUR', balanceCents: 12_345, iban: 'NL00MOCK0000000001', lastSyncedAt: new Date().toISOString() },
      hlc: '000000100-0000-server',
    });
    renderAppAsUser('/accounts', {
      api: {
        'GET /connectors/providers': () => catalogueOf(bank, manifestOf()),
        ...feeds,
        // the relay's ingest wrote the bank's feed: the next pull lists it and hands its account over
        'GET /me/spaces': () => ['s-user', 'feed-mock'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-mock' }],
        // the account lands with the first sync after the sign-in (the boot pull found the feed empty)
        'GET /sync/feed-mock/pull': (_body, url) =>
          connectionId && Number(url.searchParams.get('since') ?? 0) < 2 ? { ops: [feedAccountOp()], latestSeq: 2 } : { ops: [], latestSeq: connectionId ? 2 : 1 },
        'GET /connectors/accounts': () => (connectionId ? [{ connectionId, provider: 'mock-bank-simple', feedSpaceId: 'feed-mock', accountId: 'acct-mock-1' }] : []),
        'POST /connectors/mock-bank-simple/login': (body) => {
          connectionId = (body as { connectionId: string }).connectionId;
          return { sessionId: 'ses_b', state: 'active', bundle: 'sb_v1.bank', notes: [] };
        },
        'POST /connectors/mock-bank-simple/sync': () => ({ sessionId: 'ses_b', state: 'active', ingested: { ...NO_INGEST, records: 6, accounts: 1, transactions: 5 } }),
      },
    });
    await screen.findByTestId('screen-accounts');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    const picker = await screen.findByTestId('bank-picker', {}, { timeout: 5000 });
    expect(picker.querySelector('[data-testid="conn-party-mock-store-simple"]')).toBeNull();
    fireEvent.click(await screen.findByTestId('bank-picker-munni', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('conn-party-mock-bank-simple'));
    expect((await screen.findByTestId('connect-resource-note-transactions')).textContent).toContain('one file');
    fireEvent.change(screen.getByTestId('connect-field-username'), { target: { value: 'me' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    fireEvent.click(await screen.findByTestId('conn-name-save', {}, { timeout: 5000 }));

    const list = await screen.findByTestId('conn-list-bank', {}, { timeout: 5000 });
    const card = list.querySelector('[data-testid^="conn-card-"]')!;
    const id = card.getAttribute('data-testid')!.slice('conn-card-'.length);
    await screen.findByTestId('conn-account-acct-mock-1', {}, { timeout: 5000 });
    expect(screen.queryByTestId('conn-account-usedin-acct-mock-1')).toBeNull();
    // no storeConnLink for a bank: its accounts attach one by one
    const db = await userDb();
    expect((await db.storeConnLinks.toArray()).filter((l) => l.deleted === 0)).toHaveLength(0);
    expect((await db.storeConns.toArray()).find((c) => c.deleted === 0)?.kind).toBe('bank');
    db.close();

    // both reads wait for the result: the connect's first sync left the same words on the row, and Sync now passes "fetching"
    fireEvent.click(await screen.findByTestId(`conn-sync-${id}`));
    await waitFor(
      () => {
        const result = screen.getByTestId(`conn-result-${id}`).textContent;
        expect(result).toContain('5 new transactions');
        expect(result).toContain('1 account updated');
      },
      { timeout: 5000 },
    );

    fireEvent.click(screen.getByTestId('conn-attach-acct-mock-1'));
    await screen.findByTestId('screen-space-accounts', {}, { timeout: 5000 });
    expect((await screen.findByTestId('space-attach-focus', {}, { timeout: 5000 })).textContent).toContain('Betaalrekening');
  }, 25_000);

  it('#491/#528: a bank connection whose consent the relay no longer keeps reads "reconnect" on its card, and Reconnect signs in again as that same connection', async () => {
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { storeFeedId } = await import('@/domain/feedIds');
    const { USER_TEST_SUB } = await import('@/test/harness');
    const db = await userDb();
    const backend = new DexieBackend(db);
    const repo = new Repo(backend, new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), 'c-eb', { store: 'enablebanking', kind: 'bank', displayName: 'PayPal Okkes', connectedAt: '2026-07-01', status: 'ok' });
    // this device last saw it active: the consent ended at the party, which only the relay hears
    await backend.connectorConnPut({ id: 'c-eb', provider: 'enablebanking', sessionId: 'ses-old', state: 'active', refreshedAt: '2026-07-01T00:00:00Z', lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    db.close();
    const eb = manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank', secretCustody: 'server', unattendedFetch: true });
    let request: { connectionId?: string } = {};
    renderAppAsUser('/accounts', {
      api: {
        'GET /connectors/providers': () => catalogueOf(eb),
        'GET /connectors/sessions': () => [],
        'POST /connectors/enablebanking/login': (body) => {
          request = body as typeof request;
          return { sessionId: 'ses-new', state: 'active', bundle: 'sb_v1.eb', notes: [] };
        },
        'POST /connectors/enablebanking/sync': () => ({ sessionId: 'ses-new', state: 'active', ingested: NO_INGEST }),
      },
    });
    await waitFor(() => expect(screen.getByTestId('conn-state-c-eb').textContent).toMatch(/[Rr]econnect/), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('conn-signin-c-eb'));
    fireEvent.change(await screen.findByTestId('connect-field-username', {}, { timeout: 5000 }), { target: { value: 'me' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await waitFor(() => expect(request.connectionId).toBe('c-eb'), { timeout: 5000 });
    expect(screen.queryByTestId('conn-name-input')).toBeNull();
  }, 20_000);

  it('a bank its aggregator fetches has no Sync now: the card says when munni last fetched it and that it does so every night, on any device', async () => {
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { storeFeedId } = await import('@/domain/feedIds');
    const db = await userDb();
    const backend = new DexieBackend(db);
    const repo = new Repo(backend, new HlcClock('t'), { trackOutbox: false });
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    for (const id of ['c-here', 'c-there', 'c-new']) {
      await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), id, { store: 'enablebanking', kind: 'bank', displayName: `Bank ${id}`, connectedAt: '2026-09-01', status: 'ok' });
    }
    // this device holds the first consent; the second was made on another device, so nothing here holds it
    await backend.connectorConnPut({ id: 'c-here', provider: 'enablebanking', bundle: 'sb_v1.eb', sessionId: 'ses-here', state: 'active', refreshedAt: '2026-09-01T00:00:00Z', lastSyncAt: ago(5) });
    await repo.upsert('account', 's-user', 'acc-there', { name: 'Betaalrekening', type: 'checking', source: 'connector', provider: 'enablebanking', connectionId: 'c-there', currency: 'EUR', balanceCents: 0, lastSyncedAt: ago(3) });
    db.close();
    const eb = manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank', secretCustody: 'server', unattendedFetch: true });
    const binding = (connectionId: string, lastScheduledSyncAt: string | null) => ({
      sessionId: `ses-${connectionId}`,
      provider: 'enablebanking',
      connectionId,
      state: 'active',
      createdAt: '2026-09-01T00:00:00Z',
      lastSeenAt: '2026-09-01T00:00:00Z',
      scheduled: true,
      lastScheduledSyncAt,
      lastScheduleError: null,
    });
    renderAppAsUser('/accounts', {
      api: {
        'GET /connectors/providers': () => catalogueOf(eb),
        'GET /connectors/sessions': () => [binding('c-here', ago(2)), binding('c-there', null), binding('c-new', null)],
        'POST /connectors/enablebanking/sync': () => envelope(409, 'fetched_by_server'),
      },
    });
    const nightly = 'fetched automatically every night';
    await waitFor(() => expect(screen.getByTestId('conn-state-c-here').textContent).toBe(`Last fetched 2 hours ago · ${nightly}`), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('conn-state-c-there').textContent).toBe(`Last fetched 3 hours ago · ${nightly}`));
    expect(screen.getByTestId('conn-state-c-new').textContent).toBe(`Not fetched yet · ${nightly}`);
    for (const id of ['c-here', 'c-there', 'c-new']) {
      expect(screen.queryByTestId(`conn-sync-${id}`)).toBeNull();
      expect(screen.queryByTestId(`conn-signin-${id}`)).toBeNull();
    }
  }, 15_000);

  it('#527: Connected services holds the shops and registries — a bank connection is managed on All accounts', async () => {
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { storeFeedId } = await import('@/domain/feedIds');
    const { USER_TEST_SUB } = await import('@/test/harness');
    await seedConnection('c-shop');
    const db = await userDb();
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), 'c-bank', { store: 'enablebanking', kind: 'bank', displayName: 'ING main', connectedAt: '2026-09-01', status: 'ok' });
    db.close();
    renderAppAsUser('/connections', { api: { ...catalogue } });
    await screen.findByTestId('conn-card-c-shop', {}, { timeout: 5000 });
    expect(screen.getByTestId('screen-connections').textContent).toContain('Connected services');
    expect(screen.queryByTestId('conn-card-c-bank')).toBeNull();
    expect(screen.queryByTestId('conn-list-bank')).toBeNull();
  }, 15_000);

  it('#524: a bank card lists the accounts its own connection fetches — never every account of the same party', async () => {
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { storeFeedId } = await import('@/domain/feedIds');
    const { USER_TEST_SUB } = await import('@/test/harness');
    const db = await userDb();
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    const feed = storeFeedId(USER_TEST_SUB);
    for (const [id, name] of [['c-paypal', 'PayPal Okkes'], ['c-ing', 'ING main']]) {
      await repo.upsert('storeConn', feed, id, { store: 'enablebanking', kind: 'bank', displayName: name, connectedAt: '2026-09-01', status: 'ok' });
    }
    const account = (id: string, name: string, extra: Record<string, unknown>) =>
      repo.upsert('account', 's-user', id, { name, type: 'checking', source: 'connector', provider: 'enablebanking', currency: 'EUR', balanceCents: 0, lastSyncedAt: new Date().toISOString(), ...extra });
    await account('acc-paypal', 'Okkes Doker', { connectionId: 'c-paypal' });
    await account('acc-ing', 'Hr O Döker', { connectionId: 'c-paypal', iban: 'NL20INGB0001234567' });   // the row's stamp names whoever fetched it last
    await account('acc-asn', 'O. Doker CJ E. Voorbeeld', { connectionId: 'c-partner', iban: 'NL51ASNB8812345678' });   // a co-owner's connection fetched it last
    await repo.upsert('transaction', 's-user', 'tx-paypal', { accountId: 'acc-paypal', date: '2026-10-01', amountCents: -500, currency: 'EUR', merchant: 'Shop' });
    await repo.upsert('transaction', 's-user', 'tx-ing', { accountId: 'acc-ing', date: '2024-10-13', amountCents: -500, currency: 'EUR', merchant: 'Shop' });
    db.close();
    renderAppAsUser('/accounts', {
      api: {
        'GET /connectors/providers': () => catalogueOf(manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank' })),
        'GET /me/feeds': () => [{ feedSpaceId: 's-user' }],
        'GET /connectors/accounts': () => [
          { connectionId: 'c-paypal', provider: 'enablebanking', feedSpaceId: 's-user', accountId: 'acc-paypal' },
          { connectionId: 'c-ing', provider: 'enablebanking', feedSpaceId: 's-user', accountId: 'acc-ing' },
          { connectionId: 'c-ing', provider: 'enablebanking', feedSpaceId: 's-user', accountId: 'acc-asn' },
        ],
      },
    });
    await waitFor(
      () => {
        const paypal = screen.getByTestId('conn-accounts-c-paypal');
        expect(paypal.querySelector('[data-testid="conn-account-acc-paypal"]')).toBeTruthy();
        expect(paypal.querySelector('[data-testid="conn-account-acc-ing"]')).toBeNull();
        expect(paypal.querySelector('[data-testid="conn-account-acc-asn"]')).toBeNull();
        const ing = screen.getByTestId('conn-accounts-c-ing');
        expect(ing.querySelector('[data-testid="conn-account-acc-ing"]')).toBeTruthy();
        expect(ing.querySelector('[data-testid="conn-account-acc-asn"]')).toBeTruthy();
      },
      { timeout: 5000 },
    );
    // the range is read from the fetched rows, which can land after the accounts are listed
    await waitFor(() => expect(screen.getByTestId('conn-range-c-ing').textContent).toContain('2024'));
    expect(screen.getByTestId('conn-range-c-paypal').textContent).not.toContain('2024');
    // the co-owned account another person's connection fetched last is still the viewer's own connection's: never "not fetched any more"
    expect(screen.queryByTestId('conn-uncovered-acc-asn')).toBeNull();
  }, 15_000);

  it('a party that only talks to a browser on the person’s own computer asks which agent holds the sign-in (M5)', async () => {
    const persistent = manifestOf({
      id: 'mock-store-persistent',
      name: 'Mock Store (own machine)',
      agent: { required: true, class: 'byo', desktopBrowser: true },
      secretCustody: 'agent',
      auth: { ...manifestOf().auth, flow: 'device_persistent', steps: [] },
    });
    let preferred: string | undefined;
    renderAppAsUser('/connections', {
      api: {
        'GET /connectors/providers': () => catalogueOf(persistent),
        ...feeds,
        'POST /connectors/mock-store-persistent/sync': () => ({ sessionId: 'ses_p', state: 'active', ingested: NO_INGEST }),
        'GET /connectors/agents': () => ({
          agents: [
            { id: 'agt_off', name: 'the old desktop', class: 'byo', revoked: false, online: false, stale: false, profiles: [] },
            { id: 'agt_on', name: 'the kitchen laptop', class: 'byo', revoked: false, online: true, stale: false, profiles: [] },
          ],
        }),
        'POST /connectors/mock-store-persistent/login': (body) => {
          preferred = (body as { preferAgent?: string }).preferAgent;
          return { sessionId: 'ses_p', state: 'active', bundle: 'sb_v1.pointer', notes: [] };
        },
      },
    });
    await screen.findByTestId('screen-connections');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    const party = await screen.findByTestId('conn-party-mock-store-persistent', {}, { timeout: 5000 });
    expect(screen.getByTestId('conn-party-mock-store-persistent-agent')).toBeTruthy();
    fireEvent.click(party);
    await screen.findByTestId('connect-agent-step', {}, { timeout: 5000 });
    await screen.findByTestId('connect-agent-agt_on');
    expect((screen.getByTestId('connect-agent-agt_off') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('connect-field-username')).toBeNull();
    fireEvent.click(screen.getByTestId('connect-next'));
    await screen.findByTestId('conn-name-input', {}, { timeout: 5000 });
    expect(preferred).toBe('agt_on');
  }, 20_000);

  it('the relay’s own word wins on the card: a connection it syncs by itself reads so, a question it left is asked', async () => {
    await seedConnection('c-agent', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        'GET /connectors/sessions': () => [
          {
            sessionId: 'ses_1',
            provider: PROVIDER,
            connectionId: 'c-agent',
            state: 'active',
            createdAt: '2026-09-01T00:00:00Z',
            lastSeenAt: '2026-09-30T06:00:00Z',
            scheduled: true,
            lastScheduledSyncAt: new Date(Date.now() - 3_600_000).toISOString(),
            lastScheduleError: null,
          },
        ],
      },
    });
    await screen.findByTestId('screen-connections');
    await waitFor(() => expect(screen.getByTestId('conn-state-c-agent').textContent).toMatch(/Syncs by itself/), { timeout: 5000 });
  }, 15_000);

  it('connects an open-banking party: the bank searched from the party’s list, the return address answered by the app, the consent page opened in this tab (§15)', async () => {
    const origin = window.location.origin;
    const aggregator = manifestOf({
      id: 'gocardless',
      name: 'GoCardless',
      kind: 'bank',
      secretCustody: 'server',
      logoRef: 'gocardless',
      notesKey: 'connect.gocardless.notes',
      auth: {
        flow: 'oauth_redirect',
        config: [{ key: 'return_url', type: 'text', secret: false, required: true, labelKey: 'connect.config.return_url' }],
        steps: [
          {
            id: 'bank',
            labelKey: 'connect.open_banking.step.bank',
            fields: [
              { key: 'country', type: 'select', secret: false, required: true, labelKey: 'connect.field.country', options: ['NL', 'DE'] },
              { key: 'institution', type: 'lookup', secret: false, required: true, labelKey: 'connect.field.institution' },
            ],
          },
        ],
        challenges: ['redirect'],
        session: { ttlSeconds: 7_776_000, refreshable: true, rotatesOnUse: false },
        reauth: { cheap: false, triggerCodes: ['consent_expired'] },
      },
      resources: [
        { id: 'accounts', returns: 'account', typicalDurationSeconds: 5, maxRecordsPerFetch: 50 },
        { id: 'transactions', returns: 'transaction', typicalDurationSeconds: 5, maxRecordsPerFetch: 500 },
      ],
    });
    const opened: string[] = [];
    (globalThis as { Capacitor?: unknown }).Capacitor = {
      Plugins: {
        Browser: {
          open: async ({ url }: { url: string }) => {
            opened.push(url);
          },
        },
      },
    };
    const lookups: string[] = [];
    renderAppAsUser('/accounts', {
      api: {
        'GET /connectors/providers': () => catalogueOf(aggregator),
        ...feeds,
        'GET /connectors/gocardless/options/institution': (_body, url) => {
          lookups.push(url.search);
          const q = (url.searchParams.get('q') ?? '').toLowerCase();
          const all = [
            { value: 'ING_NL', label: 'ING', hasLogo: true },
            { value: 'ASN_NL', label: 'ASN Bank', hasLogo: false },
          ];
          return { options: all.filter((option) => option.label.toLowerCase().includes(q)) };
        },
        'POST /connectors/gocardless/login': (body) => {
          const request = body as { config: Record<string, string>; inputs: Record<string, string> };
          expect(request.inputs).toEqual({ country: 'NL', institution: 'ING_NL' });
          expect(request.config).toEqual({ return_url: `${origin}/gc-callback` });
          return json(
            {
              sessionId: 'ses_gc',
              state: 'awaiting_input',
              challenge: {
                id: 'ch_gc',
                type: 'redirect',
                answerKind: 'text',
                url: 'https://bank.example/consent/1',
                returnPattern: `${origin}/gc-callback*`,
                code: 'REF-1',
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
              },
              notes: [],
            },
            202,
          );
        },
      },
    });
    try {
      await screen.findByTestId('screen-accounts');
      fireEvent.click(await screen.findByTestId('conn-add-open'));
      const openBanking = await screen.findByTestId('bank-picker-open-banking', {}, { timeout: 5000 });
      expect(openBanking.textContent).toContain('180 days');
      fireEvent.click(await screen.findByTestId('conn-party-gocardless', {}, { timeout: 5000 }));
      await screen.findByTestId('connect-field-country');
      expect(screen.queryByTestId('connect-field-return_url')).toBeNull();
      fireEvent.change(screen.getByTestId('connect-field-country'), { target: { value: 'NL' } });
      fireEvent.change(screen.getByTestId('connect-field-institution'), { target: { value: 'in' } });
      const option = await screen.findByTestId('connect-lookup-institution-ING_NL', {}, { timeout: 5000 });
      // the list owns its touches and the field is no <label>: Safari re-dispatched a row tap to the picked button, unpicking it
      expect(screen.getByTestId('connect-lookup-institution-options').hasAttribute('data-sheet-no-drag')).toBe(true);
      expect(screen.getByTestId('connect-fieldset-institution').tagName).toBe('DIV');
      expect(screen.getByTestId('connect-fieldset-country').tagName).toBe('LABEL');
      fireEvent.click(option);
      expect(lookups.at(-1)).toContain('country=NL');
      expect(lookups.at(-1)).toContain('q=in');
      expect((await screen.findByTestId('connect-lookup-institution-picked')).textContent).toContain('ING');
      fireEvent.click(screen.getByTestId('connect-next'));

      await screen.findByTestId('connect-redirect-own-note', {}, { timeout: 5000 });
      expect(screen.queryByTestId('connect-redirect-paste')).toBeNull();
      const pending = JSON.parse(localStorage.getItem('munni_connector_return') ?? '{}') as Record<string, unknown>;
      expect(pending).toMatchObject({ provider: 'gocardless', sessionId: 'ses_gc', challengeId: 'ch_gc', code: 'REF-1', reconnect: false });
      expect(typeof pending.connectionId).toBe('string');
      // the question shows a moment before the sheet stops being busy: a tap before that reaches a disabled button
      await waitFor(() => expect((screen.getByTestId('connect-redirect-open') as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByTestId('connect-redirect-open'));
      await waitFor(() => expect(opened).toEqual(['https://bank.example/consent/1']));
    } finally {
      delete (globalThis as { Capacitor?: unknown }).Capacitor;
    }
  }, 20_000);
});

describe('Bank connections: several per account, one primary', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });

  const aggregator = manifestOf({
    id: 'gocardless',
    name: 'GoCardless',
    kind: 'bank',
    secretCustody: 'server',
    auth: {
      flow: 'oauth_redirect',
      config: [{ key: 'return_url', type: 'text', secret: false, required: true, labelKey: 'connect.config.return_url' }],
      steps: [
        {
          id: 'bank',
          labelKey: 'connect.open_banking.step.bank',
          fields: [
            { key: 'country', type: 'select', secret: false, required: true, labelKey: 'connect.field.country', options: ['NL'] },
            { key: 'institution', type: 'lookup', secret: false, required: true, labelKey: 'connect.field.institution' },
          ],
        },
      ],
      challenges: ['redirect'],
      session: { ttlSeconds: 7_776_000, refreshable: true, rotatesOnUse: false },
      reauth: { cheap: false, triggerCodes: ['consent_expired'] },
    },
  });

  /** the person already reaches ING through one GoCardless connection */
  async function seedIngConnection() {
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { storeFeedId } = await import('@/domain/feedIds');
    const db = await userDb();
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), 'c-gc', { store: 'gocardless', kind: 'bank', displayName: 'ING household', connectedAt: '2026-09-01', status: 'ok' });
    await repo.upsert('account', 's-user', 'acc-ing', {
      name: 'Betaal',
      type: 'checking',
      source: 'connector',
      provider: 'gocardless',
      connectionId: 'c-gc',
      bankId: 'ING_NL',
      currency: 'EUR',
      balanceCents: 0,
      iban: 'NL00TEST0123456789',
    });
    db.close();
  }

  function consentApi(logins: { connectionId: string }[]) {
    return {
      'GET /connectors/providers': () => catalogueOf(aggregator),
      'GET /me/feeds': () => [{ feedSpaceId: 's-user' }],
      'GET /connectors/gocardless/options/institution': () => ({
        options: [
          { value: 'ING_NL', label: 'ING', hasLogo: false },
          { value: 'ASN_NL', label: 'ASN Bank', hasLogo: false },
        ],
      }),
      'POST /connectors/gocardless/login': (body: unknown) => {
        logins.push(body as { connectionId: string });
        return json({ sessionId: `ses_${logins.length}`, state: 'running', notes: [] }, 202);
      },
    };
  }

  async function pickBank(value: string) {
    await screen.findByTestId('screen-accounts');
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId('conn-party-gocardless', {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('connect-field-country'), { target: { value: 'NL' } });
    fireEvent.click(await screen.findByTestId(`connect-lookup-institution-${value}`, {}, { timeout: 5000 }));
    await screen.findByTestId('connect-lookup-institution-picked');
    fireEvent.click(screen.getByTestId('connect-next'));
  }

  it('a bank card says which accounts it fetches as primary and which it only stands by for', async () => {
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { storeFeedId } = await import('@/domain/feedIds');
    const db = await userDb();
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    for (const [id, store, name] of [['c-eb', 'enablebanking', 'ING via Enable Banking'], ['c-gc', 'gocardless', 'ING via GoCardless']]) {
      await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), id, { store, kind: 'bank', displayName: name, connectedAt: '2026-09-01', status: 'ok' });
    }
    await repo.upsert('account', 's-user', 'acc-joint', {
      name: 'Joint',
      type: 'checking',
      source: 'connector',
      provider: 'enablebanking',
      connectionId: 'c-eb',
      currency: 'EUR',
      balanceCents: 0,
      lastSyncedAt: new Date().toISOString(),
      sources: [
        { id: 'src-eb', kind: 'aggregator', provider: 'enablebanking', connectionId: 'c-eb', role: 'primary' },
        { id: 'src-gc', kind: 'aggregator', provider: 'gocardless', connectionId: 'c-gc', role: 'standby' },
      ],
    });
    db.close();
    renderAppAsUser('/accounts', {
      api: {
        'GET /connectors/providers': () =>
          catalogueOf(manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank' }), manifestOf({ id: 'gocardless', name: 'GoCardless', kind: 'bank' })),
        'GET /me/feeds': () => [{ feedSpaceId: 's-user' }],
        'GET /connectors/accounts': () => [
          { connectionId: 'c-eb', provider: 'enablebanking', feedSpaceId: 's-user', accountId: 'acc-joint' },
          { connectionId: 'c-gc', provider: 'gocardless', feedSpaceId: 's-user', accountId: 'acc-joint' },
        ],
      },
    });
    expect((await screen.findByTestId('conn-role-c-eb-acc-joint', {}, { timeout: 5000 })).textContent).toBe('Primary');
    expect((await screen.findByTestId('conn-role-c-gc-acc-joint')).textContent).toBe('Standby · ING via Enable Banking fetches it');
  }, 15_000);

  it('picking a bank a connection already reaches asks first, and renewing signs in again as that same connection', async () => {
    await seedIngConnection();
    const logins: { connectionId: string }[] = [];
    renderAppAsUser('/accounts', { api: consentApi(logins) });
    await pickBank('ING_NL');

    const same = await screen.findByTestId('connect-same', {}, { timeout: 5000 });
    expect(same.textContent).toContain('ING household');
    expect(logins).toEqual([]);
    fireEvent.click(screen.getByTestId('connect-same-renew-c-gc'));
    await waitFor(() => expect(logins.map((login) => login.connectionId)).toEqual(['c-gc']));
    // the sign-in runs as the connection it renews: it lands on that card, never as a new one to name
    await waitFor(() => expect(usePendingLogins.getState().logins['c-gc']?.reconnect).toBe(true));
  }, 20_000);

  it('a connection that only stands by is not synced when the app opens; one that leads an account is', async () => {
    const stale = { lastSyncAt: new Date(Date.now() - 13 * 60 * 60_000).toISOString() };
    // the waiting one is looked at first: by the time the leading one syncs, its turn has passed
    await seedConnection('c-a-wait', stale);
    await seedConnection('c-b-lead', stale);
    await seedRows(async (repo) => {
      await repo.upsert('account', 's-user', 'acc-both', {
        name: 'Joint',
        type: 'checking',
        source: 'connector',
        currency: 'EUR',
        balanceCents: 0,
        sources: [
          { id: 'src-lead', kind: 'munni_agent', provider: PROVIDER, connectionId: 'c-b-lead', role: 'primary' },
          { id: 'src-wait', kind: 'munni_agent', provider: PROVIDER, connectionId: 'c-a-wait', role: 'standby' },
        ],
      });
    });
    const synced: string[] = [];
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        [`POST /connectors/${PROVIDER}/sync`]: (body) => {
          synced.push((body as { connectionId: string }).connectionId);
          return { sessionId: 'ses_1', state: 'active', ingested: NO_INGEST };
        },
      },
    });
    await waitFor(() => expect(synced).toContain('c-b-lead'), { timeout: 5000 });
    expect(synced).not.toContain('c-a-wait');
  }, 20_000);

  it('older receipts that stopped coming go on when the app opens: nothing is pressed and nobody signs in again', async () => {
    await seedConnection('c-wait', {
      lastSyncAt: new Date(Date.now() - 13 * 60 * 60_000).toISOString(),
      lastError: { code: 'munni_unavailable', messageKey: 'connect.error.munni_unavailable', userAction: 'wait', at: new Date().toISOString() },
    });
    let history = { state: 'waiting', until: '2026-05-01' };
    const logins: unknown[] = [];
    const synced: { bundle?: string }[] = [];
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        'GET /connectors/sessions': () => [
          { sessionId: 'ses_w', provider: PROVIDER, connectionId: 'c-wait', state: 'active', createdAt: '2026-12-01T00:00:00Z', lastSeenAt: '2026-12-01T00:00:00Z', scheduled: false, history },
        ],
        [`POST /connectors/${PROVIDER}/login`]: (body) => {
          logins.push(body);
          return {};
        },
        [`POST /connectors/${PROVIDER}/sync`]: (body) => {
          synced.push(body as { bundle?: string });
          history = { state: 'filling', until: '2026-05-01' };
          return { sessionId: 'ses_w', state: 'active', ingested: NO_INGEST };
        },
      },
    });
    await waitFor(() => expect(synced).toHaveLength(1), { timeout: 5000 });
    expect(synced[0].bundle).toBeTruthy();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    // the trouble that was munni's is off the row once a sync went through
    await waitFor(async () => expect((await db.connectorConns.get('c-wait'))?.lastError).toBeUndefined());
    db.close();
    expect(logins).toEqual([]);
  }, 20_000);

  it('adding another login makes a new connection, and a bank no connection reaches is not asked about', async () => {
    await seedIngConnection();
    const logins: { connectionId: string }[] = [];
    renderAppAsUser('/accounts', { api: consentApi(logins) });
    await pickBank('ING_NL');
    fireEvent.click(await screen.findByTestId('connect-same-add', {}, { timeout: 5000 }));
    await waitFor(() => expect(logins).toHaveLength(1));
    expect(logins[0].connectionId).not.toBe('c-gc');

    cleanup();
    renderAppAsUser('/accounts', { api: consentApi(logins) });
    await pickBank('ASN_NL');
    await waitFor(() => expect(logins).toHaveLength(2));
    expect(screen.queryByTestId('connect-same')).toBeNull();
  }, 20_000);
});

/** the rows a test writes as they would have arrived: the user's own database, no outbox */
async function seedRows(write: (repo: import('@/db/repo').Repo, db: import('@/db/schema').MunniDB) => Promise<void>) {
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const db = await userDb();
  await write(new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false }), db);
  db.close();
}

const TWO_SPACES = [
  { id: 's-user', name: 'Personal' },
  { id: 's-two', name: 'Second', kind: 'shared' as const },
];
const ticked = (spaceId: string) => !!screen.getByTestId(`conn-space-${spaceId}`).querySelector('[data-mark="several"][data-tick="checked"]');

describe('Connections hub: which spaces read a connection’s receipts (#648)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });

  it('a space whose payments hold the connection’s receipts is asked about first, with how many; yes takes them off there and tells the server — a space without any is let go at once', async () => {
    await seedConnection('c-share', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    const feed = await seedReceipts('c-share');
    await seedRows(async (repo) => {
      await repo.upsert('storeConnLink', 's-two', storeConnLinkId('s-two', 'c-share'), { instanceId: 'c-share', store: PROVIDER, displayName: 'Mock thuis', feedSpaceId: feed });
      await repo.upsert('receiptLink', 's-user', receiptLinkId('s-user', `rcp2:mock:c-share:1`), { receiptId: 'rcp2:mock:c-share:1', feedSpaceId: feed, txId: 'tx-1', auto: 0 });
    });
    const unshared: string[] = [];
    const unshare = (spaceId: string) => () => {
      unshared.push(spaceId);
      return new Response(null, { status: 204 });
    };
    renderAppAsUser('/connections', {
      spaces: TWO_SPACES,
      api: {
        ...catalogue,
        ...feeds,
        'GET /me/spaces': () => ['s-user', 's-two', feed],
        [`DELETE /spaces/s-user/stores/${feed}`]: unshare('s-user'),
        [`DELETE /spaces/s-two/stores/${feed}`]: unshare('s-two'),
      },
    });
    fireEvent.click(await screen.findByTestId('conn-manage-c-share', {}, { timeout: 5000 }));
    await screen.findByTestId('conn-space-s-two', {}, { timeout: 5000 });
    await waitFor(() => expect(ticked('s-user') && ticked('s-two')).toBe(true));

    fireEvent.click(screen.getByTestId('conn-space-s-two'));
    await waitFor(() => expect(ticked('s-two')).toBe(false));
    expect(screen.queryByTestId('conn-manage-spaces-unshare-body')).toBeNull();
    expect(unshared).toEqual(['s-two']);

    fireEvent.click(screen.getByTestId('conn-space-s-user'));
    expect((await screen.findByTestId('conn-manage-spaces-unshare-body')).textContent).toBe('These receipts leave Personal. 1 transaction loses its receipt.');
    fireEvent.click(screen.getByTestId('conn-manage-spaces-unshare-cancel'));
    expect(ticked('s-user')).toBe(true);
    expect(unshared).toEqual(['s-two']);

    fireEvent.click(screen.getByTestId('conn-space-s-user'));
    await waitFor(() => expect(screen.getByTestId('conn-manage-spaces-unshare-body').textContent).toContain('Personal'));
    fireEvent.click(screen.getByTestId('conn-manage-spaces-unshare-confirm'));
    await waitFor(() => expect(ticked('s-user')).toBe(false));
    expect(unshared).toEqual(['s-two', 's-user']);
    const db = await userDb();
    await waitFor(async () => {
      expect((await db.storeConnLinks.toArray()).every((l) => l.deleted === 1)).toBe(true);
      expect((await db.receiptLinks.toArray()).map((l) => l.deleted)).toEqual([1]);
      // the receipts are the connection's still: only the spaces stopped reading them
      expect((await db.receipts.toArray()).map((r) => r.deleted)).toEqual([0, 0]);
    });
    db.close();
  }, 25_000);

  it('a share whose answer broke off says that it could not be confirmed, and the space stays unticked', async () => {
    await seedConnection('c-offline', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    const feed = receiptFeedId('c-offline', USER_TEST_SUB);
    renderAppAsUser('/connections', {
      spaces: TWO_SPACES,
      api: {
        ...catalogue,
        ...feeds,
        'GET /me/spaces': () => ['s-user', 's-two', feed],
        'POST /spaces/s-two/stores': () => envelope(500, 'server_error'),
      },
    });
    fireEvent.click(await screen.findByTestId('conn-manage-c-offline', {}, { timeout: 5000 }));
    await screen.findByTestId('conn-space-s-two', {}, { timeout: 5000 });
    expect(screen.queryByTestId('conn-manage-spaces-failed')).toBeNull();
    fireEvent.click(screen.getByTestId('conn-space-s-two'));
    expect((await screen.findByTestId('conn-manage-spaces-failed', {}, { timeout: 5000 })).textContent).toBe('Couldn\'t confirm the change. Check your connection and try again.');
    expect(ticked('s-two')).toBe(false);
    const db = await userDb();
    expect((await db.storeConnLinks.toArray()).filter((l) => l.deleted === 0).map((l) => l.spaceId)).toEqual(['s-user']);
    db.close();
  }, 20_000);

  it('removing a connection says how many transactions lose their receipt, and then takes the receipts, their files and the links to them along', async () => {
    await seedConnection('c-gone', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    const feed = await seedReceipts('c-gone');
    await seedRows(async (repo) => {
      await repo.upsert('receiptFile', feed, 'rfile-factuur-2', { ownerId: 'rcp2:mock:c-gone:2', dataUrl: 'data:application/pdf;base64,JVBERi0=' });
      await repo.upsert('receiptLink', 's-user', receiptLinkId('s-user', 'rcp2:mock:c-gone:1'), { receiptId: 'rcp2:mock:c-gone:1', feedSpaceId: feed, txId: 'tx-1', auto: 0 });
      await repo.upsert('receiptLink', 's-user', receiptLinkId('s-user', 'rcp2:mock:c-gone:2'), { receiptId: 'rcp2:mock:c-gone:2', feedSpaceId: feed, txId: 'tx-2', alsoTxIds: ['tx-3'], auto: 0 });
    });
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...granting(feed),
        [`DELETE /connectors/${PROVIDER}/sessions/ses_1`]: () => ({ loggedOut: true }),
        [`DELETE /me/feeds/${feed}`]: () => ({}),
      },
    });
    fireEvent.click(await screen.findByTestId('conn-manage-c-gone', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('conn-remove'));
    expect((await screen.findByTestId('conn-remove-keep')).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('conn-remove-delete'));
    const body = await screen.findByTestId('conn-remove-body');
    expect(body.textContent).toMatch(/also from the transactions they are on\. 3 transactions lose their receipt\.$/);
    fireEvent.click(screen.getByTestId('conn-remove-confirm'));
    await waitFor(() => expect(screen.queryByTestId('conn-card-c-gone')).toBeNull(), { timeout: 5000 });
    const db = await userDb();
    await waitFor(async () => {
      expect((await db.receipts.toArray()).map((r) => r.deleted)).toEqual([1, 1]);
      expect(await db.receiptFiles.get('rfile-factuur-2')).toMatchObject({ dataUrl: '', deleted: 1 });
      expect((await db.receiptLinks.toArray()).map((l) => l.deleted)).toEqual([1, 1]);
      expect((await db.storeConns.toArray()).every((c) => c.deleted === 1)).toBe(true);
    });
    db.close();
  }, 20_000);

  it('removing a connection keeps its receipts by default: imports stop, the receipts and their files stay readable, and the connection shows as ended', async () => {
    await seedConnection('c-kept', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    const feed = await seedReceipts('c-kept');
    await seedRows(async (repo) => {
      await repo.upsert('receiptFile', feed, 'rfile-factuur-2', { ownerId: 'rcp2:mock:c-kept:2', dataUrl: 'data:application/pdf;base64,JVBERi0=' });
      await repo.upsert('receiptLink', 's-user', receiptLinkId('s-user', 'rcp2:mock:c-kept:1'), { receiptId: 'rcp2:mock:c-kept:1', feedSpaceId: feed, txId: 'tx-1', auto: 0 });
    });
    renderAppAsUser('/connections', {
      api: { ...catalogue, ...granting(feed), [`DELETE /connectors/${PROVIDER}/sessions/ses_1`]: () => ({ loggedOut: true }) },
    });
    fireEvent.click(await screen.findByTestId('conn-manage-c-kept', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('conn-remove'));
    expect((await screen.findByTestId('conn-remove-body')).textContent).toBe('The party is signed out and nothing more is imported. Its receipts stay, also on the transactions they are on.');
    fireEvent.click(screen.getByTestId('conn-remove-confirm'));
    expect((await screen.findByTestId('conn-ended-c-kept', {}, { timeout: 5000 })).textContent).toContain('Disconnected');
    const db = await userDb();
    await waitFor(async () => expect((await db.storeConns.get('c-kept'))?.status).toBe('ended'));
    expect((await db.receipts.toArray()).map((r) => r.deleted)).toEqual([0, 0]);
    expect(await db.receiptFiles.get('rfile-factuur-2')).toMatchObject({ dataUrl: 'data:application/pdf;base64,JVBERi0=', deleted: 0 });
    expect((await db.receiptLinks.toArray()).map((l) => l.deleted)).toEqual([0]);
    expect(await db.connectorConns.get('c-kept')).toBeUndefined();
    db.close();
  }, 20_000);

  it('a connection ended on another device is not imported here: this device forgets its sign-in, and its receipts can still be deleted', async () => {
    await seedConnection('c-elsewhere');
    const feed = await seedReceipts('c-elsewhere');
    await seedRows(async (repo) => {
      const { USER_TEST_SUB } = await import('@/test/harness');
      const { storeFeedId } = await import('@/domain/feedIds');
      await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), 'c-elsewhere', { status: 'ended' });
    });
    const synced = vi.fn(() => ({ sessionId: 'ses_1', state: 'active', ingested: NO_INGEST }));
    renderAppAsUser('/connections', { api: { ...catalogue, ...granting(feed), [`POST /connectors/${PROVIDER}/sync`]: synced, [`DELETE /me/feeds/${feed}`]: () => ({}) } });
    await screen.findByTestId('conn-ended-c-elsewhere', {}, { timeout: 5000 });
    const db = await userDb();
    await waitFor(async () => expect(await db.connectorConns.get('c-elsewhere')).toBeUndefined());
    db.close();
    expect(synced).not.toHaveBeenCalled();
    expect(screen.queryByTestId('conn-card-c-elsewhere')).toBeNull();

    fireEvent.click(screen.getByTestId('conn-ended-delete-c-elsewhere'));
    fireEvent.click(await screen.findByTestId('conn-remove-confirm'));
    await waitFor(() => expect(screen.queryByTestId('conn-ended-c-elsewhere')).toBeNull(), { timeout: 5000 });
    const after = await userDb();
    await waitFor(async () => expect((await after.receipts.toArray()).map((r) => r.deleted)).toEqual([1, 1]));
    after.close();
  }, 20_000);

  it('signing in again on a disconnected shop takes up the same connection, so its kept receipts are met again rather than fetched twice', async () => {
    await seedConnection('c-back');
    const feed = await seedReceipts('c-back');
    await seedRows(async (repo) => {
      const { USER_TEST_SUB } = await import('@/test/harness');
      const { storeFeedId } = await import('@/domain/feedIds');
      await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), 'c-back', { status: 'ended' });
    });
    let request: { connectionId?: string } = {};
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        ...granting(feed),
        ...quietSync,
        [`POST /connectors/${PROVIDER}/login`]: (body) => {
          request = body as typeof request;
          return { sessionId: 'ses_back', state: 'active', bundle: 'sb_v1.back', providerAccount: { displayName: 'Tester', externalId: '777' }, custody: 'ephemeral', notes: [] };
        },
      },
    });
    fireEvent.click(await screen.findByTestId('conn-ended-reconnect-c-back', {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    await waitFor(() => expect(screen.queryByTestId('connect-form')).toBeNull(), { timeout: 5000 });
    expect(request).toMatchObject({ connectionId: 'c-back' });
    await screen.findByTestId('conn-card-c-back', {}, { timeout: 5000 });
    expect(screen.queryByTestId('conn-ended-c-back')).toBeNull();
    const db = await userDb();
    expect((await db.storeConns.get('c-back'))?.status).toBe('ok');
    expect((await db.receipts.toArray()).map((r) => r.deleted)).toEqual([0, 0]);
    db.close();
  }, 20_000);

  it('a connection whose receipts are on no transaction is removed without a count', async () => {
    await seedConnection('c-quiet', { lastSyncAt: new Date(Date.now() - 60_000).toISOString() });
    const feed = await seedReceipts('c-quiet');
    renderAppAsUser('/connections', { api: { ...catalogue, ...granting(feed) } });
    fireEvent.click(await screen.findByTestId('conn-manage-c-quiet', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('conn-remove'));
    fireEvent.click(await screen.findByTestId('conn-remove-delete'));
    expect((await screen.findByTestId('conn-remove-body')).textContent).toBe(
      'The party is signed out. Its receipts are deleted with this connection, also from the transactions they are on.',
    );
  }, 20_000);

  it('the connect flow’s space step stays open and says so when the server does not take the share', async () => {
    renderAppAsUser('/connections', {
      spaces: TWO_SPACES,
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        'POST /spaces/s-two/stores': () => envelope(503, 'unavailable'),
        [`POST /connectors/${PROVIDER}/login`]: () => ({ sessionId: 'ses_1', state: 'active', bundle: 'sb_v1.abc', providerAccount: { displayName: 'Tester', externalId: '779' }, custody: 'ephemeral', notes: [] }),
      },
    });
    fireEvent.click(await screen.findByTestId('conn-add-open'));
    fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
    fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('connect-next'));
    fireEvent.click(await screen.findByTestId('conn-name-save', {}, { timeout: 5000 }));

    await screen.findByTestId('conn-spaces-step', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('conn-space-s-two'));
    fireEvent.click(screen.getByTestId('conn-spaces-save'));
    expect((await screen.findByTestId('conn-spaces-failed', {}, { timeout: 5000 })).textContent).toBe('Couldn\'t confirm the change. Check your connection and try again.');
    expect(screen.getByTestId('conn-spaces-step')).toBeTruthy();
    const db = await userDb();
    expect((await db.storeConnLinks.toArray()).filter((l) => l.deleted === 0)).toHaveLength(0);
    db.close();
  }, 25_000);

  it('a failed share skipped past is not still reported on the next connection’s space step', async () => {
    let logins = 0;
    renderAppAsUser('/connections', {
      spaces: TWO_SPACES,
      api: {
        ...catalogue,
        ...feeds,
        ...quietSync,
        'POST /spaces/s-two/stores': () => envelope(503, 'unavailable'),
        [`POST /connectors/${PROVIDER}/login`]: () => {
          logins += 1;
          return { sessionId: `ses_${logins}`, state: 'active', bundle: `sb_v1.${logins}`, notes: [] };
        },
      },
    });
    // a closed sheet stays mounted under test: the naming step is known by the name it proposes
    const connect = async (proposed: string) => {
      fireEvent.click(await screen.findByTestId('conn-add-open'));
      fireEvent.click(await screen.findByTestId(`conn-party-${PROVIDER}`, {}, { timeout: 5000 }));
      fireEvent.change(await screen.findByTestId('connect-field-username'), { target: { value: 'a@b.nl' } });
      fireEvent.change(screen.getByTestId('connect-field-password'), { target: { value: 'pw' } });
      fireEvent.click(screen.getByTestId('connect-next'));
      await waitFor(() => expect((screen.getByTestId('conn-name-input') as HTMLInputElement).value).toBe(proposed), { timeout: 5000 });
      fireEvent.click(screen.getByTestId('conn-name-save'));
      await screen.findByTestId('conn-spaces-step', {}, { timeout: 5000 });
    };
    await connect('Mock Store');
    fireEvent.click(screen.getByTestId('conn-space-s-two'));
    fireEvent.click(screen.getByTestId('conn-spaces-save'));
    await screen.findByTestId('conn-spaces-failed', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('conn-spaces-skip'));
    await waitFor(() => expect(screen.queryByTestId('conn-spaces-step')).toBeNull());

    await connect('Mock Store 2');
    expect(screen.queryByTestId('conn-spaces-failed')).toBeNull();
  }, 30_000);
});

describe('The person’s own receipts (#648)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });

  it('their scans are shared with the spaces they tick, the way a connection is: the server first, then the space reads the scans', async () => {
    const { scansFeedId } = await import('@/domain/feedIds');
    const scans = scansFeedId(USER_TEST_SUB);
    const shared: unknown[] = [];
    renderAppAsUser('/connections/receipts', {
      spaces: TWO_SPACES,
      api: {
        ...catalogue,
        'GET /me/spaces': () => ['s-user', 's-two', scans],
        'POST /feeds': () => ({ feedSpaceId: scans, owned: true }),
        'POST /spaces/s-two/stores': (body) => {
          shared.push(body);
          return {};
        },
      },
    });
    const sharing = await screen.findByTestId('receipts-scans-sharing', {}, { timeout: 5000 });
    await waitFor(() => expect(sharing.querySelector('[data-testid="conn-space-s-two"]')).toBeTruthy());
    expect(ticked('s-two')).toBe(false);
    fireEvent.click(screen.getByTestId('conn-space-s-two'));
    await waitFor(() => expect(ticked('s-two')).toBe(true), { timeout: 5000 });
    expect(shared).toEqual([{ feedSpaceId: scans }]);
    const db = await userDb();
    expect((await db.storeConnLinks.toArray()).filter((l) => l.deleted === 0)).toMatchObject([{ spaceId: 's-two', instanceId: scans, store: 'photo', feedSpaceId: scans }]);
    db.close();
  }, 20_000);

  it('the photo setting shows what becomes of a photo after a reading, and the sheet changes it for this device', async () => {
    const api = await import('@/lib/api');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    try {
      renderAppAsUser('/connections/receipts', { api: { ...catalogue } });
      const row = await screen.findByTestId('receipts-cleanup-row', {}, { timeout: 5000 });
      expect(row.textContent).toContain('Keep the photo');
      fireEvent.click(row);
      await screen.findByTestId('receipts-cleanup-sheet');
      expect(screen.getByTestId('receipts-cleanup-off').getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(screen.getByTestId('receipts-cleanup-certain'));
      await waitFor(() => expect(screen.getByTestId('receipts-cleanup-row').textContent).toContain('Delete it when the reading adds up'));
      expect(localStorage.getItem(`munni_receipt_photo_cleanup:user:${USER_TEST_SUB}`)).toBe('certain');

      fireEvent.click(screen.getByTestId('receipts-cleanup-row'));
      fireEvent.click(await screen.findByTestId('receipts-cleanup-verified'));
      await waitFor(() => expect(screen.getByTestId('receipts-cleanup-row').textContent).toContain('Delete it once I use the reading'));
      expect(localStorage.getItem(`munni_receipt_photo_cleanup:user:${USER_TEST_SUB}`)).toBe('verified');
      fireEvent.click(screen.getByTestId('receipts-cleanup-row'));
      fireEvent.click(await screen.findByTestId('receipts-cleanup-off'));
      await waitFor(() => expect(screen.getByTestId('receipts-cleanup-row').textContent).toContain('Keep the photo'));
      expect(localStorage.getItem(`munni_receipt_photo_cleanup:user:${USER_TEST_SUB}`)).toBeNull();
    } finally {
      caps.mockRestore();
    }
  }, 20_000);

  it('categorising new fetched receipts switches on only with the reader’s yes, and from today on', async () => {
    const api = await import('@/lib/api');
    const { receiptAutoCategoriseFrom } = await import('@/features/shopping/receiptAi');
    const { localToday } = await import('@/application/recurring');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    try {
      renderAppAsUser('/connections/receipts', { api: { ...catalogue } });
      expect((await screen.findByTestId('receipts-autocat-state', {}, { timeout: 5000 })).textContent).toBe('OFF');
      fireEvent.click(screen.getByTestId('receipts-autocat-toggle'));
      fireEvent.click(await screen.findByTestId('receipt-ai-no'));
      expect(screen.getByTestId('receipts-autocat-state').textContent).toBe('OFF');
      expect(receiptAutoCategoriseFrom()).toBeNull();

      fireEvent.click(screen.getByTestId('receipts-autocat-toggle'));
      fireEvent.click(await screen.findByTestId('receipt-ai-yes'));
      await waitFor(() => expect(screen.getByTestId('receipts-autocat-state').textContent).toBe('ON'));
      expect(receiptAutoCategoriseFrom()).toBe(localToday());

      fireEvent.click(screen.getByTestId('receipts-autocat-toggle'));
      expect(screen.getByTestId('receipts-autocat-state').textContent).toBe('OFF');
      expect(receiptAutoCategoriseFrom()).toBeNull();
    } finally {
      caps.mockRestore();
    }
  }, 20_000);

  it('after a clean sync the automatic pass looks every fetched receipt up, and has the reader read only what a shop handed over since the standing order', async () => {
    const api = await import('@/lib/api');
    const { setReceiptAiChoice, setReceiptAutoCategorise } = await import('@/features/shopping/receiptAi');
    // the consent is the account's own: given while it is signed in
    (await import('@/app/session')).useSession.getState().login({ kind: 'user', sub: USER_TEST_SUB });
    const { localToday } = await import('@/application/recurring');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue(READER);
    setReceiptAiChoice('yes');
    setReceiptAutoCategorise(true, localToday());
    await seedConnection('c-auto', { lastSyncAt: new Date().toISOString() });
    // handed over now, after the order
    const feed = await seedReceipts('c-auto');
    await seedRows(async (repo) => {
      // handed over long before the order
      await repo.applyRemoteOps([
        {
          opId: 'op-old',
          spaceId: feed,
          entity: 'receipt',
          entityId: 'rcp2:mock:c-auto:old',
          hlc: '000000100-0000-server',
          fields: { source: PROVIDER, date: '2026-08-01', totalCents: 300, merchant: 'Mock Store', instanceId: 'c-auto', items: [{ name: 'Kaas', totalCents: 300 }] },
        },
      ]);
    });
    const calls: unknown[] = [];
    try {
      renderAppAsUser('/connections/receipts', {
        api: {
          ...catalogue,
          ...granting(feed),
          'POST /receipts/lines': (body) => {
            const { receiptId, ai } = body as { receiptId: string; ai: boolean };
            calls.push({ receiptId, ai });
            return { state: 'ok', catalog: 'c1', lines: [], more: false, until: null };
          },
        },
      });
      await waitFor(() => expect(calls).toHaveLength(2), { timeout: 8000 });
      expect(calls).toEqual([
        { receiptId: 'rcp2:mock:c-auto:1', ai: true },
        { receiptId: 'rcp2:mock:c-auto:old', ai: false },
      ]);
    } finally {
      caps.mockRestore();
    }
  }, 20_000);

  it('a fetched receipt of mine offers the reader’s categories for its lines; the lines then show them and the offer is gone', async () => {
    const api = await import('@/lib/api');
    const { setReceiptAiChoice } = await import('@/features/shopping/receiptAi');
    // the consent is the account's own: given while it is signed in
    (await import('@/app/session')).useSession.getState().login({ kind: 'user', sub: USER_TEST_SUB });
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue(READER);
    setReceiptAiChoice('yes');
    await seedConnection('c-door', { lastSyncAt: new Date().toISOString() });
    const feed = await seedReceipts('c-door');
    const asked: unknown[] = [];
    try {
      renderAppAsUser('/connections/receipts/rcp2:mock:c-door:1', { api: { ...catalogue, ...granting(feed), 'POST /receipts/lines': readerSays('sweets', asked) } });
      await screen.findByText('Melk', {}, { timeout: 5000 });
      expect(screen.queryByTestId('receipt-item-cat-0')).toBeNull();
      const door = await screen.findByTestId('receipt-categorise-ai', {}, { timeout: 5000 });
      expect(door.textContent).toBe('Suggest categories for the lines');
      fireEvent.click(door);
      expect((await screen.findByTestId('receipt-item-cat-0', {}, { timeout: 5000 })).textContent).toBe('Eating out › Treats');
      expect(asked).toMatchObject([{ receiptId: 'rcp2:mock:c-door:1', lines: [0], ai: true }]);
      await waitFor(() => expect(screen.queryByTestId('receipt-categorise-ai')).toBeNull());
    } finally {
      caps.mockRestore();
    }
  }, 20_000);

  it('a scan of mine whose lines have no answer offers the same: its stored lines are asked, not the photo again', async () => {
    const api = await import('@/lib/api');
    const { setReceiptAiChoice } = await import('@/features/shopping/receiptAi');
    // the consent is the account's own: given while it is signed in
    (await import('@/app/session')).useSession.getState().login({ kind: 'user', sub: USER_TEST_SUB });
    const { scansFeedId } = await import('@/domain/feedIds');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue(READER);
    setReceiptAiChoice('yes');
    const scans = scansFeedId(USER_TEST_SUB);
    await seedRows(async (repo) => {
      await repo.upsert('receipt', scans, 'scan-lines', { source: 'photo', date: '2026-09-21', totalCents: 328, merchant: 'Corner Shop', items: [{ name: 'Melk', totalCents: 129 }, { name: 'Brood', totalCents: 199 }] });
    });
    const asked: unknown[] = [];
    try {
      renderAppAsUser('/connections/receipts/scan-lines', { api: { ...catalogue, ...granting(scans), 'POST /receipts/lines': readerSays('groceries', asked) } });
      fireEvent.click(await screen.findByTestId('receipt-categorise-ai', {}, { timeout: 5000 }));
      await screen.findByTestId('receipt-item-cat-1', {}, { timeout: 5000 });
      expect(asked).toEqual([{ spaceId: scans, receiptId: 'scan-lines', lines: [0, 1], ai: true, readId: expect.any(String) }]);
    } finally {
      caps.mockRestore();
    }
  }, 20_000);

  it('the reader says it has done all it may: the receipt says to try later and keeps its lines as they were', async () => {
    const api = await import('@/lib/api');
    const { setReceiptAiChoice } = await import('@/features/shopping/receiptAi');
    // the consent is the account's own: given while it is signed in
    (await import('@/app/session')).useSession.getState().login({ kind: 'user', sub: USER_TEST_SUB });
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue(READER);
    setReceiptAiChoice('yes');
    await seedConnection('c-later', { lastSyncAt: new Date().toISOString() });
    const feed = await seedReceipts('c-later');
    try {
      renderAppAsUser('/connections/receipts/rcp2:mock:c-later:1', {
        api: { ...catalogue, ...granting(feed), 'POST /receipts/lines': () => ({ state: 'limited', catalog: 'c1', lines: [], more: false, until: '2026-11-25T00:00:00Z' }) },
      });
      fireEvent.click(await screen.findByTestId('receipt-categorise-ai', {}, { timeout: 5000 }));
      expect((await screen.findByTestId('receipt-categorise-note', {}, { timeout: 5000 })).textContent).toContain('Try again later');
      expect(screen.queryByTestId('receipt-item-cat-0')).toBeNull();
    } finally {
      caps.mockRestore();
    }
  }, 20_000);

  it('a member who only reads another person’s shop receipts is not offered to categorise them', async () => {
    const api = await import('@/lib/api');
    const { setReceiptAiChoice } = await import('@/features/shopping/receiptAi');
    // the consent is the account's own: given while it is signed in
    (await import('@/app/session')).useSession.getState().login({ kind: 'user', sub: USER_TEST_SUB });
    const { SPACE_ROLES_KEY } = await import('@/sync/spaceAccess');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue(READER);
    setReceiptAiChoice('yes');
    const FRIEND = 'feed-friend';
    await seedRows(async (repo, db) => {
      await repo.upsert('storeConnLink', 's-user', storeConnLinkId('s-user', 'c-friend'), { instanceId: 'c-friend', store: PROVIDER, displayName: 'Friend’s shop', feedSpaceId: FRIEND });
      await repo.upsert('receipt', FRIEND, 'rcp2:mock:c-friend:1', { source: PROVIDER, date: '2026-09-01', totalCents: 1250, merchant: 'Mock Store', instanceId: 'c-friend', items: [{ name: 'Melk', totalCents: 125 }] });
      // the server last named this feed read-only for the user: the device starts out knowing it
      await db.meta.put({ key: SPACE_ROLES_KEY, value: { [FRIEND]: 'reader' } });
    });
    try {
      renderAppAsUser('/receipts/rcp2:mock:c-friend:1', { roles: { [FRIEND]: 'reader' }, api: { ...catalogue, 'GET /me/spaces': () => ['s-user', FRIEND] } });
      await screen.findByText('Melk', {}, { timeout: 5000 });
      await waitFor(() => expect(caps).toHaveBeenCalled());
      await caps.mock.results[0].value;
      await screen.findByTestId('receipt-view-total');
      expect(screen.queryByTestId('receipt-categorise-ai')).toBeNull();
    } finally {
      caps.mockRestore();
    }
  }, 20_000);
});

describe('All accounts — an account nobody fetches any more is anyone’s to reconnect (q8)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('someone who holds none of it finds it listed, and the way back asks first what holding it brings — back leaves that step', async () => {
    const db = await userDb();
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const repo = new Repo(new DexieBackend(db), new HlcClock('q8-hub'), { trackOutbox: false });
    // a friend's account, read through a space it is in: the test user holds none of it
    await repo.upsert('account', 'feed-bob', 'acc-bob', {
      name: 'Joint ING',
      type: 'checking',
      source: 'connector',
      provider: 'enablebanking',
      connectionId: 'conn-bob',
      lastSyncedAt: '2026-11-01T08:00:00Z',
      currency: 'EUR',
      balanceCents: 0,
      iban: 'NL00TEST0123456789',
    });
    db.close();
    const bank = manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank', secretCustody: 'server', auth: { ...manifestOf().auth, flow: 'oauth_redirect', steps: [] } });
    renderAppAsUser('/accounts', {
      api: {
        'GET /connectors/providers': () => catalogueOf(bank),
        'GET /me/spaces': () => ['s-user', 'feed-bob'],
        'GET /me/feeds': () => [],
        'GET /sync/heads': () => [
          { spaceId: 's-user', latestSeq: Number.MAX_SAFE_INTEGER, role: 'owner' },
          { spaceId: 'feed-bob', latestSeq: Number.MAX_SAFE_INTEGER, role: 'reader', attention: [{ accountId: 'acc-bob', since: '2026-11-01T08:00:00Z' }] },
        ],
      },
    });

    const row = await screen.findByTestId('conn-uncovered-acc-bob', {}, { timeout: 8000 });
    expect(row.textContent).toContain('Anyone who can sign in at Enable Banking can reconnect it');
    fireEvent.click(await screen.findByTestId('conn-uncovered-reconnect-acc-bob', {}, { timeout: 5000 }));
    expect((await screen.findByTestId('join-account')).textContent).toContain('No connection fetches Joint ING any more');
    expect(screen.getByText('Reconnect Joint ING?')).toBeTruthy();
    expect(screen.getByTestId('join-account-go').textContent).toContain('Sign in at Enable Banking');

    fireEvent.click(screen.getByTestId('join-account-cancel'));
    await waitFor(() => expect(screen.queryByTestId('join-account')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('screen-accounts')).toBeTruthy();
    expect(screen.queryByTestId('connect-form')).toBeNull();
  }, 25_000);
});

describe('a connection on hold after the server was put back from a backup (#877)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    usePendingLogins.setState({ logins: {} });
    useSyncActivity.setState({ activity: {} });
  });
  afterEach(cleanup);

  const bound = (connectionId: string, held: boolean) => ({
    sessionId: 'ses_1', provider: PROVIDER, connectionId, state: 'active', createdAt: '2026-09-01T00:00:00Z', lastSeenAt: '2026-10-06T00:00:00Z', scheduled: false, held,
  });

  it('says so in the place of Sync now, and the owner keeps it from its sheet', async () => {
    await seedConnection('c-held', { lastSyncAt: new Date().toISOString() });
    let held = true;
    const answers = [envelope(503, 'munni_unavailable'), new Response(null, { status: 204 })];
    let asked = 0;
    renderAppAsUser('/connections', {
      api: {
        ...catalogue,
        'GET /connectors/sessions': () => [bound('c-held', held)],
        [`POST /connectors/${PROVIDER}/sessions/ses_1/confirm`]: () => {
          const answer = answers[asked++];
          if (answer.ok) held = false;
          return answer;
        },
      },
    });
    const check = await screen.findByTestId('conn-held-check-c-held', {}, { timeout: 5000 });
    expect(screen.getByTestId('conn-state-c-held').textContent).toBe('On hold after a restore — keep it or remove it');
    expect(screen.queryByTestId('conn-sync-c-held')).toBeNull();

    fireEvent.click(check);
    expect((await screen.findByTestId('conn-held')).textContent).toContain('munni was put back from a backup');
    expect(screen.getByTestId('conn-remove')).toBeTruthy();
    fireEvent.click(screen.getByTestId('conn-held-keep'));
    // no answer that says it is done: it stays on hold and says so
    await screen.findByTestId('conn-held-failed');
    expect(screen.getByTestId('conn-state-c-held').textContent).toContain('On hold');

    fireEvent.click(screen.getByTestId('conn-held-keep'));
    await screen.findByTestId('conn-sync-c-held', {}, { timeout: 5000 });
    expect(screen.getByTestId('conn-state-c-held').textContent).toContain('Synced');
    expect(screen.queryByTestId('conn-held')).toBeNull();
    const db = await userDb();
    await waitFor(async () => expect((await db.activities.toArray()).map((a) => a.kind)).toContain('storeKeep'));
    db.close();
  }, 20_000);

  it('a connection that is not on hold asks nothing', async () => {
    await seedConnection('c-free', { lastSyncAt: new Date().toISOString() });
    renderAppAsUser('/connections', { api: { ...catalogue, 'GET /connectors/sessions': () => [bound('c-free', false)] } });
    fireEvent.click(await screen.findByTestId('conn-manage-c-free', {}, { timeout: 5000 }));
    await screen.findByTestId('conn-remove');
    expect(screen.queryByTestId('conn-held')).toBeNull();
    expect(screen.queryByTestId('conn-held-check-c-free')).toBeNull();
  }, 20_000);
});
