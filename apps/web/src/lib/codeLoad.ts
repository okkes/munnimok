import { reportWarning } from '@/lib/report';

const PAUSE_MS = 200;
const ATTEMPTS = 3;

/** once per page: the first late arrival says what kind of start it was, and every later one would say the same */
let told = false;

function tellLateArrival(what: string, attempts: number, firstError: unknown): void {
  if (told) return;
  told = true;
  const start = (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
  reportWarning('code-load', 'a code file arrived on a later ask', {
    what,
    attempts,
    error: String(firstError),
    pageAgeMs: Math.round(performance.now()),
    start: start ?? 'unknown',
    visibility: globalThis.document?.visibilityState ?? 'unknown',
  });
}

/**
 * A code file of its own, asked again when it does not arrive. A web view now and then fails to hand one over, most of
 * all at the first start after hours away, and WebKit fetches a failed one anew. Chromium keeps the failure for the
 * page's life: there the last error comes out as fast as the first, and the caller's own way out follows.
 */
export async function loadCode<T>(load: () => Promise<T>, what: string, pauseMs: number = PAUSE_MS): Promise<T> {
  let firstError: unknown;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const code = await load();
      if (attempt > 1) tellLateArrival(what, attempt, firstError);
      return code;
    } catch (err) {
      firstError ??= err;
      if (attempt >= ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
}
