// no page and no crash-report SDK in here: the service worker's sync asks through this module too

/** why nothing came back: the time limit ran out, or the connection was refused, lost or cut off */
export type UnreachableWhy = 'limit' | 'network';

/** the server could not be reached: expected, and worth another try. `sent`: the request may have arrived, so whether it
 *  was carried out is not known; false only where the device had no network and nothing can have left it */
export class UnreachableError extends Error {
  constructor(
    readonly work: string,
    readonly why: UnreachableWhy,
    readonly sent: boolean,
    cause: unknown,
  ) {
    super(`could not reach the server (${why}): ${work}`, { cause });
    this.name = 'UnreachableError';
  }
}

function whyOf(err: unknown): UnreachableWhy | null {
  if (err instanceof UnreachableError) return err.why;
  if (err instanceof TypeError) return 'network';
  if (!(err instanceof DOMException)) return null;
  if (err.name === 'TimeoutError') return 'limit';
  return err.name === 'AbortError' ? 'network' : null;
}

/** a request that ran into its limit, was cut off or found no network, however the engine words it */
export const isUnreachable = (err: unknown): boolean => whyOf(err) !== null;

const offline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

const BODILESS: ReadonlySet<number> = new Set([204, 205, 304]);

// a limit that runs out between the headers and the body rejects the body's read, which callers that catch the request
// alone do not see: the answer is handed on once it is whole
async function wholeAnswer(response: Response): Promise<Response> {
  if (BODILESS.has(response.status) || !response.body) return response;
  const { status, statusText, headers } = response;
  return new Response(await response.arrayBuffer(), { status, statusText, headers });
}

/**
 * Sends a request and hands back its whole answer. Whatever keeps an answer from coming ends as `UnreachableError`;
 * the caller's own cancel (`own`) stays the error it cancelled with.
 * @param work names the request in a report: a method and a route, never an id
 */
export async function reach(
  work: string,
  ask: () => Promise<Response>,
  { own, stream = false }: { own?: AbortSignal | null; stream?: boolean } = {},
): Promise<Response> {
  const offlineAtStart = offline();
  try {
    const response = await ask();
    const answer = stream ? response : await wholeAnswer(response);
    noteThrough(work);
    return answer;
  } catch (err) {
    if (own?.aborted) throw err;
    const why = whyOf(err);
    if (!why) throw err;
    noteMiss(work, why);
    throw new UnreachableError(work, why, !(offlineAtStart && offline() && why === 'network'), err);
  }
}

/** trouble worth a report: this many misses in a row of one request, over at least this long */
export const TROUBLE_MISSES = 5;
export const TROUBLE_MS = 10 * 60_000;
// further apart two misses are two occasions: a tab that slept between them proves nothing about the hours it slept
const SAME_SPELL_MS = 5 * 60_000;

interface Spell {
  since: number;
  last: number;
  misses: number;
}

type TellTrouble = (message: string, facts: { misses: number; since: string; minutes: number; why: UnreachableWhy }) => void;

const spells = new Map<string, Spell>();
let toldOf: string | null = null;
let tellTrouble: TellTrouble | null = null;

/** the page says where a report goes; a worker says nothing and reports nothing */
export function watchTrouble(tell: TellTrouble | null): void {
  tellTrouble = tell;
  spells.clear();
  toldOf = null;
}

function noteThrough(work: string): void {
  spells.delete(work);
  if (toldOf === work) toldOf = null;
}

function noteMiss(work: string, why: UnreachableWhy): void {
  // a device that knows it is offline has no trouble with the server
  if (offline()) {
    spells.clear();
    return;
  }
  const now = Date.now();
  const running = spells.get(work);
  const spell = running && now - running.last <= SAME_SPELL_MS ? running : { since: now, last: now, misses: 0 };
  spell.last = now;
  spell.misses += 1;
  spells.set(work, spell);
  // the console is the crash report's breadcrumb trail
  if (spell.misses === 1) console.warn(`no answer from the server (${why}): ${work}`);
  // one report while it lasts: every other request fails for the same reason
  if (toldOf || !tellTrouble || spell.misses < TROUBLE_MISSES || now - spell.since < TROUBLE_MS) return;
  toldOf = work;
  tellTrouble(`the server stays out of reach: ${work}`, {
    misses: spell.misses,
    since: new Date(spell.since).toISOString(),
    minutes: Math.round((now - spell.since) / 60_000),
    why,
  });
}
