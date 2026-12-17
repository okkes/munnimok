// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetApiCapabilitiesCache } from '@/lib/api';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { reportError } from '@/lib/report';
import { renderApp } from '@/test/harness';
import { setSdkError, useSdkError } from '@/test/logtoSdk';

// an invitation only means something with Logto configured; pinned regardless of the developer's .env.local
const mockLogto = { value: true };
vi.mock('@/app/config', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/app/config')>();
  return {
    ...real,
    get logtoConfigured() {
      return mockLogto.value;
    },
    localCaUrl: () => null,
  };
});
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
vi.mock('@/lib/report', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));

/** the server's answers to the screen's two questions; none = nobody could say */
let answers: { look?: { open: boolean; ways: string[] }; account?: number } = {};
const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith('/invitations/look') && answers.look) return new Response(JSON.stringify(answers.look), { status: 200 });
  if (url.endsWith('/invitations/account') && answers.account) return new Response(null, { status: answers.account });
  throw new Error('network disabled in test');
});
const asked = (step: string) => fetchSpy.mock.calls.filter(([url]) => String(url).endsWith(`/invitations/${step}`));

const INVITE = '/invite?token=ott-123&email=ada%40example.com';

describe('InviteScreen (the landing of Logto’s magic link)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mockLogto.value = true;
    answers = {};
    setSdkError(undefined);
    mockSignIn.mockClear();
    vi.mocked(reportError).mockClear();
    vi.stubGlobal('fetch', fetchSpy);
    fetchSpy.mockClear();
  });

  it('a complete link names the invitee; the tap — never the landing — hands Logto the one-time token and the e-mail', async () => {
    renderApp(INVITE, { signedIn: false });
    await screen.findByTestId('screen-invite');
    expect(screen.getByTestId('invite-body').textContent).toContain('ada@example.com');
    const accept = await screen.findByTestId('invite-accept');
    // landing spends nothing: a mail gateway that runs JavaScript would burn the single-use token
    expect(mockSignIn).not.toHaveBeenCalled();

    fireEvent.click(accept);
    await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
    const options = mockSignIn.mock.calls[0][0] as { redirectUri: string; extraParams: Record<string, string> };
    expect(options.extraParams).toEqual({ one_time_token: 'ott-123', login_hint: 'ada@example.com' });
    expect(options.redirectUri).toContain('/auth-callback');
    expect(screen.queryByTestId('invite-accept-error')).toBeNull();
    expect(asked('account')).toHaveLength(0);
  });

  it('offers every way at once; Google makes the account first and goes straight to Google (#779)', async () => {
    answers = { look: { open: true, ways: ['google', 'apple', 'something-else'] }, account: 204 };
    renderApp(INVITE, { signedIn: false });
    const google = await screen.findByTestId('invite-with-google');
    expect(screen.getByTestId('invite-with-apple')).toBeTruthy();
    expect(screen.getByTestId('invite-accept')).toBeTruthy();
    expect(screen.queryByTestId('invite-with-something-else')).toBeNull();
    expect(asked('account')).toHaveLength(0);

    fireEvent.click(google);
    await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(asked('account')[0][1]?.body))).toEqual({ token: 'ott-123', email: 'ada@example.com' });
    const options = mockSignIn.mock.calls[0][0] as { directSignIn: unknown; prompt: string[]; extraParams?: unknown };
    expect(options.directSignIn).toEqual({ method: 'social', target: 'google' });
    expect(options.prompt).toContain('login');
    expect(options.extraParams).toBeUndefined();
  });

  it('an account that could not be made is said, and nobody is sent to the provider', async () => {
    answers = { look: { open: true, ways: ['google'] }, account: 503 };
    renderApp(INVITE, { signedIn: false });
    fireEvent.click(await screen.findByTestId('invite-with-google'));
    expect(await screen.findByTestId('invite-accept-error')).toBeTruthy();
    expect(mockSignIn).not.toHaveBeenCalled();
    expect((screen.getByTestId('invite-with-google') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a link that is used or too old says so, on arrival and on the tap, and leads to the login', async () => {
    answers = { look: { open: true, ways: ['google'] }, account: 410 };
    renderApp(INVITE, { signedIn: false });
    fireEvent.click(await screen.findByTestId('invite-with-google'));
    expect(await screen.findByTestId('invite-closed')).toBeTruthy();
    cleanup();

    answers = { look: { open: false, ways: [] } };
    renderApp(INVITE, { signedIn: false });
    expect(await screen.findByTestId('invite-closed')).toBeTruthy();
    expect(screen.queryByTestId('invite-accept')).toBeNull();
    fireEvent.click(screen.getByTestId('invite-not-now'));
    expect(await screen.findByTestId('screen-login')).toBeTruthy();
    expect(mockSignIn).not.toHaveBeenCalled();
  });

  it('back from a provider account with another address it says which address is meant', async () => {
    answers = { look: { open: true, ways: ['google'] } };
    renderApp(`${INVITE}&refused=google`, { signedIn: false });
    const note = await screen.findByTestId('invite-refused');
    expect(note.textContent).toContain('Google');
    expect(note.textContent).toContain('ada@example.com');
    expect(await screen.findByTestId('invite-with-google')).toBeTruthy();
  });

  it('a sign-in that cannot start is named on screen and reported (the login screen’s rule)', async () => {
    mockSignIn.mockImplementationOnce(async () => setSdkError(new TypeError('Load failed')));
    renderApp(INVITE, { signedIn: false });
    fireEvent.click(await screen.findByTestId('invite-accept'));
    const err = await screen.findByTestId('invite-accept-error');
    expect(err.textContent).toContain('Load failed');
    await waitFor(() => expect(reportError).toHaveBeenCalledWith('auth', expect.any(Error)));
  });

  it('an incomplete link gets the short refusal, no button, and the way to the login', async () => {
    renderApp('/invite?email=ada%40example.com', { signedIn: false });
    expect(await screen.findByTestId('invite-invalid')).toBeTruthy();
    expect(screen.queryByTestId('invite-accept')).toBeNull();
    expect(screen.queryByTestId('invite-body')).toBeNull();

    fireEvent.click(screen.getByTestId('invite-not-now'));
    expect(await screen.findByTestId('screen-login')).toBeTruthy();
    expect(mockSignIn).not.toHaveBeenCalled();
  });

  it('a link whose token the search parser read as a number still carries it as text', async () => {
    renderApp('/invite?token=123456&email=ada%40example.com', { signedIn: false });
    fireEvent.click(await screen.findByTestId('invite-accept'));
    await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
    const options = mockSignIn.mock.calls[0][0] as { extraParams: Record<string, string> };
    expect(options.extraParams.one_time_token).toBe('123456');
  });

  it('offline nothing is offered or asked, with the login screen’s note', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      renderApp(INVITE, { signedIn: false });
      expect(await screen.findByTestId('invite-offline-note')).toBeTruthy();
      expect(screen.queryByTestId('invite-accept')).toBeNull();
      expect(asked('look')).toHaveLength(0);
    } finally {
      onLine.mockRestore();
    }
  });
});

describe('the login screen of an invitation-only munni', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mockLogto.value = true;
    resetApiCapabilitiesCache();
  });

  it('says sign-up is by invitation when /health carries the capability', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = url.endsWith('/health')
        ? { status: 'ok', capabilities: { inviteOnly: true }, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }
        : {};
      return new Response(JSON.stringify(body), { status: url.endsWith('/health') ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderApp('/login', { signedIn: false });
      await screen.findByTestId('login-signin-btn');
      expect(await screen.findByTestId('login-invite-only')).toBeTruthy();
      expect(fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.endsWith('/health'))).toHaveLength(1);
    } finally {
      resetApiCapabilitiesCache();
    }
  });
});
