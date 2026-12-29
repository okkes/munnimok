// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TEST_DB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { refuseMeta, refuseWrites } from '@/test/refusedWrites';
import { openBackup } from '@/application/backupFile';
import * as platform from '@/lib/platform';
import { hashPin, readLockConfig, writeLockConfig } from '@/features/lock/lock';
import { resetApiCapabilitiesCache } from '@/lib/api';
import { useSession } from '@/app/session';
import { openAccountSecurity } from '@/features/auth/accountPage';

// the row leaves the app for the sign-in service's page: here only that it asks to
vi.mock('@/features/auth/accountPage', () => ({ openAccountSecurity: vi.fn(async () => {}) }));

const tapKeys = (...keys: string[]) => {
  for (const k of keys) fireEvent.click(screen.getByTestId(`lock-key-${k}`));
};

describe('SettingsScreen (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('the global door opens the global settings screen', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-global-row'));
    expect(await screen.findByTestId('screen-settings-global')).toBeTruthy();
  });

  it('the space header card opens space settings', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-space-row'));
    expect(await screen.findByTestId('screen-space-settings')).toBeTruthy();
  });

  it('currency is its own setting: the sheet applies the pick immediately and shows it on the row', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    await waitFor(() => expect(screen.getByTestId('settings-currency-value').textContent).toBe('EUR'));
    fireEvent.click(screen.getByTestId('settings-currency-row'));
    await screen.findByTestId('space-currency-TRY');
    // the sheet takes no pick until it knows whether the space keeps amounts
    await waitFor(() => expect((screen.getByTestId('space-currency-TRY') as HTMLButtonElement).disabled).toBe(false), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('space-currency-TRY'));
    await waitFor(() => expect(screen.getByTestId('settings-currency-value').textContent).toBe('TRY'), {
      timeout: 5000,
    });
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const space = (await db.spaces.toArray()).find((s) => s.deleted === 0);
      expect(space?.currency).toBe('TRY');
    });
    db.close();
  });

  it('the space\'s currency is fixed once a budget is kept in it, and the sheet says why', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    await waitFor(() => expect(screen.getByTestId('settings-currency-value').textContent).toBe('EUR'));
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { DEMO_SPACE_ID } = await import('@/db/seed');
    const db = new MunniDB('munni_demo');
    await new Repo(new DexieBackend(db), new HlcClock('fixed'), { trackOutbox: false }).upsert('budget', DEMO_SPACE_ID, 'b-fixed', { catIds: ['groceries'], amountCents: 40_000 });
    db.close();
    cleanup();
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(await screen.findByTestId('settings-currency-row'));
    expect((await screen.findByTestId('space-currency-fixed')).textContent).toMatch(/budgets/);
    expect((screen.getByTestId('space-currency-TRY') as HTMLButtonElement).disabled).toBe(true);
  });

  it('history start stages as a draft with counted impact; Apply commits (arc 5)', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(await screen.findByTestId('settings-history-row'));
    fireEvent.change(await screen.findByTestId('space-history-start'), { target: { value: '2026-01-01' } });
    const impact = await screen.findByTestId('space-history-impact');
    expect(impact).toBeTruthy();
    fireEvent.click(screen.getByTestId('space-history-apply'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(
      async () => {
        const space = (await db.spaces.toArray()).find((s) => s.deleted === 0);
        expect(space?.historyStartDate).toBe('2026-01-01');
      },
      { timeout: 5000 },
    );
    db.close();
  });

  it('a history start the device cannot store stays in its sheet, which says so; Apply tries again', async () => {
    renderApp('/settings');
    fireEvent.click(await screen.findByTestId('settings-history-row'));
    fireEvent.change(await screen.findByTestId('space-history-start'), { target: { value: '2026-01-01' } });
    await screen.findByTestId('space-history-impact');
    const mend = refuseWrites('space');
    fireEvent.click(screen.getByTestId('space-history-apply'));
    expect((await screen.findByTestId('space-history-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect((screen.getByTestId('space-history-start') as HTMLInputElement).value).toBe('2026-01-01');
    await mend();
    fireEvent.click(screen.getByTestId('space-history-apply'));
    await waitFor(() => expect(screen.queryByTestId('space-history-impact')).toBeNull());
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    expect((await db.spaces.get('demo_space'))?.historyStartDate).toBe('2026-01-01');
    db.close();
  });

  it('demo sign-out returns to the login screen and wipes the demo db', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-signout'));
    expect(await screen.findByTestId('screen-login')).toBeTruthy();
    expect(localStorage.getItem('munni_session')).toBeNull();
    await waitFor(async () => {
      const dbs = await indexedDB.databases();
      expect(dbs.some((d) => d.name === 'munni_demo')).toBe(false);
    });
  });
});

describe('GlobalSettingsScreen (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('the demo identity gets the device-level rows: appearance, language, accounts, tips and the app lock', async () => {
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');
    for (const id of ['settings-theme-toggle', 'settings-language-row', 'settings-accounts-row', 'settings-tips-toggle', 'settings-lock-toggle']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    // no sign-in, so no second step to set up
    expect(screen.queryByTestId('settings-security-row')).toBeNull();
  });

  it('appearance: the segments pin light or dark, the row cycles light → dark → follow-device', async () => {
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');
    const pressed = (id: string) => screen.getByTestId(id).getAttribute('aria-pressed');
    expect(pressed('settings-theme-auto')).toBe('true');
    fireEvent.click(screen.getByTestId('settings-theme-dark'));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(pressed('settings-theme-dark')).toBe('true');
    fireEvent.click(screen.getByTestId('settings-theme-light'));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(pressed('settings-theme-light')).toBe('true');
    fireEvent.click(screen.getByTestId('settings-theme-auto'));
    expect(pressed('settings-theme-auto')).toBe('true');

    fireEvent.click(screen.getByTestId('settings-theme-toggle'));
    expect(pressed('settings-theme-light')).toBe('true');
    fireEvent.click(screen.getByTestId('settings-theme-toggle'));
    expect(pressed('settings-theme-dark')).toBe('true');
    expect(document.documentElement.dataset.theme).toBe('dark');
    fireEvent.click(screen.getByTestId('settings-theme-toggle'));
    expect(pressed('settings-theme-auto')).toBe('true');
    // a direct segment pick lands where it points, never one step along the row's cycle
    fireEvent.click(screen.getByTestId('settings-theme-dark'));
    expect(pressed('settings-theme-dark')).toBe('true');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('language sheet switches the UI language and persists it', async () => {
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');
    fireEvent.click(screen.getByTestId('settings-language-row'));
    fireEvent.click(await screen.findByTestId('lang-option-nl'));
    await waitFor(() => expect(screen.getByTestId('screen-settings-global').textContent).toContain('Algemene instellingen'));
  });

  it('navigates to accounts from its row', async () => {
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');
    fireEvent.click(screen.getByTestId('settings-accounts-row'));
    expect(await screen.findByTestId('screen-accounts')).toBeTruthy();
  });

  it('hide-tips removes the question marks and nudges everywhere (user request)', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    expect(await screen.findByTestId('help-btn-home')).toBeTruthy();

    cleanup();
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');
    fireEvent.click(screen.getByTestId('settings-tips-toggle'));
    await waitFor(() => expect(screen.getByTestId('settings-tips-state').textContent).toBe('ON'));

    cleanup();
    renderApp('/home');
    await screen.findByTestId('screen-home');
    // the help button and the install hint read one meta flag via separate live queries: under load one trails, so wait for both
    await waitFor(() => {
      expect(screen.queryByTestId('help-btn-home')).toBeNull();
      expect(screen.queryByTestId('install-hint')).toBeNull();
    });
  }, 15_000);

  it('a tips switch the device cannot store stands as it was and the page says so', async () => {
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');
    const mend = refuseMeta('tipsDisabled');
    fireEvent.click(screen.getByTestId('settings-tips-toggle'));
    expect((await screen.findByTestId('settings-tips-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(screen.getByTestId('settings-tips-state').textContent).toBe('OFF');
    mend();
    fireEvent.click(screen.getByTestId('settings-tips-toggle'));
    await waitFor(() => expect(screen.getByTestId('settings-tips-state').textContent).toBe('ON'));
    expect(screen.queryByTestId('settings-tips-failed')).toBeNull();
  }, 15_000);

  it('app lock setup: mismatch is rejected, matching PINs arm the lock, toggle disarms', async () => {
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');

    fireEvent.click(screen.getByTestId('settings-lock-toggle'));
    fireEvent.change(await screen.findByTestId('lock-setup-pin'), { target: { value: '1234' } });
    fireEvent.change(screen.getByTestId('lock-setup-pin2'), { target: { value: '9999' } });
    fireEvent.click(screen.getByTestId('lock-setup-save'));
    expect(await screen.findByTestId('lock-setup-error')).toBeTruthy();

    fireEvent.change(screen.getByTestId('lock-setup-pin2'), { target: { value: '1234' } });
    fireEvent.click(screen.getByTestId('lock-timeout-300'));
    fireEvent.click(screen.getByTestId('lock-setup-save'));
    await waitFor(() => {
      const config = readLockConfig();
      expect(config?.timeoutSec).toBe(300);
      expect(config?.pinHash).toMatch(/^[0-9a-f]{64}$/); // hashed, never the raw pin
    });

    fireEvent.click(screen.getByTestId('settings-lock-toggle'));
    await screen.findByTestId('pin-challenge-sheet');
    expect(readLockConfig()).not.toBeNull();
    tapKeys('9', '9', '9', '9', '9', '9', '9', '9');
    expect(await screen.findByTestId('lock-pin-error')).toBeTruthy();
    expect(readLockConfig()).not.toBeNull();
    tapKeys('1', '2', '3', '4');
    await waitFor(() => expect(readLockConfig()).toBeNull());
    expect(screen.getByTestId('settings-lock-state').textContent).toBe('OFF');
  }, 15_000);

  it('#530: switching the app lock off asks the phone’s biometric first, as opening the app does; a cancel keeps the lock', async () => {
    const verifyIdentity = vi.fn().mockRejectedValue(new Error('cancelled'));
    vi.stubGlobal('Capacitor', { Plugins: { NativeBiometric: { verifyIdentity } } });
    try {
      renderApp('/settings/global');
      await screen.findByTestId('screen-settings-global');
      writeLockConfig({ enabled: true, biometricKind: 'native', pinSalt: 's', pinHash: await hashPin('1234', 's'), timeoutSec: 60 });
      cleanup();
      renderApp('/settings/global');
      fireEvent.click(await screen.findByTestId('settings-lock-toggle'));
      await screen.findByTestId('pin-challenge-sheet');
      await waitFor(() => expect(verifyIdentity).toHaveBeenCalledTimes(1));
      expect(readLockConfig()).not.toBeNull();

      verifyIdentity.mockResolvedValue(undefined);
      fireEvent.click(screen.getByTestId('lock-unlock'));
      await waitFor(() => expect(readLockConfig()).toBeNull());
      expect(screen.getByTestId('lock-dots').getAttribute('data-length')).toBe('0');
    } finally {
      vi.unstubAllGlobals();
    }
  }, 15_000);

  it('#530: a lock shown on whose PIN is already gone turns off at once, no sheet', async () => {
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');
    writeLockConfig({ enabled: true, pinSalt: 's', pinHash: await hashPin('1234', 's'), timeoutSec: 60 });
    cleanup();
    renderApp('/settings/global');
    await waitFor(() => expect(screen.getByTestId('settings-lock-state').textContent).toBe('ON'));
    writeLockConfig(null);
    fireEvent.click(screen.getByTestId('settings-lock-toggle'));
    expect(screen.getByTestId('settings-lock-state').textContent).toBe('OFF');
    expect(screen.queryByTestId('pin-challenge-sheet')).toBeNull();
  }, 15_000);
});

describe('the backup file (an offline profile)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => vi.restoreAllMocks());

  const openSheet = async () => {
    renderApp('/settings/global', { identity: await seedOfflineProfile(async (repo) => void (await repo.upsert('account', 's-offline', 'a1', { name: 'Jar', type: 'cash', balanceCents: 1 }))) });
    const row = await screen.findByTestId('settings-backup-row');
    expect(row.textContent).toContain('No backup file saved yet');
    fireEvent.click(row);
    await screen.findByTestId('backup-sheet');
    return row;
  };
  const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });

  it('is written behind a password typed twice, opens with it again, and the row says when', async () => {
    const download = vi.spyOn(platform, 'downloadFile').mockImplementation(() => {});
    const row = await openSheet();

    type('backup-password', 'short');
    fireEvent.click(screen.getByTestId('backup-run'));
    expect((await screen.findByTestId('backup-blocker')).textContent).toContain('at least 8 characters');
    type('backup-password', 'long enough');
    type('backup-password2', 'long enougj');
    await waitFor(() => expect(screen.getByTestId('backup-blocker').textContent).toContain('not the same'));
    expect(download).not.toHaveBeenCalled();

    type('backup-password2', 'long enough');
    fireEvent.click(screen.getByTestId('backup-run'));
    await screen.findByTestId('backup-saved', {}, { timeout: 8_000 });
    const [name, file] = download.mock.calls[0];
    expect(name).toMatch(/^munni-.+\.munni$/);
    expect((await openBackup(file as File, 'long enough')).head.name).toBe('Offline tester');
    await waitFor(() => expect(row.textContent).toContain('Last saved'));
  }, 20_000);

  it('in the app: closing the phone’s own save window keeps nothing and lets the person try again', async () => {
    const drop = vi.fn(async () => {});
    const deliver = vi.fn(async (): Promise<platform.NativeShare> => 'dismissed');
    vi.spyOn(platform, 'nativeFile').mockReturnValue({ write: async () => {}, deliver, drop });
    const row = await openSheet();
    type('backup-password', 'long enough');
    type('backup-password2', 'long enough');

    fireEvent.click(screen.getByTestId('backup-run'));
    await waitFor(() => expect(drop).toHaveBeenCalledTimes(1), { timeout: 8_000 });
    await waitFor(() => expect((screen.getByTestId('backup-run') as HTMLButtonElement).disabled).toBe(false));
    expect(row.textContent).toContain('No backup file saved yet');

    deliver.mockResolvedValue('failed');
    fireEvent.click(screen.getByTestId('backup-run'));
    expect(await screen.findByTestId('backup-failed', {}, { timeout: 8_000 })).toBeTruthy();
    expect(drop).toHaveBeenCalledTimes(2);
    expect(row.textContent).toContain('No backup file saved yet');
  }, 25_000);

  it('a profile with a server behind it has no such row', async () => {
    renderApp('/settings/global');
    await screen.findByTestId('screen-settings-global');
    expect(screen.queryByTestId('settings-backup-row')).toBeNull();
  });
});

describe('Settings screens (user identity, scripted server)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    resetApiCapabilitiesCache(); // each test scripts its own /health
  });

  const installPushEnv = (registered = false) => {
    const subscription = {
      endpoint: 'https://push.example/settings',
      toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: vi.fn().mockResolvedValue(true),
    };
    const pushManager = {
      getSubscription: vi.fn().mockResolvedValue(registered ? subscription : null),
      subscribe: vi.fn().mockResolvedValue(subscription),
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ pushManager }) },
    });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: function PushManager() {} });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { requestPermission: vi.fn().mockResolvedValue('granted') },
    });
    return pushManager;
  };

  it('shows the sync card on the settings tab', async () => {
    renderAppAsUser('/settings', {
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
      },
    });
    await screen.findByTestId('settings-sync-row');
    expect(screen.getByTestId('settings-global-row')).toBeTruthy();
  }, 15_000);

  it('shows user rows; the Connections door leads to the hub — the one list of every party (#414)', async () => {
    renderAppAsUser('/settings/global', {
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: { push: false }, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
      },
    });

    await screen.findByTestId('screen-settings-global');
    expect(await screen.findByTestId('settings-friends-row')).toBeTruthy();
    expect(screen.getByTestId('settings-devices-row')).toBeTruthy();
    fireEvent.click(screen.getByTestId('settings-security-row'));
    expect(openAccountSecurity).toHaveBeenCalledWith('en');
    fireEvent.click(screen.getByTestId('settings-hub-row'));
    await screen.findByTestId('screen-connections', {}, { timeout: 5000 });
  }, 15_000);

  const pushHealth = () => ({
    status: 'ok',
    capabilities: { push: true, vapidPublicKey: 'BPtest-key_123' },
    protocol: CLIENT_PROTOCOL,
    minClientProtocol: 1,
  });

  it('#549: the space’s notifications switch registers this device the first time — the space was on already', async () => {
    const pushManager = installPushEnv();
    const registrations: unknown[] = [];
    const switches: unknown[] = [];
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'GET /me/space-notifications': () => ({ off: [] }),
        'PUT /me/space-notifications/s-user': (body) => {
          switches.push(body);
          return body;
        },
        'POST /me/push-subscriptions': (body) => {
          registrations.push(body);
          return {};
        },
      },
    });

    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('settings-push-toggle'));
    await waitFor(() => expect(registrations).toHaveLength(1));
    expect(pushManager.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }));
    expect(registrations[0]).toMatchObject({ endpoint: 'https://push.example/settings' });
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('ON'));
    expect(switches).toHaveLength(0);
  }, 15_000);

  it('a device that already holds its subscription files it with the server again when the card opens', async () => {
    installPushEnv(true);
    const registrations: unknown[] = [];
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'GET /me/space-notifications': () => ({ off: [] }),
        'POST /me/push-subscriptions': (body) => {
          registrations.push(body);
          return {};
        },
      },
    });
    // the server may have lost the device, or still know it under the account that used it before
    await waitFor(() => expect(registrations[0]).toMatchObject({ endpoint: 'https://push.example/settings' }), { timeout: 5000 });
  }, 15_000);

  it('a space’s notifications the device cannot keep the answer for stand as they were, and the row says so', async () => {
    installPushEnv(true);
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'GET /me/space-notifications': () => ({ off: [] }),
        'PUT /me/space-notifications/s-user': (body) => body,
        'POST /me/push-subscriptions': () => ({}),
      },
    });
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('ON'), { timeout: 5000 });
    const mend = refuseMeta('notifyOffSpaces');
    fireEvent.click(screen.getByTestId('settings-push-toggle'));
    await waitFor(() => expect(screen.getByTestId('settings-push-toggle').textContent).toContain('Could not save'));
    expect(screen.getByTestId('settings-push-state').textContent).toBe('ON');
    mend();
    fireEvent.click(screen.getByTestId('settings-push-toggle'));
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF'));
  }, 15_000);

  it('#549: switching a space off keeps the device registered and tells the server — and back on files the device again', async () => {
    const pushManager = installPushEnv(true);
    const switches: unknown[] = [];
    const registrations: unknown[] = [];
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'GET /me/space-notifications': () => ({ off: [] }),
        'PUT /me/space-notifications/s-user': (body) => {
          switches.push(body);
          return body;
        },
        'POST /me/push-subscriptions': (body) => {
          registrations.push(body);
          return {};
        },
      },
    });

    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('ON'), { timeout: 5000 });
    await waitFor(() => expect(registrations).toHaveLength(1));
    fireEvent.click(screen.getByTestId('settings-push-toggle'));
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF'));
    expect(switches).toEqual([{ on: false }]);
    // the device stays registered: the person's other spaces may still want it
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(registrations).toHaveLength(1);

    fireEvent.click(screen.getByTestId('settings-push-toggle'));
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('ON'));
    expect(switches).toEqual([{ on: false }, { on: true }]);
    expect(registrations).toHaveLength(2);
    expect(pushManager.subscribe).not.toHaveBeenCalled();
  }, 15_000);

  it('#549: a space switched off on another device reads off here', async () => {
    installPushEnv(true);
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'GET /me/space-notifications': () => ({ off: ['s-user'] }),
      },
    });
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF'), { timeout: 5000 });
    expect(screen.queryByTestId('settings-push-test')).toBeNull();
  }, 15_000);

  it('closing the browser’s permission question is no failure: the switch stays off and nothing claims it could not save', async () => {
    installPushEnv();
    const requestPermission = vi.fn().mockResolvedValue('default');
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'default', requestPermission } });
    renderAppAsUser('/settings', {
      api: { 'GET /health': pushHealth, 'GET /me/space-notifications': () => ({ off: [] }) },
    });
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF'), { timeout: 5000 });
    const toggle = screen.getByTestId<HTMLButtonElement>('settings-push-toggle');
    fireEvent.click(toggle);
    await waitFor(() => expect(requestPermission).toHaveBeenCalled());
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.textContent).not.toContain('Could not save');
    expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF');
  }, 15_000);

  it('a phone that refuses notifications is told so in the phone’s words — not that saving failed', async () => {
    const shell = globalThis as { Capacitor?: unknown };
    shell.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        PushNotifications: {
          requestPermissions: () => Promise.resolve({ receive: 'denied' }),
          register: () => Promise.resolve(),
          addListener: () => undefined,
        },
      },
    };
    try {
      renderAppAsUser('/settings', {
        api: { 'GET /health': pushHealth, 'GET /me/space-notifications': () => ({ off: [] }) },
      });
      await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF'), { timeout: 5000 });
      fireEvent.click(screen.getByTestId('settings-push-toggle'));
      await waitFor(() => expect(screen.getByTestId('settings-push-toggle').textContent).toContain('phone settings'), { timeout: 5000 });
      expect(screen.getByTestId('settings-push-toggle').textContent).not.toContain('Could not save');
    } finally {
      delete shell.Capacitor;
    }
  }, 15_000);

  it('a switch-on the server cannot hear says so, and the next try files the device', async () => {
    installPushEnv();
    let reachable = false;
    const registrations: unknown[] = [];
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'GET /me/space-notifications': () => ({ off: [] }),
        'POST /me/push-subscriptions': (body) => {
          if (!reachable) throw new TypeError('Failed to fetch');
          registrations.push(body);
          return {};
        },
      },
    });
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('settings-push-toggle'));
    await waitFor(() => expect(screen.getByTestId('settings-push-toggle').textContent).toContain('Could not save'), { timeout: 5000 });
    expect(screen.getByTestId('settings-push-state').textContent).toBe('OFF');

    reachable = true;
    fireEvent.click(screen.getByTestId('settings-push-toggle'));
    await waitFor(() => expect(screen.getByTestId('settings-push-state').textContent).toBe('ON'));
    expect(registrations).toHaveLength(1);
  }, 15_000);

  it('a registered device can be sent a test notification naming the space, from the row under its switch', async () => {
    installPushEnv(true);
    const tests: string[] = [];
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'GET /me/space-notifications': () => ({ off: [] }),
        'POST /me/push-subscriptions/test': (_body, url) => {
          tests.push(url.searchParams.get('spaceId') ?? '');
          return { sent: 1 };
        },
      },
    });
    fireEvent.click(await screen.findByTestId('settings-push-test', {}, { timeout: 5000 }));
    await waitFor(() => expect(tests).toEqual(['s-user']));
    await waitFor(() => expect(screen.getByTestId('settings-push-test').textContent).toContain('Sent to 1'));
  }, 15_000);

  it('a test that reaches no device while the switch reads on files this device again and asks once more', async () => {
    installPushEnv(true);
    const calls: string[] = [];
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'GET /me/space-notifications': () => ({ off: [] }),
        'POST /me/push-subscriptions': () => {
          calls.push('register');
          return {};
        },
        // the server knows no device until it is told after the first test
        'POST /me/push-subscriptions/test': () => {
          calls.push('test');
          return { sent: calls.filter((call) => call === 'test').length > 1 ? 1 : 0 };
        },
      },
    });
    fireEvent.click(await screen.findByTestId('settings-push-test', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId('settings-push-test').textContent).toContain('Sent to 1'), { timeout: 5000 });
    expect(calls.filter((call) => call === 'test')).toHaveLength(2);
    expect(calls.slice(calls.indexOf('test'), calls.lastIndexOf('test'))).toContain('register');
  }, 15_000);

  it('#549: signing out lets go of this device’s notifications', async () => {
    installPushEnv(true);
    const removed: string[] = [];
    renderAppAsUser('/settings', {
      api: {
        'GET /health': pushHealth,
        'DELETE /me/push-subscriptions': (_body, url) => {
          removed.push(url.searchParams.get('endpoint') ?? '');
          return {};
        },
      },
    });
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-signout'));
    expect(await screen.findByTestId('screen-login', {}, { timeout: 5000 })).toBeTruthy();
    expect(removed).toEqual(['https://push.example/settings']);
  }, 15_000);

  it('user sign-out keeps the local database (sync is the source of truth)', async () => {
    renderAppAsUser('/settings', {
      api: { 'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }) },
    });
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-signout'));
    expect(await screen.findByTestId('screen-login')).toBeTruthy();
    expect(useSession.getState().identity).toBeNull();
    const dbs = await indexedDB.databases();
    expect(dbs.some((d) => d.name === USER_TEST_DB)).toBe(true); // data survives
  }, 15_000);

  it('account deletion requires the typed word, calls the api and wipes the device', async () => {
    let deleted = false;
    renderAppAsUser('/profile', {
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'DELETE /me': () => {
          deleted = true;
          return { deleted: true };
        },
      },
    });
    await screen.findByTestId('screen-profile');
    fireEvent.click(await screen.findByTestId('settings-delete-account'));

    const confirm = (await screen.findByTestId('delete-account-confirm')) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('delete-account-input'), { target: { value: 'nope' } });
    expect((screen.getByTestId('delete-account-confirm') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('delete-account-input'), { target: { value: 'delete' } });
    expect((screen.getByTestId('delete-account-confirm') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('delete-account-confirm'));
    expect(await screen.findByTestId('screen-login')).toBeTruthy();
    expect(deleted).toBe(true);
    expect(useSession.getState().identity).toBeNull();
    // unlike sign-out, deletion FORGETS the device copy
    await waitFor(async () => {
      const dbs = await indexedDB.databases();
      expect(dbs.some((d) => d.name === USER_TEST_DB)).toBe(false);
    });
  }, 15_000);

  it('deleting the account lets go of this device’s notifications — the server, which erased everything, is not asked', async () => {
    const pushManager = installPushEnv(true);
    const subscription = (await pushManager.getSubscription()) as { unsubscribe: ReturnType<typeof vi.fn> };
    const asked: string[] = [];
    renderAppAsUser('/profile', {
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'DELETE /me': () => ({ deleted: true }),
        'DELETE /me/push-subscriptions': (_body, url) => {
          asked.push(url.search);
          return {};
        },
      },
    });
    await screen.findByTestId('screen-profile');
    fireEvent.click(await screen.findByTestId('settings-delete-account'));
    fireEvent.change(await screen.findByTestId('delete-account-input'), { target: { value: 'delete' } });
    fireEvent.click(screen.getByTestId('delete-account-confirm'));
    expect(await screen.findByTestId('screen-login')).toBeTruthy();
    await waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalled());
    expect(asked).toEqual([]);
  }, 15_000);

  it('#307: deletion in flight narrates the stage and refuses dismissal', async () => {
    let release: (() => void) | undefined;
    renderAppAsUser('/profile', {
      api: {
        'DELETE /me': () =>
          new Promise((resolve) => {
            release = () => resolve({ deleted: true });
          }),
      },
    });
    await screen.findByTestId('screen-profile');
    fireEvent.click(await screen.findByTestId('settings-delete-account'));
    fireEvent.change(await screen.findByTestId('delete-account-input'), { target: { value: 'delete' } });
    fireEvent.click(screen.getByTestId('delete-account-confirm'));

    const progress = await screen.findByTestId('delete-account-progress');
    expect(progress.textContent).toContain('Deleting your account on the server');
    fireEvent.keyDown(window, { key: 'Escape' });
    const note = await screen.findByTestId('sheet-busy-note');
    expect(note.textContent).toContain('still running');
    expect(screen.getByTestId('delete-account-progress')).toBeTruthy();

    release?.();
    expect(await screen.findByTestId('screen-login')).toBeTruthy();
    expect(useSession.getState().identity).toBeNull();
  }, 15_000);
});
