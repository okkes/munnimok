// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEY_HEADER, sendChange } from './serverChange';

const answers = (answer: () => Response) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer());
const breaks = (err: unknown) => vi.spyOn(globalThis, 'fetch').mockRejectedValue(err);

describe('what became of a change on the server', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('done, or refused with the answer at hand', async () => {
    answers(() => Response.json({ id: 1 }));
    const done = await sendChange('/x', { method: 'POST' });
    expect([done.outcome, await done.response?.json()]).toEqual(['done', { id: 1 }]);
    answers(() => new Response('{"error":"not friends"}', { status: 400 }));
    expect(await sendChange('/x', { method: 'POST' })).toMatchObject({ outcome: 'refused', response: { status: 400 } });
  });

  it('a limit that ran out or a line that broke says nothing about the change', async () => {
    breaks(new DOMException('signal timed out', 'TimeoutError'));
    expect((await sendChange('/x', { method: 'POST' })).outcome).toBe('unknown');
    breaks(new TypeError('Failed to fetch'));
    expect((await sendChange('/x', { method: 'POST' })).outcome).toBe('unknown');
  });

  it('a gateway or a server that broke off answers for nobody: the change may stand', async () => {
    for (const status of [500, 502, 503, 504]) {
      answers(() => new Response(null, { status }));
      expect((await sendChange('/x', { method: 'POST' })).outcome).toBe('unknown');
    }
    answers(() => Response.json({ error: 'already-taken' }, { status: 409 }));
    expect((await sendChange('/x', { method: 'POST' })).outcome).toBe('unknown');
  });

  it('without a network from start to end nothing was sent', async () => {
    vi.stubGlobal('navigator', { onLine: false, userAgent: '' });
    breaks(new TypeError('Failed to fetch'));
    expect((await sendChange('/x', { method: 'POST' })).outcome).toBe('notSent');
    // a limit that ran out: something was under way, whatever the device says of its network
    breaks(new DOMException('signal timed out', 'TimeoutError'));
    expect((await sendChange('/x', { method: 'POST' })).outcome).toBe('unknown');
  });

  it('the key travels with the request', async () => {
    const fetched = answers(() => Response.json({}));
    await sendChange('/x', { method: 'POST' }, 'key-1');
    expect(new Headers(fetched.mock.lastCall?.[1]?.headers).get(KEY_HEADER)).toBe('key-1');
  });
});
