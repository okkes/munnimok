// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';
import { DexieBackend } from '@/db/backend';
import { getDeviceId } from '@/db/device';
import { MunniDB } from '@/db/schema';
import { FakePhone } from '@/test/fakePhone';
import { afreshSeams } from './DeviceAfresh';

const otherDevice = {
  id: 'phone-abc',
  platform: 'android',
  name: null,
  createdAt: '2026-07-01T10:00:00Z',
  lastSeenAt: '2026-07-24T10:00:00Z',
  revoked: false,
};

const revokeInto = (revoked: Set<string>, id: string) => () => {
  revoked.add(id);
  return {};
};

describe('DevicesScreen (logged-in devices)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('lists devices, marks this one, renames, and offers disconnect only for others', async () => {
    const renames: unknown[] = [];
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () => [
          { ...otherDevice, id: getDeviceId(), platform: 'web' },
          otherDevice,
        ],
        [`PATCH /me/devices/${otherDevice.id}`]: (body) => {
          renames.push(body);
          return {};
        },
      },
    });

    await screen.findByTestId('screen-devices', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId(`device-row-${otherDevice.id}`)).toBeTruthy(), { timeout: 5000 });

    expect(screen.getByTestId('device-this')).toBeTruthy();
    expect(screen.queryByTestId(`device-revoke-${getDeviceId()}`)).toBeNull();
    expect(screen.getByTestId(`device-revoke-${otherDevice.id}`)).toBeTruthy();
    // nothing disconnected, nothing to fold
    expect(screen.queryByTestId('devices-disconnected-toggle')).toBeNull();

    fireEvent.click(screen.getByTestId(`device-rename-${otherDevice.id}`));
    const input = (await screen.findByTestId('device-name-input', {}, { timeout: 5000 })) as HTMLInputElement;
    expect(input.value).toBe('Android app');
    fireEvent.change(input, { target: { value: 'Okkes phone' } });
    fireEvent.click(screen.getByTestId('device-name-save'));
    await waitFor(() => expect(renames).toEqual([{ name: 'Okkes phone' }]), { timeout: 5000 });

    fireEvent.click(screen.getByTestId(`device-revoke-${otherDevice.id}`));
    await screen.findByTestId('device-revoke-confirm-body', {}, { timeout: 5000 });
  }, 20_000);

  it('numbers same-label twins by age and names this browser (#158)', async () => {
    // deterministic UA — happy-dom's default names no real browser
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    });
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () => [
          { ...otherDevice, id: 'older-web', platform: 'web', createdAt: '2026-06-01T10:00:00Z' },
          { ...otherDevice, id: getDeviceId(), platform: 'web', createdAt: '2026-07-05T10:00:00Z' },
        ],
      },
    });

    await screen.findByTestId('screen-devices', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('device-row-older-web')).toBeTruthy(), { timeout: 5000 });

    expect(screen.getByTestId('device-row-older-web').textContent).not.toContain('(2)');
    expect(screen.getByTestId(`device-row-${getDeviceId()}`).textContent).toContain('Browser (2)');
    // #685: twins tell apart by when each was connected
    expect(screen.getByTestId('device-since-older-web').textContent).toContain('connected 1 Jun 2026');
    expect(screen.getByTestId(`device-since-${getDeviceId()}`).textContent).toContain('connected 5 Jul 2026');
    // only this device knows its own browser (server keeps no UA)
    expect(screen.getByTestId('device-browser').textContent).toContain('Chrome');
    expect(screen.getByTestId('device-browser').closest(`[data-testid="device-row-${getDeviceId()}"]`)).toBeTruthy();
  }, 20_000);

  it('fetches the list again on Refresh and when the app returns to the foreground (#685)', async () => {
    let calls = 0;
    const later = [
      { ...otherDevice, id: 'new-browser', platform: 'web' },
      { ...otherDevice, id: 'newer-browser', platform: 'web' },
    ];
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () => {
          calls += 1;
          return [{ ...otherDevice, id: getDeviceId(), platform: 'web' }, otherDevice, ...later.slice(0, calls - 1)];
        },
      },
    });

    await waitFor(() => expect(screen.getByTestId(`device-row-${otherDevice.id}`)).toBeTruthy(), { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('devices-refreshing')).toBeNull(), { timeout: 5000 });
    expect(screen.queryByTestId('device-row-new-browser')).toBeNull();

    fireEvent.click(screen.getByTestId('devices-refresh'));
    await waitFor(() => expect(screen.getByTestId('device-row-new-browser')).toBeTruthy(), { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('devices-refreshing')).toBeNull(), { timeout: 5000 });

    globalThis.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(screen.getByTestId('device-row-newer-browser')).toBeTruthy(), { timeout: 5000 });
    expect(calls).toBe(3);
  }, 20_000);

  it('keeps the last list when a refresh fails and says so (#685)', async () => {
    let offline = false;
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () => {
          if (offline) throw new TypeError('Failed to fetch');
          return [{ ...otherDevice, id: getDeviceId(), platform: 'web' }, otherDevice];
        },
      },
    });

    await waitFor(() => expect(screen.getByTestId(`device-row-${otherDevice.id}`)).toBeTruthy(), { timeout: 5000 });
    expect(screen.queryByTestId('devices-refresh-failed')).toBeNull();

    offline = true;
    fireEvent.click(screen.getByTestId('devices-refresh'));
    const note = await screen.findByTestId('devices-refresh-failed', {}, { timeout: 5000 });
    expect(note.textContent).toContain('Couldn’t fetch the latest list');
    expect(screen.getByTestId(`device-row-${otherDevice.id}`)).toBeTruthy();
  }, 20_000);

  it('a disconnect whose answer got lost is read back from the list, told, and not asked again', async () => {
    let revoked = false;
    let asked = 0;
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () => [{ ...otherDevice, id: getDeviceId(), platform: 'web' }, { ...otherDevice, revoked }],
        [`POST /me/devices/${otherDevice.id}/revoke`]: () => {
          asked += 1;
          throw new DOMException('signal timed out', 'TimeoutError');
        },
      },
    });
    fireEvent.click(await screen.findByTestId(`device-revoke-${otherDevice.id}`, {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('device-revoke-confirm-confirm'));
    expect((await screen.findByTestId('device-revoke-confirm-error')).textContent).toBe("Couldn't confirm the change. Check your connection and try again.");

    revoked = true;
    act(() => void window.dispatchEvent(new Event('online')));
    expect((await screen.findByTestId('devices-arrived')).textContent).toBe('The change went through after all.');
    expect(asked).toBe(1);
  }, 20_000);

  it('a rename and a disconnect that did not go through say so where they were pressed', async () => {
    const away = () => {
      throw new DOMException('signal timed out', 'TimeoutError');
    };
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () => [{ ...otherDevice, id: getDeviceId(), platform: 'web' }, otherDevice],
        [`PATCH /me/devices/${otherDevice.id}`]: away,
        [`POST /me/devices/${otherDevice.id}/revoke`]: () => new Response('{}', { status: 503 }),
      },
    });
    fireEvent.click(await screen.findByTestId(`device-rename-${otherDevice.id}`, {}, { timeout: 5000 }));
    fireEvent.change(await screen.findByTestId('device-name-input'), { target: { value: 'The attic' } });
    fireEvent.click(screen.getByTestId('device-name-save'));
    expect(await screen.findByTestId('device-name-failed')).toBeTruthy();
    expect((screen.getByTestId('device-name-input') as HTMLInputElement).value).toBe('The attic');

    fireEvent.click(screen.getByTestId(`device-revoke-${otherDevice.id}`));
    const confirm = await screen.findByTestId('device-revoke-confirm-confirm');
    expect(screen.queryByTestId('device-revoke-confirm-error')).toBeNull();
    fireEvent.click(confirm);
    expect(await screen.findByTestId('device-revoke-confirm-error')).toBeTruthy();
  }, 20_000);

  it('folds the disconnected devices away behind one row, and a refresh leaves the fold as it was (#685)', async () => {
    let calls = 0;
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () => {
          calls += 1;
          return [
            { ...otherDevice, id: getDeviceId(), platform: 'web' },
            otherDevice,
            { ...otherDevice, id: 'gone-a', revoked: true },
            { ...otherDevice, id: 'gone-b', platform: 'ios', revoked: true },
            ...(calls > 1 ? [{ ...otherDevice, id: 'gone-c', revoked: true }] : []),
          ];
        },
      },
    });

    const toggle = await screen.findByTestId('devices-disconnected-toggle', {}, { timeout: 5000 });
    expect(toggle.textContent).toBe('Show disconnected devices (2)');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('device-row-gone-a')).toBeNull();
    expect(within(screen.getByTestId('devices-list')).getByTestId(`device-row-${otherDevice.id}`)).toBeTruthy();

    fireEvent.click(toggle);
    const folded = await screen.findByTestId('devices-disconnected-list', {}, { timeout: 5000 });
    expect(within(folded).getByTestId('device-row-gone-b').textContent).toContain('Disconnected');
    expect(screen.getByTestId('devices-disconnected-toggle').textContent).toBe('Hide disconnected devices');
    // it erases itself on its next connection: no rename, no second disconnect
    expect(screen.queryByTestId('device-rename-gone-a')).toBeNull();
    expect(screen.queryByTestId('device-revoke-gone-a')).toBeNull();

    await waitFor(() => expect(screen.queryByTestId('devices-refreshing')).toBeNull(), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('devices-refresh'));
    // the refreshed list lands in the fold that stayed open
    await waitFor(() => expect(within(screen.getByTestId('devices-disconnected-list')).getByTestId('device-row-gone-c')).toBeTruthy(), {
      timeout: 5000,
    });
    expect(screen.getByTestId('devices-disconnected-toggle').getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByTestId('devices-disconnected-toggle'));
    await waitFor(() => expect(screen.queryByTestId('devices-disconnected-list')).toBeNull(), { timeout: 5000 });
  }, 20_000);

  it('selects every other device but never this one, and the confirmation names the count (#685)', async () => {
    const revoked = new Set<string>();
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () =>
          [
            { ...otherDevice, id: getDeviceId(), platform: 'web' },
            { ...otherDevice, id: 'phone-a' },
            { ...otherDevice, id: 'phone-b' },
            { ...otherDevice, id: 'gone-c', revoked: true },
          ].map((d) => ({ ...d, revoked: d.revoked || revoked.has(d.id) })),
        'POST /me/devices/phone-a/revoke': revokeInto(revoked, 'phone-a'),
        'POST /me/devices/phone-b/revoke': revokeInto(revoked, 'phone-b'),
      },
    });

    // unfolded, the disconnected one is in view and still never ticks
    fireEvent.click(await screen.findByTestId('devices-disconnected-toggle', {}, { timeout: 5000 }));
    await screen.findByTestId('device-row-gone-c', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('devices-select'));
    await screen.findByTestId('devices-selected-count', {}, { timeout: 5000 });
    expect(screen.queryByTestId(`device-tick-${getDeviceId()}`)).toBeNull();
    expect(screen.getByTestId('device-row-gone-c').getAttribute('aria-pressed')).toBeNull();
    expect(screen.queryByTestId('device-tick-gone-c')).toBeNull();
    expect(screen.getByTestId(`device-row-${getDeviceId()}`).getAttribute('role')).toBeNull();
    expect(screen.queryByTestId('device-revoke-phone-a')).toBeNull();

    fireEvent.click(screen.getByTestId('devices-select-all'));
    expect(screen.getByTestId('devices-selected-count').textContent).toBe('2 selected');
    expect(screen.getByTestId('device-row-phone-a').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('devices-bulk-disconnect'));
    const body = await screen.findByTestId('devices-bulk-confirm-body', {}, { timeout: 5000 });
    expect(body.textContent).toContain('2 devices will be signed out right away');
    expect(body.textContent).toContain('erased as soon as it connects again');
    expect(body.textContent).toContain('This device stays signed in');

    fireEvent.click(screen.getByTestId('devices-bulk-confirm-confirm'));
    // every one went: select mode ends and the rows move to the disconnected ones, the fold still open
    await waitFor(() => expect(screen.queryByTestId('devices-bulk-disconnect')).toBeNull(), { timeout: 5000 });
    await waitFor(
      () =>
        expect(within(screen.getByTestId('devices-disconnected-list')).getByTestId('device-row-phone-b').textContent).toContain(
          'Disconnected',
        ),
      { timeout: 5000 },
    );
    expect(within(screen.getByTestId('devices-list')).queryByTestId('device-row-phone-a')).toBeNull();
    expect([...revoked].sort()).toEqual(['phone-a', 'phone-b']);
  }, 20_000);

  it('disconnects every other device in one confirmation and never this one', async () => {
    const revoked = new Set<string>();
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () =>
          [
            { ...otherDevice, id: getDeviceId(), platform: 'web' },
            { ...otherDevice, id: 'ipad-a', platform: 'ios' },
            { ...otherDevice, id: 'laptop-b', platform: 'web' },
            { ...otherDevice, id: 'gone-c', revoked: true },
          ].map((d) => ({ ...d, revoked: d.revoked || revoked.has(d.id) })),
        'POST /me/devices/ipad-a/revoke': revokeInto(revoked, 'ipad-a'),
        'POST /me/devices/laptop-b/revoke': revokeInto(revoked, 'laptop-b'),
      },
    });

    fireEvent.click(await screen.findByTestId('devices-disconnect-others', {}, { timeout: 5000 }));
    const body = await screen.findByTestId('devices-bulk-confirm-body', {}, { timeout: 5000 });
    expect(body.textContent).toContain('2 devices will be signed out right away');
    expect(body.textContent).toContain('This device stays signed in');
    // the selection behind the sheet is every other live device: this one and the disconnected one never tick
    expect(screen.getByTestId('devices-selected-count').textContent).toBe('2 selected');
    expect(screen.queryByTestId(`device-tick-${getDeviceId()}`)).toBeNull();

    fireEvent.click(screen.getByTestId('devices-bulk-confirm-confirm'));
    await waitFor(() => expect(screen.queryByTestId('devices-bulk-disconnect')).toBeNull(), { timeout: 5000 });
    expect([...revoked].sort()).toEqual(['ipad-a', 'laptop-b']);
    await waitFor(() => expect(screen.getByTestId('devices-disconnected-toggle').textContent).toContain('(3)'), { timeout: 5000 });
    expect(within(screen.getByTestId('devices-list')).getByTestId(`device-row-${getDeviceId()}`)).toBeTruthy();
  }, 20_000);

  it('a cancelled "disconnect all others" leaves the selection open, and back leaves it', async () => {
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () => [
          { ...otherDevice, id: getDeviceId(), platform: 'web' },
          { ...otherDevice, id: 'ipad-a', platform: 'ios' },
        ],
      },
    });

    fireEvent.click(await screen.findByTestId('devices-disconnect-others', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('devices-bulk-confirm-cancel', {}, { timeout: 5000 }));
    // (a test keeps a sheet mounted once opened, so the selection is what tells the cancel apart)
    expect(screen.getByTestId('devices-selected-count').textContent).toBe('1 selected');
    expect(screen.getByTestId('device-row-ipad-a').getAttribute('aria-pressed')).toBe('true');

    // Cancel is a step back through the router's history, the same one the phone's back button takes
    fireEvent.click(screen.getByTestId('devices-select-cancel'));
    await waitFor(() => expect(screen.queryByTestId('devices-selected-count')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('devices-disconnect-others')).toBeTruthy();
  }, 20_000);

  it('keeps the devices that failed to disconnect selected and says how many went (#685)', async () => {
    const revoked = new Set<string>();
    renderAppAsUser('/devices', {
      api: {
        'GET /me/devices': () =>
          [
            { ...otherDevice, id: getDeviceId(), platform: 'web' },
            { ...otherDevice, id: 'phone-a' },
            { ...otherDevice, id: 'phone-b' },
            { ...otherDevice, id: 'phone-c' },
          ].map((d) => ({ ...d, revoked: revoked.has(d.id) })),
        'POST /me/devices/phone-a/revoke': revokeInto(revoked, 'phone-a'),
        'POST /me/devices/phone-b/revoke': () => new Response(null, { status: 503 }),
        'POST /me/devices/phone-c/revoke': revokeInto(revoked, 'phone-c'),
      },
    });

    fireEvent.click(await screen.findByTestId('devices-select', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('devices-select-all', {}, { timeout: 5000 }));
    fireEvent.click(screen.getByTestId('devices-bulk-disconnect'));
    const body = await screen.findByTestId('devices-bulk-confirm-body', {}, { timeout: 5000 });
    expect(body.textContent).toContain('3 devices');
    fireEvent.click(screen.getByTestId('devices-bulk-confirm-confirm'));

    const result = await screen.findByTestId('devices-bulk-result', {}, { timeout: 5000 });
    expect(result.textContent).toContain('Disconnected 2 of 3');
    // the two that went fold away with the disconnected ones
    await waitFor(() => expect(screen.getByTestId('devices-disconnected-toggle').textContent).toContain('(2)'), { timeout: 5000 });
    expect(within(screen.getByTestId('devices-list')).queryByTestId('device-row-phone-a')).toBeNull();
    expect(screen.getByTestId('devices-selected-count').textContent).toBe('1 selected');
    expect(screen.getByTestId('device-row-phone-b').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('devices-bulk-disconnect').textContent).toContain('(1)');
  }, 20_000);
});

describe('#739: start this device afresh', () => {
  const SPACE = 's-user';
  const restart = vi.fn();
  const realSeams = { ...afreshSeams };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    restart.mockClear();
    afreshSeams.restart = restart;
  });
  afterEach(() => {
    Object.assign(afreshSeams, realSeams);
    vi.restoreAllMocks();
  });

  const devices = { 'GET /me/devices': () => [{ ...otherDevice, id: getDeviceId(), platform: 'web', name: 'Kitchen tablet' }] };

  async function onDevices(api: Record<string, (body: unknown, url: URL) => unknown> = devices) {
    const app = renderAppAsUser('/devices', { api });
    await screen.findByTestId('screen-devices', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('device-this')).toBeTruthy(), { timeout: 5000 });
    return app;
  }

  const inStore = async <T,>(read: (db: MunniDB) => Promise<T>): Promise<T> => {
    const db = new MunniDB(USER_TEST_DB);
    try {
      return await read(db);
    } finally {
      db.close();
    }
  };

  it('a device whose changes are all on the server is emptied and started again; what only it knows stays', async () => {
    const pushed: { entity: string; fields: Record<string, unknown> }[] = [];
    await onDevices({
      ...devices,
      [`POST /sync/${SPACE}/push`]: (body) => {
        pushed.push(...(body as { ops: typeof pushed }).ops);
        return { lastSeq: 0 };
      },
    });
    await inStore((db) => db.meta.put({ key: 'tipsDisabled', value: true }));

    fireEvent.click(screen.getByTestId('devices-afresh-open'));
    await screen.findByTestId('afresh-ready', {}, { timeout: 5000 });
    expect(screen.queryByTestId('afresh-go-lose')).toBeNull();
    fireEvent.click(screen.getByTestId('afresh-go'));

    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(await inStore((db) => db.spaces.count())).toBe(0);
    expect(await inStore((db) => db.outbox.count())).toBe(0);
    expect(await inStore((db) => db.meta.get(`syncCursor_${SPACE}`))).toBeUndefined();
    expect((await inStore((db) => db.meta.get('tipsDisabled')))?.value).toBe(true);
    // the history line left with the last round, naming the device
    expect(pushed.filter((op) => op.entity === 'activity').map((op) => [op.fields.kind, op.fields.detail])).toContainEqual(['deviceAfresh', 'Kitchen tablet']);
  }, 20_000);

  it('the sync banner of a fault on this device leads here; changes the server does not have are named, and only the losing button goes on', async () => {
    renderAppAsUser('/home');
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await inStore((db) => db.meta.put({ key: `parkedOps_${SPACE}`, value: [{ opId: 'p1' }, { opId: 'p2' }] }));
    vi.spyOn(DexieBackend.prototype, 'spaceIdsOf').mockRejectedValue(new DOMException('Unable to open cursor', 'UnknownError'));
    window.dispatchEvent(new Event('online'));

    const banner = await screen.findByTestId('offline-banner', {}, { timeout: 5000 });
    await waitFor(() => expect(banner.getAttribute('data-reason')).toBe('device-fault'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('offline-banner-afresh'));

    const note = await screen.findByTestId('afresh-unsent', {}, { timeout: 5000 });
    expect(note.textContent).toMatch(/the server does not have: [2-9]\d*\./);
    expect(screen.queryByTestId('afresh-go')).toBeNull();
    fireEvent.click(screen.getByTestId('afresh-go-lose'));

    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(await inStore((db) => db.spaces.count())).toBe(0);
    // what the server refused is the device's own: it is offered again
    expect((await inStore((db) => db.meta.get(`parkedOps_${SPACE}`)))?.value).toHaveLength(2);
  }, 20_000);

  it('#739: a phone says when its database was last found whole, and that it was rebuilt; a browser says nothing', async () => {
    const app = await onDevices();
    expect(screen.queryByTestId('devices-store')).toBeNull();
    app.unmount();

    const phone = await FakePhone.make();
    phone.install();
    try {
      const day = 24 * 3_600_000;
      localStorage.setItem(`munni_store:${USER_TEST_DB}`, JSON.stringify({ checkedAt: Date.now() - day, repairs: [{ at: Date.now() - 2 * day, reason: 'damaged', from: 'server', changes: 0 }] }));
      await onDevices();
      expect(screen.getByTestId('devices-store').textContent).toBe('munni’s data on this phone is in an encrypted database, last checked yesterday. It was damaged and rebuilt 2 days ago.');
    } finally {
      cleanup();
      FakePhone.remove();
    }
  }, 30_000);

  it('a device that cannot sync right now is not emptied: the sheet says why, checks again, and back leaves it', async () => {
    const server = { online: true };
    const app = await onDevices({
      ...devices,
      'GET /sync/heads': () => (server.online ? [{ spaceId: SPACE, latestSeq: 1 }] : Promise.reject(new TypeError('Failed to fetch'))),
    });
    server.online = false;

    fireEvent.click(screen.getByTestId('devices-afresh-open'));
    await screen.findByTestId('afresh-unreachable', {}, { timeout: 5000 });
    expect(app.router.state.location.search).toEqual({ afresh: true });
    expect(screen.queryByTestId('afresh-go')).toBeNull();
    expect(screen.queryByTestId('afresh-go-lose')).toBeNull();

    server.online = true;
    fireEvent.click(screen.getByTestId('afresh-retry'));
    await screen.findByTestId('afresh-ready', {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('afresh-cancel'));
    await waitFor(() => expect(app.router.state.location.search).toEqual({}), { timeout: 5000 });
    expect(restart).not.toHaveBeenCalled();
    expect(await inStore((db) => db.spaces.count())).toBe(1);
  }, 20_000);
});
