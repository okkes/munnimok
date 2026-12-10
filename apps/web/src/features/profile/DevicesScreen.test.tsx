// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';
import { getDeviceId } from '@/db/device';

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
