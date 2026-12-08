// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readSessionIdentity } from '@/app/session';
import { MunniDB } from '@/db/schema';
import { USER_TEST_DB, renderApp, renderAppAsUser } from '@/test/harness';
import { Avatar } from './ProfileScreen';

// demo identity is fully local: profile edits must not touch the network
const fetchSpy = vi.fn(() => Promise.reject(new Error('network disabled in test')));

// happy-dom has no canvas; the downscaler is covered by lib/image.test.ts
const FAKE_PHOTO = 'data:image/jpeg;base64,ZmFrZQ==';
vi.mock('@/lib/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/image')>()),
  downscaleImage: vi.fn(async () => FAKE_PHOTO),
}));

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
    expect(JSON.parse(localStorage.getItem('munni_offline_profiles') ?? '[]')).toHaveLength(0);
    expect(localStorage.getItem('munni_session')).toBeNull();
  }, 15_000);
});

describe('ProfileScreen (user identity, scripted server)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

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
    expect(screen.getByTestId('profile-copy-id').textContent).toContain('uid-123');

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
    await screen.findByText('Saved');
    expect(screen.queryByTestId('profile-save-refused')).toBeNull();
  }, 15_000);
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
