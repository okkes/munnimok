// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider } from '@tanstack/react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppRouter } from '@/app/router';
import { readSessionIdentity, useSession } from '@/app/session';
import { ThemeProvider } from '@/app/theme';
import { writeBackup } from '@/application/backupFile';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { LangProvider } from '@/i18n';
import { HlcClock } from '@/sync/hlc';
import { renderApp } from '@/test/harness';
import { setSdkError, useSdkError } from '@/test/logtoSdk';
import { personHistory } from '@/test/personHistory';
import { hasOpenSheet } from '@/ui/Sheet';
import { LogtoAppProvider } from './logto';
import { markDeviceDisconnected, wasDeviceDisconnected } from './deviceDisconnected';

// Local-first law also applies to demo/offline sign-in: zero network.
const fetchSpy = vi.fn(() => Promise.reject(new Error('network disabled in test')));

const mockCaUrl = { value: null as string | null };
const mockLogto = { value: false };
vi.mock('@/app/config', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/app/config')>();
  return {
    ...real,
    get logtoConfigured() {
      return mockLogto.value;
    },
    localCaUrl: () => mockCaUrl.value,
  };
});
// a sign-in that cannot start must SHOW on the login screen: an untrusted cert killed the discovery fetch and the button looked dead
const mockSignIn = vi.fn((_options?: unknown) => Promise.resolve());
vi.mock('@logto/react', () => ({
  Prompt: { None: 'none', Consent: 'consent', Login: 'login' },
  LogtoProvider: ({ children }: { children: unknown }) => children,
  useLogto: () => ({
    signIn: mockSignIn,
    signOut: vi.fn(),
    getAccessToken: vi.fn(async () => undefined),
    getIdTokenClaims: vi.fn(async () => undefined),
    isAuthenticated: false,
    isLoading: false,
    error: useSdkError(),
  }),
  useHandleSignInCallback: () => ({ error: undefined, isAuthenticated: false }),
}));

describe('LoginScreen', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    vi.stubGlobal('fetch', fetchSpy);
    fetchSpy.mockClear();
    mockSignIn.mockClear();
    setSdkError(undefined);
  });

  it('a sign-in that cannot start names the failure instead of dying silently (iOS cert, 2026-09-08)', async () => {
    mockLogto.value = true;
    mockCaUrl.value = 'http://ca.192-168-2-2.sslip.io/root.crt';
    mockSignIn.mockImplementationOnce(async () => setSdkError(new TypeError('Load failed')));
    try {
      renderApp('/login', { signedIn: false });
      fireEvent.click(await screen.findByTestId('login-signin-btn'));
      const err = await screen.findByTestId('login-signin-error');
      expect(err.textContent).toContain('Load failed');
      expect(err.textContent).toContain('Certificate Trust Settings');
    } finally {
      mockLogto.value = false;
      mockCaUrl.value = null;
    }
  });

  it('demo button signs in and lands on home without network calls', async () => {
    renderApp('/login', { signedIn: false });
    fireEvent.click(await screen.findByTestId('login-demo-btn'));
    expect(await screen.findByTestId('screen-home')).toBeTruthy();
    expect(readSessionIdentity()).toEqual({ kind: 'demo' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('LOCAL builds offer the trust-certificate button; everything else stays clean', async () => {
    mockCaUrl.value = null;
    const first = renderApp('/login', { signedIn: false });
    await screen.findByTestId('login-demo-btn');
    expect(screen.queryByTestId('login-trust-ca')).toBeNull();
    first.unmount();

    mockCaUrl.value = 'http://ca.192-168-2-2.sslip.io/root.crt';
    try {
      const open = vi.fn();
      vi.stubGlobal('open', open);
      renderApp('/login', { signedIn: false });
      const btn = await screen.findByTestId('login-trust-ca');
      expect(screen.getByTestId('login-trust-ca-hint')).toBeTruthy();
      fireEvent.click(btn);
      expect(open).toHaveBeenCalledWith('http://ca.192-168-2-2.sslip.io/root.crt', '_blank', 'noopener');
    } finally {
      mockCaUrl.value = null;
      vi.unstubAllGlobals();
    }
  });

  it('creates an offline profile and enters a personal space named after it', async () => {
    renderApp('/login', { signedIn: false });
    fireEvent.click(await screen.findByTestId('login-offline-btn'));
    expect(await screen.findByTestId('screen-offline-intro')).toBeTruthy();
    expect(screen.getByTestId('offline-keep-card')).toBeTruthy();
    expect(screen.getByTestId('offline-lose-card')).toBeTruthy();
    expect(screen.queryByTestId('offline-name')).toBeNull();
    fireEvent.popState(window);
    expect(screen.queryByTestId('screen-offline-intro')).toBeNull();
    fireEvent.click(screen.getByTestId('login-offline-btn'));
    fireEvent.click(screen.getByTestId('offline-continue'));
    expect(await screen.findByTestId('screen-offline-profiles')).toBeTruthy();
    const name = await screen.findByTestId('offline-name');
    fireEvent.click(screen.getByTestId('offline-create'));
    expect(await screen.findByTestId('offline-create-blocker')).toBeTruthy();
    fireEvent.change(name, { target: { value: 'Okkes' } });
    await waitFor(() => expect(screen.queryByTestId('offline-create-blocker')).toBeNull());
    fireEvent.click(screen.getByTestId('offline-create'));

    await screen.findByTestId('screen-onboarding');
    await waitFor(() => expect((screen.getByTestId('onboarding-name') as HTMLInputElement).value).toBe('Okkes'));
    fireEvent.click(screen.getByTestId('onboarding-save'));
    fireEvent.click(await screen.findByTestId('onboarding-lock-later'));
    expect(await screen.findByTestId('screen-home')).toBeTruthy();
    const identity = readSessionIdentity();
    expect(identity?.kind).toBe('offline');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a SECOND profile passes Mina’s heads-up first (arc 8)', async () => {
    localStorage.setItem('munni_offline_profiles', JSON.stringify([{ id: 'p1', name: 'Okkes', createdAt: 1 }]));
    renderApp('/login', { signedIn: false });
    fireEvent.click(await screen.findByTestId('login-offline-btn'));
    fireEvent.click(screen.getByTestId('offline-continue'));
    await screen.findByTestId('screen-offline-profiles');

    expect(screen.getByTestId('offline-profile-p1')).toBeTruthy();
    fireEvent.change(screen.getByTestId('offline-name'), { target: { value: 'Partner' } });
    fireEvent.click(screen.getByTestId('offline-create'));

    await screen.findByTestId('mina-profiles-ask');
    fireEvent.click(screen.getByTestId('mina-profiles-back'));
    await waitFor(() => expect(screen.queryByTestId('mina-profiles-ask')).toBeNull());
    expect(JSON.parse(localStorage.getItem('munni_offline_profiles')!)).toHaveLength(1);

    fireEvent.click(screen.getByTestId('offline-create'));
    await screen.findByTestId('mina-profiles-ask');
    fireEvent.click(screen.getByTestId('mina-profiles-continue'));
    await waitFor(() => {
      const profiles = JSON.parse(localStorage.getItem('munni_offline_profiles')!) as { name: string }[];
      expect(profiles.map((p) => p.name)).toEqual(['Okkes', 'Partner']);
    });
    expect(readSessionIdentity()?.kind).toBe('offline');
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 15_000);

  it('the language pill switches the UI language and persists it', async () => {
    renderApp('/login', { signedIn: false });
    fireEvent.click(await screen.findByTestId('login-lang-trigger'));
    fireEvent.click(await screen.findByTestId('login-lang-nl'));
    await waitFor(() => expect(screen.getByTestId('login-demo-btn').textContent).toContain('demo'));
    expect(localStorage.getItem('munni_lang')).toBe('nl');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('without Logto the login offers the demo and offline doors, no sign-in button', async () => {
    renderApp('/login', { signedIn: false });
    await screen.findByTestId('login-demo-btn');
    expect(screen.getByTestId('login-offline-btn')).toBeTruthy();
    expect(screen.queryByTestId('login-signin-btn')).toBeNull();
  });

  it('a device disconnected from another device is told why on arrival, and only once (#685)', async () => {
    markDeviceDisconnected();
    renderApp('/login', { signedIn: false });
    const notice = await screen.findByTestId('login-disconnected');
    expect(notice.textContent).toContain('disconnected this one, so munni’s data on it has been erased');
    expect(notice.textContent).toContain('Your account and synced data stay safe');
    expect(notice.textContent).toContain('You can sign in again here');
    // spent on arrival: the next visit has nothing to say
    expect(wasDeviceDisconnected()).toBe(false);

    fireEvent.click(screen.getByTestId('login-disconnected-done'));
    await waitFor(() => expect(screen.queryByTestId('login-disconnected')).toBeNull());
    expect(screen.getByTestId('login-demo-btn')).toBeTruthy();

    cleanup();
    renderApp('/login', { signedIn: false });
    await screen.findByTestId('login-demo-btn');
    expect(screen.queryByTestId('login-disconnected')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('the back button closes the disconnect notice like its Done (#685)', async () => {
    markDeviceDisconnected();
    renderApp('/login', { signedIn: false });
    await screen.findByTestId('login-disconnected');
    fireEvent.popState(window);
    await waitFor(() => expect(screen.queryByTestId('login-disconnected')).toBeNull());
    expect(screen.getByTestId('screen-login')).toBeTruthy();
  });

  it('an existing offline profile is offered on the next visit and keeps its data', async () => {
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

    // sign out clears the session, but local data must survive for offline profiles
    localStorage.removeItem('munni_session');
    renderApp('/login', { signedIn: false });
    fireEvent.click(await screen.findByTestId('login-offline-btn'));
    fireEvent.click(await screen.findByTestId('offline-continue'));
    const profileBtn = await screen.findByText('Okkes');
    fireEvent.click(profileBtn.closest('button')!);
    expect(await screen.findByTestId('screen-home')).toBeTruthy();
    await waitFor(() => expect(readSessionIdentity()).toEqual(identity));
    // left during Mina's welcome, before there was a space: she goes on, and the form that was filled in is not asked again
    expect(await screen.findByTestId('mina-tutorial')).toBeTruthy();
    expect(screen.queryByTestId('screen-onboarding')).toBeNull();
  });
});

describe('back on the sign-in screen with a sheet open (#825)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal('fetch', fetchSpy);
    fetchSpy.mockClear();
  });

  /** the app on a history whose back comes from the person, as the browser's own button does */
  const renderWithBack = (paths: readonly string[]) => {
    localStorage.setItem('munni_lang', 'en');
    useSession.getState().logout();
    const person = personHistory(paths);
    const router = createAppRouter(person.history);
    render(
      <LogtoAppProvider>
        <ThemeProvider>
          <LangProvider>
            <RouterProvider router={router} />
          </LangProvider>
        </ThemeProvider>
      </LogtoAppProvider>,
    );
    const entry = () => (router.history.location.state as { __TSR_index: number }).__TSR_index;
    return { entry, back: () => act(() => person.personBack()) };
  };
  const openPicker = async (entry: () => number, expected: number) => {
    fireEvent.click(await screen.findByTestId('login-lang-trigger'));
    await waitFor(() => expect(hasOpenSheet()).toBe(true));
    await waitFor(() => expect(entry()).toBe(expected));
  };

  it('back closes the language picker and the sign-in screen stays; the next back goes where it went before', async () => {
    const { entry, back } = renderWithBack(['/invite', '/login']);
    await openPicker(entry, 2);
    back();
    await waitFor(() => expect(hasOpenSheet()).toBe(false));
    expect(screen.getByTestId('screen-login')).toBeTruthy();
    expect(entry()).toBe(1);
    back();
    expect(await screen.findByTestId('screen-invite')).toBeTruthy();
  });

  it('as the first screen of a visit, back closes the picker and leaves the sign-in screen on its own entry', async () => {
    const { entry, back } = renderWithBack(['/login']);
    await openPicker(entry, 1);
    back();
    await waitFor(() => expect(hasOpenSheet()).toBe(false));
    expect(screen.getByTestId('screen-login')).toBeTruthy();
    expect(entry()).toBe(0);
  });

  it('a picked language closes the picker and takes its entry out, so one back leaves the screen', async () => {
    const { entry, back } = renderWithBack(['/invite', '/login']);
    await openPicker(entry, 2);
    fireEvent.click(screen.getByTestId('login-lang-nl'));
    await waitFor(() => expect(entry()).toBe(1));
    await waitFor(() => expect(screen.getByTestId('login-demo-btn').textContent).toContain('demo'));
    expect(localStorage.getItem('munni_lang')).toBe('nl');
    back();
    expect(await screen.findByTestId('screen-invite')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('a profile out of a backup file', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal('fetch', fetchSpy);
    fetchSpy.mockClear();
  });

  const backupFile = async (): Promise<File> => {
    const store = new DexieBackend(new MunniDB('munni_backup_source'));
    await new Repo(store, new HlcClock('old-phone'), { trackOutbox: false }).upsert('space', 's1', 's1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await store.metaPut('activeSpaceId', 's1');
    const pieces: BlobPart[] = [];
    await writeBackup(store, { name: 'Sam' }, 'long enough', 1, async (bytes) => void pieces.push(bytes as BlobPart), () => {});
    await store.destroy();
    return new File(pieces, 'munni.munni');
  };
  const openSheet = async () => {
    renderApp('/login', { signedIn: false });
    fireEvent.click(await screen.findByTestId('login-offline-btn'));
    fireEvent.click(await screen.findByTestId('offline-continue'));
    fireEvent.click(await screen.findByTestId('offline-restore'));
    await screen.findByTestId('restore-sheet');
  };

  it('back closes the sheet alone, not the step behind it', async () => {
    await openSheet();
    fireEvent.popState(window);
    expect(screen.getByTestId('screen-offline-profiles')).toBeTruthy();
    fireEvent.popState(window);
    expect(await screen.findByTestId('screen-offline-intro')).toBeTruthy();
  });

  it('a wrong password makes no profile; the right one brings it back without a network call', async () => {
    const file = await backupFile();
    await openSheet();
    fireEvent.click(screen.getByTestId('restore-run'));
    expect(await screen.findByTestId('restore-blocker')).toBeTruthy();

    fireEvent.change(screen.getByTestId('restore-file'), { target: { files: [file] } });
    fireEvent.change(screen.getByTestId('restore-password'), { target: { value: 'not it at all' } });
    fireEvent.click(screen.getByTestId('restore-run'));
    expect((await screen.findByTestId('restore-fault', {}, { timeout: 8_000 })).textContent).toContain('does not open this file');
    expect(localStorage.getItem('munni_offline_profiles')).toBeNull();

    fireEvent.change(screen.getByTestId('restore-password'), { target: { value: 'long enough' } });
    fireEvent.click(screen.getByTestId('restore-run'));
    expect(await screen.findByTestId('screen-home', {}, { timeout: 12_000 })).toBeTruthy();
    expect((JSON.parse(localStorage.getItem('munni_offline_profiles')!) as { name: string }[]).map((p) => p.name)).toEqual(['Sam']);
    expect(readSessionIdentity()?.kind).toBe('offline');
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 25_000);
});

describe('the account step (user 2026-10-07)', () => {
  beforeEach(() => {
    mockLogto.value = true;
    mockSignIn.mockClear();
    vi.stubGlobal('fetch', fetchSpy); // the sign-in button asks /health for the sign-up policy — never the real network here
  });

  it('#559: a Google account continues straight to Google, and "another account" asks Logto for credentials again', async () => {
    const { rememberLastAccount, forgetLastAccount } = await import('./lastAccount');
    rememberLastAccount('Okkes', { social: 'google' });
    try {
      renderApp('/login', { signedIn: false });
      const continueAs = await screen.findByTestId('login-signin-btn');
      // #657: Google asks which account whatever munni sends, so the button names Google, never the person
      expect(continueAs.textContent).toContain('Continue with Google');
      expect(continueAs.textContent).not.toContain('Okkes');
      fireEvent.click(continueAs);
      await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
      // Logto's own session answers at once; a signed-out one hands over to Google instead of its empty page
      expect(mockSignIn.mock.calls[0][0]).toMatchObject({ directSignIn: { method: 'social', target: 'google' } });

      fireEvent.click(screen.getByTestId('login-another-account'));
      await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(2));
      const fresh = mockSignIn.mock.calls[1][0] as { prompt?: string[]; directSignIn?: unknown };
      expect(fresh.prompt).toEqual(['login', 'consent']);
      expect(fresh.directSignIn).toBeUndefined();
    } finally {
      forgetLastAccount();
    }
  });

  it('#559: a username account finds its username filled in', async () => {
    const { rememberLastAccount, forgetLastAccount } = await import('./lastAccount');
    rememberLastAccount('Okkes', { username: 'okkes' });
    try {
      renderApp('/login', { signedIn: false });
      // a username can be handed over, so here the name is a promise the button keeps
      expect((await screen.findByTestId('login-signin-btn')).textContent).toContain('Continue as Okkes');
      fireEvent.click(await screen.findByTestId('login-signin-btn'));
      await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
      expect(mockSignIn.mock.calls[0][0]).toMatchObject({ loginHint: 'okkes' });
    } finally {
      forgetLastAccount();
    }
  });

  it('#559: a name without its way back in gets the plain sign-in — never a promise it cannot keep', async () => {
    const { forgetLastAccount } = await import('./lastAccount');
    // what builds before #559 remembered: the name alone
    localStorage.setItem('munni_last_account', JSON.stringify({ name: 'Okkes', at: 1 }));
    try {
      renderApp('/login', { signedIn: false });
      const button = await screen.findByTestId('login-signin-btn');
      expect(button.textContent).not.toContain('Okkes');
      expect(screen.queryByTestId('login-another-account')).toBeNull();
    } finally {
      forgetLastAccount();
    }
  });

  it('without a remembered name the plain sign-in stays', async () => {
    const { forgetLastAccount } = await import('./lastAccount');
    forgetLastAccount();
    renderApp('/login', { signedIn: false });
    const button = await screen.findByTestId('login-signin-btn');
    expect(button.textContent).not.toContain('Continue as');
    expect(screen.queryByTestId('login-another-account')).toBeNull();
  });
});
