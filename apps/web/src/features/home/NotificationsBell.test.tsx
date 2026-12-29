// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { appendNotification, readInbox } from '@/application/notifications';
import { latestWhatsNewVersion } from '@/features/help/releaseNotes';
import { settingsArrived } from '@/lib/settingsBus';

describe('NotificationsBell (user identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('counts pending requests + invites + the fresh what’s-new; rows lead to their screens', async () => {
    renderAppAsUser('/home', {
      api: {
        'GET /friends': () => ({
          friends: [],
          sentPending: [],
          receivedPending: [{ id: 'r1', fromUserId: 'u-carol', fromName: 'Carol' }],
        }),
        'GET /me/invites': () => [
          { id: 'i1', spaceId: 's-shared', spaceName: 'Household', fromName: 'Bob' },
        ],
        'GET /me': () => ({ userId: 'test-user' }),
      },
    });
    await screen.findByTestId('screen-home');

    // 2 server alerts + 1 unread inbox entry (this release's what's-new)
    await waitFor(() => expect(screen.getByTestId('home-notifications-badge').textContent).toBe('3'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('home-notifications'));
    expect((await screen.findByTestId('notif-request-r1')).textContent).toContain('Carol');
    expect(screen.getByTestId('notif-invite-i1').textContent).toContain('Household');
    // #614: what is about no space sits under its own name
    expect(screen.getByTestId('notif-group-general').textContent).toBe('General');

    fireEvent.click(screen.getByTestId('notif-invite-i1'));
    expect(await screen.findByTestId('screen-spaces')).toBeTruthy();
  }, 15_000);

  it('opening the Notifications tab clears the inbox share of the badge (arc 6)', async () => {
    renderAppAsUser('/home', {
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    // fresh identity: the release's what's-new is the one unread entry
    await waitFor(() => expect(screen.getByTestId('home-notifications-badge').textContent).toBe('1'), { timeout: 5000 });

    // opening the tab stamps notifSeenAt — the badge clears, the row stays
    fireEvent.click(screen.getByTestId('home-notifications'));
    await waitFor(() => {
      expect(document.querySelector('[data-testid^="notif-inbox-"]')).toBeTruthy();
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('home-notifications-badge')).toBeNull(), { timeout: 5000 });
  }, 15_000);

  it('the Activity tab keeps the audit trail behind the same bell', async () => {
    renderAppAsUser('/home', {
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(await screen.findByTestId('home-notifications'));
    fireEvent.click(await screen.findByTestId('notif-tab-activity'));
    expect(await screen.findByTestId('history-empty')).toBeTruthy();
  }, 15_000);

  it('once per session the app files this device with the server again — no visit to Settings needed', async () => {
    const subscription = { endpoint: 'https://push.example/bell', toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }) };
    const pushManager = { getSubscription: () => Promise.resolve(subscription) };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager }) } });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: function PushManager() {} });
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'default' } });
    const registrations: unknown[] = [];
    let listAsked = 0;
    try {
      renderAppAsUser('/home', {
        api: {
          'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
          'GET /me/invites': () => {
            listAsked += 1;
            return [];
          },
          'POST /me/push-subscriptions': (body) => {
            registrations.push(body);
            return {};
          },
        },
      });
      await screen.findByTestId('screen-home');
      // the server may have lost the device, or still know it under the account that used it before
      await waitFor(() => expect(registrations).toEqual([expect.objectContaining({ endpoint: 'https://push.example/bell' })]), { timeout: 5000 });

      // a push reaching the open app reloads the list — the registration is not sent a second time
      const before = listAsked;
      window.dispatchEvent(new Event('munni-push'));
      await waitFor(() => expect(listAsked).toBeGreaterThan(before));
      expect(registrations).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker');
      Reflect.deleteProperty(window, 'PushManager');
      Reflect.deleteProperty(window, 'Notification');
    }
  }, 15_000);

  /** the device's list before the app opens: one digest row per space named, this release already seen; answers the first */
  async function seedInbox(...spaceIds: string[]) {
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    for (const spaceId of spaceIds) await appendNotification(store, 'digest', { n: '3', spaceId }, `digest_${spaceId}`);
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    const entries = await readInbox(store);
    store.close();
    return entries.find((entry) => entry.payload?.spaceId === spaceIds[0])!;
  }

  const spaces = [
    { id: 's-user', name: 'Personal' },
    { id: 's-trip', name: 'Trip', kind: 'shared' as const },
  ];

  it('#614: the bell shows the open space’s rows under its name; another space’s row waits in that space', async () => {
    const entry = await seedInbox('s-user', 's-trip');
    renderAppAsUser('/home', {
      spaces,
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    // the badge counts what the bell will show: the row about Trip is not in it
    await waitFor(() => expect(screen.getByTestId('home-notifications-badge').textContent).toBe('1'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('home-notifications'));
    await screen.findByTestId(`notif-inbox-${entry.id}`, {}, { timeout: 5000 });
    expect(screen.getByTestId('notif-group-space').textContent).toBe('Personal');
    expect(document.querySelectorAll('[data-testid^="notif-inbox-meta-"]')).toHaveLength(1);
    expect(screen.queryByTestId('notif-group-general')).toBeNull();

    // #551: the row opens its screen in the space it is about
    fireEvent.click(screen.getByTestId(`notif-inbox-${entry.id}`));
    await screen.findByTestId('screen-insights', {}, { timeout: 5000 });
  }, 15_000);

  it('rows another source replaced: the bell names the account they came from and the one that tells them now', async () => {
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    await appendNotification(store, 'rowsReplaced', { spaceId: 's-user', from: 'File · 0001', to: 'Bank · 0001' }, 's-user:a>b');
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    const [entry] = await readInbox(store);
    store.close();

    renderAppAsUser('/home', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(await screen.findByTestId('home-notifications'));
    const row = await screen.findByTestId(`notif-inbox-${entry.id}`, {}, { timeout: 5000 });
    expect(row.textContent).toContain('Transactions of File · 0001 are now told by Bank · 0001');
  }, 15_000);

  it('an account whose primary connection stopped says which one took over, and opens All accounts', async () => {
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    await appendNotification(store, 'sourceSwitched', { spaceId: 's-user', account: 'Joint', from: 'My bank login', to: 'GoCardless', reason: 'ended' }, 's-user:acct@1');
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    const [entry] = await readInbox(store);
    store.close();

    renderAppAsUser('/home', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(await screen.findByTestId('home-notifications'));
    const row = await screen.findByTestId(`notif-inbox-${entry.id}`, {}, { timeout: 5000 });
    expect(row.textContent).toContain('Joint: the primary connection My bank login stopped, so munni now fetches it through GoCardless.');
    fireEvent.click(row);
    await screen.findByTestId('screen-accounts', {}, { timeout: 5000 });
  }, 15_000);

  it('the end of reading every receipt is told in the bell and leads to the receipts; the history has its line', async () => {
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    await appendNotification(store, 'receiptsRead', { n: '12', total: '14' }, 'run-1');
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    await new Repo(store, new HlcClock('t'), { trackOutbox: false }).upsert('activity', 's-user', 'a-run', { kind: 'receiptsRead', actorName: 'Sam', detail: '12', at: new Date().toISOString() });
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    const [entry] = await readInbox(store);
    store.close();

    renderAppAsUser('/home', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(await screen.findByTestId('home-notifications'));
    const row = await screen.findByTestId(`notif-inbox-${entry.id}`, {}, { timeout: 5000 });
    expect(row.textContent).toContain('The lines of 12 of 14 receipts have suggested categories now');
    fireEvent.click(screen.getByTestId('notif-tab-activity'));
    expect((await screen.findByTestId('history-row-a-run', {}, { timeout: 5000 })).textContent).toContain('had receipts categorised by their lines: 12');
    fireEvent.click(screen.getByTestId('notif-tab-notifications'));
    fireEvent.click(await screen.findByTestId(`notif-inbox-${entry.id}`));
    await screen.findByTestId('screen-connection-receipts', {}, { timeout: 5000 });
  }, 15_000);

  it('payments a recurring cost filed under its category again are named in the bell with the cost and their count', async () => {
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    await appendNotification(store, 'recurringRefiled', { spaceId: 's-user', name: 'Gym', n: '2' }, 's-user:rec1:2026-12-01');
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    const [entry] = await readInbox(store);
    store.close();

    renderAppAsUser('/home', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(await screen.findByTestId('home-notifications'));
    const row = await screen.findByTestId(`notif-inbox-${entry.id}`, {}, { timeout: 5000 });
    expect(row.textContent).toContain('“Gym”: its category was put back on 2 of its payments');
  }, 15_000);

  it('#640: a failed sync is in the bell with the party and the reason, and opens the screen its connection is on', async () => {
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    const failed = { code: 'provider_changed', messageKey: 'connect.error.provider_changed', userAction: 'none' };
    await store.connectorConnPut({ id: 'c-bol', provider: 'bol', sessionId: 'ses_1', state: 'active', refreshedAt: '2026-09-01T00:00:00Z', lastError: failed });
    await appendNotification(store, 'syncFailed', { name: 'bol.com', code: 'provider_changed', hub: 'connections', connectionId: 'c-bol' }, 'syncFailed_c-bol_provider_changed_2026-11-18');
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    const [entry] = await readInbox(store);
    store.close();

    renderAppAsUser('/home', {
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(await screen.findByTestId('home-notifications'));
    const row = await screen.findByTestId(`notif-inbox-${entry.id}`, {}, { timeout: 5000 });
    expect(row.textContent).toContain('bol.com could not sync: The party changed its site');

    fireEvent.click(row);
    await screen.findByTestId('screen-connections', {}, { timeout: 5000 });
  }, 15_000);

  it('#580, #614: Clear all empties what the bell shows, tells the person’s other devices, and leaves another space’s rows', async () => {
    const entry = await seedInbox('s-user', 's-trip');
    const puts: { clearedAt: string; scopes: string[] }[] = [];
    renderAppAsUser('/home', {
      spaces,
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
        'GET /me/notifications/cleared': () => ({ clearedAt: null }),
        'PUT /me/notifications/cleared': (body) => {
          const sent = body as { clearedAt: string; scopes: string[] };
          puts.push(sent);
          return { clearedAt: null, scopes: Object.fromEntries(sent.scopes.map((scope) => [scope, sent.clearedAt])) };
        },
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(screen.getByTestId('home-notifications'));
    await screen.findByTestId(`notif-inbox-${entry.id}`, {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('notif-clear'));
    expect(await screen.findByTestId('notif-empty', {}, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].scopes).toEqual(['general', 's-user']);
    expect(screen.queryByTestId('notif-clear')).toBeNull();
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    try {
      expect((await readInbox(store)).map((row) => row.payload?.spaceId)).toEqual(['s-trip']);
    } finally {
      store.close();
    }
  }, 15_000);

  it('#580: a clear made on another device empties the list here too', async () => {
    const entry = await seedInbox('s-user');
    renderAppAsUser('/home', {
      spaces,
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
        'GET /me/notifications/cleared': () => ({ clearedAt: new Date(Date.now() + 1000).toISOString() }),
      },
    });
    await screen.findByTestId('screen-home');
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    try {
      await waitFor(async () => expect(await readInbox(store)).toEqual([]), { timeout: 5000 });
    } finally {
      store.close();
    }
    fireEvent.click(screen.getByTestId('home-notifications'));
    expect(await screen.findByTestId('notif-empty')).toBeTruthy();
    expect(screen.queryByTestId(`notif-inbox-${entry.id}`)).toBeNull();
  }, 15_000);

  it('a removed shop connection says whether its receipts were kept or deleted', async () => {
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('activity', 's-user', 'b1', { kind: 'storeEnd', actorName: 'Sam', detail: 'Corner Shop', at: new Date().toISOString() });
    await repo.upsert('activity', 's-user', 'b2', { kind: 'storeDelete', actorName: 'Sam', detail: 'Corner Shop', at: new Date().toISOString() });
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    store.close();
    const sentence = (id: string) => screen.getByTestId(`history-row-${id}`).querySelector('span > span')?.textContent;
    renderAppAsUser('/home', { api: { 'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }), 'GET /me/invites': () => [] } });
    await screen.findByTestId('screen-home');
    fireEvent.click(screen.getByTestId('home-notifications'));
    fireEvent.click(await screen.findByTestId('notif-tab-activity'));
    await screen.findByTestId('history-row-b2', {}, { timeout: 5000 });
    expect([sentence('b1'), sentence('b2')]).toEqual(['Sam disconnected store Corner Shop and kept its receipts', 'Sam removed store connection Corner Shop and its receipts']);
  }, 15_000);

  it('#725: a receipt line is a whole sentence — the transaction it went on, the shop a scan came from, and without either a sentence of its own', async () => {
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    const lines: [string, string, string?][] = [
      ['a1', 'receiptAdd'],
      ['a2', 'receiptAdd', 'Corner Bakery'],
      ['a3', 'receiptScan'],
      ['a4', 'receiptScan', 'Corner Shop'],
      ['a5', 'receiptRemove'],
      ['a6', 'receiptRemove', 'Corner Bakery'],
      ['a7', 'receiptDelete'],
      ['a8', 'receiptRetake'],
      ['a9', 'receiptRetake', 'Corner Bakery'],
    ];
    for (const [id, kind, detail] of lines) {
      await repo.upsert('activity', 's-user', id, { kind, actorName: 'Sam', ...(detail ? { detail } : {}), at: new Date().toISOString() });
    }
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    store.close();
    const sentence = (id: string) => screen.getByTestId(`history-row-${id}`).querySelector('span > span')?.textContent;
    renderAppAsUser('/home', {
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(screen.getByTestId('home-notifications'));
    fireEvent.click(await screen.findByTestId('notif-tab-activity'));
    await screen.findByTestId('history-row-a9', {}, { timeout: 5000 });
    expect(lines.map(([id]) => sentence(id))).toEqual([
      'Sam added a receipt',
      'Sam attached a receipt to Corner Bakery',
      'Sam scanned a receipt',
      'Sam scanned a receipt from Corner Shop',
      'Sam removed a receipt',
      'Sam took the receipt off Corner Bakery',
      'Sam deleted a receipt',
      'Sam replaced the picture of a receipt',
      'Sam replaced the picture of the receipt on Corner Bakery',
    ]);

    // the person's name is cut out of the sentence wherever the language puts it, and stays the tappable part
    localStorage.setItem('munni_lang', 'tr');
    act(() => settingsArrived());
    await waitFor(() => expect(sentence('a2')).toBe('Sam, Corner Bakery işlemine fiş ekledi'));
    expect(sentence('a3')).toBe('Sam bir fiş taradı');
    expect(screen.getByTestId('history-actor-a2').textContent).toBe('Sam');
  }, 20_000);

  it('q8: the history says who connected one of the space’s accounts with their own sign-in, and who took only their own part of one away', async () => {
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('activity', 's-user', 'j1', { kind: 'accountJoin', actorName: 'Sam', detail: 'Joint ING', at: new Date().toISOString() });
    await repo.upsert('activity', 's-user', 'j2', { kind: 'accountDisconnect', actorName: 'Sam', detail: 'Joint ING', at: new Date().toISOString() });
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    store.close();
    const sentence = (id: string) => screen.getByTestId(`history-row-${id}`).querySelector('span > span')?.textContent;
    renderAppAsUser('/home', { api: { 'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }), 'GET /me/invites': () => [] } });
    await screen.findByTestId('screen-home');
    fireEvent.click(screen.getByTestId('home-notifications'));
    fireEvent.click(await screen.findByTestId('notif-tab-activity'));
    await screen.findByTestId('history-row-j2', {}, { timeout: 5000 });
    expect(sentence('j1')).toBe('Sam connected Joint ING with their own bank sign-in');
    expect(sentence('j2')).toBe('Sam removed their own connection to Joint ING; it stays for the others who hold it');
  }, 20_000);

  it('the history says who shared an event with which space and who took it out of one — the event’s lines beside the space’s own', async () => {
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    const { saveEvent } = await import('@/application/eventStore');
    const { eventScopeId } = await import('@/domain/eventIds');
    const store = new DexieBackend(new MunniDB(USER_TEST_DB));
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('space', 's-user', 's-user', { name: 'Personal', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await saveEvent(repo, 's-user', 'ev-fair', { name: 'Village fair' });
    const scope = eventScopeId('ev-fair');
    await repo.upsert('activity', scope, 'e1', { kind: 'eventShare', actorName: 'Sam', detail: 'Village fair', detail2: 'Family', at: '2026-07-01T10:00:00Z' });
    await repo.upsert('activity', 's-user', 'e2', { kind: 'eventUnshare', actorName: 'Sam', detail: 'Harbour trip', detail2: 'Personal', at: '2026-07-01T11:00:00Z' });
    await repo.upsert('activity', 's-user', 'e3', { kind: 'eventTxLost', actorName: 'Sam', detail: 'Boat rental', detail2: 'Village fair', at: '2026-07-01T12:00:00Z' });
    await store.metaPut('whatsNewSeenVersion', latestWhatsNewVersion());
    await store.metaPut('activeSpaceId', 's-user');
    store.close();
    const sentence = (id: string) => screen.getByTestId(`history-row-${id}`).querySelector('span > span')?.textContent;
    renderAppAsUser('/home', {
      api: {
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /me/invites': () => [],
        'GET /me/spaces': () => ['s-user', scope],
      },
    });
    await screen.findByTestId('screen-home');
    fireEvent.click(screen.getByTestId('home-notifications'));
    fireEvent.click(await screen.findByTestId('notif-tab-activity'));
    await screen.findByTestId('history-row-e1', {}, { timeout: 5000 });
    expect(sentence('e1')).toBe('Sam shared event Village fair with Family');
    expect(sentence('e2')).toBe('Sam removed event Harbour trip from Personal');
    expect(sentence('e3')).toBe('Boat rental left event Village fair: another space had attached it first, split differently (noted by Sam)');

    localStorage.setItem('munni_lang', 'tr');
    act(() => settingsArrived());
    await waitFor(() => expect(sentence('e1')).toBe('Sam, Village fair etkinliğini Family alanıyla paylaştı'));
    expect(screen.getByTestId('history-actor-e1').textContent).toBe('Sam');
  }, 20_000);
});
