// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDeviceId } from '@/db/device';
import { isAccountPaused } from './accountPause';
import { watchDeviceStanding } from './deviceStanding';
import { clearSessionExpired, markSessionExpired, resetSessionExpiryForTests } from './sessionExpiry';

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** #685: a disconnected device whose session ran out hears no 410 — it asks whether it was disconnected */
describe('the standing question of a device without a session', () => {
  const erased = vi.fn();
  let stop: () => void = () => undefined;

  beforeEach(() => {
    localStorage.clear();
    resetSessionExpiryForTests();
    erased.mockClear();
    globalThis.addEventListener('munni:device-revoked', erased);
  });
  afterEach(() => {
    stop();
    globalThis.removeEventListener('munni:device-revoked', erased);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks the moment the session is found gone — with the two ids and no sign-in — and a yes raises the erase', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => answer({ revoked: true }));
    vi.stubGlobal('fetch', fetchMock);
    stop = watchDeviceStanding({ kind: 'user', sub: 'made-up-sub' });
    expect(fetchMock).not.toHaveBeenCalled();

    markSessionExpired();
    await vi.waitFor(() => expect(erased).toHaveBeenCalledTimes(1));

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/devices\/standing$/);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ sub: 'made-up-sub', deviceId: getDeviceId() });
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBeNull();
    expect(headers.get('X-User-Sub')).toBeNull();
  });

  it('a session already gone when the data opens is asked about at once', async () => {
    const fetchMock = vi.fn(async () => answer({ revoked: true }));
    vi.stubGlobal('fetch', fetchMock);
    markSessionExpired();
    stop = watchDeviceStanding({ kind: 'user', sub: 'made-up-sub' });
    await vi.waitFor(() => expect(erased).toHaveBeenCalledTimes(1));
  });

  it('a no, a refusal and no answer leave the device as it is, and it asks again when it comes back — a minute apart at most', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const answers: (() => Promise<Response>)[] = [
      async () => answer({ revoked: false }),
      async () => answer({ error: 'too-many' }, 429),
      async () => Promise.reject(new TypeError('Failed to fetch')),
    ];
    const fetchMock = vi.fn(async () => answers[Math.min(fetchMock.mock.calls.length, answers.length) - 1]());
    vi.stubGlobal('fetch', fetchMock);
    stop = watchDeviceStanding({ kind: 'user', sub: 'made-up-sub' });
    markSessionExpired();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    globalThis.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(61_000);
    globalThis.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    vi.advanceTimersByTime(61_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await Promise.resolve();
    expect(erased).not.toHaveBeenCalled();
  });

  it('#878: a yes to a suspended account raises the mark and erases nothing; a later no takes it back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let suspended = true;
    const fetchMock = vi.fn(async () => answer({ revoked: false, suspended }));
    vi.stubGlobal('fetch', fetchMock);
    stop = watchDeviceStanding({ kind: 'user', sub: 'made-up-sub' });
    markSessionExpired();
    await vi.waitFor(() => expect(isAccountPaused()).toBe(true));
    expect(erased).not.toHaveBeenCalled();

    suspended = false;
    vi.advanceTimersByTime(61_000);
    globalThis.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(isAccountPaused()).toBe(false));
  });

  it('asks nothing while the session lives, for an identity without a server, or once its identity has gone', async () => {
    const fetchMock = vi.fn(async () => answer({ revoked: true }));
    vi.stubGlobal('fetch', fetchMock);

    stop = watchDeviceStanding({ kind: 'user', sub: 'made-up-sub' });
    globalThis.dispatchEvent(new Event('online'));
    stop();
    markSessionExpired();

    const stopTest = watchDeviceStanding({ kind: 'user', sub: 'made-up-sub', testAuth: true });
    const stopOffline = watchDeviceStanding({ kind: 'offline', profileId: 'made-up-profile' });
    clearSessionExpired();
    markSessionExpired();
    globalThis.dispatchEvent(new Event('online'));
    stopTest();
    stopOffline();

    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(erased).not.toHaveBeenCalled();
  });
});
