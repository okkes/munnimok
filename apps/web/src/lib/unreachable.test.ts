// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TROUBLE_MISSES, TROUBLE_MS, UnreachableError, isUnreachable, reach, watchTrouble } from './unreachable';

const refused = async (): Promise<Response> => {
  throw new TypeError('Failed to fetch');
};
const answered = async (): Promise<Response> => new Response('{"a":1}', { status: 200, headers: { ETag: 'x' } });

describe('reach', () => {
  it('hands the answer on whole: status, headers and body', async () => {
    const answer = await reach('GET /x', answered);
    expect([answer.status, answer.headers.get('ETag'), await answer.json()]).toEqual([200, 'x', { a: 1 }]);
    expect((await reach('GET /x', async () => new Response(null, { status: 204 }))).status).toBe(204);
  });

  it('a cancel by the caller is told apart from a time limit', async () => {
    const own = new AbortController();
    const left = new DOMException('left', 'AbortError');
    own.abort(left);
    const cancelled = () => Promise.reject(own.signal.reason);
    await expect(reach('GET /x', cancelled, { own: own.signal })).rejects.toBe(left);
    await expect(reach('GET /x', cancelled, { own: new AbortController().signal })).rejects.toBeInstanceOf(UnreachableError);
  });

  it('a fault of ours stays what it is', async () => {
    const fault = new SyntaxError('ours');
    await expect(reach('GET /x', () => Promise.reject(fault))).rejects.toBe(fault);
    expect(isUnreachable(fault)).toBe(false);
  });
});

describe('trouble that lasts', () => {
  const told = vi.fn();
  const miss = async (work = 'sync heads') => {
    await reach(work, refused).catch(() => undefined);
  };
  /** misses a minute apart */
  const missFor = async (times: number, work?: string) => {
    for (let i = 0; i < times; i++) {
      await miss(work);
      vi.setSystemTime(Date.now() + 60_000);
    }
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-02T03:00:00Z') });
    told.mockClear();
    watchTrouble(told);
  });
  afterEach(() => {
    watchTrouble(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a single miss is no report; what lasts is one, with how many and since when', async () => {
    await miss();
    expect(told).not.toHaveBeenCalled();
    await missFor(20);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledWith('the server stays out of reach: sync heads', { misses: 12, since: '2026-01-02T03:00:00.000Z', minutes: 10, why: 'network' });
    // the rest fails for the same reason
    await missFor(20, 'GET /friends');
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('an answer ends it, and the next trouble is told again', async () => {
    await missFor(12);
    await reach('sync heads', answered);
    await missFor(5);
    expect(told).toHaveBeenCalledTimes(1);
    await missFor(10);
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('a request that never comes whole is told although others get through', async () => {
    for (let i = 0; i < 12; i++) {
      await reach('sync heads', answered);
      await missFor(1, 'sync pull');
    }
    expect(told).toHaveBeenCalledWith('the server stays out of reach: sync pull', expect.anything());
  });

  it('misses around a sleep are two occasions, and a device that is offline has no trouble', async () => {
    for (let i = 0; i < TROUBLE_MISSES * 2; i++) {
      await miss();
      vi.setSystemTime(Date.now() + TROUBLE_MS);
    }
    vi.stubGlobal('navigator', { onLine: false });
    await missFor(20);
    expect(told).not.toHaveBeenCalled();
  });
});
