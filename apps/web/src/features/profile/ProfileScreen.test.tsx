// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readSessionIdentity } from '@/app/session';
import { MunniDB } from '@/db/schema';
import { refuseMeta } from '@/test/refusedWrites';
import { USER_TEST_DB, renderApp, renderAppAsUser } from '@/test/harness';
import { saveProfile } from '@/application/profileSync';
import { Avatar } from './ProfileScreen';

// demo identity is fully local: profile edits must not touch the network
const fetchSpy = vi.fn(() => Promise.reject(new Error('network disabled in test')));

// happy-dom has no canvas; the downscaler is covered by lib/image.test.ts
const FAKE_PHOTO = 'data:image/jpeg;base64,ZmFrZQ==';
vi.mock('@/lib/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/image')>()),
  downscaleImage: vi.fn(async () => FAKE_PHOTO),
}));

const wipe = vi.hoisted(() => ({ fails: false }));
vi.mock('@/app/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/data')>();
  return {
    ...actual,
    destroyIdentityData: vi.fn(async (...args: Parameters<typeof actual.destroyIdentityData>) => {
      if (wipe.fails) {
        wipe.fails = false;
        throw new Error('device copy stayed');
      }
      return actual.destroyIdentityData(...args);
    }),
  };
});

describe('ProfileScreen (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    vi.stubGlobal('fetch', fetchSpy);
    fetchSpy.mockClear();
  });

  it('opens from the global settings header row (profile moved there — it is global)', async () => {
    renderApp('/settings/global');
    fireEvent.click(await screen.findByTestId('settings-profile-row'));
    expect(await screen.findByTestId('screen-profile')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('saves name + avatar locally and shows them back in settings', async () => {
    const first = renderApp('/profile');
    const name = await screen.findByTestId('profile-name');
    await waitFor(() => expect((name as HTMLInputElement).value).toBe('Demo'));

    fireEvent.change(name, { target: { value: 'Okkes' } });
    fireEvent.click(screen.getByTestId('profile-avatar-cat'));
    fireEvent.click(screen.getByTestId('profile-save'));
    await screen.findByText('Saved');
    first.unmount(); // release the db before mounting a fresh app

    renderApp('/settings/global');
    await waitFor(() => expect(screen.getByTestId('settings-profile-row').textContent).toContain('Okkes'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('an uploaded photo replaces the preset, survives a save and renders as an image', async () => {
    const first = renderApp('/profile');
    await screen.findByTestId('profile-photo-upload');
    // #160: the webcam door is desktop-only — absent on the phone viewport
    expect(screen.queryByTestId('profile-photo-webcam')).toBeNull();

    const file = new File(['x'], 'me.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('profile-photo-input'), { target: { files: [file] } });
    await waitFor(() => {
      expect((screen.getAllByTestId('profile-avatar')[0] as HTMLImageElement).src).toBe(FAKE_PHOTO);
    });

    fireEvent.click(screen.getByTestId('profile-save'));
    await screen.findByText('Saved');
    first.unmount();

    renderApp('/profile');
    await waitFor(() => {
      expect((screen.getAllByTestId('profile-avatar')[0] as HTMLImageElement).src).toBe(FAKE_PHOTO);
    });
    expect(fetchSpy).not.toHaveBeenCalled(); // demo: photo stays on the device
  });
});

describe('ProfileScreen (offline identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal('fetch', fetchSpy);
    fetchSpy.mockClear();
  });

  it('deletes the profile AND its data from the danger card (moved off the chooser)', async () => {
    const first = renderApp('/login', { signedIn: false });
    fireEvent.click(await screen.findByTestId('login-offline-btn'));
    fireEvent.click(await screen.findByTestId('offline-continue'));
    fireEvent.change(await screen.findByTestId('offline-name'), { target: { value: 'Okkes' } });
    fireEvent.click(screen.getByTestId('offline-create'));
    await screen.findByTestId('screen-onboarding');
    fireEvent.click(screen.getByTestId('onboarding-save'));
    fireEvent.click(await screen.findByTestId('onboarding-lock-later'));
    await screen.findByTestId('screen-home');
    const identity = readSessionIdentity();
    first.unmount();

    // stay signed in AS THE OFFLINE PROFILE: renderApp's default demo login would replace it
    renderApp('/profile', { identity: identity ?? undefined });
    fireEvent.click(await screen.findByTestId('settings-delete-profile'));
    fireEvent.click(await screen.findByTestId('offline-delete-confirm'));
    await screen.findByTestId('screen-login');
    // the sign-out removes the page under the confirm sheet: the sign-in screen may stand before the store is gone
    await waitFor(() => expect(JSON.parse(localStorage.getItem('munni_offline_profiles') ?? '[]')).toHaveLength(0));
    expect(localStorage.getItem('munni_session')).toBeNull();
  }, 15_000);
});

describe('ProfileScreen (user identity, scripted server)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('an account the server deleted whose device copy could not be cleared at once is cleared by the sign-in screen', async () => {
    renderAppAsUser('/profile', {
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null }),
        'DELETE /me': () => ({ deleted: true }),
      },
    });
    wipe.fails = true;
    fireEvent.click(await screen.findByTestId('settings-delete-account'));
    fireEvent.change(await screen.findByTestId('delete-account-input'), { target: { value: 'delete' } });
    fireEvent.click(screen.getByTestId('delete-account-confirm'));

    expect(await screen.findByTestId('screen-login')).toBeTruthy();
    await waitFor(async () => {
      const dbs = await indexedDB.databases();
      expect(dbs.some((d) => d.name === USER_TEST_DB)).toBe(false);
    });
    expect(wipe.fails).toBe(false);
  }, 15_000);

  it('loads the server profile, shows the copyable id, and PUTs on save', async () => {
    const puts: unknown[] = [];
    renderAppAsUser('/profile', {
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null }),
        'PUT /me': (body) => {
          puts.push(body);
          return { userId: 'uid-123', displayName: 'New Name', picture: null };
        },
      },
    });

    const name = await screen.findByTestId('profile-name');
    await waitFor(() => expect((name as HTMLInputElement).value).toBe('Server Name'));
    // the name may stand there from this device's copy already; the id comes with the account's answer alone
    await waitFor(() => expect(screen.getByTestId('profile-copy-id').textContent).toContain('uid-123'));

    fireEvent.change(name, { target: { value: 'New Name' } });
    fireEvent.click(screen.getByTestId('profile-save'));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ displayName: 'New Name' });
  }, 15_000);

  it('a save the server refuses is not saved: the form says so, stays a draft, and the device keeps what the server has', async () => {
    renderAppAsUser('/profile', {
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null }),
        'PUT /me': () => new Response(JSON.stringify({ errors: { Picture: ['too long'] } }), { status: 400 }),
      },
    });
    const name = await screen.findByTestId('profile-name');
    await waitFor(() => expect((name as HTMLInputElement).value).toBe('Server Name'));

    fireEvent.change(name, { target: { value: 'New Name' } });
    fireEvent.click(screen.getByTestId('profile-save'));
    expect(await screen.findByTestId('profile-save-refused')).toBeTruthy();
    expect(screen.queryByText('Saved')).toBeNull();

    const db = new MunniDB(USER_TEST_DB);
    expect((await db.meta.get('profile'))?.value).toMatchObject({ name: 'Server Name' });
    db.close();

    fireEvent.click(screen.getByTestId('profile-back'));
    expect(await screen.findByTestId('screen-discard')).toBeTruthy();
  }, 15_000);

  it('a server that cannot be reached does not hold the save up — the device keeps the edit', async () => {
    renderAppAsUser('/profile', {
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null }),
        'PUT /me': () => {
          throw new TypeError('Failed to fetch');
        },
      },
    });
    const name = await screen.findByTestId('profile-name');
    await waitFor(() => expect((name as HTMLInputElement).value).toBe('Server Name'));

    fireEvent.change(name, { target: { value: 'New Name' } });
    fireEvent.click(screen.getByTestId('profile-save'));
    await screen.findByText('Saved locally');
    expect(screen.getByTestId('profile-save-local').textContent).toBe('Saved locally, waiting to sync.');
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.queryByTestId('profile-save-refused')).toBeNull();
  }, 15_000);

  it('an edit the server did not get stays marked to send, and reopening the profile does not bring the old values back', async () => {
    const first = renderAppAsUser('/profile', {
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null, country: 'NL', displayCurrency: null }),
        'PUT /me': () => new Response(null, { status: 503 }),
      },
    });
    const name = await screen.findByTestId('profile-name');
    await waitFor(() => expect((name as HTMLInputElement).value).toBe('Server Name'));
    fireEvent.change(name, { target: { value: 'Train Name' } });
    fireEvent.click(screen.getByTestId('profile-avatar-cat'));
    fireEvent.click(screen.getByTestId('profile-save'));
    await screen.findByText('Saved locally');

    const db = new MunniDB(USER_TEST_DB);
    expect((await db.meta.get('profilePending'))?.value).toMatchObject({ displayName: 'Train Name', picture: 'cat|#E67E22' });
    db.close();
    first.unmount();
    cleanup();

    renderAppAsUser('/profile', {
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null, country: 'NL', displayCurrency: null }),
        'PUT /me': () => new Response(null, { status: 503 }),
      },
    });
    const again = await screen.findByTestId('profile-name');
    await waitFor(() => expect(screen.getByTestId('profile-copy-id').textContent).toContain('uid-123'));
    expect((again as HTMLInputElement).value).toBe('Train Name');
    const reopened = new MunniDB(USER_TEST_DB);
    expect((await reopened.meta.get('profile'))?.value).toMatchObject({ name: 'Train Name', picture: 'cat|#E67E22' });
    reopened.close();
  }, 15_000);

  it('the marked edit is sent again when the connection returns, and the mark goes once the server took it', async () => {
    const seed = new MunniDB(USER_TEST_DB);
    await seed.meta.put({ key: 'profile', value: { name: 'Train Name', country: 'NL' } });
    await seed.meta.put({ key: 'profilePending', value: { displayName: 'Train Name', country: 'NL', displayCurrency: '' } });
    seed.close();
    const puts: unknown[] = [];
    renderAppAsUser('/profile', {
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null }),
        'PUT /me': (body) => {
          puts.push(body);
          if (puts.length === 1) throw new TypeError('Failed to fetch');
          return { userId: 'uid-123', displayName: 'Train Name', picture: null, country: 'NL', displayCurrency: null };
        },
      },
    });
    await waitFor(() => expect(puts).toHaveLength(1));
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({ displayName: 'Train Name', country: 'NL', displayCurrency: '' });
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => expect(await db.meta.get('profilePending')).toBeUndefined());
    expect((await db.meta.get('profile'))?.value).toMatchObject({ name: 'Train Name' });
    db.close();
  }, 15_000);

  it('a marked edit the server refuses is not sent for ever: the mark goes and the device takes what the server has', async () => {
    const seed = new MunniDB(USER_TEST_DB);
    await seed.meta.put({ key: 'profile', value: { name: 'Way Too Long Name' } });
    await seed.meta.put({ key: 'profilePending', value: { displayName: 'Way Too Long Name' } });
    seed.close();
    const puts: unknown[] = [];
    renderAppAsUser('/settings/global', {
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null }),
        'PUT /me': (body) => {
          puts.push(body);
          return new Response(JSON.stringify({ errors: { DisplayName: ['too long'] } }), { status: 400 });
        },
      },
    });
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => expect(await db.meta.get('profilePending')).toBeUndefined());
    await waitFor(async () => expect((await db.meta.get('profile'))?.value).toMatchObject({ name: 'Server Name' }));
    db.close();
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(screen.getByTestId('settings-profile-row').textContent).toContain('Server Name'));
    expect(puts).toHaveLength(1);
  }, 15_000);

  it('offers a rate to type for a currency the ECB does not publish, and keeps it on the device', async () => {
    const db = new MunniDB(USER_TEST_DB);
    await db.accounts.put({ id: 'acc-peso', spaceId: 'sp-peso', deleted: 0, name: 'Peso wallet', currency: 'ARS' } as never);
    db.close();
    const asked: string[] = [];
    renderAppAsUser('/profile', {
      spaces: [{ id: 'sp-peso', name: 'Pesos' }],
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null }),
        // the server answers without the peso: the ECB publishes none
        'GET /rates/range': (_body, url) => {
          asked.push(url.searchParams.get('currencies') ?? '');
          return { source: 'ECB', base: 'EUR', days: [] };
        },
      },
    });

    const rate = await screen.findByTestId('manual-rate-ARS-EUR');
    expect(asked[0]).toBe('ARS');
    expect(screen.getByText(/The ECB publishes no rate/)).toBeTruthy();
    expect((rate as HTMLInputElement).placeholder).toBe('0.00');
    fireEvent.change(rate, { target: { value: '0,001' } });
    fireEvent.blur(rate);
    await waitFor(async () => {
      const kept = new MunniDB(USER_TEST_DB);
      const value = (await kept.meta.get('fxManualRates'))?.value;
      kept.close();
      expect(value).toEqual({ 'ARS>EUR': 0.001 });
    });
  }, 15_000);

  it('a typed rate the device cannot store holds the page; a text that is no rate says so', async () => {
    const db = new MunniDB(USER_TEST_DB);
    await db.accounts.put({ id: 'acc-peso', spaceId: 'sp-peso', deleted: 0, name: 'Peso wallet', currency: 'ARS' } as never);
    const { router } = renderAppAsUser('/profile', {
      spaces: [{ id: 'sp-peso', name: 'Pesos' }],
      api: {
        'GET /me': () => ({ userId: 'uid-123', displayName: 'Server Name', picture: null }),
        'GET /rates/range': () => ({ source: 'ECB', base: 'EUR', days: [] }),
      },
    });
    const rate = (await screen.findByTestId('manual-rate-ARS-EUR')) as HTMLInputElement;
    fireEvent.change(rate, { target: { value: '1.2.3' } });
    expect(screen.getByTestId('manual-rate-ARS-EUR-unusable').textContent).toBe('This can’t be read as a rate.');

    fireEvent.change(rate, { target: { value: '0.004321' } });
    expect(screen.queryByTestId('manual-rate-ARS-EUR-unusable')).toBeNull();
    const mend = refuseMeta('fxManualRates');
    await act(async () => void router.navigate({ to: '/home' }));
    expect(await screen.findByTestId('manual-rate-ARS-EUR-failed')).toBeTruthy();
    expect(rate.value).toBe('0.004321');
    mend();
    fireEvent.click(screen.getByTestId('manual-rate-ARS-EUR-failed-retry'));
    await screen.findByTestId('screen-home');
    expect((await db.meta.get('fxManualRates'))?.value).toEqual({ 'ARS>EUR': 0.004321 });
    db.close();
  }, 20_000);
});

describe('a profile typed into before the account answers', () => {
  const value = (): string => (screen.getByTestId('profile-name') as HTMLInputElement).value;
  const account = { userId: 'uid-123', displayName: 'Server Name', picture: 'cat|#E67E22', country: 'BE', displayCurrency: 'USD' };

  /** the account's answer to GET /me, given only when the test says so */
  const heldAnswer = () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    return { answer: () => act(async () => answer()), get: () => held.then(() => account) };
  };

  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    const seed = new MunniDB(USER_TEST_DB);
    await seed.meta.put({ key: 'profile', value: { name: 'Device Name', country: 'DE' } });
    seed.close();
  });

  it('shows this device’s copy at once, keeps the name typed meanwhile, and takes the rest from the answer', async () => {
    const me = heldAnswer();
    renderAppAsUser('/profile', { api: { 'GET /me': me.get } });
    await waitFor(() => expect(screen.getByTestId('profile-country').textContent).toContain('Germany'));
    expect(value()).toBe('Device Name');
    fireEvent.change(screen.getByTestId('profile-name'), { target: { value: 'New Name' } });
    await me.answer();
    await waitFor(() => expect(screen.getByTestId('profile-country').textContent).toContain('Belgium'));
    expect(screen.getByTestId('profile-display-currency').textContent).toContain('USD');
    expect(value()).toBe('New Name');
  }, 15_000);

  it('a save made before the answer sends only what was changed, and the answer does not take it back', async () => {
    const me = heldAnswer();
    const puts: unknown[] = [];
    renderAppAsUser('/profile', {
      api: {
        'GET /me': me.get,
        'PUT /me': (body) => {
          puts.push(body);
          return { ...account, displayName: 'New Name' };
        },
      },
    });
    await waitFor(() => expect(value()).toBe('Device Name'));
    fireEvent.change(screen.getByTestId('profile-name'), { target: { value: 'New Name' } });
    fireEvent.click(screen.getByTestId('profile-save'));
    await screen.findByText('Saved');
    expect(puts).toEqual([{ displayName: 'New Name' }]);
    await me.answer();
    await waitFor(() => expect(screen.getByTestId('profile-country').textContent).toContain('Belgium'));
    expect(value()).toBe('New Name');
    fireEvent.click(screen.getByTestId('profile-back'));
    expect(screen.queryByTestId('screen-discard')).toBeNull();
  }, 15_000);
});

describe('saveProfile — a device that cannot keep the edit', () => {
  it('says it could not be saved and sends nothing', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const store = {
      metaGet: vi.fn(async () => undefined),
      metaPut: vi.fn(async () => {
        throw new Error('QuotaExceededError');
      }),
      metaDelete: vi.fn(async () => undefined),
    };
    expect(await saveProfile(store, { displayName: 'New Name' }, { send: true })).toBe('failed');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Avatar — a preset another person wrote', () => {
  it('wears the preset colour only when it is a plain colour, so nothing in it is ever fetched', () => {
    render(<Avatar picture="cat|#E67E22" />);
    expect(screen.getByTestId('profile-avatar').getAttribute('style')).toContain('#E67E22');
    cleanup();

    render(<Avatar picture="cat|url(https://tracker.example/p.png) 0 0 / 1px #0000" />);
    const style = screen.getByTestId('profile-avatar').getAttribute('style') ?? '';
    expect(style).not.toContain('url(');
    expect(style).not.toContain('tracker.example');
  });
});
