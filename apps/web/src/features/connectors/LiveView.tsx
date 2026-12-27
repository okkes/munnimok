import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLang } from '@/i18n';
import { reportWarning } from '@/lib/report';
import { useLgViewport } from '@/lib/viewport';
import { IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { connectorApi } from './api';
import { fitFrame, isTap, keyboardInset, nearestScroller } from './liveLayout';
import { readLiveStream } from './liveStream';
import type { LiveFrame, LiveInputEvent } from './types';

// live_view challenge (§10.2): frames are pushed on one stream (#429), reopened past the last picture; where it cannot
// be held (API without it, buffering proxy, another viewer of the login) they are long-polled. Layout: liveLayout.ts
// the view ends on the platform's say-so (a poll answered "over"): the host then reads the session afresh
const FRAME_IDLE_MS = 400;
const FRAME_RETRY_MS = 1_500;
/** opens of the stream that may fail outright before the poll takes over */
const STREAM_ATTEMPTS = 3;
const STREAM_RETRY_MS = 1_000;
/** a stream that worked and dropped is reopened after this */
const STREAM_REOPEN_MS = 300;
/** the floor between two polls that both came straight back with a picture */
const MIN_POLL_GAP_MS = 60;
const FLUSH_MS = 80;
const MOVE_GAP_MS = 40;
// a resting pointer, no button held: only where it stops matters, and a page that works on every move falls behind a mouse
const HOVER_GAP_MS = 120;
const BATCH_MAX = 64;
/** a request for input that has not come back in this long no longer holds the next one */
const POST_PATIENCE_MS = 8_000;
// an answer within a blink needs no sign; later than this the person is told their input is on its way
const SENT_AFTER_MS = 400;
/** an input that changed nothing is answered by the page's next picture of itself, a few seconds on; this is past it */
const SENT_FOR_MS = 8_000;
const TAP_MARK_MS = 500;
/** a wheel that reports lines: one line in pixels */
const WHEEL_LINE_PX = 16;
// the keys a streamed page takes by name. Escape is left to the dialog, which it closes
const PAGE_KEYS = new Set(['Backspace', 'Delete', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

const printable = (text: string): string => [...text].filter((ch) => ch >= ' ' && ch !== '\u007f').join('');

// a wheel that names no place scrolls the middle of the page: the page's side moves the pointer to wherever a scroll says
const unit = (value: number): number => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5);
/** the gaps between the head line, the frame and the bar, plus the sheet scroller's own bottom padding */
const CHROME_PX = 8 + 8 + 24;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** the platform refusing further pixels: the challenge was answered or expired, or the session moved on */
export const liveViewOver = (err: unknown): boolean => {
  const e = err as { status?: number; envelope?: { code?: string } } | null;
  if (!e || typeof e !== 'object') return false;
  return e.status === 410 || e.status === 404 || e.envelope?.code === 'challenge_expired' || e.envelope?.code === 'unsupported_resource';
};

type Poll = 'idle' | 'advanced' | 'repeat' | 'retry' | 'over';

/** over; dropped after working (reopen); failed to open (retry a few times); unavailable here (poll from now on) */
type Stream = 'over' | 'dropped' | 'failed' | 'unavailable';

// only "over" ends the view on a refused stream: a 404 is as likely an API without the stream as a gone session;
// the poll that takes over tells them apart
const streamRefusal = (err: unknown): Stream => {
  const e = err as { status?: number; envelope?: { code?: string } } | null;
  if (e?.status === 410 || e?.envelope?.code === 'challenge_expired') return 'over';
  if (typeof e?.status === 'number' && e.status < 500) return 'unavailable';
  return 'failed';
};

const afterStream = (outcome: Exclude<Stream, 'over'>, failures: number): { streaming: boolean; failures: number; pauseMs: number } => {
  if (outcome === 'dropped') return { streaming: true, failures: 0, pauseMs: STREAM_REOPEN_MS };
  if (outcome === 'failed' && failures + 1 < STREAM_ATTEMPTS) {
    return { streaming: true, failures: failures + 1, pauseMs: STREAM_RETRY_MS * (failures + 1) };
  }
  return { streaming: false, failures, pauseMs: 0 };
};

// a picture already shown is kept at the idle pace: re-asking at once was the storm that drained the API into 429s
const pauseAfter = (outcome: Poll, elapsedMs: number): number => {
  if (outcome === 'advanced') return Math.max(0, MIN_POLL_GAP_MS - elapsedMs);
  if (outcome === 'retry') return FRAME_RETRY_MS;
  if (outcome === 'over') return 0;
  return FRAME_IDLE_MS;
};

export function LiveView({
  provider,
  sessionId,
  challengeId,
  prompt,
  onClose,
  onEnded,
  onFrame,
}: Readonly<{
  provider: string;
  sessionId: string;
  challengeId: string;
  /** the one-line explanation; shown where there is room (the desktop dialog), never on a phone */
  prompt?: string;
  /** the close affordance: a full-height sheet leaves no backdrop to tap and no handle to drag */
  onClose?: () => void;
  onEnded?: () => void;
  /** the page's own size, so the host can give a landscape page a wider dialog */
  onFrame?: (size: { width: number; height: number }) => void;
}>) {
  const { t } = useLang();
  const desktop = useLgViewport();
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 390, height: 844 });
  const [origin, setOrigin] = useState<string | undefined>(undefined);
  const [text, setText] = useState('');
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const [keysToPage, setKeysToPage] = useState(false);
  const [refused, setRefused] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  const [tapMark, setTapMark] = useState<{ x: number; y: number; n: number } | null>(null);
  const answer = useRef<{ show?: ReturnType<typeof setTimeout>; hide?: ReturnType<typeof setTimeout> }>({});
  const tapTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const taps = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const inputSequence = useRef(0);
  const queue = useRef<LiveInputEvent[]>([]);
  const hoverTail = useRef(false);
  const postingSince = useRef(0);
  const reported = useRef(false);
  const lastMove = useRef(0);
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const over = useRef(false);
  const ended = useRef(onEnded);
  ended.current = onEnded;
  const framed = useRef(onFrame);
  framed.current = onFrame;
  const shown = useRef<string | null>(null);

  const finish = useCallback(() => {
    if (over.current) return;
    over.current = true;
    ended.current?.();
  }, []);

  const answered = useCallback(() => {
    clearTimeout(answer.current.show);
    clearTimeout(answer.current.hide);
    answer.current = {};
    setUnanswered(false);
  }, []);

  const showFrame = useCallback((frame: LiveFrame): boolean => {
    const advanced = frame.sequence > sequence.current;
    if (advanced) answered();
    sequence.current = Math.max(sequence.current, frame.sequence);
    setSize({ width: frame.width, height: frame.height });
    framed.current?.({ width: frame.width, height: frame.height });
    setOrigin(frame.origin);
    const url = URL.createObjectURL(frame.blob);
    if (shown.current) URL.revokeObjectURL(shown.current);
    shown.current = url;
    setFrameUrl(url);
    return advanced;
  }, [answered]);

  useEffect(
    () => () => {
      answered();
      clearTimeout(tapTimer.current);
    },
    [answered],
  );

  // a slow page left a tap and a sent text without any sign for seconds: the picture is the only answer there is,
  // so until a new one comes the view says the input went
  const awaitAnswer = () => {
    clearTimeout(answer.current.hide);
    answer.current.hide = setTimeout(answered, SENT_FOR_MS);
    answer.current.show ??= setTimeout(() => setUnanswered(true), SENT_AFTER_MS);
  };

  const markTap = (point: { x: number; y: number }) => {
    taps.current += 1;
    setTapMark({ ...point, n: taps.current });
    clearTimeout(tapTimer.current);
    tapTimer.current = setTimeout(() => setTapMark(null), TAP_MARK_MS);
  };

  useEffect(() => {
    let alive = true;
    const opened = new AbortController();
    const pollOnce = async (): Promise<Poll> => {
      try {
        const frame = await connectorApi.liveFrame(provider, sessionId, challengeId, sequence.current);
        if (!alive) return 'over';
        if (!frame) return 'idle';
        return showFrame(frame) ? 'advanced' : 'repeat';
      } catch (err) {
        return liveViewOver(err) ? 'over' : 'retry';
      }
    };
    const streamOnce = async (): Promise<Stream> => {
      let response: Response;
      try {
        response = await connectorApi.liveStream(provider, sessionId, challengeId, sequence.current, opened.signal);
      } catch (err) {
        return streamRefusal(err);
      }
      const read = await readLiveStream(response, (frame) => {
        if (alive) showFrame(frame);
      });
      if (read.end === 'over') return 'over';
      // a newer stream of this viewer took over, or this one never spoke:
      // the poll serves this view from here, beside it
      if (read.end !== 'closed') return 'unavailable';
      return read.heard ? 'dropped' : 'failed';
    };
    let streaming = true;
    let failures = 0;
    const streamStep = async (): Promise<boolean> => {
      const outcome = await streamOnce();
      if (!alive) return false;
      if (outcome === 'over') {
        finish();
        return false;
      }
      const next = afterStream(outcome, failures);
      streaming = next.streaming;
      failures = next.failures;
      await sleep(next.pauseMs);
      return true;
    };
    const pollStep = async (): Promise<boolean> => {
      const startedAt = Date.now();
      const outcome = await pollOnce();
      if (!alive) return false;
      if (outcome === 'over') {
        finish();
        return false;
      }
      await sleep(pauseAfter(outcome, Date.now() - startedAt));
      return true;
    };
    void (async () => {
      while (alive && !over.current && (await (streaming ? streamStep() : pollStep()))) {
        // the stream while it holds, the poll after it
      }
      if (shown.current) URL.revokeObjectURL(shown.current);
      shown.current = null;
    })();
    return () => {
      alive = false;
      // the open stream goes with the view, and the API lets its upstream go
      opened.abort();
    };
  }, [provider, sessionId, challengeId, showFrame, finish]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (queue.current.length === 0 || over.current) return;
      // one request at a time: two in flight can land in the other order, and the page's side drops what arrives late
      if (postingSince.current && Date.now() - postingSince.current < POST_PATIENCE_MS) return;
      const batch = queue.current.splice(0, BATCH_MAX);
      const started = Date.now();
      postingSince.current = started;
      connectorApi
        .liveInput(provider, sessionId, challengeId, batch)
        .then(
          () => setRefused(false),
          (err: unknown) => {
            if (liveViewOver(err)) return finish();
            setRefused(true);
            if (reported.current) return;
            reported.current = true;
            reportWarning('live-input', 'input for a streamed page was not taken', { provider, status: (err as { status?: number } | null)?.status ?? null });
          },
        )
        .finally(() => {
          if (postingSince.current === started) postingSince.current = 0;
        });
    }, FLUSH_MS);
    return () => clearInterval(timer);
  }, [provider, sessionId, challengeId, finish]);

  const measure = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const scroller = nearestScroller(el);
    const rootTop = el.getBoundingClientRect().top;
    const roomTop = scroller ? rootTop - scroller.getBoundingClientRect().top + scroller.scrollTop : rootTop;
    const roomH = scroller ? scroller.clientHeight : window.innerHeight;
    const availH = roomH - roomTop - (head.current?.offsetHeight ?? 0) - (bar.current?.offsetHeight ?? 0) - CHROME_PX - keyboardInset(window);
    const next = fitFrame({ availW: el.clientWidth, availH, frameW: size.width, frameH: size.height });
    setBox((prev) => (prev?.width === next?.width && prev?.height === next?.height ? prev : next));
  }, [size.width, size.height]);

  useLayoutEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', measure);
    vv?.addEventListener('scroll', measure);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined' && root.current) {
      observer = new ResizeObserver(measure);
      observer.observe(root.current);
      const scroller = nearestScroller(root.current);
      if (scroller) observer.observe(scroller);
    }
    return () => {
      window.removeEventListener('resize', measure);
      vv?.removeEventListener('resize', measure);
      vv?.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [measure, desktop]);

  const push = (event: Omit<LiveInputEvent, 'sequence'>, hover = false) => {
    inputSequence.current += 1;
    const next = { ...event, sequence: inputSequence.current };
    // a resting position still waiting to go out is replaced by the newer one
    if (hover && hoverTail.current && queue.current.length > 0) queue.current[queue.current.length - 1] = next;
    else queue.current.push(next);
    hoverTail.current = hover;
    // what ends a gesture: a press let go, a key, a text, a turn of the wheel
    if (event.kind !== 'down' && event.kind !== 'move') awaitAnswer();
  };

  const pointAt = (e: React.PointerEvent): { x: number; y: number } | null => {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  };

  const onPointer = (kind: 'down' | 'up' | 'move') => (e: React.PointerEvent) => {
    const hover = kind === 'move' && e.buttons === 0;
    if (kind === 'move') {
      if (hover && e.pointerType !== 'mouse') return;
      const now = Date.now();
      if (now - lastMove.current < (hover ? HOVER_GAP_MS : MOVE_GAP_MS)) return;
      lastMove.current = now;
    }
    let point = pointAt(e);
    if (!point) return;
    // the default would move focus off the text field and close the
    // keyboard mid-tap, shifting the frame under the finger
    e.preventDefault();
    // a keyboard types where its person clicked, which is the page in the picture; a finger keeps the bar and its keyboard
    if (kind === 'down' && e.pointerType !== 'touch') surface.current?.focus({ preventScroll: true });
    if (kind === 'down') downAt.current = point;
    // a tap is one down and one up at ONE point: the finger's wobble, or
    // the frame moving under it, must not reach the party's page as a drag
    if (kind === 'up' && downAt.current && isTap(downAt.current, point)) {
      point = downAt.current;
      markTap(point);
    }
    push({ kind, ...point }, hover);
  };

  const onWheel = (e: React.WheelEvent) => {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    // the wire carries a share of the view; a wheel reports pixels, lines or pages
    let pixels = e.deltaY;
    if (e.deltaMode === 1) pixels = e.deltaY * WHEEL_LINE_PX;
    if (e.deltaMode === 2) pixels = e.deltaY * rect.height;
    push({ kind: 'scroll', x: unit((e.clientX - rect.left) / rect.width), y: unit((e.clientY - rect.top) / rect.height), deltaY: pixels / rect.height });
  };

  const onKey = (e: React.KeyboardEvent) => {
    // the browser's own shortcuts stay its own; AltGr reads as Ctrl+Alt and is how "@" is typed on many keyboards
    if (e.metaKey || (e.ctrlKey && !e.getModifierState('AltGraph'))) return;
    // Shift+Tab is the keyboard's way back out of the page
    if (e.key === 'Tab' && e.shiftKey) return;
    if (PAGE_KEYS.has(e.key)) {
      e.preventDefault();
      push({ kind: 'key', key: e.key });
      return;
    }
    if (e.key.length !== 1) return;
    e.preventDefault();
    push({ kind: 'text', text: e.key });
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const pasted = printable(e.clipboardData.getData('text'));
    if (!pasted) return;
    e.preventDefault();
    push({ kind: 'text', text: pasted.slice(0, 256) });
  };

  const sendText = () => {
    if (!text) return;
    push({ kind: 'text', text: text.slice(0, 256) });
    setText('');
  };

  return (
    <div ref={root} className="flex flex-col gap-2" data-testid="connect-live">
      <div ref={head} className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {desktop && prompt && (
            <p className="text-[12px] leading-relaxed text-ink-2" data-testid="connect-live-prompt">
              {prompt}
            </p>
          )}
          {origin && (
            <p className="truncate text-[11px] text-ink-3" data-testid="connect-live-origin">
              {t('connect.live.origin', { origin })}
            </p>
          )}
          {desktop && !refused && (
            <p className="truncate text-[11px] text-ink-3" data-testid="connect-live-keys">
              {t(keysToPage ? 'connect.live.keys.on' : 'connect.live.keys.click')}
            </p>
          )}
          {refused && (
            <output className="block text-[11px] text-negative" data-testid="connect-live-refused">
              {t('connect.live.refused')}
            </output>
          )}
        </div>
        {onClose && (
          <IconButton label={t('connect.live.close')} testId="connect-live-close" onClick={onClose}>
            <Icon name="close" size={20} />
          </IconButton>
        )}
      </div>
      <div className="flex justify-center">
        <div // NOSONAR(S6847) the picture stands for a whole page, so it takes the pointer and the keys as an application
          ref={surface}
          data-testid="connect-live-surface"
          role="application"
          aria-label={t('connect.live.surface')}
          tabIndex={0} // NOSONAR(S6845) the keyboard reaches the streamed page only through this element's focus
          className={`relative touch-none select-none overflow-hidden rounded-card border bg-bg-2 outline-none ${keysToPage ? 'border-accent ring-2 ring-accent' : 'border-line'}`}
          style={box ? { width: box.width, height: box.height } : { width: '100%', aspectRatio: `${size.width} / ${size.height}` }}
          onPointerDown={onPointer('down')}
          onPointerUp={onPointer('up')}
          onPointerMove={onPointer('move')}
          onWheel={onWheel}
          onKeyDown={onKey}
          onPaste={onPaste}
          onFocus={() => setKeysToPage(true)}
          onBlur={() => setKeysToPage(false)}
        >
          {frameUrl ? (
            <img src={frameUrl} alt="" className="h-full w-full object-contain" draggable={false} />
          ) : (
            <p className="absolute inset-0 flex items-center justify-center text-[12px] text-ink-3" data-testid="connect-live-waiting">
              {t('connect.live.waiting')}
            </p>
          )}
          {tapMark && (
            <span
              key={tapMark.n}
              aria-hidden="true"
              data-testid="connect-live-tap"
              className="m-live-tap pointer-events-none absolute h-9 w-9 rounded-full border-2 border-accent"
              style={{ left: `${tapMark.x * 100}%`, top: `${tapMark.y * 100}%` }}
            />
          )}
          {unanswered && (
            <output className="pointer-events-none absolute inset-x-0 top-0 block h-[3px] overflow-hidden bg-accent-soft" data-testid="connect-live-sent">
              <span aria-hidden="true" className="m-live-wait block h-full w-1/3 bg-accent" />
              <span className="sr-only">{t('connect.live.sent')}</span>
            </output>
          )}
        </div>
      </div>
      <div ref={bar} className="flex items-center gap-2">
        <input
          data-testid="connect-live-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              sendText();
              push({ kind: 'key', key: 'Enter' });
            }
          }}
          autoComplete="off"
          placeholder={t('connect.live.type')}
          className="h-10 min-w-0 flex-1 rounded-input border border-line bg-surface px-3 text-[13px] text-ink outline-none placeholder:text-ink-3"
        />
        <Button size="sm" variant="outline" data-testid="connect-live-send" onClick={sendText} disabled={!text}>
          {t('connect.live.send')}
        </Button>
        <Button size="sm" variant="outline" data-testid="connect-live-enter" onClick={() => push({ kind: 'key', key: 'Enter' })}>
          ⏎
        </Button>
        <Button size="sm" variant="outline" data-testid="connect-live-backspace" onClick={() => push({ kind: 'key', key: 'Backspace' })}>
          ⌫
        </Button>
      </div>
    </div>
  );
}
