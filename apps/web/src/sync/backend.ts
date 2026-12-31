import { noticeAccountPaused, setAccountPaused } from '@/app/accountPause';
import { isSessionExpired } from '@/app/sessionExpiry';
import { deviceHeaders, noticeClientOutdated, noticeDeviceRevoked } from '@/lib/api';
import { reach } from '@/lib/unreachable';
import type { Op, SnapshotRow } from './merge';

/** #606: one page of a space's rows as the server holds them */
export interface SnapshotPage {
  rows: SnapshotRow[];
  /** the space's head, read before the page's rows: the FIRST page's value is where the pull goes on */
  latestSeq: number;
  /** what the next page is asked with; absent or null on the last */
  next?: string | null;
  /** set where rows before a date are held back from this reader: the pages are not all the server holds */
  readableFrom?: string | null;
}

/** #829: how every sync answer names the database it comes from, and every request the one its device is in step with */
export const GENERATION_HEADER = 'X-Munni-Generation';

/** one time the server's database was put back from a backup; `mode`: what that asks of the apps */
export interface ServerRestore {
  id: string;
  mode: string;
  /** whether access taken away since the backup was carried over; absent where the server does not say */
  access?: string;
}

/** the server stands with the access of the backup: who was removed since may be back */
export const ACCESS_AS_OF_BACKUP = 'as-of-backup';

/** the server answers from another database than this device is in step with: nothing of the answer was read */
export class GenerationMovedError extends Error {
  constructor(readonly generation: string) {
    super('the server answers from another database');
    this.name = 'GenerationMovedError';
  }
}

export interface PushResult {
  lastSeq: number;
}
export interface PullResult {
  ops: Op[];
  latestSeq: number;
  /** the last returned op's seq, the honest page cursor (#305); absent on servers predating pagination */
  nextSince?: number;
}

/** #569: one space the caller reaches, with the head its pull would report */
export interface SpaceHead {
  spaceId: string;
  latestSeq: number;
  /** #505: the caller's role there ("reader" for a feed reached only through an attachment) */
  role?: string;
  /** a feed this identity obtains only from a date: its transactions before it are never sent; absent or null: all */
  readableFrom?: string | null;
  /** rows before that date are still theirs another way (held before a cap, through a space they may write) */
  readsOlder?: boolean;
  /** q8: a feed's accounts no connection fetches any more, with the last fetch; absent for a space that is no feed */
  attention?: { accountId: string; since?: string | null }[] | null;
  /** #890: this identity's own connections waiting for their word after a restore, on one head of the answer; empty: none */
  heldConnections?: string[] | null;
}

/** transport to the sync server; demo/offline identities never get an engine */
export interface SyncBackend {
  push(spaceId: string, clientId: string, ops: Op[]): Promise<PushResult>;
  pull(spaceId: string, since: number): Promise<PullResult>;
  // #606: a page of the space's rows for a device that holds nothing of it; null when there is no snapshot to take
  // (a feed read up to an archive point) and the history is pulled from its start; a transport without it has none
  snapshot?(spaceId: string, after?: string): Promise<SnapshotPage | null>;
  /** space ids this user is a member of — how a fresh device discovers its data */
  listSpaces(): Promise<string[]>;
  /** #569: every space the user reaches with its head, in one call — a round pulls only what moved */
  heads(): Promise<SpaceHead[]>;
  /** #829: the database this device is in step with — an answer from another throws GenerationMovedError before it is
   *  read; null: whichever answers. A transport without it talks to a server that is never put back */
  expect?(generation: string | null): void;
  /** the database the last answer named; null before any */
  generation?(): string | null;
  /** every time the server's database was put back, oldest first */
  restores?(): Promise<ServerRestore[]>;
  /** optional change stream: resolves when it ends, rejects on connection errors; frames: changed space or connector run */
  events?(signal: AbortSignal, onEvent: (frame: SyncEventFrame) => void): Promise<void>;
}

/** one `data:` line of `/sync/events`: a space changed, or a connector view moved */
export type SyncEventFrame = { spaceId: string; kind?: undefined } | ({ kind: 'connector'; spaceId?: undefined } & Record<string, unknown>);

// #594: a stalled connection (network change, a proxy that never answers) held its round open for good
// past this limit the request fails like a lost connection; the event stream is exempt
export const SYNC_REQUEST_LIMIT_MS = 30_000;
const withinLimit = (): AbortSignal => AbortSignal.timeout(SYNC_REQUEST_LIMIT_MS);

interface ApiBackendOptions {
  baseUrl: string;
  getAuth: () => Promise<{ bearer?: string; testSub?: string }>;
}

export class ApiSyncBackend implements SyncBackend {
  constructor(private readonly options: ApiBackendOptions) {}

  private expected: string | null = null;
  private named: string | null = null;

  expect(generation: string | null): void {
    this.expected = generation;
  }

  generation(): string | null {
    return this.named;
  }

  // before the status is looked at: a refusal from another database is not this device's to act on either — a space
  // it no longer lists would be erased here
  private answered(res: Response): Response {
    const named = res.headers.get(GENERATION_HEADER);
    if (!named) return res;
    this.named = named;
    if (this.expected !== null && named !== this.expected) throw new GenerationMovedError(named);
    return res;
  }

  async restores(): Promise<ServerRestore[]> {
    // asked by a device that knows it is out of step: it names no database, so the server answers
    const res = await reach('sync generation', async () => {
      const { [GENERATION_HEADER]: _held, ...headers } = await this.headers();
      return fetch(`${this.options.baseUrl}/sync/generation`, { headers, signal: withinLimit() });
    });
    if (!res.ok) throw await this.failed(res);
    const body = (await res.json()) as { restores?: ServerRestore[] };
    return Array.isArray(body.restores) ? body.restores : [];
  }

  // sent again by the next round after any miss: a pull and the heads only read, a push's changes carry ids the server
  // takes once
  private async send(work: string, path: string, body?: string): Promise<Response> {
    const res = await reach(work, async () =>
      fetch(`${this.options.baseUrl}${path}`, {
        ...(body === undefined ? {} : { method: 'POST', body }),
        headers: await this.headers(),
        signal: withinLimit(),
      }),
    );
    if (res.ok) setAccountPaused(false);
    return this.answered(res);
  }

  /** what apiFetch sends too: the server refuses calls naming no device (401 device-required) or no current protocol (426) */
  private async headers(): Promise<Record<string, string>> {
    const auth = await this.options.getAuth();
    // #654: a session known to be gone sends nothing — the round ends as the server's 401 would end it
    if (!auth.testSub && isSessionExpired()) throw new SyncHttpError(401);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...deviceHeaders() };
    if (auth.bearer) headers.Authorization = `Bearer ${auth.bearer}`;
    if (auth.testSub) headers['X-User-Sub'] = auth.testSub;
    if (this.expected !== null) headers[GENERATION_HEADER] = this.expected;
    return headers;
  }

  /** a 410 device-revoked raises the remote-disconnect event, a 426 the update screen, a suspended account its banner,
   *  before the error surfaces */
  private async failed(res: Response): Promise<SyncHttpError> {
    await noticeDeviceRevoked(res);
    await noticeAccountPaused(res);
    await noticeClientOutdated(res);
    return new SyncHttpError(res.status, retryAfterMs(res.headers.get('Retry-After')), await deniedReason(res), await limitOf(res));
  }

  async push(spaceId: string, clientId: string, ops: Op[]): Promise<PushResult> {
    const res = await this.send('sync push', `/sync/${spaceId}/push`, JSON.stringify({ clientId, ops }));
    if (!res.ok) throw await this.failed(res);
    return (await res.json()) as PushResult;
  }

  async pull(spaceId: string, since: number): Promise<PullResult> {
    const res = await this.send('sync pull', `/sync/${spaceId}/pull?since=${since}`);
    if (!res.ok) throw await this.failed(res);
    return (await res.json()) as PullResult;
  }

  async snapshot(spaceId: string, after?: string): Promise<SnapshotPage | null> {
    const query = after ? `?after=${encodeURIComponent(after)}` : '';
    const res = await this.send('sync snapshot', `/sync/${spaceId}/bootstrap${query}`);
    if (res.status === 204) return null;
    if (!res.ok) throw await this.failed(res);
    return (await res.json()) as SnapshotPage;
  }

  async listSpaces(): Promise<string[]> {
    const res = await this.send('sync spaces', '/me/spaces');
    if (!res.ok) throw await this.failed(res);
    return (await res.json()) as string[];
  }

  async heads(): Promise<SpaceHead[]> {
    const res = await this.send('sync heads', '/sync/heads');
    if (!res.ok) throw await this.failed(res);
    return (await res.json()) as SpaceHead[];
  }

  /** server-sent events over fetch: EventSource cannot send auth headers */
  async events(signal: AbortSignal, onEvent: (frame: SyncEventFrame) => void): Promise<void> {
    const res = await fetch(`${this.options.baseUrl}/sync/events`, {
      headers: { ...(await this.headers()), Accept: 'text/event-stream' },
      signal,
    });
    if (!res.ok || !res.body) throw await this.failed(res);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer = drainSseBuffer(buffer + decoder.decode(value, { stream: true }), onEvent);
    }
  }
}

export function drainSseBuffer(buffer: string, onEvent: (frame: SyncEventFrame) => void): string {
  let boundary = buffer.indexOf('\n\n');
  while (boundary !== -1) {
    emitSseChunk(buffer.slice(0, boundary), onEvent);
    buffer = buffer.slice(boundary + 2);
    boundary = buffer.indexOf('\n\n');
  }
  return buffer;
}

function emitSseChunk(chunk: string, onEvent: (frame: SyncEventFrame) => void): void {
  for (const line of chunk.split('\n')) {
    if (!line.startsWith('data:')) continue; // keepalive comments etc.
    try {
      const payload = JSON.parse(line.slice(5).trim()) as { spaceId?: string; kind?: string };
      if (payload.kind === 'connector') onEvent(payload as SyncEventFrame);
      else if (payload.spaceId) onEvent({ spaceId: payload.spaceId });
    } catch {
      // malformed event — skip, the poll is the safety net
    }
  }
}

/** #615: the 403 of a space its owner deleted — the server erased it; nobody was taken out of it */
export const SPACE_DELETED = 'space-deleted';
/** the 409 of a push into an event's scope whose link names a space the server has not seen yet: nothing was kept */
export const SPACE_UNBORN = 'space-unborn';

/**
 * A limit of the server, the same shape for every one (server/src/Munni.Api/Sync/SyncLimits.cs): a 429 means later (a
 * day's share is spent, Retry-After says until when), a 413 never as it is (a change too large, a space past the count).
 */
export interface SyncLimit {
  code: string;
  max: number;
  used: number;
}

/** a daily share of the person's: every push waits for the time the server named */
export const DAILY_PUSH_LIMITS: ReadonlySet<string> = new Set(['push-bytes-per-day', 'push-rows-per-day']);
/** a new space past the person's count: nothing of the space will be taken, so its whole queue is kept aside at once */
export const SPACES_TOTAL = 'spaces-total';

export class SyncHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs?: number,
    readonly reason?: string,
    readonly limit?: SyncLimit,
  ) {
    super(`sync request failed: ${status}`);
  }
}

/** the `error` word of a 403's or a 409's body; a refusal without a body (or with another shape) has none */
async function deniedReason(res: Response): Promise<string | undefined> {
  if (res.status !== 403 && res.status !== 409) return undefined;
  try {
    const body = (await res.clone().json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : undefined;
  } catch {
    return undefined;
  }
}

/** the limit a 413 or a 429 names; a proxy's or the rate limiter's answer names none */
async function limitOf(res: Response): Promise<SyncLimit | undefined> {
  if (res.status !== 413 && res.status !== 429) return undefined;
  try {
    const body = (await res.clone().json()) as { error?: unknown; limit?: unknown; max?: unknown; used?: unknown };
    if (body.error !== 'limit' || typeof body.limit !== 'string') return undefined;
    return { code: body.limit, max: Number(body.max) || 0, used: Number(body.used) || 0 };
  } catch {
    return undefined;
  }
}

/** a Retry-After header in milliseconds — seconds or an HTTP date; undefined when absent or unreadable */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}
