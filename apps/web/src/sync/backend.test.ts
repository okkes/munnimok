// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getProtocolIssue, refreshApiCapabilities, resetApiCapabilitiesCache } from '@/lib/api';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { ApiSyncBackend, GENERATION_HEADER, GenerationMovedError, SPACE_UNBORN, SyncHttpError, retryAfterMs } from './backend';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('ApiSyncBackend', () => {
  afterEach(() => vi.restoreAllMocks());

  const backend = (auth: { bearer?: string; testSub?: string }) =>
    new ApiSyncBackend({ baseUrl: 'http://api', getAuth: async () => auth });

  it('push sends ops with bearer auth and returns the result', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ lastSeq: 7 }));
    const result = await backend({ bearer: 'tok-123' }).push('s1', 'dev1', []);
    expect(result).toEqual({ lastSeq: 7 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://api/sync/s1/push');
    const headers = new Headers(init!.headers);
    expect(headers.get('Authorization')).toBe('Bearer tok-123');
    // every API call carries the device pair: the server refuses device-less requests
    expect(headers.get('X-Munni-Device')).toMatch(/^[0-9a-f]{12}$/);
    expect(headers.get('X-Munni-Platform')).toBe('web');
    // #752: and the build's protocol, which the server's sync routes check
    expect(headers.get('X-Munni-Protocol')).toBe(String(CLIENT_PROTOCOL));
    expect(init!.method).toBe('POST');
  });

  it('#752: a 426 client-outdated is the server\'s word that this build is too old, and a fresh look at /health does not take it back', async () => {
    resetApiCapabilitiesCache();
    try {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'something-else' }, 426));
      await expect(backend({ testSub: 'x' }).heads()).rejects.toMatchObject({ status: 426 });
      expect(getProtocolIssue()).toBeNull();

      vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'client-outdated', minClientProtocol: CLIENT_PROTOCOL + 1 }, 426));
      await expect(backend({ testSub: 'x' }).pull('s1', 0)).rejects.toMatchObject({ status: 426 });
      expect(getProtocolIssue()).toBe('client-outdated');
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
      expect(await refreshApiCapabilities()).toBeNull();
      expect(getProtocolIssue()).toBe('client-outdated');
    } finally {
      resetApiCapabilitiesCache();
    }
    expect(getProtocolIssue()).toBeNull();
  });

  it('every request of a round ends by itself: a connection that stalls is a failed request, not a round that never returns (#594)', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse([]));
    const api = backend({ bearer: 'tok' });
    await api.heads();
    await api.pull('s1', 0);
    await api.push('s1', 'dev1', []);
    await api.listSpaces();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const [, init] of fetchMock.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('a 410 device-revoked answer raises the remote-disconnect event before failing', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'device-revoked' }, 410));
    const seen = vi.fn();
    globalThis.addEventListener('munni:device-revoked', seen);
    try {
      await expect(backend({ testSub: 'x' }).pull('s1', 0)).rejects.toMatchObject(new SyncHttpError(410));
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.removeEventListener('munni:device-revoked', seen);
    }
  });

  it('#654: a session known to be gone sends nothing — the round fails as the server\'s 401 would fail it', async () => {
    const { markSessionExpired, resetSessionExpiryForTests } = await import('@/app/sessionExpiry');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse([]));
    markSessionExpired();
    try {
      await expect(backend({ bearer: 'tok' }).heads()).rejects.toMatchObject({ status: 401 });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      resetSessionExpiryForTests();
    }
    await backend({ bearer: 'tok' }).heads();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('test-auth identities send the X-User-Sub header instead', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ops: [], latestSeq: 0 }));
    await backend({ testSub: 'alice' }).pull('s1', 5);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://api/sync/s1/pull?since=5');
    const headers = new Headers(init!.headers);
    expect(headers.get('X-User-Sub')).toBe('alice');
    expect(headers.get('Authorization')).toBeNull();
  });

  it('non-2xx responses raise SyncHttpError with the status', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({}, 403));
    await expect(backend({ testSub: 'x' }).pull('s1', 0)).rejects.toMatchObject(
      new SyncHttpError(403),
    );
    await expect(backend({ testSub: 'x' }).listSpaces()).rejects.toBeInstanceOf(SyncHttpError);
  });

  it('a request without an answer ends as "could not reach the server", whatever cut it off', async () => {
    for (const [cause, why] of [[new DOMException('signal timed out', 'TimeoutError'), 'limit'], [new TypeError('Load failed'), 'network']] as const) {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(cause);
      await expect(backend({ testSub: 'x' }).heads()).rejects.toMatchObject({ name: 'UnreachableError', why, work: 'sync heads' });
    }
  });

  it('a database out of reach is "later" with the time the server named', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'database-unreachable' }), { status: 503, headers: { 'Retry-After': '5' } }),
    );
    await expect(backend({ testSub: 'x' }).push('s1', 'dev1', [])).rejects.toMatchObject({ status: 503, retryAfterMs: 5000 });
  });

  it('a push into a scope whose link names a space the server has not seen says so', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: SPACE_UNBORN }, 409));
    await expect(backend({ testSub: 'x' }).push('ev-trip', 'dev1', [])).rejects.toMatchObject({ status: 409, reason: SPACE_UNBORN });
  });

  it('#606: a snapshot page is asked with the page before it, and "no content" means there is none to take', async () => {
    const page = { rows: [{ entity: 'category', entityId: 'c:1', data: { name: 'Food' }, fieldVersions: { name: 'h1' } }], latestSeq: 12, next: 'category:c:1' };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(page)).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const api = backend({ bearer: 'tok' });

    expect(await api.snapshot('s1')).toEqual(page);
    expect(fetchMock.mock.calls[0][0]).toBe('http://api/sync/s1/bootstrap');
    expect(await api.snapshot('s1', 'category:c:1')).toBeNull();
    expect(fetchMock.mock.calls[1][0]).toBe('http://api/sync/s1/bootstrap?after=category%3Ac%3A1');
    for (const [, init] of fetchMock.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}, 403));
    await expect(api.snapshot('s1')).rejects.toMatchObject(new SyncHttpError(403));
  });

  const named = (body: unknown, generation: string, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', [GENERATION_HEADER]: generation } });

  it('#829: every request names the database the device is in step with, once it is in step with one', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => named([], 'night-2'));
    const api = backend({ bearer: 'tok' });

    await api.heads();
    expect(new Headers(fetchMock.mock.calls[0][1]!.headers).has(GENERATION_HEADER)).toBe(false);
    expect(api.generation()).toBe('night-2');

    api.expect('night-2');
    await api.heads();
    await api.pull('s1', 0);
    expect(fetchMock.mock.calls.slice(1).map(([, init]) => new Headers(init!.headers).get(GENERATION_HEADER))).toEqual(['night-2', 'night-2']);
  });

  it('#829: an answer from another database is read by nobody — a refusal in it is not this device’s to act on', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => named({ error: 'generation-moved' }, 'night-3', 409));
    const api = backend({ bearer: 'tok' });
    api.expect('night-2');

    for (const ask of [() => api.heads(), () => api.listSpaces(), () => api.pull('s1', 4), () => api.snapshot('s1'), () => api.push('s1', 'dev1', [])]) {
      const failure = await ask().catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(GenerationMovedError);
      expect((failure as GenerationMovedError).generation).toBe('night-3');
    }
    expect(api.generation()).toBe('night-3');

    // a space the other database no longer lists answers 403 there: that is no eviction here
    fetchMock.mockImplementation(async () => named({}, 'night-3', 403));
    await expect(api.pull('s1', 4)).rejects.toBeInstanceOf(GenerationMovedError);
    // an answer that names no database (a proxy's own, a 401 before the server's code) is judged as before
    fetchMock.mockImplementation(async () => jsonResponse({}, 502));
    await expect(api.pull('s1', 4)).rejects.toMatchObject(new SyncHttpError(502));
  });

  it('#829: the list of restores is asked without naming a database, so a device out of step gets it', async () => {
    const restores = [{ id: 'night-2', mode: 'recover' }, { id: 'night-3', mode: 'rollback' }];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => named({ generation: 'night-3', restores }, 'night-3'));
    const api = backend({ bearer: 'tok' });
    api.expect('night-2');

    expect(await api.restores()).toEqual(restores);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://api/sync/generation');
    expect(new Headers(init!.headers).has(GENERATION_HEADER)).toBe(false);
    expect(new Headers(init!.headers).get('Authorization')).toBe('Bearer tok');

    fetchMock.mockImplementation(async () => named({}, 'night-3'));
    expect(await api.restores()).toEqual([]);
    fetchMock.mockImplementation(async () => jsonResponse({}, 503));
    await expect(api.restores()).rejects.toMatchObject(new SyncHttpError(503));
  });

  it('listSpaces returns the id array', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(['a', 'b']));
    expect(await backend({ testSub: 'x' }).listSpaces()).toEqual(['a', 'b']);
  });

  it('#569: heads read every space with its head in one call', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse([{ spaceId: 'a', latestSeq: 4 }]));
    expect(await backend({ testSub: 'x' }).heads()).toEqual([{ spaceId: 'a', latestSeq: 4 }]);
    expect(fetchMock.mock.calls[0][0]).toBe('http://api/sync/heads');
  });

  it('#569: a 429 carries the pause the server named', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '10' } }));
    await expect(backend({ testSub: 'x' }).heads()).rejects.toMatchObject({ status: 429, retryAfterMs: 10_000 });
  });

  it('a limit of the server is named with its numbers, whether it means later (429) or never as it is (413)', async () => {
    const limit = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(limit(429, { error: 'limit', limit: 'push-rows-per-day', max: 10, used: 12 }, { 'Retry-After': '3600' }));
    await expect(backend({ testSub: 'x' }).push('s1', 'dev1', [])).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 3_600_000,
      limit: { code: 'push-rows-per-day', max: 10, used: 12 },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(limit(413, { error: 'limit', limit: 'spaces-total', max: 50, used: 50 }));
    await expect(backend({ testSub: 'x' }).push('s1', 'dev1', [])).rejects.toMatchObject({ status: 413, limit: { code: 'spaces-total', max: 50, used: 50 } });

    // a proxy's own 413 names no limit: the push is only too large in one piece
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>too large</html>', { status: 413 }));
    const plain: unknown = await backend({ testSub: 'x' }).push('s1', 'dev1', []).catch((err: unknown) => err);
    expect(plain).toBeInstanceOf(SyncHttpError);
    expect((plain as SyncHttpError).limit).toBeUndefined();
  });
});

describe('retryAfterMs', () => {
  it('reads seconds or an HTTP date, and nothing it cannot read', () => {
    const now = Date.parse('2026-11-08T12:00:00Z');
    expect(retryAfterMs('30', now)).toBe(30_000);
    expect(retryAfterMs('Sun, 08 Nov 2026 12:00:20 GMT', now)).toBe(20_000);
    expect(retryAfterMs('soon', now)).toBeUndefined();
    expect(retryAfterMs(null, now)).toBeUndefined();
  });
});
