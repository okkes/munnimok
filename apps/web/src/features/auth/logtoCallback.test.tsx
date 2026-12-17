// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { rememberAfterLogin } from '@/app/afterLogin';

// the Logto context error is SHARED: a fetch cancelled after a successful exchange (iOS) must not wipe the fresh tokens;
// the wipe fires only while NOT authenticated
let mockError: Error | null = null;
let mockAuthed = false;
let mockClaims: { sub: string } | undefined;

vi.mock('@logto/react', () => ({
  LogtoProvider: ({ children }: { children: ReactNode }) => children,
  useLogto: () => ({
    getIdTokenClaims: async () => mockClaims,
    getAccessToken: async () => undefined,
    isAuthenticated: mockAuthed,
    isLoading: false,
    signIn: async () => undefined,
    signOut: async () => undefined,
  }),
  useHandleSignInCallback: (done?: () => void) => {
    useEffect(() => {
      if (mockClaims) done?.();
    }, [done]);
    return { error: mockError, isAuthenticated: mockAuthed, isLoading: false };
  },
}));

describe('an invitation whose provider account had another address (#779)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mockError = null;
    mockAuthed = false;
    mockClaims = undefined;
  });

  it('goes back to the invitation, on the web and in the phone app, and only for that refusal', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => undefined);
    const { CallbackScreen } = await import('./logto');
    const { rememberProviderTry } = await import('./invitation');
    const refusal = '?error=access_denied&error_description=user.identity_not_exist&state=s';
    const back = /\/#\/invite\?token=ott-1&email=ada%40example\.com&refused=google$/;

    for (const arrive of [
      () => window.history.pushState({}, '', `/auth-callback${refusal}`),
      () => sessionStorage.setItem('munni_native_callback', `munni://auth-callback${refusal}`),
    ]) {
      rememberProviderTry({ token: 'ott-1', email: 'ada@example.com' }, 'google');
      arrive();
      render(<CallbackScreen />);
      await waitFor(() => expect(replace).toHaveBeenCalledWith(expect.stringMatching(back)));
      expect(sessionStorage.getItem('munni_native_callback')).toBeNull();
      cleanup();
      replace.mockClear();
      window.history.pushState({}, '', '/');
    }

    // spent: the next callback is an ordinary one
    window.history.pushState({}, '', `/auth-callback${refusal}`);
    render(<CallbackScreen />);
    expect(replace).not.toHaveBeenCalled();
    window.history.pushState({}, '', '/');
    replace.mockRestore();
  });
});

describe('WebCallbackScreen error handling', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mockClaims = undefined;
    localStorage.setItem('logto:app:idToken', 'fresh');
    localStorage.setItem('munni_session', JSON.stringify({ kind: 'user', sub: 's' }));
  });

  it('a context error AFTER authentication never wipes the fresh tokens', async () => {
    mockError = new Error('Load failed'); // WebKit's cancelled-fetch error
    mockAuthed = true;
    const { CallbackScreen } = await import('./logto');
    render(<CallbackScreen />);
    expect(localStorage.getItem('logto:app:idToken')).toBe('fresh');
    expect(localStorage.getItem('munni_last_logto_wipe')).toBeNull();
  });

  it('a failed exchange (not authenticated) still wipes the poisoned state', async () => {
    mockError = new Error('Grant request is invalid');
    mockAuthed = false;
    const { CallbackScreen } = await import('./logto');
    render(<CallbackScreen />);
    expect(localStorage.getItem('logto:app:idToken')).toBeNull();
    expect(localStorage.getItem('munni_last_logto_wipe')).toContain('web-callback-error');
  });

  it('a sign-in that started from an invitation lands on it, once; the next one lands on Home (#538)', async () => {
    mockError = null;
    mockAuthed = true;
    mockClaims = { sub: 's' };
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => undefined);
    rememberAfterLogin('/splits/join/tok-abc');
    const { CallbackScreen } = await import('./logto');

    render(<CallbackScreen />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(expect.stringMatching(/\/#\/splits\/join\/tok-abc$/)));
    cleanup();
    replace.mockClear();

    render(<CallbackScreen />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(expect.stringMatching(/\/#\/home$/)));
    replace.mockRestore();
  });
});
