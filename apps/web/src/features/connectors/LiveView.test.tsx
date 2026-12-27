// @vitest-environment happy-dom
import { createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
// harness registers RTL cleanup between tests
import '@/test/harness';
import type { LiveInputEvent } from './types';

const noStream = () => Promise.reject(Object.assign(new Error('no such route'), { status: 404, envelope: { code: 'unsupported_resource' } }));

const mocks = vi.hoisted(() => ({
  liveInput: vi.fn((_provider: string, _session: string, _challenge: string, _events: LiveInputEvent[]) => Promise.resolve()),
  liveFrame: vi.fn(async () => null),
  liveStream: vi.fn((_provider: string, _session: string, _challenge: string, _after: number, _signal: AbortSignal): Promise<Response> =>
    Promise.reject(Object.assign(new Error('no such route'), { status: 404 })),
  ),
  reportWarning: vi.fn(),
}));
vi.mock('./api', () => ({ connectorApi: { liveFrame: mocks.liveFrame, liveInput: mocks.liveInput, liveStream: mocks.liveStream } }));
vi.mock('@/lib/report', async (original) => ({ ...(await original<typeof import('@/lib/report')>()), reportWarning: mocks.reportWarning }));

import { LiveView } from './LiveView';

const rect = (width: number, height: number): DOMRect =>
  ({ left: 0, top: 0, x: 0, y: 0, width, height, right: width, bottom: height, toJSON: () => ({}) }) as DOMRect;

function pushedStream(signal?: AbortSignal) {
  const encoder = new TextEncoder();
  const queued: Uint8Array[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  const settle = () => {
    wake?.();
    wake = null;
  };
  signal?.addEventListener('abort', () => {
    done = true;
    settle();
  });
  const reader = {
    read: async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
      while (queued.length === 0 && !done) await new Promise<void>((resolve) => (wake = resolve));
      const value = queued.shift();
      return value ? { done: false, value } : { done: true, value: undefined };
    },
    cancel: async () => {
      done = true;
      settle();
    },
  };
  return {
    response: { body: { getReader: () => reader } } as unknown as Response,
    push: (text: string) => {
      queued.push(encoder.encode(text));
      settle();
    },
    close: () => {
      done = true;
      settle();
    },
  };
}

const frameEvent = (sequence: number, width = 390, height = 844) =>
  `id: ${sequence}\nevent: frame\ndata: ${JSON.stringify({ sequence, width, height, origin: 'https://login.ah.nl', jpeg: btoa('jpeg-bytes') })}\n\n`;

describe('the streamed page (user request 2026-10-01)', () => {
  it('a tap reaches the page as one down and one up at the SAME point; the close is the way out; no prompt on a phone', async () => {
    const onClose = vi.fn();
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c" prompt="the hint" onClose={onClose} />
      </LangProvider>,
    );
    const surface = screen.getByTestId('connect-live-surface');
    surface.getBoundingClientRect = () => rect(200, 400);

    // the finger wobbles three pixels between down and up — the page gets a click, not a drag
    fireEvent.pointerDown(surface, { clientX: 100, clientY: 200, pointerType: 'touch' });
    fireEvent.pointerUp(surface, { clientX: 103, clientY: 203, pointerType: 'touch' });
    await waitFor(() => expect(mocks.liveInput).toHaveBeenCalled());
    const events = mocks.liveInput.mock.calls[0][3];
    expect(events.map((e) => e.kind)).toEqual(['down', 'up']);
    expect(events[1].x).toBe(events[0].x);
    expect(events[1].y).toBe(events[0].y);
    expect(events[0].x).toBeCloseTo(0.5);

    expect(screen.queryByTestId('connect-live-prompt')).toBeNull();
    expect(screen.getByTestId('connect-live-waiting')).toBeTruthy();
    fireEvent.click(screen.getByTestId('connect-live-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the platform ending the stream tells the host once, and the polls stop; the frame reports its size', async () => {
    const onEnded = vi.fn();
    const onFrame = vi.fn();
    let polls = 0;
    mocks.liveFrame.mockImplementation(async () => {
      polls += 1;
      if (polls === 1) return { sequence: 7, width: 1280, height: 720, blob: new Blob([new Uint8Array([1])]) } as never;
      throw Object.assign(new Error('gone'), { status: 410, envelope: { code: 'challenge_expired' } });
    });
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c3" onEnded={onEnded} onFrame={onFrame} />
      </LangProvider>,
    );
    await waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1));
    expect(onFrame).toHaveBeenCalledWith({ width: 1280, height: 720 });
    const seen = polls;
    await new Promise((r) => setTimeout(r, 120));
    expect(polls).toBe(seen);
    mocks.liveFrame.mockImplementation(async () => null);
  });

  it('a real swipe keeps its two points', async () => {
    mocks.liveInput.mockClear();
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c2" />
      </LangProvider>,
    );
    const surface = screen.getByTestId('connect-live-surface');
    surface.getBoundingClientRect = () => rect(200, 400);
    fireEvent.pointerDown(surface, { clientX: 100, clientY: 300, pointerType: 'touch' });
    fireEvent.pointerUp(surface, { clientX: 100, clientY: 100, pointerType: 'touch' });
    await waitFor(() => expect(mocks.liveInput).toHaveBeenCalled());
    const events = mocks.liveInput.mock.calls[0][3];
    expect(events[0].y).toBeCloseTo(0.75);
    expect(events[1].y).toBeCloseTo(0.25);
    expect(screen.queryByTestId('connect-live-close')).toBeNull();
  });
});

describe('the pushed stream (#429)', () => {
  afterEach(() => {
    mocks.liveStream.mockImplementation(noStream);
    mocks.liveFrame.mockImplementation(async () => null);
    mocks.liveStream.mockClear();
    mocks.liveFrame.mockClear();
  });

  it('pictures arrive on one stream, with their size and whose page they are, and nothing is polled', async () => {
    const onFrame = vi.fn();
    const stream = pushedStream();
    mocks.liveStream.mockResolvedValueOnce(stream.response);
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c-stream" onFrame={onFrame} />
      </LangProvider>,
    );

    stream.push(': keep-alive\n\n');
    stream.push(frameEvent(1, 1280, 720));
    await waitFor(() => expect(onFrame).toHaveBeenCalledWith({ width: 1280, height: 720 }));
    expect(await screen.findByTestId('connect-live-origin')).toBeTruthy();
    expect(screen.queryByTestId('connect-live-waiting')).toBeNull();
    expect(mocks.liveFrame).not.toHaveBeenCalled();
    expect(mocks.liveStream).toHaveBeenCalledTimes(1);
  });

  it('a tap shows where it landed, and input the page has not answered says so until its next picture (#833)', async () => {
    const stream = pushedStream();
    mocks.liveStream.mockResolvedValueOnce(stream.response);
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c-sent" />
      </LangProvider>,
    );
    const surface = screen.getByTestId('connect-live-surface');
    surface.getBoundingClientRect = () => rect(200, 400);
    stream.push(frameEvent(1));
    await waitFor(() => expect(surface.querySelector('img')).toBeTruthy());

    fireEvent.pointerDown(surface, { clientX: 50, clientY: 300, pointerType: 'touch' });
    fireEvent.pointerUp(surface, { clientX: 50, clientY: 300, pointerType: 'touch' });
    const mark = screen.getByTestId('connect-live-tap');
    expect(mark.style.left).toBe('25%');
    expect(mark.style.top).toBe('75%');

    // an answer within a blink needs no sign; the page shows nothing new, so after a moment the view says the tap went
    expect(screen.queryByTestId('connect-live-sent')).toBeNull();
    expect((await screen.findByTestId('connect-live-sent')).textContent).toMatch(/Sent\. Waiting for the page/);
    await waitFor(() => expect(screen.queryByTestId('connect-live-tap')).toBeNull());

    // the page's answer is its next picture
    stream.push(frameEvent(2));
    await waitFor(() => expect(screen.queryByTestId('connect-live-sent')).toBeNull());

    // a text from the bar is input like any other
    fireEvent.change(screen.getByTestId('connect-live-text'), { target: { value: 'made-up words' } });
    fireEvent.click(screen.getByTestId('connect-live-send'));
    expect(await screen.findByTestId('connect-live-sent')).toBeTruthy();
    stream.push(frameEvent(3));
    await waitFor(() => expect(screen.queryByTestId('connect-live-sent')).toBeNull());
  });

  it('the platform ending the view on the stream tells the host once, and nothing is reopened', async () => {
    const onEnded = vi.fn();
    const stream = pushedStream();
    mocks.liveStream.mockResolvedValueOnce(stream.response);
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c-end" onEnded={onEnded} />
      </LangProvider>,
    );

    stream.push(frameEvent(3));
    stream.push('event: end\ndata: {"code":"challenge_expired"}\n\n');
    await waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1));
    expect(mocks.liveStream).toHaveBeenCalledTimes(1);
    expect(mocks.liveFrame).not.toHaveBeenCalled();
  });

  it('a stream that drops is reopened past the picture it drew', async () => {
    const first = pushedStream();
    const second = pushedStream();
    mocks.liveStream.mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c-drop" />
      </LangProvider>,
    );

    first.push(frameEvent(5));
    await waitFor(() => expect(screen.queryByTestId('connect-live-waiting')).toBeNull());
    first.close();

    await waitFor(() => expect(mocks.liveStream).toHaveBeenCalledTimes(2));
    expect(mocks.liveStream.mock.calls[1][3]).toBe(5);
    expect(mocks.liveFrame).not.toHaveBeenCalled();
  });

  it('a view that is already over when the stream opens ends without a poll', async () => {
    const onEnded = vi.fn();
    mocks.liveStream.mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 410, envelope: { code: 'challenge_expired' } }));
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c-gone" onEnded={onEnded} />
      </LangProvider>,
    );

    await waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1));
    expect(mocks.liveFrame).not.toHaveBeenCalled();
  });

  it('where no stream can be held - an API without it, another viewer taking it - the poll serves the view', async () => {
    const onFrame = vi.fn();
    mocks.liveFrame.mockImplementation(async () => ({ sequence: 2, width: 390, height: 844, blob: new Blob([new Uint8Array([1])]) }) as never);
    const taken = pushedStream();
    mocks.liveStream.mockResolvedValueOnce(taken.response);
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c-superseded" onFrame={onFrame} />
      </LangProvider>,
    );

    taken.push('event: superseded\ndata: {}\n\n');
    await waitFor(() => expect(mocks.liveFrame).toHaveBeenCalled());
    await waitFor(() => expect(onFrame).toHaveBeenCalledWith({ width: 390, height: 844 }));
    expect(mocks.liveStream).toHaveBeenCalledTimes(1);
  });

  it('closing the view lets the stream go', async () => {
    let signal: AbortSignal | undefined;
    mocks.liveStream.mockImplementationOnce((_p, _s, _c, _a, given) => {
      signal = given;
      return Promise.resolve(pushedStream(given).response);
    });
    const view = render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId="c-close" />
      </LangProvider>,
    );

    await waitFor(() => expect(signal).toBeDefined());
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });
});

describe('a mouse and a keyboard on the streamed page (#734)', () => {
  const sent = (): LiveInputEvent[] => mocks.liveInput.mock.calls.flatMap((call) => call[3]);
  const open = (challengeId: string) => {
    render(
      <LangProvider>
        <LiveView provider="p" sessionId="s" challengeId={challengeId} />
      </LangProvider>,
    );
    const surface = screen.getByTestId('connect-live-surface');
    surface.getBoundingClientRect = () => rect(200, 400);
    return surface;
  };

  afterEach(() => {
    vi.restoreAllMocks();
    mocks.liveInput.mockReset();
    mocks.liveInput.mockImplementation(() => Promise.resolve());
    mocks.reportWarning.mockClear();
  });

  it('a click gives the page the keyboard: letters, named keys and a paste reach it, the browser’s own shortcuts and the way out do not', async () => {
    mocks.liveInput.mockClear();
    const surface = open('c-keys');

    fireEvent.pointerDown(surface, { clientX: 100, clientY: 200, pointerType: 'mouse', buttons: 1 });
    fireEvent.pointerUp(surface, { clientX: 100, clientY: 200, pointerType: 'mouse' });
    expect(document.activeElement).toBe(surface);

    fireEvent.keyDown(surface, { key: 'a' });
    fireEvent.keyDown(surface, { key: '@', ctrlKey: true, altKey: true, modifierAltGraph: true });
    fireEvent.keyDown(surface, { key: 'Tab' });
    fireEvent.keyDown(surface, { key: 'Enter' });
    fireEvent.paste(surface, { clipboardData: { getData: () => 'made-up words' } });
    // none of these is the page's: a shortcut, a bare modifier, the dialog's close, the keyboard's way back out
    fireEvent.keyDown(surface, { key: 'c', ctrlKey: true });
    fireEvent.keyDown(surface, { key: 'v', metaKey: true });
    fireEvent.keyDown(surface, { key: 'Shift' });
    fireEvent.keyDown(surface, { key: 'Escape' });
    fireEvent.keyDown(surface, { key: 'Tab', shiftKey: true });

    await waitFor(() => expect(sent()).toHaveLength(7));
    expect(sent().map((e) => e.text ?? e.key ?? e.kind)).toEqual(['down', 'up', 'a', '@', 'Tab', 'Enter', 'made-up words']);
    expect(sent().map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('a finger leaves the keyboard where it is', () => {
    const surface = open('c-finger');
    fireEvent.pointerDown(surface, { clientX: 100, clientY: 200, pointerType: 'touch' });
    expect(document.activeElement).not.toBe(surface);
  });

  it('a resting mouse sends where it stopped, a drag every point on its way', async () => {
    mocks.liveInput.mockClear();
    let now = 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const surface = open('c-hover');

    for (const clientX of [20, 60, 100, 140]) {
      now += 130;
      fireEvent.pointerMove(surface, { clientX, clientY: 200, pointerType: 'mouse', buttons: 0 });
    }
    // closer together than a resting pointer is listened to
    now += 50;
    fireEvent.pointerMove(surface, { clientX: 180, clientY: 200, pointerType: 'mouse', buttons: 0 });
    fireEvent.pointerDown(surface, { clientX: 140, clientY: 200, pointerType: 'mouse', buttons: 1 });
    for (const clientX of [150, 160, 170]) {
      now += 50;
      fireEvent.pointerMove(surface, { clientX, clientY: 200, pointerType: 'mouse', buttons: 1 });
    }
    fireEvent.pointerUp(surface, { clientX: 170, clientY: 200, pointerType: 'mouse' });

    await waitFor(() => expect(sent().at(-1)?.kind).toBe('up'));
    expect(sent().map((e) => e.kind)).toEqual(['move', 'down', 'move', 'move', 'move', 'up']);
    expect(sent()[0].x).toBeCloseTo(0.7);
    expect(sent().slice(2, 5).map((e) => Math.round((e.x ?? 0) * 200))).toEqual([150, 160, 170]);
  });

  it('the wheel moves the page by its share of the view, under the pointer', async () => {
    mocks.liveInput.mockClear();
    const surface = open('c-wheel');
    // the test DOM's wheel event carries no pointer position of its own
    const wheel = (init: { deltaY: number; deltaMode?: number }, at?: { clientX: number; clientY: number }) => {
      const event = createEvent.wheel(surface, init);
      if (at) Object.defineProperties(event, { clientX: { value: at.clientX }, clientY: { value: at.clientY } });
      fireEvent(surface, event);
    };
    wheel({ deltaY: 100 }, { clientX: 50, clientY: 100 });
    wheel({ deltaY: 3, deltaMode: 1 }, { clientX: 50, clientY: 100 });
    wheel({ deltaY: 40 });

    await waitFor(() => expect(sent()).toHaveLength(3));
    expect(sent()[0]).toMatchObject({ kind: 'scroll', x: 0.25, y: 0.25, deltaY: 0.25 });
    expect(sent()[1].deltaY).toBeCloseTo(0.12);
    expect(sent()[2]).toMatchObject({ kind: 'scroll', x: 0.5, y: 0.5, deltaY: 0.1 });
  });

  it('input goes out one request at a time, in the order it was made', async () => {
    mocks.liveInput.mockClear();
    let land: () => void = () => {};
    mocks.liveInput.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)));
    const surface = open('c-order');

    fireEvent.keyDown(surface, { key: 'a' });
    await waitFor(() => expect(mocks.liveInput).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(surface, { key: 'b' });
    fireEvent.keyDown(surface, { key: 'c' });
    // several flushes pass while the first request is still out
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(mocks.liveInput).toHaveBeenCalledTimes(1);

    land();
    await waitFor(() => expect(mocks.liveInput).toHaveBeenCalledTimes(2));
    expect(sent().map((e) => e.text)).toEqual(['a', 'b', 'c']);
  });

  it('input the platform does not take is said, reported once, and the line goes when it is taken again', async () => {
    mocks.liveInput.mockClear();
    mocks.liveInput
      .mockImplementationOnce(() => Promise.reject(Object.assign(new Error('refused'), { status: 500 })))
      .mockImplementationOnce(() => Promise.reject(Object.assign(new Error('refused'), { status: 500 })));
    const surface = open('c-refused');

    fireEvent.keyDown(surface, { key: 'a' });
    expect(await screen.findByTestId('connect-live-refused')).toBeTruthy();
    fireEvent.keyDown(surface, { key: 'b' });
    await waitFor(() => expect(mocks.liveInput).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(surface, { key: 'c' });
    await waitFor(() => expect(screen.queryByTestId('connect-live-refused')).toBeNull());

    expect(mocks.reportWarning).toHaveBeenCalledTimes(1);
    expect(mocks.reportWarning).toHaveBeenCalledWith('live-input', expect.any(String), { provider: 'p', status: 500 });
  });

  it('a desktop says what the keyboard does: click the page first, then it types there', async () => {
    localStorage.setItem('munni_lang', 'en');
    const original = window.matchMedia;
    window.matchMedia = (() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    try {
      const surface = open('c-hint');
      expect(screen.getByTestId('connect-live-keys').textContent).toMatch(/click the page/i);
      fireEvent.pointerDown(surface, { clientX: 100, clientY: 200, pointerType: 'mouse', buttons: 1 });
      await waitFor(() => expect(screen.getByTestId('connect-live-keys').textContent).toMatch(/now types in the page/i));
      fireEvent.blur(surface);
      await waitFor(() => expect(screen.getByTestId('connect-live-keys').textContent).toMatch(/click the page/i));
    } finally {
      window.matchMedia = original;
    }
  });
});
